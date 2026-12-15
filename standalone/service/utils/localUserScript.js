"use strict";

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const fetch = require('node-fetch');

const SHARE_DIR = process.env.YTP_SHARE_DIR || '/home/owner/share';
const OTA_MANIFEST_URL = process.env.YTP_OTA_URL || 'https://raw.githubusercontent.com/Long23112002/youtube-premium/main/ota/version.json';
const OTA_SCRIPT_PATH = path.join(SHARE_DIR, 'ytp-ota-userScript.js');
const OTA_META_PATH = path.join(SHARE_DIR, 'ytp-ota-meta.json');
const OTA_INTERVAL_MS = 6 * 60 * 60 * 1000; // Check every 6 hours

let activeScript = null;
let activeHash = null;
let activeSource = 'bundled';
let lastCheckAt = null;
let lastStatus = 'idle';
let otaStarted = false;

function sha256(content) {
    return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function loadBundledScript() {
    try {
        const bundled = require('./bundledUserScript.js');
        if (typeof bundled === 'string' && bundled.length > 0) {
            return bundled;
        }
    } catch (e) {
        // Fallback to dist/userScript.js in dev mode
    }

    const candidates = [
        path.join(__dirname, '../../../dist/userScript.js'),
        path.join(__dirname, '../../../../dist/userScript.js')
    ];

    for (let i = 0; i < candidates.length; i++) {
        try {
            if (fs.existsSync(candidates[i])) {
                return fs.readFileSync(candidates[i], 'utf8');
            }
        } catch (e) {
            // Try next
        }
    }

    return 'console.warn("[YouTubePremium] Local userScript.js not built yet.");';
}

function loadCachedOtaScript() {
    try {
        if (!fs.existsSync(OTA_SCRIPT_PATH) || !fs.existsSync(OTA_META_PATH)) {
            return null;
        }
        const meta = JSON.parse(fs.readFileSync(OTA_META_PATH, 'utf8'));
        const content = fs.readFileSync(OTA_SCRIPT_PATH, 'utf8');
        if (!meta || !meta.sha256 || content.length < 10000) {
            return null;
        }
        if (sha256(content) !== meta.sha256) {
            console.warn('[YouTubePremium][OTA] Cached script checksum mismatch, falling back to bundled.');
            return null;
        }
        return { content, sha256: meta.sha256, version: meta.version || 'ota' };
    } catch (e) {
        return null;
    }
}

function ensureLoaded() {
    if (activeScript !== null) return;

    const bundled = loadBundledScript();
    const bundledHash = sha256(bundled);
    const cached = loadCachedOtaScript();

    // Prefer verified OTA cache if present and valid
    if (cached && cached.content) {
        activeScript = cached.content;
        activeHash = cached.sha256;
        activeSource = 'ota-cache';
    } else {
        activeScript = bundled;
        activeHash = bundledHash;
        activeSource = 'bundled';
    }
}

function getLocalUserScript() {
    ensureLoaded();
    return activeScript;
}

function getOtaStatus() {
    ensureLoaded();
    return {
        source: activeSource,
        sha256: activeHash,
        manifestUrl: OTA_MANIFEST_URL,
        lastCheckAt,
        lastStatus
    };
}

async function checkForOtaUpdate() {
    ensureLoaded();
    lastCheckAt = new Date().toISOString();

    if (process.env.YTP_DISABLE_OTA === '1') {
        lastStatus = 'disabled';
        return { updated: false, status: lastStatus };
    }

    try {
        const res = await fetch(`${OTA_MANIFEST_URL}?t=${Date.now()}`, { timeout: 10000 });
        if (!res.ok) {
            lastStatus = `manifest-http-${res.status}`;
            return { updated: false, status: lastStatus };
        }
        const manifest = await res.json();
        if (!manifest || !manifest.sha256 || !manifest.url) {
            lastStatus = 'invalid-manifest';
            return { updated: false, status: lastStatus };
        }

        if (manifest.sha256 === activeHash) {
            lastStatus = 'up-to-date';
            return { updated: false, status: lastStatus, sha256: activeHash };
        }

        const scriptRes = await fetch(`${manifest.url}?t=${Date.now()}`, { timeout: 20000 });
        if (!scriptRes.ok) {
            lastStatus = `script-http-${scriptRes.status}`;
            return { updated: false, status: lastStatus };
        }

        const newScript = await scriptRes.text();
        if (!newScript || newScript.length < 10000) {
            lastStatus = 'script-too-small';
            return { updated: false, status: lastStatus };
        }

        const downloadedHash = sha256(newScript);
        if (downloadedHash !== manifest.sha256) {
            lastStatus = 'checksum-mismatch';
            return { updated: false, status: lastStatus };
        }

        if (!fs.existsSync(SHARE_DIR)) {
            fs.mkdirSync(SHARE_DIR, { recursive: true });
        }

        // Atomic write so a power loss on TV never corrupts the cached script
        const tmpScript = `${OTA_SCRIPT_PATH}.tmp`;
        const tmpMeta = `${OTA_META_PATH}.tmp`;
        fs.writeFileSync(tmpScript, newScript, 'utf8');
        fs.writeFileSync(tmpMeta, JSON.stringify({
            version: manifest.version || '1.0.0',
            sha256: downloadedHash,
            updatedAt: manifest.updatedAt || new Date().toISOString()
        }, null, 2), 'utf8');
        fs.renameSync(tmpScript, OTA_SCRIPT_PATH);
        fs.renameSync(tmpMeta, OTA_META_PATH);

        activeScript = newScript;
        activeHash = downloadedHash;
        activeSource = 'ota-live';
        lastStatus = 'updated';
        console.log(`[YouTubePremium][OTA] Updated userScript.js (sha256: ${downloadedHash.slice(0, 12)})`);
        return { updated: true, status: lastStatus, sha256: downloadedHash };
    } catch (err) {
        lastStatus = `error: ${err && err.message ? err.message : String(err)}`;
        console.warn('[YouTubePremium][OTA] Update check skipped:', lastStatus);
        return { updated: false, status: lastStatus };
    }
}

function startOtaAutoUpdater() {
    if (otaStarted) return;
    otaStarted = true;
    ensureLoaded();

    // Delay initial check by 5s so app startup stays instant
    setTimeout(() => {
        checkForOtaUpdate().catch(() => {});
    }, 5000);

    const timer = setInterval(() => {
        checkForOtaUpdate().catch(() => {});
    }, OTA_INTERVAL_MS);
    if (timer && typeof timer.unref === 'function') {
        timer.unref();
    }
}

module.exports = {
    getLocalUserScript,
    getOtaStatus,
    checkForOtaUpdate,
    startOtaAutoUpdater
};
