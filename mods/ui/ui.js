import css from './ui.css';
import { configRead } from '../config.js';
import { showToast } from './ytUI.js';
import modernUI, { openThemeSettings } from './settings.js';
import resolveCommand, { patchResolveCommand } from '../resolveCommand.js';
import { pipToFullscreen } from '../features/pictureInPicture.js';
import getCommandExecutor from './customCommandExecution.js';
import { t } from 'i18next';

const interval = setInterval(() => {
  const videoElement = document.querySelector('video');
  if (videoElement) {
    execute_once_dom_loaded();
    patchResolveCommand();
    clearInterval(interval);
  }
}, 250);

let keyTimeout = null;
let suppressWakeKeyUp = false;

const NUMBER_KEYS = {
  49: 1,
  50: 2,
  51: 3,
  52: 4,
  53: 5,
  54: 6,
  55: 7,
  56: 8,
  57: 9,
  48: 0
};

function isEditableTarget(target) {
  if (!target) return false;
  const tag = target.tagName ? target.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable) {
    return true;
  }
  return Boolean(document.querySelector('ytlr-search-text-box .zylon-focus'));
}

function execute_once_dom_loaded() {
  // Add CSS to head.
  const existingStyle = document.querySelector('style[nonce]');
  if (existingStyle) {
    existingStyle.textContent += css;
  } else {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);
  }

  // Fix UI issues.
  const ui = configRead('enableFixedUI');
  if (ui) {
    try {
      window.tectonicConfig.featureSwitches.isLimitedMemory = false;
      window.tectonicConfig.clientData.legacyApplicationQuality = 'full-animation';
      window.tectonicConfig.featureSwitches.enableAnimations = true;
      window.tectonicConfig.featureSwitches.enableOnScrollLinearAnimation = true;
      window.tectonicConfig.featureSwitches.enableListAnimations = true;
      window.tectonicConfig.featureSwitches.supportsLongPress = true;
      window.tectonicConfig.featureSwitches.enableCaptionsPersistence = true;
    } catch (e) { }
  }

  const eventHandler = (evt) => {
    const screenOffOverlay = document.getElementById('ytp-screen-off');

    // Wake from SCREEN_OFF on any keydown (including Samsung TV Back 10009 / Escape 27)
    // and suppress the paired keyup so waking never triggers an unintended action underneath.
    if (window.isScreenOff || screenOffOverlay) {
      if (evt.type === 'keydown') {
        if (screenOffOverlay) screenOffOverlay.remove();
        window.isScreenOff = false;
        window.screenTurnedOffAt = null;
        suppressWakeKeyUp = true;
        evt.preventDefault();
        evt.stopPropagation();
        return false;
      }
      evt.preventDefault();
      evt.stopPropagation();
      return false;
    }

    if (suppressWakeKeyUp) {
      if (evt.type === 'keyup') {
        suppressWakeKeyUp = false;
      }
      evt.preventDefault();
      evt.stopPropagation();
      return false;
    }

    if (evt.type !== 'keydown') {
      return true;
    }

    if (configRead('enableScreenDimming')) {
      const container = document.getElementById('container');
      if (container) {
        if (keyTimeout) {
          clearTimeout(keyTimeout);
        }
        container.style.setProperty('opacity', '1', 'important');
        keyTimeout = setTimeout(() => {
          const videoPlayer = document.querySelector('.html5-video-player');
          const playerStateObject =
            videoPlayer && typeof videoPlayer.getPlayerStateObject === 'function'
              ? videoPlayer.getPlayerStateObject()
              : null;
          if (playerStateObject && playerStateObject.isPlaying) return;
          const activeContainer = document.getElementById('container');
          if (activeContainer) {
            activeContainer.style.setProperty('opacity', (1 - configRead('dimmingOpacity')).toString(), 'important');
          }
        }, configRead('dimmingTimeout') * 1000);
      }
    }

    // Handle Samsung TV Back/Return (10009) & Escape (27) cleanly without interfering with other shortcuts.
    if (evt.keyCode === 10009 || evt.keyCode === 27) {
      return true;
    }

    if (evt.keyCode in NUMBER_KEYS && !isEditableTarget(evt.target)) {
      const video = document.querySelector('video');
      if (video && Number.isFinite(video.duration) && video.duration > 0) {
        const percentage = NUMBER_KEYS[evt.keyCode] * 10;
        video.currentTime = (percentage / 100) * video.duration;
      }
    }

    // Red (403): open native TV Theme selector modal
    // Green (404 / 172): open YouTube Premium Settings
    if (evt.keyCode === 403) {
      evt.preventDefault();
      evt.stopPropagation();
      openThemeSettings();
      return false;
    } else if (evt.keyCode === 404 || evt.keyCode === 172) {
      evt.preventDefault();
      evt.stopPropagation();
      modernUI();
      return false;
    } else if (evt.keyCode === 39) {
      // Right key, for PiP
      if (document.querySelector('ytlr-search-text-box > .zylon-focus') && window.isPipPlaying) {
        const ytlrPlayer = document.querySelector('ytlr-player');
        if (ytlrPlayer) {
          ytlrPlayer.style.setProperty('background-color', 'rgb(0, 0, 0)');
        }
        pipToFullscreen();
      }
    }

    return true;
  };

  // Red, Green, Yellow, Blue
  // 403, 404, 405, 406
  // ---, 172, 170, 191
  document.addEventListener('keydown', eventHandler, true);
  document.addEventListener('keyup', eventHandler, true);

  if (configRead('showWelcomeToast')) {
    setTimeout(() => {
      showToast(t('welcomeMsg.title'), t('welcomeMsg.subtitle'));
    }, 2000);
  }

  if (configRead('reloadHomeOnStartup')) {
    const launchTo = configRead('launchToOnStartup');
    if (launchTo) {
      try {
        resolveCommand(JSON.parse(launchTo));
      } catch (e) { }
    } else {
      resolveCommand({
        signalAction: {
          signal: 'SOFT_RELOAD_PAGE'
        }
      });
    }
  }

  const commandExecutor = getCommandExecutor();
  if (commandExecutor) {
    commandExecutor.executeFunction(new commandExecutor.commandFunction('reloadGuideAction'));
  }

  // Fix UI issues, again. Love, Googol.
  if (configRead('enableFixedUI')) {
    try {
      const observer = new MutationObserver(() => {
        const body = document.body;
        if (body && body.classList.contains('app-quality-root')) {
          body.classList.remove('app-quality-root');
        }
      });
      observer.observe(document.body, { attributes: true, attributeFilter: ['class'], childList: false, subtree: false });
    } catch (e) { }
  }
}
