"use strict";

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const vm = require('vm');
const fetch = require('node-fetch');

const SHARE_DIR = process.env.YTP_SHARE_DIR || '/home/owner/share';
const OTA_MANIFEST_URL = process.env.YTP_OTA_URL || 'https://raw.githubusercontent.com/Long23112002/youtube-premium/main/ota/version.json';
const OTA_SCRIPT_PATH = path.join(SHARE_DIR, 'ytp-ota-userScript.js');
const OTA_META_PATH = path.join(SHARE_DIR, 'ytp-ota-meta.json');
const OTA_INTERVAL_MS = 6 * 60 * 60 * 1000; // Check every 6 hours
const BOOT_RETRY_DELAYS_MS = [5000, 30000, 120000]; // 5s -> 30s -> 2m backoff for cold-boot TV Wi-Fi

let activeScript = null;
let activeBuffer = null;
let activeGzipBuffer = null;
let activeHash = null;
let activeEtag = null;
let activeVersion = '1.0.0';
let activeSource = 'bundled';
let manifestEtag = null;
let lastCheckAt = null;
let lastStatus = 'idle';
let otaStarted = false;
let inFlightCheck = null;

function sha256(content) {
    return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function toBuffer(str, encoding) {
    return Buffer.from ? Buffer.from(str, encoding || 'utf8') : new Buffer(str, encoding || 'utf8');
}

function mkdirpSync(dirPath) {
    if (!dirPath || fs.existsSync(dirPath)) return;
    const parent = path.dirname(dirPath);
    if (parent && parent !== dirPath && !fs.existsSync(parent)) {
        mkdirpSync(parent);
    }
    try {
        fs.mkdirSync(dirPath);
    } catch (e) {
        if (!e || e.code !== 'EEXIST') throw e;
    }
}

function setActiveScript(content, hash, source, version, precomputedGzip) {
    activeScript = content;
    activeHash = hash || sha256(content);
    activeEtag = `"${activeHash}"`;
    activeBuffer = toBuffer(content, 'utf8');
    if (precomputedGzip && Buffer.isBuffer(precomputedGzip)) {
        activeGzipBuffer = precomputedGzip;
    } else {
        try {
            activeGzipBuffer = zlib.gzipSync(activeBuffer, { level: 6 });
        } catch (e) {
            activeGzipBuffer = null;
        }
    }
    activeSource = source || 'bundled';
    if (version) {
        activeVersion = version;
    }
}

function loadBundledScript() {
    try {
        const bundled = require('./bundledUserScript.js');
        if (typeof bundled === 'string' && bundled.length > 0) {
            return { content: bundled, sha256: sha256(bundled), builtAt: null, version: '1.0.0', gzipBuffer: null };
        }
        if (bundled && typeof bundled.gzipBase64 === 'string' && bundled.gzipBase64.length > 0) {
            const gzipBuffer = toBuffer(bundled.gzipBase64, 'base64');
            const rawBuffer = zlib.gunzipSync(gzipBuffer);
            const content = rawBuffer.toString('utf8');
            return {
                content,
                sha256: bundled.sha256 || sha256(content),
                builtAt: bundled.builtAt || null,
                version: bundled.version || '1.0.0',
                gzipBuffer
            };
        }
        if (bundled && typeof bundled.content === 'string' && bundled.content.length > 0) {
            return {
                content: bundled.content,
                sha256: bundled.sha256 || sha256(bundled.content),
                builtAt: bundled.builtAt || null,
                version: bundled.version || '1.0.0',
                gzipBuffer: null
            };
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
                const content = fs.readFileSync(candidates[i], 'utf8');
                const stat = fs.statSync(candidates[i]);
                return {
                    content,
                    sha256: sha256(content),
                    builtAt: stat && stat.mtime ? stat.mtime.toISOString() : null,
                    version: '1.0.0',
                    gzipBuffer: null
                };
            }
        } catch (e) {
            // Try next
        }
    }

    const fallback = 'console.warn("[YouTubePremium] Local userScript.js not built yet.");';
    return { content: fallback, sha256: sha256(fallback), builtAt: null, version: '0.0.0', gzipBuffer: null };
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
        if (meta.manifestEtag) {
            manifestEtag = meta.manifestEtag;
        }
        return {
            content,
            sha256: meta.sha256,
            version: meta.version || 'ota',
            updatedAt: meta.updatedAt || null,
            downloadedAt: meta.downloadedAt || null
        };
    } catch (e) {
        return null;
    }
}

function isLocalTestOtaDisabled() {
    return process.env.YTP_LOCAL_TEST === '1' && process.env.YTP_ENABLE_LOCAL_OTA !== '1';
}

