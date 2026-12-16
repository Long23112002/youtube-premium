// Picture in Picture Mode for YouTube Premium TV

import resolveCommand from "../resolveCommand.js";

window.isPipPlaying = false;
let PlayerService = null;
let pipLoadAttempts = 0;
let pipTransitionObserver = null;
let pipTransitionTimeout = null;
let isPipButtonObserverActive = false;

function pipLoad() {
    if (PlayerService) return;
    if (!window._yttv) {
        if (pipLoadAttempts++ < 40) setTimeout(pipLoad, 250);
        return;
    }
    const mappings = Object.values(window._yttv).find(a => a && a.mappings);
    if (!mappings || typeof mappings.get !== 'function') {
        if (pipLoadAttempts++ < 40) setTimeout(pipLoad, 250);
        return;
    }
    PlayerService = mappings.get('PlayerService');
    const PlaybackPreviewService = mappings.get('PlaybackPreviewService');
    if (PlaybackPreviewService && typeof PlaybackPreviewService.start === 'function' && typeof PlaybackPreviewService.stop === 'function') {
        const PlaybackPreviewServiceStart = PlaybackPreviewService.start;
        const PlaybackPreviewServiceStop = PlaybackPreviewService.stop;

        PlaybackPreviewService.start = function (...args) {
            if (window.isPipPlaying) return;
            return PlaybackPreviewServiceStart.apply(this, args);
        };

        PlaybackPreviewService.stop = function (...args) {
            if (window.isPipPlaying) return;
            return PlaybackPreviewServiceStop.apply(this, args);
        };
    }
}

if (document.readyState === 'complete') {
    pipLoad();
} else window.addEventListener('load', pipLoad);

function cleanupTransitionObserver() {
    if (pipTransitionTimeout) {
        clearTimeout(pipTransitionTimeout);
        pipTransitionTimeout = null;
    }
    if (pipTransitionObserver) {
        pipTransitionObserver.disconnect();
        pipTransitionObserver = null;
    }
}

function startPipButtonObserver() {
    if (isPipButtonObserverActive || !document.body) return;
    isPipButtonObserverActive = true;
    observerPipEnter.observe(document.body, { childList: true, subtree: true });
}

function stopPipButtonObserver() {
    if (!isPipButtonObserverActive) return;
    isPipButtonObserverActive = false;
    observerPipEnter.disconnect();
}

function stopPip() {
    window.isPipPlaying = false;
    cleanupTransitionObserver();
    stopPipButtonObserver();
    const existingBtn = document.querySelector('#tt-pip-button');
    if (existingBtn) existingBtn.remove();
}

function enablePip() {
    if (!PlayerService) return;
    const videoElement = document.querySelector('video');
    const ytlrPlayer = document.querySelector('ytlr-player');
    const ytlrPlayerContainer = document.querySelector('ytlr-player-container');
    if (!videoElement || !ytlrPlayer || !ytlrPlayerContainer) return;

    const timestamp = Math.floor(videoElement.currentTime || 0);
    cleanupTransitionObserver();

    pipTransitionObserver = new MutationObserver((mutations) => {
        for (let i = 0; i < mutations.length; i++) {
            const mutation = mutations[i];
            if (mutation.attributeName === 'class') {
                if (!ytlrPlayer.classList.contains('ytLrPlayerEnabled')) {
                    function setStyles() {
                        ytlrPlayerContainer.style.zIndex = '10';
                        ytlrPlayer.style.display = 'block';
                        ytlrPlayer.style.backgroundColor = 'rgba(0,0,0,0)';
                    }

                    setStyles();
                    setTimeout(setStyles, 500);

                    function onPipEnter() {
                        videoElement.style.removeProperty('inset');
                        const pipWidth = window.innerWidth / 3.5;
                        const pipHeight = window.innerHeight / 3.5;
                        videoElement.style.width = `${pipWidth}px`;
                        videoElement.style.height = `${pipHeight}px`;
                        videoElement.style.top = '68vh';
                        videoElement.style.left = '68vw';

                        window.isPipPlaying = true;
                        startPipButtonObserver();
                        videoElement.removeEventListener('play', onPipEnter);
                    }

                    videoElement.addEventListener('play', onPipEnter);
                    cleanupTransitionObserver();

                    setTimeout(() => {
                        if (PlayerService?.loadedPlaybackConfig?.watchEndpoint) {
                            PlayerService.loadedPlaybackConfig.watchEndpoint.startTimeSeconds = timestamp;
                            PlayerService.loadVideo(PlayerService.loadedPlaybackConfig);
                        }
                    }, 1000);
                    break;
                }
            }
        }
    });

    pipTransitionObserver.observe(ytlrPlayer, { attributes: true, attributeFilter: ['class'] });
    pipTransitionTimeout = setTimeout(cleanupTransitionObserver, 10000);

    // Exit from the current video player
    resolveCommand({
        signalAction: {
            signal: "HISTORY_BACK"
        }
    });
}

