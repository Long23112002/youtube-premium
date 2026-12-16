"use strict";

const fs = require('fs');
const path = require('path');
const http = require('http');
const ogHttps = require('https');
const customHttps = require('./https.js');
const net = require('net');
const tls = require('tls');
const zlib = require('zlib');
const crypto = require('crypto');
const forge = require('node-forge/lib/forge');
require('node-forge/lib/pki');
require('node-forge/lib/sha256');
const url = require('url');
const cobaltSetup = require('./cobaltSetup.js');
const {
    serveLocalUserScript,
    getOtaStatus,
    checkForOtaUpdate
} = require('./localUserScript.js');

const proxyPort = Number(process.env.YTP_PROXY_PORT || 8101);
const proxyHost = process.env.YTP_PROXY_HOST || '0.0.0.0';
const allowLan = process.env.YTP_ALLOW_LAN === '1';
const shareDir = process.env.YTP_SHARE_DIR || '/home/owner/share';

const LOCAL_SCRIPT_PATH = '/__ytp_local/userScript.js';
const LOCAL_OTA_STATUS_PATH = '/__ytp_local/ota-status';
const LOCAL_OTA_CHECK_PATH = '/__ytp_local/ota-check';
const LOCAL_HEALTH_PATH = '/__ytp_local/health';

const SOCKET_TIMEOUT_MS = 60000;
const LONG_POLL_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_TV_HTML_BYTES = 8 * 1024 * 1024;
const MITM_HOST_LIST = ['www.youtube.com', 'youtube.com', 'm.youtube.com'];

function isLoopbackAddress(addr) {
    if (!addr) return false;
    if (addr === '::1' || addr === '::ffff:127.0.0.1') return true;
    const normalized = addr.indexOf('::ffff:') === 0 ? addr.slice(7) : addr;
    return normalized.indexOf('127.') === 0;
}

function parseConnectTarget(rawUrl) {
    const value = String(rawUrl || '').trim();
    if (!value) return null;

    let hostname;
    let portStr;

    if (value.charAt(0) === '[') {
        const closeBracket = value.indexOf(']');
        if (closeBracket === -1) return null;
        hostname = value.slice(1, closeBracket);
        portStr = value.charAt(closeBracket + 1) === ':' ? value.slice(closeBracket + 2) : '443';
    } else {
        const colonIdx = value.lastIndexOf(':');
        if (colonIdx !== -1) {
            hostname = value.slice(0, colonIdx);
            portStr = value.slice(colonIdx + 1);
        } else {
            hostname = value;
            portStr = '443';
        }
    }

    hostname = hostname.toLowerCase();
    const port = Number(portStr || 443);
    if (!hostname || !isFinite(port) || port < 1 || port > 65535) {
        return null;
    }
    return { hostname, port };
}

function safeDestroy(socket) {
    if (socket && !socket.destroyed) {
        try {
            socket.destroy();
        } catch (e) {
            // ignore
        }
    }
}

function safeAbortRequest(req) {
    if (!req) return;
    try {
        if (typeof req.destroy === 'function') {
            req.destroy();
        } else if (typeof req.abort === 'function') {
            req.abort();
        }
    } catch (e) {
        // ignore
    }
}

function isResponseComplete(res) {
    return Boolean(res && (res.writableEnded || res.finished));
}

function isLongPollUrl(reqUrl) {
    if (!reqUrl) return false;
    return reqUrl.indexOf('/api/lounge/') === 0 || reqUrl.indexOf('/youtubei/v1/lounge/') === 0;
}

function isTvHtmlPath(reqUrl) {
    return reqUrl === '/tv' ||
        reqUrl === '/tv/' ||
        reqUrl.indexOf('/tv?') === 0 ||
        reqUrl.indexOf('/tv/?') === 0;
}

function decodeBodyIfCompressed(rawBuffer, contentEncoding) {
    const enc = String(contentEncoding || '').toLowerCase();
    if (enc.indexOf('gzip') !== -1) {
        return zlib.gunzipSync(rawBuffer);
    }
    if (enc.indexOf('deflate') !== -1) {
        return zlib.inflateSync(rawBuffer);
    }
    return rawBuffer;
}