function ensureLoaded() {
    if (activeScript !== null) return;

    const bundled = loadBundledScript();
    if (isLocalTestOtaDisabled()) {
        lastStatus = 'disabled-local-test';
        setActiveScript(bundled.content, bundled.sha256, 'bundled', bundled.version, bundled.gzipBuffer);
        return;
    }

    const cached = loadCachedOtaScript();

    const bundledTime = bundled.builtAt ? (Date.parse(bundled.builtAt) || 0) : 0;
    const cachedTime = cached
        ? Math.max(Date.parse(cached.updatedAt) || 0, Date.parse(cached.downloadedAt) || 0)
        : 0;

    // Prefer verified OTA cache ONLY when it is genuinely newer than the newly bundled .wgt
    const useCachedOta = Boolean(
        cached &&
        cached.content &&
        cached.sha256 !== bundled.sha256 &&
        (bundledTime === 0 || cachedTime === 0 || cachedTime > bundledTime)
    );

    if (useCachedOta) {
        setActiveScript(cached.content, cached.sha256, 'ota-cache', cached.version, null);
    } else {
        setActiveScript(bundled.content, bundled.sha256, 'bundled', bundled.version, bundled.gzipBuffer);
    }
}

function getLocalUserScript() {
    ensureLoaded();
    return activeScript;
}

