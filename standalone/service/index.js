"use strict";

// YouTube Premium Standalone service (hardened, zero-Express local reverse proxy + Cobalt MITM)

process.on('uncaughtException', (err) => {
    console.error('[YouTubePremium] Uncaught exception:', err && err.stack ? err.stack : err);
});

process.on('unhandledRejection', (reason) => {
    console.error('[YouTubePremium] Unhandled rejection:', reason);
});

const http = require('http');
const URL = require('url');
const path = require('path');
const fetch = require('node-fetch');
const cobaltSetup = require('./utils/cobaltSetup.js');
const startServer = require('./utils/cobaltProxyServer.js');
const injector = require('./utils/injector.js');
const {
    serveLocalUserScript,
    getOtaStatus,
    checkForOtaUpdate,
    startOtaAutoUpdater
} = require('./utils/localUserScript.js');

const PORT = Number(process.env.YTP_HTTP_PORT || 8100);
const IS_LOCAL_TEST = process.env.YTP_LOCAL_TEST === '1';
const LOCAL_TEST_TV_UA = 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36';
const TRUSTED_COOKIE_DOMAIN_RE = /(?:^|\.)(?:youtube\.com|google\.com|googlevideo\.com|ytimg\.com|ggpht\.com|googleapis\.com|gstatic\.com)$/i;
const HOP_BY_HOP_HEADERS = {
    'connection': true,
    'keep-alive': true,
    'proxy-connection': true,
    'transfer-encoding': true,
    'upgrade': true,
    'te': true
};

function isTrustedGoogleHost(hostname) {
    return Boolean(hostname && TRUSTED_COOKIE_DOMAIN_RE.test(String(hostname).toLowerCase()));
}

function isDisallowedCorsBypassHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    if (!h) return true;
    if (h === 'localhost' || h === '::1' || h === '[::1]') return true;
    if (h.indexOf('127.') === 0 || h.indexOf('169.254.') === 0 || h === '0.0.0.0') return true;
    return false;
}

function sendJson(res, statusCode, payload) {
    if (res.writableEnded || res.finished) return;
    const body = JSON.stringify(payload);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Length', Buffer.byteLength(body, 'utf8'));
    res.statusCode = statusCode;
    res.end(body);
}

function sendText(res, statusCode, text) {
    if (res.writableEnded || res.finished) return;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Length', Buffer.byteLength(text, 'utf8'));
    res.statusCode = statusCode;
    res.end(text);
}

let debuggerPollInterval = null;

