"use strict";

const fs = require('fs');
const path = require('path');
const http = require('http');
const ogHttps = require('https');
const customHttps = require('./https.js');
const net = require('net');
const tls = require('tls');
const forge = require('node-forge');
const url = require('url');
const { getLocalUserScript } = require('./localUserScript.js');

const proxyPort = Number(process.env.YTP_PROXY_PORT || 8101);
const proxyHost = process.env.YTP_PROXY_HOST || '0.0.0.0';
const shareDir = process.env.YTP_SHARE_DIR || '/home/owner/share';
const LOCAL_SCRIPT_PATH = '/__ytp_local/userScript.js';
const SOCKET_TIMEOUT_MS = 60000;

function startServer() {
    const caCertPath = path.join(shareDir, 'ytp-ca.crt');
    const caKeyPath = path.join(shareDir, 'ytp-ca.key');

    const caCertificate = forge.pki.certificateFromPem(
        fs.readFileSync(caCertPath, 'utf8')
    );
    const caPrivateKey = forge.pki.privateKeyFromPem(
        fs.readFileSync(caKeyPath, 'utf8')
    );

    const nodeMajor = parseInt(process.version.split('.')[0].replace('v', ''), 10) || 0;
    const httpsModule = nodeMajor >= 13 ? ogHttps : customHttps;
    const keepAliveAgent = new httpsModule.Agent({
        keepAlive: true,
        maxSockets: 32,
        keepAliveMsecs: 15000
    });
    const httpKeepAliveAgent = new http.Agent({
        keepAlive: true,
        maxSockets: 32,
        keepAliveMsecs: 15000
    });

    function loadOrCreateHostCertificate(hostname) {
        const cachePath = path.join(shareDir, `ytp-host-${hostname}.json`);
        try {
            if (fs.existsSync(cachePath)) {
                const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
                // Reuse cached cert if it has at least 30 days left
                if (cached && cached.key && cached.cert && cached.expiresAt && cached.expiresAt > Date.now() + 30 * 24 * 60 * 60 * 1000) {
                    return { key: cached.key, cert: cached.cert };
                }
            }
        } catch (e) {
            // Regenerate if cache is corrupt
        }

        const keys = forge.pki.rsa.generateKeyPair(2048);
        const certificate = forge.pki.createCertificate();

        const notBefore = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const notAfter = new Date(Date.now() + 397 * 24 * 60 * 60 * 1000);

        certificate.publicKey = keys.publicKey;
        certificate.serialNumber = Date.now().toString(16);
        certificate.validity.notBefore = notBefore;
        certificate.validity.notAfter = notAfter;

        certificate.setSubject([{ name: 'commonName', value: hostname }]);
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
                altNames: [{ type: 2, value: hostname }]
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
            expiresAt: notAfter.getTime()
        };

        try {
            fs.writeFileSync(cachePath, JSON.stringify(result), 'utf8');
        } catch (e) {
            // Non-fatal if cache cannot be written
        }

        return { key: result.key, cert: result.cert };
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

    function tunnel(hostname, port, clientSocket, initialData) {
        clientSocket.setTimeout(SOCKET_TIMEOUT_MS, () => safeDestroy(clientSocket));

        const targetSocket = net.connect(port, hostname, () => {
            if (clientSocket.destroyed) {
                safeDestroy(targetSocket);
                return;
            }
            clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            if (initialData && initialData.length) {
                targetSocket.write(initialData);
            }
            clientSocket.pipe(targetSocket);
            targetSocket.pipe(clientSocket);
        });

        targetSocket.setTimeout(SOCKET_TIMEOUT_MS, () => safeDestroy(targetSocket));
        targetSocket.on('error', () => safeDestroy(clientSocket));
        clientSocket.on('error', () => safeDestroy(targetSocket));
        targetSocket.on('close', () => safeDestroy(clientSocket));
        clientSocket.on('close', () => safeDestroy(targetSocket));
    }

    // Create reusable TLS + HTTP servers per YouTube host (eliminates per-connection server leaks)
    function createMitmServer(hostname, certPair) {
        const httpServer = http.createServer((request, response) => {
            request.on('error', () => safeDestroy(response));
            response.on('error', () => safeDestroy(request));

            // Serve bundled local userScript.js directly (zero CDN dependency)
            if (request.url === LOCAL_SCRIPT_PATH || request.url.indexOf(`${LOCAL_SCRIPT_PATH}?`) === 0) {
                const scriptContent = getLocalUserScript();
                response.writeHead(200, {
                    'Content-Type': 'application/javascript; charset=utf-8',
                    'Content-Length': Buffer.byteLength(scriptContent, 'utf8'),
                    'Cache-Control': 'no-store'
                });
                response.end(scriptContent);
                return;
            }

            const isTvPath =
                request.url === '/tv' ||
                request.url.indexOf('/tv?') === 0;

            const reqHeaders = Object.assign({}, request.headers);
            if (isTvPath) {
                reqHeaders['accept-encoding'] = 'identity';
            }

            const targetPort = (request.socket && request.socket._ytpTargetPort) || 443;

            const targetRequest = httpsModule.request({
                hostname,
                port: targetPort,
                method: request.method,
                path: request.url,
                headers: reqHeaders,
                servername: hostname,
                rejectUnauthorized: true,
                agent: keepAliveAgent,
                timeout: SOCKET_TIMEOUT_MS,
                maxHeaderSize: 1024 * 1024
            }, targetResponse => {
                targetResponse.on('error', () => safeDestroy(response));
                const headers = Object.assign({}, targetResponse.headers);

                if (!isTvPath) {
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
                targetResponse.on('data', chunk => chunks.push(chunk));
                targetResponse.on('end', () => {
                    try {
                        let body = Buffer.concat(chunks).toString('utf8');

                        delete headers['content-length'];
                        delete headers['transfer-encoding'];
                        delete headers['content-encoding'];
                        delete headers['connection'];

                        body = body.replace(
                            /<meta\b[^>]*http-equiv\s*=\s*["']Content-Security-Policy(?:-Report-Only)?["'][^>]*>/gi,
                            ''
                        );

                        const scriptTag = `<script src="${LOCAL_SCRIPT_PATH}?ver=${Date.now()}"></script></body>`;
                        if (body.indexOf('</body>') !== -1) {
                            body = body.replace('</body>', scriptTag);
                        } else {
                            body += `<script src="${LOCAL_SCRIPT_PATH}?ver=${Date.now()}"></script>`;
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

            targetRequest.on('timeout', () => {
                targetRequest.destroy();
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
            clientTlsSocket.setTimeout(SOCKET_TIMEOUT_MS, () => safeDestroy(clientTlsSocket));
            clientTlsSocket.on('error', () => safeDestroy(clientTlsSocket));
            httpServer.emit('connection', clientTlsSocket);
        });
        tlsServer.on('tlsClientError', (err, tlsSocket) => {
            safeDestroy(tlsSocket);
        });
        tlsServer.on('error', () => {
            // Keep service alive
        });

        return tlsServer;
    }

    const ytCertWWW = loadOrCreateHostCertificate('www.youtube.com');
    const ytCert = loadOrCreateHostCertificate('youtube.com');

    const mitmServers = {
        'www.youtube.com': createMitmServer('www.youtube.com', ytCertWWW),
        'youtube.com': createMitmServer('youtube.com', ytCert)
    };

    function mitm(hostname, port, clientSocket, initialData) {
        clientSocket.setTimeout(SOCKET_TIMEOUT_MS, () => safeDestroy(clientSocket));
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

        if (request.url === '/health') {
            const payload = JSON.stringify({ status: 'ok', app: 'YouTubePremium', proxyPort });
            response.writeHead(200, { 'Content-Type': 'application/json' });
            response.end(payload);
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

        targetRequest.on('timeout', () => {
            targetRequest.destroy();
            safeDestroy(response);
        });
        targetRequest.on('error', () => safeDestroy(response));
        request.pipe(targetRequest);
    });

    proxyServer.on('connect', (request, clientSocket, initialData) => {
        const reqUrl = (request.url || '').split(':');
        const hostname = reqUrl[0];
        const port = Number(reqUrl[1] || 443);

        if (hostname !== 'youtube.com' && hostname !== 'www.youtube.com') {
            return tunnel(hostname, port, clientSocket, initialData);
        }

        mitm(hostname, port, clientSocket, initialData);
    });

    proxyServer.on('clientError', (err, socket) => {
        safeDestroy(socket);
    });
    proxyServer.on('error', err => {
        console.error('[YouTubePremium] Proxy server error:', err && err.message ? err.message : err);
    });

    proxyServer.listen(proxyPort, proxyHost, () => {
        console.log(`[YouTubePremium] Cobalt MITM proxy listening on http://${proxyHost}:${proxyPort}`);
    });

    return proxyServer;
}

module.exports = startServer;