function isEtagMatch(ifNoneMatchHeader, etag) {
    if (!ifNoneMatchHeader || !etag) return false;
    const normalized = String(ifNoneMatchHeader).trim();
    if (normalized === '*') return true;
    const parts = normalized.split(',');
    for (let i = 0; i < parts.length; i++) {
        const candidate = parts[i].trim().replace(/^W\//i, '');
        if (candidate === etag) return true;
    }
    return false;
}

function serveLocalUserScript(req, res) {
    ensureLoaded();

    const headers = {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
        'ETag': activeEtag,
        'Vary': 'Accept-Encoding'
    };

    if (req && req.headers && isEtagMatch(req.headers['if-none-match'], activeEtag)) {
        res.writeHead(304, {
            'Cache-Control': 'public, max-age=300',
            'ETag': activeEtag,
            'Vary': 'Accept-Encoding'
        });
        res.end();
        return;
    }

    const acceptEncoding = String((req && req.headers && req.headers['accept-encoding']) || '').toLowerCase();
    const useGzip = acceptEncoding.indexOf('gzip') !== -1 && activeGzipBuffer;
    const bodyBuf = useGzip ? activeGzipBuffer : activeBuffer;

    if (useGzip) {
        headers['Content-Encoding'] = 'gzip';
    }
    headers['Content-Length'] = bodyBuf.length;

    res.writeHead(200, headers);
    res.end(bodyBuf);
}

function getOtaStatus() {
    ensureLoaded();
    return {
        source: activeSource,
        version: activeVersion,
        sha256: activeHash,
        etag: activeEtag,
        sizeBytes: activeBuffer ? activeBuffer.length : 0,
        gzipBytes: activeGzipBuffer ? activeGzipBuffer.length : 0,
        manifestUrl: OTA_MANIFEST_URL,
        lastCheckAt,
        lastStatus
    };
}

function isAllowedOtaScriptUrl(urlStr) {
    if (typeof urlStr !== 'string') return false;
    if (urlStr.indexOf('https://') === 0) return true;
    if (process.env.YTP_OTA_URL && (urlStr.indexOf('http://127.0.0.1') === 0 || urlStr.indexOf('http://localhost') === 0)) {
        return true;
    }
    return false;
}

function isValidJsSyntax(code) {
    try {
        new vm.Script(code, { filename: 'ota-userScript.js' });
        return true;
    } catch (e) {
        return false;
    }
}

// Plain Promise chain (no async/await) avoids bundling regenerator-runtime for Node 4.4.3
function runOtaCheck() {
    ensureLoaded();
    lastCheckAt = new Date().toISOString();

    if (process.env.YTP_DISABLE_OTA === '1' || isLocalTestOtaDisabled()) {
        lastStatus = isLocalTestOtaDisabled() ? 'disabled-local-test' : 'disabled';
        return Promise.resolve({ updated: false, status: lastStatus });
    }

    const reqHeaders = { 'Accept': 'application/json' };
    if (manifestEtag) {
        reqHeaders['If-None-Match'] = manifestEtag;
    }

    let newManifestEtag = null;
    let parsedManifest = null;

    return fetch(OTA_MANIFEST_URL, {
        timeout: 10000,
        headers: reqHeaders
    })
        .then((res) => {
            if (res.status === 304) {
                lastStatus = 'up-to-date';
                return { done: true, result: { updated: false, status: lastStatus, sha256: activeHash } };
            }
            if (!res.ok) {
                lastStatus = `manifest-http-${res.status}`;
                return { done: true, result: { updated: false, status: lastStatus, transientError: res.status >= 500 } };
            }
            newManifestEtag = res.headers && typeof res.headers.get === 'function'
                ? res.headers.get('etag')
                : null;
            return res.json().then((manifest) => ({ done: false, manifest }));
        })
        .then((step) => {
            if (step.done) return step;

            const manifest = step.manifest;
            if (!manifest || !manifest.sha256 || !manifest.url) {
                lastStatus = 'invalid-manifest';
                return { done: true, result: { updated: false, status: lastStatus } };
            }
            if (!isAllowedOtaScriptUrl(manifest.url)) {
                lastStatus = 'disallowed-script-url';
                return { done: true, result: { updated: false, status: lastStatus } };
            }
            if (manifest.sha256 === activeHash) {
                if (newManifestEtag) manifestEtag = newManifestEtag;
                lastStatus = 'up-to-date';
                return { done: true, result: { updated: false, status: lastStatus, sha256: activeHash } };
            }

            parsedManifest = manifest;
            return fetch(manifest.url, { timeout: 20000 }).then((scriptRes) => {
                if (!scriptRes.ok) {
                    lastStatus = `script-http-${scriptRes.status}`;
                    return { done: true, result: { updated: false, status: lastStatus, transientError: scriptRes.status >= 500 } };
                }
                return scriptRes.text().then((newScript) => ({ done: false, newScript }));
            });
        })
        .then((step) => {
            if (step.done) return step.result;

            const newScript = step.newScript;
            if (!newScript || newScript.length < 10000) {
                lastStatus = 'script-too-small';
                return { updated: false, status: lastStatus };
            }

            const downloadedHash = sha256(newScript);
            if (downloadedHash !== parsedManifest.sha256) {
                lastStatus = 'checksum-mismatch';
                return { updated: false, status: lastStatus };
            }

            if (!isValidJsSyntax(newScript)) {
                lastStatus = 'invalid-syntax';
                return { updated: false, status: lastStatus };
            }

            mkdirpSync(SHARE_DIR);

            const tmpScript = `${OTA_SCRIPT_PATH}.tmp`;
            const tmpMeta = `${OTA_META_PATH}.tmp`;
            const nowIso = new Date().toISOString();
            fs.writeFileSync(tmpScript, newScript, 'utf8');
            fs.writeFileSync(tmpMeta, JSON.stringify({
                version: parsedManifest.version || '1.0.0',
                sha256: downloadedHash,
                updatedAt: parsedManifest.updatedAt || nowIso,
                downloadedAt: nowIso,
                manifestEtag: newManifestEtag || null
            }, null, 2), 'utf8');
            fs.renameSync(tmpScript, OTA_SCRIPT_PATH);
            fs.renameSync(tmpMeta, OTA_META_PATH);

            if (newManifestEtag) manifestEtag = newManifestEtag;
            setActiveScript(newScript, downloadedHash, 'ota-live', parsedManifest.version || '1.0.0', null);
            lastStatus = 'updated';
            console.log(`[YouTubePremium][OTA] Updated userScript.js (sha256: ${downloadedHash.slice(0, 12)})`);
            return { updated: true, status: lastStatus, sha256: downloadedHash };
        })
        .catch((err) => {
            lastStatus = `error: ${err && err.message ? err.message : String(err)}`;
            console.warn('[YouTubePremium][OTA] Update check skipped:', lastStatus);
            return { updated: false, status: lastStatus, transientError: true };
        });
}

function checkForOtaUpdate() {
    if (inFlightCheck) {
        return inFlightCheck;
    }
    inFlightCheck = runOtaCheck().then(
        result => {
            inFlightCheck = null;
            return result;
        },
        err => {
            inFlightCheck = null;
            throw err;
        }
    );
    return inFlightCheck;
}

function startOtaAutoUpdater() {
    if (otaStarted) return;
    otaStarted = true;
    ensureLoaded();

    if (isLocalTestOtaDisabled()) {
        lastStatus = 'disabled-local-test';
        return;
    }

    function scheduleBootAttempt(attemptIdx) {
        const delayMs = BOOT_RETRY_DELAYS_MS[attemptIdx];
        if (typeof delayMs !== 'number') return;
        const bootTimer = setTimeout(() => {
            checkForOtaUpdate()
                .then(res => {
                    if (res && res.transientError && attemptIdx + 1 < BOOT_RETRY_DELAYS_MS.length) {
                        scheduleBootAttempt(attemptIdx + 1);
                    }
                })
                .catch(() => {
                    if (attemptIdx + 1 < BOOT_RETRY_DELAYS_MS.length) {
                        scheduleBootAttempt(attemptIdx + 1);
                    }
                });
        }, delayMs);
        if (bootTimer && typeof bootTimer.unref === 'function') {
            bootTimer.unref();
        }
    }

    scheduleBootAttempt(0);

    const timer = setInterval(() => {
        checkForOtaUpdate().catch(() => {});
    }, OTA_INTERVAL_MS);
    if (timer && typeof timer.unref === 'function') {
        timer.unref();
    }
}

module.exports = {
    getLocalUserScript,
    serveLocalUserScript,
    getOtaStatus,
    checkForOtaUpdate,
    startOtaAutoUpdater
};
