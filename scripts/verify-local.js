#!/usr/bin/env node
"use strict";

const { spawn } = require('child_process');
const http = require('http');
const tls = require('tls');
const path = require('path');
const fs = require('fs');

const rootDir = path.resolve(__dirname, '..');
const bundlePath = path.join(rootDir, 'standalone/service/dist/index.js');
const shareDir = path.join(rootDir, '.local-test');
fs.mkdirSync(shareDir, { recursive: true });

function wait(ms) {
    return new Promise(r => setTimeout(r, ms));
}

function httpGet(urlStr) {
    return new Promise((resolve, reject) => {
        const req = http.get(urlStr, res => {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => resolve({
                status: res.statusCode,
                headers: res.headers,
                body: Buffer.concat(chunks).toString('utf8')
            }));
        });
        req.on('error', reject);
        req.setTimeout(15000, () => req.destroy(new Error('HTTP timeout')));
    });
}

function testCobaltMitm(proxyPort, targetPath) {
    return new Promise((resolve, reject) => {
        const connectReq = http.request({
            host: '127.0.0.1',
            port: proxyPort,
            method: 'CONNECT',
            path: 'www.youtube.com:443'
        });
        connectReq.on('connect', (res, socket) => {
            if (res.statusCode !== 200) {
                socket.destroy();
                return reject(new Error(`CONNECT failed with ${res.statusCode}`));
            }
            const tlsSock = tls.connect({
                socket,
                servername: 'www.youtube.com',
                rejectUnauthorized: false
            }, () => {
                tlsSock.write(
                    `GET ${targetPath} HTTP/1.1\r\n` +
                    `Host: www.youtube.com\r\n` +
                    `User-Agent: Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36\r\n` +
                    `Connection: close\r\n\r\n`
                );
            });
            const chunks = [];
            tlsSock.on('data', c => chunks.push(c));
            tlsSock.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
            tlsSock.on('error', reject);
            tlsSock.setTimeout(20000, () => tlsSock.destroy(new Error('TLS timeout')));
        });
        connectReq.on('error', reject);
        connectReq.end();
    });
}

async function main() {
    const child = spawn(process.execPath, [bundlePath], {
        env: Object.assign({}, process.env, {
            YTP_LOCAL_TEST: '1',
            YTP_SHARE_DIR: shareDir,
            YTP_PROXY_HOST: '127.0.0.1',
            YTP_PROXY_PORT: '18101',
            YTP_HTTP_PORT: '18100'
        }),
        stdio: ['ignore', 'pipe', 'pipe']
    });

    child.stdout.on('data', d => process.stdout.write(`[service] ${d}`));
    child.stderr.on('data', d => process.stderr.write(`[service:err] ${d}`));

    try {
        // Wait for proxy health endpoint
        let healthy = false;
        for (let i = 0; i < 30; i++) {
            try {
                const res = await httpGet('http://127.0.0.1:18101/health');
                if (res.status === 200 && res.body.includes('"ok"')) {
                    healthy = true;
                    break;
                }
            } catch (e) {
                await wait(300);
            }
        }
        if (!healthy) throw new Error('Proxy /health did not become ready');
        console.log('PASS [1/4]: Cobalt MITM proxy /health OK');

        // Check bundled local userScript.js via HTTP server (port 18100)
        const scriptRes = await httpGet('http://127.0.0.1:18100/__ytp_local/userScript.js');
        if (scriptRes.status !== 200 || scriptRes.body.length < 10000) {
            throw new Error(`Bundled userScript.js invalid (status=${scriptRes.status}, len=${scriptRes.body.length})`);
        }
        console.log(`PASS [2/4]: Local userScript.js served OK (${(scriptRes.body.length / 1024).toFixed(1)} KB, zero CDN)`);

        // Check bundled local userScript.js via HTTPS MITM (port 18101)
        const mitmScript = await testCobaltMitm(18101, '/__ytp_local/userScript.js');
        if (!mitmScript.includes('HTTP/1.1 200') || mitmScript.length < 10000) {
            throw new Error('MITM /__ytp_local/userScript.js failed');
        }
        console.log('PASS [3/4]: HTTPS MITM serves local userScript.js OK');

        // Check HTTPS MITM injects local script into /tv
        const tvHtml = await testCobaltMitm(18101, '/tv');
        if (!tvHtml.includes('/__ytp_local/userScript.js')) {
            throw new Error('MITM /tv response missing injected /__ytp_local/userScript.js tag');
        }
        console.log('PASS [4/5]: HTTPS MITM injects local userScript into https://www.youtube.com/tv OK');

        // Check OTA status endpoint
        const otaRes = await httpGet('http://127.0.0.1:18100/__ytp_local/ota-status');
        const otaJson = JSON.parse(otaRes.body);
        if (otaRes.status !== 200 || !otaJson.sha256 || !otaJson.manifestUrl.includes('Long23112002/youtube-premium')) {
            throw new Error(`OTA status invalid: ${otaRes.body}`);
        }
        console.log(`PASS [5/5]: OTA auto-updater ready (source=${otaJson.source}, sha256=${otaJson.sha256.slice(0, 12)})`);

        console.log('\n🎉 ALL LOCAL VERIFICATION CHECKS PASSED!');
    } finally {
        child.kill('SIGTERM');
    }
}

main().catch(err => {
    console.error('❌ Verification failed:', err);
    process.exit(1);
});
