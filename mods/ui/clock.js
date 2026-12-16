import { configChangeEmitter, configRead } from '../config.js';

let actualClock = null;
let clockInterval = null;
let pendingInit = false;

function updateClock() {
    if (!actualClock) return;

    const now = new Date();
    const is12HourFormat = configRead('isClock12HourFormat');
    const secondsEnabled = configRead('clockShowSeconds');
    const shouldHideWhenVideoPlaying = configRead('clockHideWhenVideoPlaying');

    if (shouldHideWhenVideoPlaying) {
        const ytlrWatchDefault = document.querySelector('ytlr-watch-default');
        const shouldHide = Boolean(ytlrWatchDefault && ytlrWatchDefault.getAttribute('hybridnavfocusable') === 'true');
        const nextDisplay = shouldHide ? 'none' : 'block';
        if (actualClock.style.display !== nextDisplay) {
            actualClock.style.display = nextDisplay;
        }
    } else if (actualClock.style.display !== 'block') {
        actualClock.style.display = 'block';
    }

    let hours = now.getHours();
    if (is12HourFormat) {
        hours = hours % 12 || 12;
    }

    const hoursStr = hours.toString().padStart(2, '0');
    const minutes = now.getMinutes().toString().padStart(2, '0');
    const seconds = now.getSeconds().toString().padStart(2, '0');
    const nextText = `${hoursStr}:${minutes}${secondsEnabled ? `:${seconds}` : ''}${is12HourFormat ? (now.getHours() >= 12 ? ' PM' : ' AM') : ''}`;

    if (actualClock.textContent !== nextText) {
        actualClock.textContent = nextText;
    }
}

function clearClockTimer() {
    if (clockInterval !== null) {
        clearInterval(clockInterval);
        clockInterval = null;
    }
}

function toggleClock(value) {
    const existingClock = document.getElementById('tizentube-clock');
    if (!value) {
        clearClockTimer();
        if (existingClock) {
            existingClock.remove();
        }
        actualClock = null;
        return;
    }

    if (existingClock) {
        if (clockInterval === null) {
            updateClock();
            clockInterval = setInterval(updateClock, 1000);
        }
        return;
    }

    if (!document.body) {
        if (!pendingInit) {
            pendingInit = true;
            window.addEventListener('DOMContentLoaded', () => {
                pendingInit = false;
                toggleClock(configRead('enableClock'));
            }, { once: true });
        }
        return;
    }

    const clock = document.createElement('div');
    clock.id = 'tizentube-clock';
    clock.style.position = 'fixed';
    clock.style.top = '0';
    clock.style.left = '0';
    clock.style.width = '100%';
    clock.style.height = '100%';
    clock.style.pointerEvents = 'none';
    clock.style.zIndex = '9999';

    actualClock = document.createElement('div');
    actualClock.style.position = 'absolute';
    actualClock.style.right = '5%';
    actualClock.style.top = '2%';
    actualClock.style.fontSize = '1.5em';
    actualClock.style.color = 'rgba(255, 255, 255, 0.92)';
    actualClock.style.textShadow = '0 1px 4px rgba(0, 0, 0, 0.85), 0 0 8px rgba(0, 0, 0, 0.6)';
    actualClock.style.fontVariantNumeric = 'tabular-nums';
    actualClock.style.pointerEvents = 'none';

    clock.appendChild(actualClock);
    document.body.appendChild(clock);

    clearClockTimer();
    updateClock();
    clockInterval = setInterval(updateClock, 1000);
}

configChangeEmitter.addEventListener('configChange', (e) => {
    const key = e.detail.key;
    if (key === 'enableClock') {
        toggleClock(e.detail.value);
    } else if (
        key === 'isClock12HourFormat' ||
        key === 'clockShowSeconds' ||
        key === 'clockHideWhenVideoPlaying'
    ) {
        updateClock();
    }
});

toggleClock(configRead('enableClock'));