function handleRequest(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, PATCH, DELETE');
    res.setHeader('Access-Control-Allow-Headers', '*');

    if (req.method === 'OPTIONS') {
        res.statusCode = 200;
        res.end();
        return;
    }

    const reqUrl = req.url || '/';
    const qIdx = reqUrl.indexOf('?');
    const reqPath = qIdx === -1 ? reqUrl : reqUrl.slice(0, qIdx);
    const reqQuery = qIdx === -1 ? '' : reqUrl.slice(qIdx + 1);

    if (req.method === 'GET' && reqPath === '/__ytp_local/userScript.js') {
        serveLocalUserScript(req, res);
        return;
    }

    if (req.method === 'GET' && reqPath === '/__ytp_local/health') {
        res.setHeader('Cache-Control', 'no-store');
        sendJson(res, 200, { status: 'ok', app: 'YouTubePremium', httpPort: PORT, ota: getOtaStatus() });
        return;
    }

    if (req.method === 'GET' && reqPath === '/__ytp_local/ota-status') {
        res.setHeader('Cache-Control', 'no-store');
        sendJson(res, 200, getOtaStatus());
        return;
    }

    if (req.method === 'GET' && reqPath === '/__ytp_local/ota-check') {
        res.setHeader('Cache-Control', 'no-store');
        checkForOtaUpdate()
            .then(result => sendJson(res, 200, Object.assign({}, result, getOtaStatus())))
            .catch(err => sendJson(res, 500, { error: String(err) }));
        return;
    }

    if (req.method === 'GET' && reqPath === '/tizentube/getState') {
        res.setHeader('Cache-Control', 'no-store');
        injector.canConnectToDaemon()
            .then(r => sendJson(res, 200, r))
            .catch(() => sendJson(res, 200, { canConnectToDaemon: false, ip: null, isConnecting: false }));
        return;
    }

    if (req.method === 'GET' && reqPath === '/tizentube/debugger') {
        if (typeof tizen === 'undefined') {
            sendJson(res, 400, { error: 'Not running on Tizen' });
            return;
        }
        const args = reqQuery;

        if (debuggerPollInterval) {
            clearInterval(debuggerPollInterval);
            debuggerPollInterval = null;
        }

        let attempts = 0;
        debuggerPollInterval = setInterval(() => {
            attempts += 1;
            if (attempts > 200) {
                clearInterval(debuggerPollInterval);
                debuggerPollInterval = null;
                return;
            }
            try {
                tizen.application.getAppsContext((appsContext) => {
                    const packageId = tizen.application.getAppInfo().packageId;
                    const runningApp = appsContext.find(a => a.appId === `${packageId}.YouTubePremium`);
                    if (!runningApp) {
                        clearInterval(debuggerPollInterval);
                        debuggerPollInterval = null;
                        injector.startDebugger(args);
                    }
                }, () => {
                    clearInterval(debuggerPollInterval);
                    debuggerPollInterval = null;
                });
            } catch (e) {
                clearInterval(debuggerPollInterval);
                debuggerPollInterval = null;
            }
        }, 50);

        sendJson(res, 200, { ok: true });
        return;
    }

    const isCorsBypass = reqPath.indexOf('/cors-bypass/') === 0;

    let targetUrl;
    if (isCorsBypass) {
        const rawTarget = reqUrl.substring('/cors-bypass/'.length);
        targetUrl = rawTarget.indexOf('http://') === 0 || rawTarget.indexOf('https://') === 0
            ? rawTarget
            : `https://${rawTarget}`;
    } else {
        targetUrl = `https://www.youtube.com${reqUrl}`;
    }

    let parsedUrl;
    try {
        parsedUrl = URL.parse(targetUrl);
    } catch (e) {
        sendText(res, 400, 'Invalid Target URL');
        return;
    }

    if (!parsedUrl || (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') || !parsedUrl.hostname) {
        sendText(res, 400, 'Invalid Target URL');
        return;
    }

    if (isCorsBypass && isDisallowedCorsBypassHost(parsedUrl.hostname)) {
        sendText(res, 403, 'Forbidden');
        return;
    }

    const allowGoogleCookies = !isCorsBypass || isTrustedGoogleHost(parsedUrl.hostname);
    const headers = {};
    for (const key in req.headers) {
        if (!Object.prototype.hasOwnProperty.call(req.headers, key)) continue;
        const lowerKey = key.toLowerCase();
        if (HOP_BY_HOP_HEADERS[lowerKey]) continue;
        if (IS_LOCAL_TEST && lowerKey.indexOf('sec-ch-ua') === 0) continue;

        if (lowerKey === 'cookie') {
            // Never leak YouTube session cookies to non-Google/YouTube domains via /cors-bypass/
            if (!allowGoogleCookies) continue;
            headers[key] = req.headers[key]
                .replace(/__LocalSecure-/g, '__Secure-')
                .replace(/__LocalHost-/g, '__Host-');
            continue;
        }
        headers[key] = req.headers[key];
    }

    if (IS_LOCAL_TEST) {
        headers['user-agent'] = LOCAL_TEST_TV_UA;
    }

    headers['host'] = parsedUrl.host;

    if (allowGoogleCookies) {
        headers['origin'] = 'https://www.youtube.com';
        if (headers['referer']) {
            headers['referer'] = 'https://www.youtube.com/tv';
        }
    } else {
        delete headers['origin'];
        delete headers['referer'];
    }

    headers['accept-encoding'] = 'gzip, deflate';

    const hasBody = ['POST', 'PUT', 'PATCH'].indexOf(req.method) !== -1;
    const fetchOptions = {
        method: req.method,
        headers: headers,
        body: hasBody ? req : undefined,
        redirect: 'manual',
        timeout: 30000
    };

    fetch(targetUrl, fetchOptions)
        .then((response) => {
            if (res.writableEnded || res.finished) {
                if (response.body && typeof response.body.destroy === 'function') {
                    response.body.destroy();
                }
                return;
            }

            res.statusCode = req.method === 'OPTIONS' ? 200 : response.status;

            const headerKeys = response.headers.raw();
            for (const key in headerKeys) {
                if (Object.prototype.hasOwnProperty.call(headerKeys, key)) {
                    const lowerKey = key.toLowerCase();
                    const skipHeaders = ['content-encoding', 'content-length', 'transfer-encoding', 'content-security-policy', 'alt-svc'];
                    if (isCorsBypass) skipHeaders.push('access-control-allow-origin');

                    if (skipHeaders.indexOf(lowerKey) !== -1) continue;

                    const value = response.headers.get(key);
                    if (lowerKey === 'set-cookie') {
                        if (!allowGoogleCookies) continue;
                        const rawCookies = headerKeys[key];
                        if (Array.isArray(rawCookies)) {
                            const modifiedCookies = rawCookies.map(cookieStr => {
                                return cookieStr
                                    .replace(/^__Secure-/i, '__LocalSecure-')
                                    .replace(/^__Host-/i, '__LocalHost-')
                                    .replace(/;\s*Domain=[^;]+/gi, '')
                                    .replace(/;\s*Secure/gi, '')
                                    .replace(/;\s*SameSite=None/gi, '')
                                    .replace(/;\s*;/g, ';')
                                    .replace(/;\s*$/, '');
                            });
                            res.setHeader('Set-Cookie', modifiedCookies);
                            continue;
                        }
                    }

                    res.setHeader(key, value);
                }
            }

            res.setHeader('Access-Control-Allow-Origin', '*');

            const contentType = String(response.headers.get('content-type') || '').toLowerCase();

            if (contentType.indexOf('text/html') !== -1 ||
                contentType.indexOf('application/json') !== -1 ||
                contentType.indexOf('javascript') !== -1 ||
                contentType.indexOf('text/css') !== -1) {

                return response.text().then((text) => {
                    if (
                        contentType.indexOf('text/html') !== -1 &&
                        reqUrl.indexOf('/tv') === 0 &&
                        reqUrl.indexOf('/tv_config') === -1
                    ) {
                        const otaStatus = getOtaStatus();
                        const scriptVer = otaStatus && otaStatus.sha256 ? otaStatus.sha256.slice(0, 12) : String(Date.now());
                        text += `<script src="/__ytp_local/userScript.js?v=${scriptVer}"></script>`;
                    }

                    const reqHost = (req.headers && req.headers.host) || `localhost:${PORT}`;
                    const localOrigin = `http://${reqHost}`;
                    const escapedLocalHost = reqHost.replace(/:/g, ':');
                    const proxyPrefix = `${localOrigin}/cors-bypass/`;

                    text = text.replace(/https:\/\/([a-zA-Z0-9-.]+)\.googlevideo\.com/g, `${proxyPrefix}https://$1.googlevideo.com`);
                    text = text.replace(/https:\\\/\\\/([a-zA-Z0-9-.]+)\.googlevideo\.com/g, `http:\\\/\\\/${escapedLocalHost}\\\/cors-bypass\\\/https:\\\/\\\/$1.googlevideo.com`);
                    text = text.replace(/"\/\/([a-zA-Z0-9-.]+)\.googlevideo\.com/g, `"${proxyPrefix}https://$1.googlevideo.com`);

                    text = text.replace(/https:\/\/www\.gstatic\.com/g, `${proxyPrefix}https://www.gstatic.com`);
                    text = text.replace(/http:\/\/www\.gstatic\.com/g, `${proxyPrefix}https://www.gstatic.com`);
                    text = text.replace(/"\/\/www\.gstatic\.com/g, `"${proxyPrefix}https://www.gstatic.com`);
                    text = text.replace(/\(\/\/www\.gstatic\.com/g, `(${proxyPrefix}https://www.gstatic.com`);

                    text = text.replace(/https:\/\/yt3\.ggpht\.com/g, `${proxyPrefix}https://yt3.ggpht.com`);

                    text = text.replace(/https:\/\/clients1\.google\.com/g, `${proxyPrefix}https://clients1.google.com`);
                    text = text.replace(/http:\/\/clients1\.google\.com/g, `${proxyPrefix}https://clients1.google.com`);
                    text = text.replace(/"\/\/clients1\.google\.com/g, `"${proxyPrefix}https://clients1.google.com`);

                    text = text.replace('Set(["www.youtube.com","accounts.google.com"]);', 'Set(["www.youtube.com", "accounts.google.com", "localhost", "127.0.0.1"]);');
                    text = text.replace(/:document\.location\.toString\(\)/g, `:document.location.toString().replace("${localOrigin}", "https://www.youtube.com")`);
                    text = text.replace(/euri:[^,]+,/g, `euri:document.location.toString().replace("${localOrigin}", "https://www.youtube.com"),`);
                    text = text.replace(/https:\/\/s\.youtube\.com/g, `${proxyPrefix}https://s.youtube.com`);
                    text = text.replace(/(cors-bypass\/https?:\/\/)?(https?:\/\/)?redirector\.googlevideo\.com/g, (match, alreadyPrefixed) => {
                        return alreadyPrefixed ? match : `${proxyPrefix}https://redirector.googlevideo.com`;
                    });
                    text = text.replace(/this\.scheme="https"/, 'this.scheme="http"');
                    text = text.replace(/https:\/\/jnn-pa\.googleapis\.com/g, `${proxyPrefix}https://jnn-pa.googleapis.com`);
                    text = text.replace(/https:\/\/yt3\.googleusercontent\.com/g, `${proxyPrefix}https://yt3.googleusercontent.com`);
                    text = text.replace(/"\/\/yt3\.googleusercontent\.com/g, `"${proxyPrefix}https://yt3.googleusercontent.com`);

                    text = text.replace(/=window\.location\.href;/, `=window.location.href.replace("${localOrigin}", "https://www.youtube.com");`);
                    text = text.replace(/=document\.location\.href/, `=document.location.href.replace("${localOrigin}", "https://www.youtube.com")`);

                    if (!res.writableEnded && !res.finished) {
                        res.setHeader('Content-Length', Buffer.byteLength(text, 'utf8'));
                        res.end(text);
                    }
                });
            } else {
                if (response.body) {
                    const cleanupUpstream = () => {
                        if (!res.writableEnded && !res.finished && typeof response.body.destroy === 'function') {
                            try {
                                response.body.destroy();
                            } catch (e) {
                                // ignore
                            }
                        }
                    };
                    res.on('close', cleanupUpstream);
                    response.body.on('error', () => {
                        if (!res.writableEnded && !res.finished) {
                            res.end();
                        }
                    });
                    response.body.pipe(res);
                } else {
                    res.end();
                }
            }
        })
        .catch((error) => {
            console.error(`Proxy Error for [${targetUrl}]: ${error}`);
            if (!res.headersSent) {
                sendText(res, 502, 'Proxy Connection Broken');
            } else if (!res.writableEnded && !res.finished) {
                try {
                    res.end();
                } catch (e) {
                    // ignore
                }
            }
        });
}

const httpServer = http.createServer(handleRequest);

httpServer.on('error', (err) => {
    console.error('[YouTubePremium] HTTP server error:', err && err.message ? err.message : err);
});

httpServer.listen(PORT, '127.0.0.1', () => {
    console.log(`[YouTubePremium] Local reverse proxy listening on http://127.0.0.1:${PORT}/tv`);
});

startOtaAutoUpdater();

let mitmServer = null;
let dialBootTimer = null;

if (cobaltSetup()) {
    mitmServer = startServer();
} else if (process.env.YTP_LOCAL_TEST !== '1') {
    // Defer DIAL server startup by 1.5s so HTTP proxy readiness on cold boot isn't blocked
    dialBootTimer = setTimeout(() => {
        dialBootTimer = null;
        try {
            global.isTizenTube = true;
            require(path.join(__dirname, '../../../dist/service.js'));
        } catch (err) {
            console.error('[YouTubePremium] Failed to start DIAL server:', err && err.message ? err.message : err);
        }
    }, 1500);
    if (dialBootTimer && typeof dialBootTimer.unref === 'function') {
        dialBootTimer.unref();
    }
}

module.exports = {
    onStart: () => {},
    onRequest: () => {},
    onStop: () => {
        if (debuggerPollInterval) {
            clearInterval(debuggerPollInterval);
            debuggerPollInterval = null;
        }
        if (dialBootTimer) {
            clearTimeout(dialBootTimer);
            dialBootTimer = null;
        }
        if (mitmServer && typeof mitmServer.shutdown === 'function') {
            mitmServer.shutdown();
        }
        if (httpServer && typeof httpServer.close === 'function') {
            try { httpServer.close(); } catch (e) {}
        }
    }
};
