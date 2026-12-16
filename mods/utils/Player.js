// Shared utils for player interaction

const SELECTORS = {
    PLAYER: '.html5-video-player',
    VIDEO: 'video',
};

const INITIAL_POLL_MS = 100;
const MAX_POLL_MS = 2000;
const MAX_IDLE_ATTEMPTS = 25;

/** @type {Element|null} */
let player = null;
/** @type {Function[]} */
const playerWaiters = [];
let pollTimeout = null;
let pollDelay = INITIAL_POLL_MS;
let pollAttempts = 0;

function isPlayerConnected(el) {
    if (!el) return false;
    return typeof el.isConnected === 'boolean' ? el.isConnected : document.contains(el);
}

function flushWaiters(playerElement) {
    player = playerElement;
    if (pollTimeout) {
        clearTimeout(pollTimeout);
        pollTimeout = null;
    }
    pollDelay = INITIAL_POLL_MS;
    pollAttempts = 0;
    for (const waiter of playerWaiters.splice(0)) {
        try {
            waiter(player);
        } catch (err) {
            console.warn('[Player] waiter error:', err);
        }
    }
}

/**
 * Poll for the player element with capped backoff. Stops polling when idle
 * off-watch and resumes immediately on navigation (`hashchange`).
 */
function pollForPlayer() {
    pollTimeout = null;

    if (playerWaiters.length === 0) return;

    const playerElement = document.querySelector(SELECTORS.PLAYER);
    if (isPlayerConnected(playerElement)) {
        flushWaiters(playerElement);
        return;
    }

    const onWatch = window.location.hash.indexOf('watch') !== -1 || window.location.href.indexOf('watch') !== -1;
    pollAttempts++;

    if (!onWatch && pollAttempts >= MAX_IDLE_ATTEMPTS) {
        // Stop background polling while sitting on Home/Browse; hashchange wakes us up.
        return;
    }

    pollTimeout = setTimeout(pollForPlayer, pollDelay);
    pollDelay = Math.min(MAX_POLL_MS, Math.round(pollDelay * 1.5));
}

function wakePolling() {
    if (isPlayerConnected(player)) {
        if (playerWaiters.length > 0) flushWaiters(player);
        return;
    }
    player = null;
    if (playerWaiters.length === 0) return;
    if (pollTimeout) {
        clearTimeout(pollTimeout);
        pollTimeout = null;
    }
    pollDelay = INITIAL_POLL_MS;
    pollAttempts = 0;
    pollForPlayer();
}

window.addEventListener('hashchange', wakePolling, false);

/**
 * Calls back with the player element as soon as it exists.
 *
 * @param {Function} callback
 */
export function onPlayer(callback) {
    if (isPlayerConnected(player)) {
        callback(player);
        return;
    }
    player = null;
    playerWaiters.push(callback);
    if (!pollTimeout) {
        pollDelay = INITIAL_POLL_MS;
        pollAttempts = 0;
        pollForPlayer();
    }
}