function startServer() {
    const caCertPath = path.join(shareDir, 'ytp-ca.crt');
    const caKeyPath = path.join(shareDir, 'ytp-ca.key');

    const caCertPem = fs.readFileSync(caCertPath, 'utf8');
    const caCertificate = forge.pki.certificateFromPem(caCertPem);
    const caPrivateKey = forge.pki.privateKeyFromPem(
        fs.readFileSync(caKeyPath, 'utf8')
    );
    const caFingerprint = crypto.createHash('sha256').update(caCertPem, 'utf8').digest('hex');

    const nodeMajor = parseInt(process.version.split('.')[0].replace('v', ''), 10) || 0;
    const httpsModule = nodeMajor >= 13 ? ogHttps : customHttps;
    const keepAliveAgent = typeof httpsModule.Agent === 'function'
        ? new httpsModule.Agent({
            keepAlive: true,
            maxSockets: 32,
            keepAliveMsecs: 15000
        })
        : undefined;
    const httpKeepAliveAgent = new http.Agent({
        keepAlive: true,
        maxSockets: 32,
        keepAliveMsecs: 15000
    });

    function loadOrCreateYouTubeCertificate() {
        const cachePath = path.join(shareDir, 'ytp-host-youtube.json');
        try {
            if (fs.existsSync(cachePath)) {
                const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
                // Reuse cached multi-SAN cert if CA matches and at least 30 days remain
                if (
                    cached &&
                    cached.key &&
                    cached.cert &&
                    cached.caFingerprint === caFingerprint &&
                    cached.expiresAt &&
                    cached.expiresAt > Date.now() + 30 * 24 * 60 * 60 * 1000
                ) {
                    return { key: cached.key, cert: cached.cert };
                }
            }
        } catch (e) {
            // Regenerate if cache is corrupt or CA changed
        }

        const keys = cobaltSetup.generateRsaKeyPair();
        const certificate = forge.pki.createCertificate();

        const notBefore = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const notAfter = new Date(Date.now() + 397 * 24 * 60 * 60 * 1000);

        certificate.publicKey = keys.publicKey;
        certificate.serialNumber = cobaltSetup.generateSerialHex();
        certificate.validity.notBefore = notBefore;
        certificate.validity.notAfter = notAfter;

        certificate.setSubject([{ name: 'commonName', value: 'www.youtube.com' }]);
        certificate.setIssuer(caCertificate.subject.attributes);
        certificate.setExtensions([
            { name: 'basicConstraints', cA: false, critical: true },
            {
                name: 'keyUsage',
                digitalSignature: true,
                keyEncipherment: true,
                critical: true
            },
            { name: 'extKeyUsage', serverAuth: true },
            {
                name: 'subjectAltName',
                altNames: MITM_HOST_LIST.map(function (h) {
                    return { type: 2, value: h };
                })
            },
            { name: 'subjectKeyIdentifier' },
            {
                name: 'authorityKeyIdentifier',
                keyIdentifier: caCertificate.generateSubjectKeyIdentifier().getBytes()
            }
        ]);

        certificate.sign(caPrivateKey, forge.md.sha256.create());

        const result = {
            key: forge.pki.privateKeyToPem(keys.privateKey),
            cert: forge.pki.certificateToPem(certificate) + forge.pki.certificateToPem(caCertificate),
            caFingerprint,
            hosts: MITM_HOST_LIST,
            expiresAt: notAfter.getTime()
        };

        try {
            const tmpPath = cachePath + '.tmp';
            fs.writeFileSync(tmpPath, JSON.stringify(result), { encoding: 'utf8', mode: 0o600 });
            fs.renameSync(tmpPath, cachePath);
        } catch (e) {
            // Non-fatal if cache cannot be written
        }

        return { key: result.key, cert: result.cert };
    }

    function tunnel(hostname, port, clientSocket, initialData) {
        clientSocket.setKeepAlive(true, 30000);
        clientSocket.setTimeout(LONG_POLL_TIMEOUT_MS, () => safeDestroy(clientSocket));

        const targetSocket = net.connect(port, hostname, () => {
            if (clientSocket.destroyed) {
                safeDestroy(targetSocket);
                return;
            }
            targetSocket.setKeepAlive(true, 30000);
            clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            if (initialData && initialData.length) {
                targetSocket.write(initialData);
            }
            clientSocket.pipe(targetSocket);
            targetSocket.pipe(clientSocket);
        });

        targetSocket.setTimeout(LONG_POLL_TIMEOUT_MS, () => safeDestroy(targetSocket));
        targetSocket.on('error', () => safeDestroy(clientSocket));
        clientSocket.on('error', () => safeDestroy(targetSocket));
        targetSocket.on('close', () => safeDestroy(clientSocket));
        clientSocket.on('close', () => safeDestroy(targetSocket));
    }

    function sendJson(response, statusCode, payload) {
        const body = JSON.stringify(payload);
        response.writeHead(statusCode, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': Buffer.byteLength(body, 'utf8'),
            'Cache-Control': 'no-store'
        });
        response.end(body);
    }

    // Create reusable TLS + HTTP servers per YouTube host (sharing one multi-SAN cert)
    const createdHttpServers = [];
    const createdTlsServers = [];

    function createMitmServer(hostname, certPair) {
        const httpServer = http.createServer((request, response) => {
            request.on('error', () => safeDestroy(response));
            response.on('error', () => safeDestroy(request));

            const reqUrl = request.url || '/';

            // Serve bundled/OTA local userScript.js directly (gzip + ETag + 304)
            if (reqUrl === LOCAL_SCRIPT_PATH || reqUrl.indexOf(LOCAL_SCRIPT_PATH + '?') === 0) {
                serveLocalUserScript(request, response);
                return;
            }

            // Expose same-origin OTA & health endpoints inside Cobalt HTTPS origin
            if (reqUrl === LOCAL_OTA_STATUS_PATH || reqUrl.indexOf(LOCAL_OTA_STATUS_PATH + '?') === 0) {
                sendJson(response, 200, getOtaStatus());
                return;
            }

            if (reqUrl === LOCAL_OTA_CHECK_PATH || reqUrl.indexOf(LOCAL_OTA_CHECK_PATH + '?') === 0) {
                checkForOtaUpdate()
                    .then(result => {
                        if (!isResponseComplete(response)) {
                            sendJson(response, 200, Object.assign({}, result, getOtaStatus()));
                        }
                    })
                    .catch(err => {
                        if (!isResponseComplete(response)) {
                            sendJson(response, 500, { error: String(err) });
                        }
                    });
                return;
            }

            if (reqUrl === LOCAL_HEALTH_PATH || reqUrl.indexOf(LOCAL_HEALTH_PATH + '?') === 0) {
                sendJson(response, 200, {
                    status: 'ok',
                    app: 'YouTubePremium',
                    proxyPort,
                    ota: getOtaStatus()
                });
                return;
            }

            const isTvPath = isTvHtmlPath(reqUrl);
            const isLongPoll = isLongPollUrl(reqUrl);
            const reqTimeoutMs = isLongPoll ? LONG_POLL_TIMEOUT_MS : SOCKET_TIMEOUT_MS;

            if (isLongPoll && request.socket && typeof request.socket.setTimeout === 'function') {
                request.socket.setTimeout(LONG_POLL_TIMEOUT_MS);
            }

            const reqHeaders = Object.assign({}, request.headers);
            if (isTvPath) {
                reqHeaders['accept-encoding'] = 'identity';
            }

            const targetPort = (request.socket && request.socket._ytpTargetPort) || 443;

            const requestOptions = {
                hostname,
                port: targetPort,
                method: request.method,
                path: reqUrl,
                headers: reqHeaders,
                servername: hostname,
                rejectUnauthorized: true,
                timeout: reqTimeoutMs,
                maxHeaderSize: 1024 * 1024
            };
            if (keepAliveAgent) {
                requestOptions.agent = keepAliveAgent;
            }

            const targetRequest = httpsModule.request(requestOptions, targetResponse => {
                targetResponse.on('error', () => safeDestroy(response));
                const headers = Object.assign({}, targetResponse.headers);
                const contentType = String(targetResponse.headers['content-type'] || '').toLowerCase();
                const shouldInjectHtml = isTvPath &&
                    targetResponse.statusCode === 200 &&
                    contentType.indexOf('text/html') !== -1;

                if (!shouldInjectHtml) {
                    if (!response.headersSent) {
                        response.writeHead(targetResponse.statusCode, headers);
                    }
                    targetResponse.pipe(response);
                    return;
                }

                delete headers['content-security-policy'];
                delete headers['content-security-policy-report-only'];
                headers['content-security-policy'] = [
                    "default-src * data: blob: 'unsafe-inline' 'unsafe-eval'",
                    'img-src * https://dearrow-thumb.ajay.app data: blob:',
                    'media-src * data: blob:',
                    "script-src * https://sponsor.ajay.app data: blob: 'unsafe-inline' 'unsafe-eval'",
                    "style-src * data: blob: 'unsafe-inline'",
                    'connect-src * https://sponsor.ajay.app https://dearrow-thumb.ajay.app',
                    'font-src * data:'
                ].join('; ');

                const chunks = [];
                let totalBytes = 0;
                let overflowed = false;

                targetResponse.on('data', chunk => {
                    if (overflowed) return;
                    totalBytes += chunk.length;
                    if (totalBytes > MAX_TV_HTML_BYTES) {
                        overflowed = true;
                        safeAbortRequest(targetRequest);
                        safeDestroy(response);
                        return;
                    }
                    chunks.push(chunk);
                });

                targetResponse.on('end', () => {
                    if (overflowed || isResponseComplete(response)) return;
                    try {
                        const rawBuf = Buffer.concat(chunks);
                        const decodedBuf = decodeBodyIfCompressed(rawBuf, targetResponse.headers['content-encoding']);
                        let body = decodedBuf.toString('utf8');

                        delete headers['content-length'];
                        delete headers['transfer-encoding'];
                        delete headers['content-encoding'];
                        delete headers['connection'];

                        body = body.replace(
                            /<meta\b[^>]*http-equiv\s*=\s*["']Content-Security-Policy(?:-Report-Only)?["'][^>]*>/gi,
                            ''
                        );

                        const otaStatus = getOtaStatus();
                        const scriptVer = otaStatus && otaStatus.sha256 ? otaStatus.sha256.slice(0, 12) : String(Date.now());
                        const scriptSrc = `${LOCAL_SCRIPT_PATH}?v=${scriptVer}`;
                        if (body.indexOf('</body>') !== -1) {
                            body = body.replace('</body>', `<script src="${scriptSrc}"></script></body>`);
                        } else {
                            body += `<script src="${scriptSrc}"></script>`;
                        }

                        headers['content-length'] = Buffer.byteLength(body, 'utf8');
                        headers['connection'] = 'close';
                        headers['content-encoding'] = 'identity';

                        if (!response.headersSent) {
                            response.writeHead(targetResponse.statusCode, headers);
                        }
                        response.end(body);
                    } catch (e) {
                        safeDestroy(response);
                    }
                });
            });

            // Prevent keepAliveAgent socket starvation when TV cancels/navigates mid-request
            const abortUpstreamOnClientClose = () => {
                if (!isResponseComplete(response)) {
                    safeAbortRequest(targetRequest);
                }
            };
            request.on('aborted', abortUpstreamOnClientClose);
            response.on('close', abortUpstreamOnClientClose);

            targetRequest.on('timeout', () => {
                safeAbortRequest(targetRequest);
                safeDestroy(response);
            });
            targetRequest.on('error', () => {
                safeDestroy(response);
            });

            request.pipe(targetRequest);
        });

        httpServer.on('clientError', (err, socket) => {
            safeDestroy(socket);
        });
        httpServer.on('error', () => {
            // Keep service alive
        });

        const tlsServer = new tls.Server(certPair);
        tlsServer.on('secureConnection', clientTlsSocket => {
            if (clientTlsSocket._parent && clientTlsSocket._parent._ytpTargetPort) {
                clientTlsSocket._ytpTargetPort = clientTlsSocket._parent._ytpTargetPort;
            }
            clientTlsSocket.setKeepAlive && clientTlsSocket.setKeepAlive(true, 30000);
            clientTlsSocket.setTimeout(LONG_POLL_TIMEOUT_MS, () => safeDestroy(clientTlsSocket));
            clientTlsSocket.on('error', () => safeDestroy(clientTlsSocket));
            httpServer.emit('connection', clientTlsSocket);
        });
        tlsServer.on('tlsClientError', (err, tlsSocket) => {
            safeDestroy(tlsSocket);
        });
        tlsServer.on('error', () => {
            // Keep service alive
        });

        createdHttpServers.push(httpServer);
        createdTlsServers.push(tlsServer);
        return tlsServer;
    }

    const ytSharedCert = loadOrCreateYouTubeCertificate();
    const mitmServers = {};
    for (let i = 0; i < MITM_HOST_LIST.length; i++) {
        const host = MITM_HOST_LIST[i];
        mitmServers[host] = createMitmServer(host, ytSharedCert);
    }

    function mitm(hostname, port, clientSocket, initialData) {
        clientSocket.setKeepAlive(true, 30000);
        clientSocket.setTimeout(LONG_POLL_TIMEOUT_MS, () => safeDestroy(clientSocket));
        clientSocket.on('error', () => safeDestroy(clientSocket));

        const tlsServer = mitmServers[hostname];
        if (!tlsServer) {
            return tunnel(hostname, port, clientSocket, initialData);
        }

        clientSocket._ytpTargetPort = port;
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');

        if (initialData && initialData.length) {
            clientSocket.unshift(initialData);
        }

        tlsServer.emit('connection', clientSocket);
    }

    const proxyServer = http.createServer((request, response) => {
        request.on('error', () => safeDestroy(response));
        response.on('error', () => safeDestroy(request));

        const remoteAddr = request.socket && request.socket.remoteAddress;
        if (!allowLan && !isLoopbackAddress(remoteAddr)) {
            response.writeHead(403, { 'Content-Type': 'text/plain' });
            response.end('Forbidden');
            return;
        }

        if (request.url === '/health') {
            sendJson(response, 200, { status: 'ok', app: 'YouTubePremium', proxyPort });
            return;
        }

        const targetUrl = url.parse(request.url);
        if (!targetUrl || !targetUrl.hostname) {
            response.writeHead(400);
            response.end('Bad Request');
            return;
        }

        const targetRequest = http.request({
            hostname: targetUrl.hostname,
            port: targetUrl.port || 80,
            method: request.method,
            path: targetUrl.path || '/',
            headers: request.headers,
            agent: httpKeepAliveAgent,
            timeout: SOCKET_TIMEOUT_MS
        }, targetResponse => {
            targetResponse.on('error', () => safeDestroy(response));
            if (!response.headersSent) {
                response.writeHead(targetResponse.statusCode, targetResponse.headers);
            }
            targetResponse.pipe(response);
        });

        const abortUpstreamOnClientClose = () => {
            if (!isResponseComplete(response)) {
                safeAbortRequest(targetRequest);
            }
        };
        request.on('aborted', abortUpstreamOnClientClose);
        response.on('close', abortUpstreamOnClientClose);

        targetRequest.on('timeout', () => {
            safeAbortRequest(targetRequest);
            safeDestroy(response);
        });
        targetRequest.on('error', () => safeDestroy(response));
        request.pipe(targetRequest);
    });

    proxyServer.on('connect', (request, clientSocket, initialData) => {
        const remoteAddr = clientSocket && clientSocket.remoteAddress;
        if (!allowLan && !isLoopbackAddress(remoteAddr)) {
            try {
                clientSocket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            } catch (e) {
                // ignore
            }
            safeDestroy(clientSocket);
            return;
        }

        const target = parseConnectTarget(request.url);
        if (!target) {
            try {
                clientSocket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
            } catch (e) {
                // ignore
            }
            safeDestroy(clientSocket);
            return;
        }

        if (!mitmServers[target.hostname]) {
            return tunnel(target.hostname, target.port, clientSocket, initialData);
        }

        mitm(target.hostname, target.port, clientSocket, initialData);
    });

    proxyServer.on('clientError', (err, socket) => {
        safeDestroy(socket);
    });
    proxyServer.on('error', err => {
        console.error('[YouTubePremium] Proxy server error:', err && err.message ? err.message : err);
    });

    proxyServer.shutdown = function () {
        try { proxyServer.close(); } catch (e) {}
        createdHttpServers.forEach(s => { try { s.close(); } catch (e) {} });
        createdTlsServers.forEach(s => { try { s.close(); } catch (e) {} });
        if (keepAliveAgent && typeof keepAliveAgent.destroy === 'function') {
            try { keepAliveAgent.destroy(); } catch (e) {}
        }
        if (httpKeepAliveAgent && typeof httpKeepAliveAgent.destroy === 'function') {
            try { httpKeepAliveAgent.destroy(); } catch (e) {}
        }
    };

    proxyServer.listen(proxyPort, proxyHost, () => {
        console.log(`[YouTubePremium] Cobalt MITM proxy listening on http://${proxyHost}:${proxyPort}`);
    });

    return proxyServer;
}

module.exports = startServer;
