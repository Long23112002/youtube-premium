"use strict";

// Lightweight CDP + SDB injector fallback for non-Cobalt Tizen TVs (no 714KB protocol.json)

const adbhost = require('adbhost');
const WebSocket = require('ws');
const fetch = require('node-fetch');
const { getLocalUserScript } = require('./localUserScript.js');

var isConnecting = false;
const isTizen3 = typeof tizen !== 'undefined' &&
    tizen.systeminfo &&
    tizen.systeminfo.getCapability('http://tizen.org/feature/platform.version').startsWith('3.0');

const MAX_CDP_ATTEMPTS = 50;

function openCdpSession(wsUrl, args) {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;

    function send(method, params) {
        if (ws.readyState !== 1) return;
        try {
            ws.send(JSON.stringify({ id: nextId++, method, params: params || {} }));
        } catch (e) {
            // ignore
        }
    }

    ws.on('open', () => {
        isConnecting = false;
        send('Runtime.enable');
        send('Page.enable');
        send('Page.setBypassCSP', { enabled: true });
        send('Page.navigate', {
            url: `https://youtube.com/tv?additionalDataUrl=http%3A%2F%2Flocalhost%3A8095%2Fdial%2Fapps%2FYouTube${args ? `&${args}` : ''}`
        });
    });

    ws.on('message', (raw) => {
        try {
            const msg = JSON.parse(String(raw));
            if (msg && msg.method === 'Runtime.executionContextCreated' && msg.params && msg.params.context) {
                send('Runtime.evaluate', {
                    expression: getLocalUserScript(),
                    contextId: msg.params.context.id
                });
            }
        } catch (e) {
            // ignore malformed frames
        }
    });

    ws.on('error', () => {
        isConnecting = false;
    });
}

function connectToDebugger(host, port, args, attempt) {
    const currentAttempt = attempt || 0;
    if (currentAttempt >= MAX_CDP_ATTEMPTS) {
        isConnecting = false;
        return;
    }

    fetch(`http://${host}:${port}/json`, { timeout: 1500 })
        .then(res => res.json())
        .then(targets => {
            const list = Array.isArray(targets) ? targets : [];
            const page = list.find(t => t && t.webSocketDebuggerUrl && t.type === 'page') ||
                list.find(t => t && t.webSocketDebuggerUrl);
            if (!page || !page.webSocketDebuggerUrl) {
                throw new Error('No debuggable page target yet');
            }
            openCdpSession(page.webSocketDebuggerUrl, args);
        })
        .catch(() => {
            setTimeout(() => connectToDebugger(host, port, args, currentAttempt + 1), 100);
        });
}

function canConnectToDaemon() {
    return fetch('http://127.0.0.1:8001/api/v2/', { timeout: 1500 })
        .then(res => res.json())
        .then(json => {
            const dev = (json && json.device) || {};
            return {
                canConnectToDaemon: (dev.developerIP === '127.0.0.1' || dev.developerIP === '1.0.0.127') && dev.developerMode === '1',
                ip: dev.ip || '127.0.0.1',
                isConnecting
            };
        })
        .catch(() => {
            return { canConnectToDaemon: false, ip: null, isConnecting };
        });
}

function startDebugger(args) {
    return canConnectToDaemon().then(res => {
        if (!res.canConnectToDaemon) return false;
        const client = adbhost.createConnection({ host: '127.0.0.1', port: 26101 });

        client._stream.on('error', () => {
            isConnecting = false;
        });

        client._stream.on('connect', () => {
            const packageId = tizen.application.getAppInfo().packageId;
            isConnecting = true;
            const shellCmd = client.createStream(`shell:0 debug ${packageId}.YouTubePremium${isTizen3 ? ' 0' : ''}`);
            let matched = false;
            shellCmd.on('error', () => {
                isConnecting = false;
            });
            shellCmd.on('data', (data) => {
                const dataString = data.toString();
                if (!matched && dataString.includes('debug')) {
                    matched = true;
                    const port = Number(dataString.substr(dataString.indexOf(':') + 1, 6).replace(/\s+/g, ''));
                    if (isFinite(port) && port > 0) {
                        connectToDebugger(res.ip, port, args, 0);
                    } else {
                        isConnecting = false;
                    }
                    setTimeout(() => {
                        try { client._stream.end(); } catch (e) {}
                    }, 1000);
                }
            });
            setTimeout(() => {
                if (!matched) {
                    isConnecting = false;
                    try { client._stream.end(); } catch (e) {}
                }
            }, 8000);
        });

        return true;
    });
}

module.exports = {
    startDebugger,
    canConnectToDaemon
};