function pipToFullscreen() {
    if (!PlayerService?.loadedPlaybackConfig?.watchEndpoint) {
        stopPip();
        return;
    }
    const { clickTrackingParams, commandMetadata, watchEndpoint } = PlayerService.loadedPlaybackConfig;
    const video = document.querySelector('video');
    if (video) {
        watchEndpoint.startTimeSeconds = Math.floor(video.currentTime || 0);
    }
    const command = {
        clickTrackingParams,
        commandMetadata,
        watchEndpoint
    };
    stopPip();
    resolveCommand(command);
}

const originalClasses = {
    ytlrSearchVoice: {
        length: 0,
        classes: []
    },
    ytlrSearchVoiceMicButton: {
        length: 0,
        classes: []
    }
};

const observerPipEnter = new MutationObserver(() => {
    if (!window.isPipPlaying) {
        stopPipButtonObserver();
        return;
    }
    const searchBar = document.querySelector('ytlr-search-bar');
    if (!searchBar) return;
    if (document.querySelector('#tt-pip-button')) return;

    const voiceButton = searchBar.querySelector('ytlr-search-voice');
    const iconClassNames = window._yttv
        ? Object.values(window._yttv).find(a => a instanceof Map && a.has("CLEAR_COOKIES"))
        : null;

    if (voiceButton && voiceButton.children[0] && voiceButton.children[0].children[0] && iconClassNames) {
        const iconClassToBeRemoved = iconClassNames.get('MICROPHONE_ON');
        const iconClearCookiesClass = iconClassNames.get('CLEAR_COOKIES');
        const pipButton = document.createElement('ytlr-search-voice');
        for (let i = 0; i < voiceButton.classList.length; i++) {
            if (originalClasses.ytlrSearchVoice.length === 0) {
                originalClasses.ytlrSearchVoice.length = voiceButton.classList.length;
            }

            if (originalClasses.ytlrSearchVoice.length !== voiceButton.classList.length) {
                for (const className of originalClasses.ytlrSearchVoice.classes) {
                    pipButton.classList.add(className);
                }
                break;
            }

            if (!originalClasses.ytlrSearchVoice.classes.includes(voiceButton.classList[i])) {
                originalClasses.ytlrSearchVoice.classes.push(voiceButton.classList[i]);
            }

            pipButton.classList.add(voiceButton.classList[i]);
        }
        pipButton.style.left = '10.25em';
        pipButton.id = 'tt-pip-button';
        const pipButtonMicButton = document.createElement('ytlr-search-voice-mic-button');
        const micChild = voiceButton.children[0];
        for (let i = 0; i < micChild.classList.length; i++) {
            if (originalClasses.ytlrSearchVoiceMicButton.length === 0) {
                originalClasses.ytlrSearchVoiceMicButton.length = micChild.classList.length;
            }

            if (originalClasses.ytlrSearchVoiceMicButton.length !== micChild.classList.length) {
                for (const className of originalClasses.ytlrSearchVoiceMicButton.classes) {
                    pipButtonMicButton.classList.add(className);
                }
                break;
            }

            if (!originalClasses.ytlrSearchVoiceMicButton.classes.includes(micChild.classList[i])) {
                originalClasses.ytlrSearchVoiceMicButton.classes.push(micChild.classList[i]);
            }

            pipButtonMicButton.classList.add(micChild.classList[i]);
        }
        const pipIcon = document.createElement('yt-icon');
        const iconChild = micChild.children[0];
        for (let i = 0; i < iconChild.classList.length; i++) {
            pipIcon.classList.add(iconChild.classList[i]);
        }
        if (iconClassToBeRemoved) pipIcon.classList.remove(iconClassToBeRemoved);
        if (iconClearCookiesClass) pipIcon.classList.add(iconClearCookiesClass);

        pipButtonMicButton.appendChild(pipIcon);
        pipButton.appendChild(pipButtonMicButton);
        searchBar.appendChild(pipButton);
    } else {
        const pipButton = document.createElement('ytlr-search-voice');
        pipButton.style.left = '10.25em';
        pipButton.id = 'tt-pip-button';
        pipButton.setAttribute('idomkey', 'ytLrSearchBarSearchVoice');
        pipButton.setAttribute('tabindex', '0');
        pipButton.classList.add('ytLrSearchVoiceHost', 'ytLrSearchBarSearchVoice');
        const pipButtonMicButton = document.createElement('ytlr-search-voice-mic-button');
        pipButtonMicButton.setAttribute('hybridnavfocusable', 'true');
        pipButtonMicButton.setAttribute('tabindex', '-1');
        pipButtonMicButton.classList.add('ytLrSearchVoiceMicButtonHost', 'zylon-ve');
        const pipIcon = document.createElement('yt-icon');
        pipIcon.setAttribute('tabindex', '-1');
        pipIcon.classList.add('ytContribIconTvArrowLeft', 'ytContribIconHost', 'ytLrSearchVoiceMicButtonIcon');

        pipButtonMicButton.appendChild(pipIcon);
        pipButton.appendChild(pipButtonMicButton);
        searchBar.appendChild(pipButton);
    }
});

export {
    enablePip,
    pipToFullscreen,
    stopPip
};
