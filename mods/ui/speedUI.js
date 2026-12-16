import { configRead } from '../config.js';
import { showModal, buttonItem, overlayPanelItemListRenderer } from './ytUI.js';
import { t } from 'i18next';

let videoWaitAttempts = 0;
const MAX_VIDEO_WAIT_ATTEMPTS = 60;

const interval = setInterval(() => {
    const videoElement = document.querySelector('video');
    videoWaitAttempts++;
    if (videoElement) {
        execute_once_dom_loaded_speed(videoElement);
        clearInterval(interval);
    } else if (videoWaitAttempts >= MAX_VIDEO_WAIT_ATTEMPTS) {
        clearInterval(interval);
    }
}, 1000);

function execute_once_dom_loaded_speed(videoElement) {
    videoElement.addEventListener('canplay', (evt) => {
        const video = evt.target || document.querySelector('video');
        if (!video) return;
        // Skip overriding playbackRate on live streams (duration === Infinity)
        if (!Number.isFinite(video.duration)) return;
        const targetSpeed = Number(configRead('videoSpeed')) || 1;
        if (video.playbackRate !== targetSpeed) {
            video.playbackRate = targetSpeed;
        }
    });

    const eventHandler = (evt) => {
        if (evt.keyCode === 406 || evt.keyCode === 191) {
            evt.preventDefault();
            evt.stopPropagation();
            if (evt.type === 'keydown') {
                speedSettings();
                return false;
            }
            return true;
        }
    };

    // Red, Green, Yellow, Blue
    // 403, 404, 405, 406
    // ---, 172, 170, 191
    document.addEventListener('keydown', eventHandler, true);
}

function speedSettings() {
    const currentSpeed = Number(configRead('videoSpeed')) || 1;
    let selectedIndex = 0;
    const maxSpeed = 5;
    const increment = Number(configRead('speedSettingsIncrement')) || 0.25;

    const speeds = [];
    let hasNormalSpeed = false;
    for (let speed = increment; speed <= maxSpeed + 1e-6; speed += increment) {
        const fixedSpeed = Math.round(speed * 100) / 100;
        if (fixedSpeed > maxSpeed) break;
        if (fixedSpeed === 1) hasNormalSpeed = true;
        if (speeds.indexOf(fixedSpeed) === -1) {
            speeds.push(fixedSpeed);
        }
    }

    // Always include 1.0x normal speed regardless of increment (e.g. 0.15, 0.3, 0.35, 0.4, 0.45)
    if (!hasNormalSpeed) {
        speeds.push(1);
        speeds.sort((a, b) => a - b);
    }

    const buttons = [];
    for (let i = 0; i < speeds.length; i++) {
        const fixedSpeed = speeds[i];
        const isSelected = currentSpeed === fixedSpeed;
        buttons.push(
            buttonItem(
                { title: `${fixedSpeed}x` },
                { secondaryIcon: isSelected ? 'RADIO_BUTTON_CHECKED' : 'RADIO_BUTTON_UNCHECKED' },
                [
                    {
                        signalAction: {
                            signal: 'POPUP_BACK'
                        }
                    },
                    {
                        setClientSettingEndpoint: {
                            settingDatas: [
                                {
                                    clientSettingEnum: {
                                        item: 'videoSpeed'
                                    },
                                    intValue: fixedSpeed.toString()
                                }
                            ]
                        }
                    },
                    {
                        customAction: {
                            action: 'SET_PLAYER_SPEED',
                            parameters: fixedSpeed.toString()
                        }
                    }
                ]
            )
        );
        if (isSelected) {
            selectedIndex = buttons.length - 1;
        }
    }

    const isStutterFix = currentSpeed === 1.0001;
    buttons.push(
        buttonItem(
            { title: t('player.playbackSpeed.fixStuttering') },
            { secondaryIcon: isStutterFix ? 'RADIO_BUTTON_CHECKED' : 'RADIO_BUTTON_UNCHECKED' },
            [
                {
                    signalAction: {
                        signal: 'POPUP_BACK'
                    }
                },
                {
                    setClientSettingEndpoint: {
                        settingDatas: [
                            {
                                clientSettingEnum: {
                                    item: 'videoSpeed'
                                },
                                intValue: '1.0001'
                            }
                        ]
                    }
                },
                {
                    customAction: {
                        action: 'SET_PLAYER_SPEED',
                        parameters: '1.0001'
                    }
                }
            ]
        )
    );
    if (isStutterFix) {
        selectedIndex = buttons.length - 1;
    }

    showModal(t('player.playbackSpeed.title'), overlayPanelItemListRenderer(buttons, selectedIndex), 'tt-speed');
}

export {
    speedSettings
};
