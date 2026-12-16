#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const {
    ROOT_DIR,
    spawnTool,
    findChromeBinary
} = require('./lib/tizen-env');

const IS_WIN = process.platform === 'win32';
const NPM_BIN = IS_WIN ? 'npm.cmd' : 'npm';
const NPX_BIN = IS_WIN ? 'npx.cmd' : 'npx';
const OS_LABEL = IS_WIN ? 'Windows' : (process.platform === 'darwin' ? 'macOS' : 'Linux');

function runStep(bin, args, cwd) {
    return new Promise((resolve, reject) => {
        const child = spawnTool(bin, args, { cwd, stdio: 'inherit' });
        child.on('error', reject);
        child.on('close', (code) => {
            if (code === 0) resolve();
            else reject(new Error(`Step failed (${bin} ${args.join(' ')}) with exit code ${code}`));
        });
    });
}

async function ensureLocalBundle(bundlePath) {
    if (fs.existsSync(bundlePath)) return;
    console.log('Chưa có bản build local proxy, đang build mods + service + standalone/service (không cần Tizen Studio)...');

    await runStep(process.execPath, [path.join(ROOT_DIR, 'scripts', 'build.js'), '--mods-only'], ROOT_DIR);

    const serviceDir = path.join(ROOT_DIR, 'service');
    if (!fs.existsSync(path.join(serviceDir, 'node_modules'))) {
        await runStep(NPM_BIN, ['install'], serviceDir);
    }
    await runStep(NPX_BIN, ['rollup', '-c', 'rollup.config.js'], serviceDir);

    const standaloneSvcDir = path.join(ROOT_DIR, 'standalone', 'service');
    if (!fs.existsSync(path.join(standaloneSvcDir, 'node_modules'))) {
        await runStep(NPM_BIN, ['install'], standaloneSvcDir);
    }
    await runStep(NPM_BIN, ['run', 'build'], standaloneSvcDir);
}

function formatChromeHint(shareDir, proxyHost, proxyPort) {
    const profileDir = path.join(shareDir, 'chrome-profile');
    const chrome = findChromeBinary();
    const commonFlags = `--proxy-server="http://${proxyHost}:${proxyPort}" --ignore-certificate-errors --user-data-dir="${profileDir}" "https://www.youtube.com/tv"`;

    if (process.platform === 'darwin') {
        return `open -na "Google Chrome" --args ${commonFlags}`;
    }
    if (chrome) {
        return `"${chrome.bin}" ${commonFlags}`;
    }
    if (IS_WIN) {
        return `"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" ${commonFlags}`;
    }
    return `google-chrome ${commonFlags}`;
}

async function main() {
    const bundlePath = path.join(ROOT_DIR, 'standalone', 'service', 'dist', 'index.js');
    const shareDir = process.env.YTP_SHARE_DIR || path.join(ROOT_DIR, '.local-test');
    const proxyHost = process.env.YTP_PROXY_HOST || '127.0.0.1';
    const proxyPort = process.env.YTP_PROXY_PORT || '8101';
    const httpPort = process.env.YTP_HTTP_PORT || '8100';

    await ensureLocalBundle(bundlePath);
    fs.mkdirSync(shareDir, { recursive: true });

    console.log('============================================================');
    console.log(`  YouTube Premium — Local Test Server (${OS_LABEL})`);
    console.log('============================================================');
    console.log('  1) Mở nhanh trên trình duyệt (không cần cài CA cert):');
    console.log(`     http://127.0.0.1:${httpPort}/tv`);
    console.log('');
    console.log('  2) Hoặc test chế độ Cobalt HTTPS Proxy giống hệt TV:');
    console.log(`     ${formatChromeHint(shareDir, proxyHost, proxyPort)}`);
    console.log('');
    console.log('  Nhấn Ctrl+C để dừng.');
    console.log('============================================================');

    const child = spawnTool(process.execPath, [bundlePath], {
        cwd: ROOT_DIR,
        env: Object.assign({}, process.env, {
            YTP_LOCAL_TEST: '1',
            YTP_SHARE_DIR: shareDir,
            YTP_PROXY_HOST: proxyHost,
            YTP_PROXY_PORT: proxyPort,
            YTP_HTTP_PORT: httpPort
        }),
        stdio: 'inherit'
    });

    const forwardSignal = (sig) => {
        try { child.kill(sig); } catch (_) {}
    };
    process.on('SIGINT', () => forwardSignal('SIGINT'));
    process.on('SIGTERM', () => forwardSignal('SIGTERM'));

    child.on('error', (err) => {
        console.error(`❌ Không thể chạy local proxy: ${err && err.message ? err.message : err}`);
        process.exit(1);
    });

    child.on('close', (code) => {
        process.exit(typeof code === 'number' ? code : 0);
    });
}

main().catch((err) => {
    console.error(`❌ Lỗi khởi chạy local test server: ${err && err.message ? err.message : err}`);
    process.exit(1);
});
