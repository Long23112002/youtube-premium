import { configChangeEmitter, configRead } from '../config.js';

const STORAGE_KEY = 'yt.leanback.default::recurring_actions';
let interval = null;

function clearWhosWatchingTimer() {
    if (interval !== null) {
        clearInterval(interval);
        interval = null;
    }
}

function readRecurringActions() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || !parsed.data || !parsed.data.data) return null;
        return parsed;
    } catch (e) {
        return null;
    }
}

function writeRecurringActions(actions, timestampMs) {
    const data = actions.data.data;
    if (data['startup-screen-account-selector-with-guest']) {
        data['startup-screen-account-selector-with-guest'].lastFired = timestampMs;
    }
    if (data.whos_watching_fullscreen_zero_accounts) {
        data.whos_watching_fullscreen_zero_accounts.lastFired = timestampMs;
    }
    if (data['startup-screen-signed-out-welcome-back']) {
        data['startup-screen-signed-out-welcome-back'].lastFired = timestampMs;
    }
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(actions));
    } catch (e) { }
}

function disableWhosWatching(value) {
    clearWhosWatchingTimer();

    const LeanbackRecurringActions = readRecurringActions();
    if (!LeanbackRecurringActions) return;

    const shouldPermanentlyEnable = configRead('permanentlyEnableWhoIsWatchingMenu');
    const nowMs = Date.now();

    if (!value) {
        // Setting it after 7 days should be enough, as it'll get executed every time the app launches.
        writeRecurringActions(LeanbackRecurringActions, nowMs + 7 * 24 * 60 * 60 * 1000);
        return;
    }

    const lastFired = LeanbackRecurringActions.data.data['startup-screen-account-selector-with-guest']?.lastFired;
    // Do nothing if the last fired action is less than 2 hours ago.
    if (typeof lastFired === 'number' && nowMs - lastFired > 0 && nowMs - lastFired < 2 * 60 * 60 * 1000 && !shouldPermanentlyEnable) {
        return;
    }

    if (shouldPermanentlyEnable) {
        const updatePermanently = () => {
            const latest = readRecurringActions();
            if (!latest) return;
            writeRecurringActions(latest, Date.now() - 7 * 24 * 60 * 60 * 1000);
        };
        updatePermanently();
        interval = setInterval(updatePermanently, 60 * 1000);
    } else {
        writeRecurringActions(LeanbackRecurringActions, nowMs);
    }
}

configChangeEmitter.addEventListener('configChange', (event) => {
    const { key } = event.detail;
    if (key === 'enableWhoIsWatchingMenu' || key === 'permanentlyEnableWhoIsWatchingMenu') {
        disableWhosWatching(configRead('enableWhoIsWatchingMenu'));
    }
});

disableWhosWatching(configRead('enableWhoIsWatchingMenu'));
