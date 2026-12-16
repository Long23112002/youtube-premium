#!/usr/bin/env node
"use strict";

const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const {
    ROOT_DIR,
    isValidIpv4,
    isValidProfileName,
    execTool,
    inspectEnvironment,
    getSecurityProfiles,
    copyToClipboard,
    openExternal,
    openCertManager,
    openPackageManager,
    findChromeBinary,
    getLocalNetworkInfo
} = require('../scripts/lib/tizen-env');

const PORT = Number(process.env.YTP_UI_PORT || 8188);
const LOCAL_HTTP_PORT = Number(process.env.YTP_HTTP_PORT || 8100);
const LOCAL_PROXY_PORT = Number(process.env.YTP_PROXY_PORT || 8101);
const SESSION_TOKEN = crypto.randomBytes(32).toString('hex');
const SERVER_BOOT_ID = crypto.randomBytes(6).toString('hex');
const MAX_BODY_BYTES = 64 * 1024;
const MAX_LOG_HISTORY = 120;
const CHROME_TV_UA = 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36';

const ALLOWED_HOSTS = new Set([
    `127.0.0.1:${PORT}`,
    `localhost:${PORT}`
]);
const ALLOWED_ORIGINS = new Set([
    `http://127.0.0.1:${PORT}`,
    `http://localhost:${PORT}`
]);
if (PORT === 80) {
    ALLOWED_HOSTS.add('127.0.0.1');
    ALLOWED_HOSTS.add('localhost');
    ALLOWED_ORIGINS.add('http://127.0.0.1');
    ALLOWED_ORIGINS.add('http://localhost');
}

let currentJob = null;
let localProxyProc = null;
let localProxyStarting = null;
let shuttingDown = false;
let nextLogId = 1;
const sseClients = new Set();
const logHistory = [];

function formatTime() {
    return new Date().toLocaleTimeString();
}

function writeSsePayload(payload) {
    for (const res of sseClients) {
        try {
            res.write(payload);
        } catch (e) {
            sseClients.delete(res);
        }
    }
}

function formatLogEvent(entry) {
    return `id: ${SERVER_BOOT_ID}:${entry.id}\ndata: ${JSON.stringify(entry)}\n\n`;
}

function broadcastLog(line, type = 'log') {
    const text = String(line == null ? '' : line);
    if (!text) return;
    const entry = { id: nextLogId++, type, line: text, ts: formatTime() };
    logHistory.push(entry);
    if (logHistory.length > MAX_LOG_HISTORY) {
        logHistory.shift();
    }
    writeSsePayload(formatLogEvent(entry));
}

function broadcastState(extra = {}) {
    const payload = Object.assign({
        type: 'state',
        currentJob: currentJob ? currentJob.label : null,
        localProxyManaged: Boolean(localProxyProc)
    }, extra);
    writeSsePayload(`data: ${JSON.stringify(payload)}\n\n`);
}

function attachLineStream(stream, onLine) {
    if (!stream) return;
    let buffer = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
        buffer += chunk;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop();
        for (const line of lines) {
            if (line.trim()) onLine(line);
        }
    });
    stream.on('end', () => {
        if (buffer && buffer.trim()) {
            onLine(buffer);
        }
        buffer = '';
    });
}

function killProcessTree(child) {
    if (!child || child.exitCode !== null || !child.pid) return;
    try {
        if (process.platform === 'win32') {
            const killer = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
                windowsHide: true,
                stdio: 'ignore'
            });
            killer.on('error', () => {
                try { child.kill(); } catch (e) {}
            });
        } else {
            child.kill('SIGTERM');
        }
    } catch (e) {
        // ignore already-exited process errors
    }
}

function checkTcpPort(ip, port, timeoutMs = 450) {
    return new Promise((resolve) => {
        const sock = new net.Socket();
        let settled = false;
        const done = (open) => {
            if (settled) return;
            settled = true;
            try { sock.destroy(); } catch (e) {}
            resolve(open);
        };
        sock.setTimeout(timeoutMs);
        sock.once('connect', () => done(true));
        sock.once('timeout', () => done(false));
        sock.once('error', () => done(false));
        sock.connect(port, ip);
    });
}

async function isLocalProxyRunning() {
    if (localProxyProc && localProxyProc.exitCode === null && !localProxyProc.killed) {
        return true;
    }
    return checkTcpPort('127.0.0.1', LOCAL_PROXY_PORT, 250);
}

function waitMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForPortReady(port, timeoutMs, procRef) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (procRef && procRef.exitCode !== null) {
            return false;
        }
        if (await checkTcpPort('127.0.0.1', port, 300)) {
            return true;
        }
        await waitMs(200);
    }
    return checkTcpPort('127.0.0.1', port, 300);
}

async function startLocalProxy(waitReady = true) {
    if (localProxyStarting) {
        return localProxyStarting;
    }

    const startPromise = (async () => {
        if (localProxyProc && localProxyProc.exitCode === null && !localProxyProc.killed) {
            const ready = waitReady ? await waitForPortReady(LOCAL_PROXY_PORT, 3000, localProxyProc) : true;
            broadcastState({ localProxyRunning: ready });
            return {
                ok: true,
                running: true,
                ready,
                alreadyRunning: true,
                managed: true,
                httpPort: LOCAL_HTTP_PORT,
                proxyPort: LOCAL_PROXY_PORT
            };
        }

        if (await checkTcpPort('127.0.0.1', LOCAL_PROXY_PORT, 250)) {
            broadcastLog(`[PROXY] Local Proxy đã đang hoạt động tại 127.0.0.1:${LOCAL_PROXY_PORT}.`, 'status');
            broadcastState({ localProxyRunning: true });
            return {
                ok: true,
                running: true,
                ready: true,
                alreadyRunning: true,
                managed: false,
                httpPort: LOCAL_HTTP_PORT,
                proxyPort: LOCAL_PROXY_PORT
            };
        }

        const scriptPath = path.join(ROOT_DIR, 'scripts', 'test-local.js');
        if (!fs.existsSync(scriptPath)) {
            const err = `Không tìm thấy ${scriptPath}`;
            broadcastLog(`[PROXY] ${err}`, 'error');
            return { ok: false, error: err, logged: true };
        }

        broadcastLog(`[PROXY] Đang khởi động Local Test Proxy (HTTP :${LOCAL_HTTP_PORT} / MITM :${LOCAL_PROXY_PORT})...`, 'status');

        const child = spawn(process.execPath, [scriptPath], {
            cwd: ROOT_DIR,
            env: Object.assign({}, process.env, {
                YTP_LOCAL_TEST: '1',
                YTP_HTTP_PORT: String(LOCAL_HTTP_PORT),
                YTP_PROXY_PORT: String(LOCAL_PROXY_PORT)
            }),
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true
        });

        localProxyProc = child;
        broadcastState({ localProxyRunning: true });

        attachLineStream(child.stdout, (line) => broadcastLog(`[PROXY] ${line}`, 'log'));
        attachLineStream(child.stderr, (line) => broadcastLog(`[PROXY] ${line}`, 'warn'));

        child.on('close', (code, signal) => {
            if (localProxyProc === child) {
                localProxyProc = null;
            }
            const reason = code !== null ? `exit code ${code}` : `signal ${signal || 'unknown'}`;
            broadcastLog(`[PROXY] Local Test Proxy đã dừng (${reason}).`, code === 0 || child._stopping ? 'status' : 'warn');
            broadcastState({ localProxyRunning: false, refreshEnv: true });
        });

        child.on('error', (err) => {
            if (localProxyProc === child) {
                localProxyProc = null;
            }
            broadcastLog(`[PROXY] Lỗi khởi chạy Local Proxy: ${err.message}`, 'error');
            broadcastState({ localProxyRunning: false, refreshEnv: true });
        });

        let ready = false;
        if (waitReady) {
            ready = await waitForPortReady(LOCAL_PROXY_PORT, 5000, child);
            if (ready) {
                broadcastLog(`[PROXY] Sẵn sàng! Mở nhanh tại http://127.0.0.1:${LOCAL_HTTP_PORT}/tv`, 'success');
                broadcastState({ localProxyRunning: true, refreshEnv: true });
            } else if (child.exitCode !== null) {
                return { ok: false, error: 'Local Proxy thoát sớm khi khởi động (kiểm tra log ở bên dưới).', logged: true };
            } else {
                broadcastLog('[PROXY] Proxy đang khởi động (có thể đang build lần đầu), theo dõi log để biết khi sẵn sàng.', 'warn');
            }
        }

        return {
            ok: true,
            running: true,
            ready,
            managed: true,
            httpPort: LOCAL_HTTP_PORT,
            proxyPort: LOCAL_PROXY_PORT
        };
    })();

    localProxyStarting = startPromise;
    try {
        return await startPromise;
    } finally {
        if (localProxyStarting === startPromise) {
            localProxyStarting = null;
        }
    }
}

async function stopLocalProxy() {
    if (localProxyProc && localProxyProc.exitCode === null) {
        const proc = localProxyProc;
        proc._stopping = true;
        broadcastLog('[PROXY] Đang dừng Local Test Proxy...', 'status');
        killProcessTree(proc);
        localProxyProc = null;
        broadcastState({ localProxyRunning: false, refreshEnv: true });
        return { ok: true, stopped: true };
    }

    const externalOpen = await checkTcpPort('127.0.0.1', LOCAL_PROXY_PORT, 250);
    if (externalOpen) {
        return {
            ok: false,
            error: `Cổng :${LOCAL_PROXY_PORT} đang được tiến trình khác bên ngoài chiếm giữ — không thể dừng từ Control Center.`
        };
    }

    broadcastState({ localProxyRunning: false });
    return { ok: true, stopped: false, message: 'Local Proxy không chạy.' };
}

async function launchChromeTestMode() {
    broadcastLog(`[CHROME] Kiểm tra Local Proxy (127.0.0.1:${LOCAL_PROXY_PORT})...`, 'status');

    let ready = await checkTcpPort('127.0.0.1', LOCAL_PROXY_PORT, 300);
    if (!ready) {
        const startRes = await startLocalProxy(true);
        if (!startRes.ok) {
            return startRes;
        }
        ready = Boolean(startRes.ready);
        if (!ready) {
            ready = await checkTcpPort('127.0.0.1', LOCAL_PROXY_PORT, 300);
        }
    }

    if (!ready) {
        broadcastLog('[CHROME] Cảnh báo: cổng proxy chưa phản hồi sau 5s, vẫn mở trình duyệt để bạn thử lại khi proxy sẵn sàng.', 'warn');
    }

    const chrome = findChromeBinary();
    if (chrome && chrome.bin) {
        const profileDir = path.join(ROOT_DIR, '.local-test', 'chrome-profile');
        try {
            fs.mkdirSync(profileDir, { recursive: true });
        } catch (e) {
            // ignore mkdir error if already exists
        }

        const args = [
            `--proxy-server=http://127.0.0.1:${LOCAL_PROXY_PORT}`,
            '--ignore-certificate-errors',
            `--user-data-dir=${profileDir}`,
            `--user-agent=${CHROME_TV_UA}`,
            'https://www.youtube.com/tv'
        ];

        try {
            const child = spawn(chrome.bin, args, {
                detached: true,
                stdio: 'ignore',
                windowsHide: false
            });
            child.on('error', (err) => {
                broadcastLog(`[CHROME] Không thể mở ${chrome.name}: ${err.message}`, 'error');
            });
            child.unref();
            broadcastLog(`[CHROME] Đã mở ${chrome.name} chế độ Samsung TV qua proxy 127.0.0.1:${LOCAL_PROXY_PORT}.`, 'success');
            return { ok: true, browser: chrome.name, mode: 'proxy', proxyPort: LOCAL_PROXY_PORT };
        } catch (err) {
            broadcastLog(`[CHROME] Lỗi mở ${chrome.name}: ${err.message} — chuyển sang mở trình duyệt mặc định.`, 'warn');
        }
    }

    const fallbackUrl = `http://127.0.0.1:${LOCAL_HTTP_PORT}/tv`;
    const opened = openExternal(fallbackUrl);
    if (!opened) {
        const msg = `Không tìm thấy Chrome/Edge và không thể mở trình duyệt mặc định. Hãy mở thủ công: ${fallbackUrl}`;
        broadcastLog(`[CHROME] ${msg}`, 'warn');
        return { ok: false, error: msg, logged: true };
    }
    broadcastLog(`[CHROME] Không tìm thấy Chrome/Edge — đã mở trình duyệt mặc định tại ${fallbackUrl}.`, 'status');
    return { ok: true, browser: 'default', mode: 'http', url: fallbackUrl };
}

function fetchSamsungTvInfo(ip, timeoutMs = 700) {
    return new Promise((resolve) => {
        const req = http.get(`http://${ip}:8001/api/v2/`, { timeout: timeoutMs }, (res) => {
            if (res.statusCode !== 200) {
                res.resume();
                return resolve(null);
            }
            const chunks = [];
            let size = 0;
            res.on('data', (c) => {
                size += c.length;
                if (size <= 64 * 1024) chunks.push(c);
            });
            res.on('end', () => {
                try {
                    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                    const dev = data.device || {};
                    const rawId = dev.duid || dev.id || data.id || '';
                    const cleanDuid = String(rawId).replace(/^uuid:/i, '');
                    resolve({
                        ip,
                        name: String(dev.name || data.name || 'Samsung Smart TV'),
                        modelName: String(dev.modelName || dev.model || 'Unknown'),
                        os: String(dev.OS || 'Tizen'),
                        developerMode: dev.developerMode === '1',
                        developerIP: String(dev.developerIP || ''),
                        duid: cleanDuid,
                        wifiMac: String(dev.wifiMac || '')
                    });
                } catch (e) {
                    resolve(null);
                }
            });
        });
        req.on('timeout', () => {
            req.destroy();
            resolve(null);
        });
        req.on('error', () => resolve(null));
    });
}

async function scanLanForTvs() {
    const netInfo = getLocalNetworkInfo();
    if (!netInfo || !netInfo.primary) {
        return { error: 'Không tìm thấy kết nối Wi-Fi/LAN trên máy tính.', tvs: [] };
    }
    const subnet = netInfo.primary.subnet;
    const myIp = netInfo.primary.ip;
    const ips = [];
    for (let i = 1; i <= 254; i++) {
        const ip = `${subnet}.${i}`;
        if (ip !== myIp) ips.push(ip);
    }

    const found = [];
    const batchSize = 48;
    for (let i = 0; i < ips.length; i += batchSize) {
        const batch = ips.slice(i, i + batchSize);
        const results = await Promise.all(batch.map(async (ip) => {
            const [tvInfo, sdbOpen] = await Promise.all([
                fetchSamsungTvInfo(ip, 650),
                checkTcpPort(ip, 26101, 450)
            ]);
            if (tvInfo) {
                tvInfo.sdbOpen = sdbOpen;
                return tvInfo;
            }
            if (sdbOpen) {
                return {
                    ip,
                    name: 'Samsung TV (SDB Active)',
                    modelName: 'Tizen Device',
                    os: 'Tizen',
                    developerMode: true,
                    developerIP: '',
                    duid: '',
                    sdbOpen: true
                };
            }
            return null;
        }));
        for (const r of results) {
            if (r) found.push(r);
        }
    }

    return { subnet: `${subnet}.0/24`, hostIp: myIp, tvs: found };
}

function normalizeTvIp(rawIp) {
    const trimmed = String(rawIp == null ? '' : rawIp).trim();
    return trimmed.replace(/:26101$/, '');
}

async function connectAndGetDuid(ip) {
    const logs = [];
    const env = inspectEnvironment();
    const tvApi = await fetchSamsungTvInfo(ip, 1200);

    if (!env.hasSdb || !env.sdbBin) {
        const duidOnly = (tvApi && tvApi.duid) || '';
        const copied = duidOnly ? await copyToClipboard(duidOnly) : false;
        const msg = 'Không tìm thấy công cụ SDB (Tizen Studio chưa được cài đặt hoặc thiếu tools/sdb).';
        return {
            ok: false,
            error: msg,
            ip,
            duid: duidOnly,
            copiedToClipboard: copied,
            tvInfo: tvApi,
            logs: msg
        };
    }

    const target = `${ip}:26101`;
    const conn = await execTool(env.sdbBin, ['connect', target], { timeout: 15000 });
    const out = `${conn.stdout || ''}\n${conn.stderr || ''}`.trim();
    logs.push(`$ sdb connect ${target}\n${out || '(no output)'}`);

    const cap = await execTool(env.sdbBin, ['-s', target, 'capability'], { timeout: 10000 });
    let sdbDuid = '';
    const capMatch = String(cap.stdout || '').match(/duid\s*[:=]\s*([A-Za-z0-9_-]+)/i);
    if (capMatch) {
        sdbDuid = capMatch[1].trim();
    }

    if (!sdbDuid) {
        const devId = await execTool(env.sdbBin, ['-s', target, 'shell', '0', 'getduid'], { timeout: 10000 });
        const m = `${devId.stdout || ''}\n${devId.stderr || ''}`.match(/([A-Z0-9]{10,40})/);
        if (m) sdbDuid = m[1];
    }

    const duid = sdbDuid || (tvApi && tvApi.duid) || '';
    const connected = !/disconnected|not connected|failed|unable|cannot/i.test(out)
        && (/connected to/i.test(out) || cap.ok);

    const copiedToClipboard = duid ? await copyToClipboard(duid) : false;

    return {
        ok: connected,
        error: connected ? undefined : `Không thể kết nối SDB tới ${target}`,
        ip,
        duid,
        copiedToClipboard,
        tvInfo: tvApi,
        logs: logs.join('\n')
    };
}

function runNodeStep(scriptRelPath, args, envExtra, job) {
    return new Promise((resolve) => {
        if (job && job.cancelled) {
            return resolve({ ok: false, code: -1, cancelled: true });
        }

        const absScript = path.join(ROOT_DIR, scriptRelPath);
        if (!fs.existsSync(absScript)) {
            const errMsg = `Không tìm thấy script: ${scriptRelPath}`;
            broadcastLog(`[ERROR] ${errMsg}`, 'error');
            return resolve({ ok: false, code: 1, error: errMsg });
        }

        const child = spawn(process.execPath, [absScript, ...args], {
            cwd: ROOT_DIR,
            env: Object.assign({}, process.env, envExtra || {}),
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true
        });

        if (job) {
            job.child = child;
        }

        attachLineStream(child.stdout, (line) => broadcastLog(line, 'log'));
        attachLineStream(child.stderr, (line) => broadcastLog(line, 'warn'));

        let settled = false;
        const finish = (result) => {
            if (settled) return;
            settled = true;
            if (job && job.child === child) {
                job.child = null;
            }
            resolve(result);
        };

        child.on('close', (code, signal) => {
            finish({
                ok: code === 0 && !(job && job.cancelled),
                code: typeof code === 'number' ? code : 1,
                signal,
                cancelled: Boolean(job && job.cancelled)
            });
        });

        child.on('error', (err) => {
            broadcastLog(`[ERROR] Lỗi chạy lệnh: ${err.message}`, 'error');
            finish({ ok: false, code: 1, error: err.message });
        });
    });
}

function startBackgroundJob(label, runnerFn) {
    if (currentJob) {
        return { ok: false, error: `Đang có tiến trình chạy: ${currentJob.label}` };
    }

    const job = {
        label,
        child: null,
        cancelled: false,
        startedAt: Date.now()
    };
    currentJob = job;

    broadcastLog(`[START] ${label}`, 'status');
    broadcastState();

    Promise.resolve()
        .then(() => runnerFn(job))
        .then((res) => {
            if (job.cancelled) {
                broadcastLog(`[STOP] Đã dừng tiến trình: ${label}`, 'warn');
            } else if (res && res.ok) {
                broadcastLog(`[DONE] Hoàn tất: ${label}`, 'success');
            } else {
                const detail = res && res.error
                    ? res.error
                    : (res && typeof res.code === 'number' ? `exit code ${res.code}` : 'thất bại');
                broadcastLog(`[FAIL] Thất bại (${label}) — ${detail}`, 'error');
            }
        })
        .catch((err) => {
            broadcastLog(`[ERROR] Lỗi không mong muốn (${label}): ${err && err.message ? err.message : String(err)}`, 'error');
        })
        .finally(() => {
            if (currentJob === job) {
                currentJob = null;
            }
            broadcastState({ refreshEnv: true });
        });

    return { ok: true, started: label };
}

function startSingleScriptJob(label, scriptRelPath, args = [], envExtra = {}) {
    return startBackgroundJob(label, (job) => runNodeStep(scriptRelPath, args, envExtra, job));
}

function startAutoDeployJob(ip, profile) {
    const label = `Tự động Build & Cài lên TV ${ip}`;
    const envExtra = profile ? { TIZEN_PROFILE: profile } : {};

    return startBackgroundJob(label, async (job) => {
        broadcastLog(`[DEPLOY] Bắt đầu quy trình lên TV (${ip})${profile ? ` — Profile: ${profile}` : ''}`, 'status');

        // Step 1: Connect SDB & grab DUID (currentJob is already locked before this await!)
        broadcastLog(`[1/3] Kết nối SDB & tự động lấy DUID từ TV ${ip}...`, 'status');
        const conn = await connectAndGetDuid(ip);
        if (conn.logs) {
            for (const line of conn.logs.split(/\r?\n/)) {
                if (line.trim()) broadcastLog(line, 'log');
            }
        }
        if (job.cancelled) return { ok: false, cancelled: true };

        if (conn.duid) {
            const clipNote = conn.copiedToClipboard ? ' (đã tự copy vào Clipboard)' : '';
            broadcastLog(`[DUID] Đã lấy DUID: ${conn.duid}${clipNote}`, 'success');
        } else {
            broadcastLog('[WARN] Chưa lấy được DUID (hãy kiểm tra TV đã bật Developer Mode và nhập đúng Host PC IP).', 'warn');
        }

        if (!conn.ok) {
            return {
                ok: false,
                error: `Không kết nối được SDB tới ${ip}:26101. Hãy bật Developer Mode trên TV, nhập Host PC IP rồi khởi động lại TV.`
            };
        }

        // Step 2: Build .wgt via Node (cross-platform, zero shell)
        broadcastLog(`[2/3] Đang build & ký YouTubePremium.wgt${profile ? ` (Profile: ${profile})` : ''}...`, 'status');
        const buildRes = await runNodeStep(path.join('scripts', 'build.js'), [], envExtra, job);
        if (job.cancelled || !buildRes.ok) {
            return buildRes;
        }

        // Step 3: Deploy .wgt to TV via Node (cross-platform, zero shell)
        broadcastLog(`[3/3] Đang cài đặt YouTubePremium.wgt lên TV ${ip}:26101...`, 'status');
        return runNodeStep(path.join('scripts', 'deploy-tv.js'), [ip], {}, job);
    });
}

function stopCurrentJob() {
    if (!currentJob) {
        return { ok: false, error: 'Không có tiến trình nào đang chạy.' };
    }
    const label = currentJob.label;
    currentJob.cancelled = true;
    broadcastLog(`[STOP] Đang yêu cầu dừng: ${label}...`, 'warn');
    if (currentJob.child) {
        killProcessTree(currentJob.child);
    }
    return { ok: true, stopped: label };
}

function isValidHostHeader(req) {
    const host = String(req.headers.host || '').trim().toLowerCase();
    return ALLOWED_HOSTS.has(host);
}

function timingSafeTokenEqual(provided, expected) {
    if (typeof provided !== 'string' || typeof expected !== 'string') return false;
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

function validatePostSecurity(req) {
    if (!isValidHostHeader(req)) {
        return { ok: false, status: 403, error: 'Host header không hợp lệ.' };
    }
    const origin = req.headers.origin;
    if (origin !== undefined) {
        const normalizedOrigin = String(origin).trim().toLowerCase();
        if (!ALLOWED_ORIGINS.has(normalizedOrigin)) {
            return { ok: false, status: 403, error: 'Origin header không hợp lệ.' };
        }
    }
    const token = req.headers['x-ytp-token'];
    if (!timingSafeTokenEqual(token, SESSION_TOKEN)) {
        return { ok: false, status: 403, error: 'Thiếu hoặc sai X-YTP-Token. Hãy tải lại trang (F5).' };
    }
    return { ok: true };
}

function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let totalBytes = 0;
        let settled = false;

        const fail = (statusCode, message) => {
            if (settled) return;
            settled = true;
            const err = new Error(message);
            err.statusCode = statusCode;
            reject(err);
        };

        req.on('data', (chunk) => {
            if (settled) return;
            totalBytes += chunk.length;
            if (totalBytes > MAX_BODY_BYTES) {
                fail(413, 'Dữ liệu gửi lên quá lớn (tối đa 64 KB).');
                return;
            }
            chunks.push(chunk);
        });

        req.on('end', () => {
            if (settled) return;
            const raw = Buffer.concat(chunks).toString('utf8').trim();
            if (!raw) {
                settled = true;
                return resolve({});
            }
            try {
                const parsed = JSON.parse(raw);
                settled = true;
                resolve(parsed && typeof parsed === 'object' ? parsed : {});
            } catch (e) {
                fail(400, 'Nội dung JSON không hợp lệ.');
            }
        });

        req.on('error', (err) => {
            fail(400, `Lỗi đọc dữ liệu yêu cầu: ${err.message}`);
        });

        req.on('aborted', () => {
            fail(400, 'Kết nối đã bị hủy giữa chừng.');
        });
    });
}

function sendJson(res, status, obj, extraHeaders = {}) {
    if (res.headersSent || res.writableEnded) return;
    const body = JSON.stringify(obj);
    res.writeHead(status, Object.assign({
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
    }, extraHeaders));
    res.end(body);
}

async function handleRequest(req, res) {
    if (!isValidHostHeader(req)) {
        return sendJson(res, 403, { ok: false, error: 'Host header không hợp lệ.' });
    }

    const reqUrl = new URL(req.url, `http://127.0.0.1:${PORT}`);

    if (req.method === 'POST') {
        const sec = validatePostSecurity(req);
        if (!sec.ok) {
            return sendJson(res, sec.status, { ok: false, error: sec.error });
        }
    }

    if (req.method === 'GET' && reqUrl.pathname === '/') {
        const rawHtml = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
        const html = rawHtml.replace('__YTP_TOKEN__', SESSION_TOKEN);
        res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'DENY'
        });
        res.end(html);
        return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/api/events') {
        res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            'Connection': 'keep-alive',
            'X-Content-Type-Options': 'nosniff'
        });
        const lastEventId = String(req.headers['last-event-id'] || '').trim();
        let replayAfterId = 0;
        if (lastEventId.startsWith(`${SERVER_BOOT_ID}:`)) {
            const parsedId = Number(lastEventId.slice(SERVER_BOOT_ID.length + 1));
            if (Number.isFinite(parsedId) && parsedId > 0) {
                replayAfterId = parsedId;
            }
        }

        const replayList = logHistory.filter((entry) => entry.id > replayAfterId);
        if (replayList.length > 0) {
            for (const entry of replayList) {
                res.write(formatLogEvent(entry));
            }
        } else if (replayAfterId === 0) {
            res.write(`data: ${JSON.stringify({ type: 'status', line: 'Đã kết nối log realtime.', ts: formatTime() })}\n\n`);
        }

        const proxyRunning = await isLocalProxyRunning();
        res.write(`data: ${JSON.stringify({
            type: 'state',
            currentJob: currentJob ? currentJob.label : null,
            localProxyRunning: proxyRunning,
            localProxyManaged: Boolean(localProxyProc)
        })}\n\n`);

        sseClients.add(res);
        const keepAlive = setInterval(() => {
            try {
                res.write(': ping\n\n');
            } catch (e) {
                clearInterval(keepAlive);
                sseClients.delete(res);
            }
        }, 25000);
        keepAlive.unref();

        req.on('close', () => {
            clearInterval(keepAlive);
            sseClients.delete(res);
        });
        return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/api/env') {
        const env = inspectEnvironment();
        const localProxyRunning = await isLocalProxyRunning();
        return sendJson(res, 200, Object.assign({}, env, {
            localProxyRunning,
            localProxyManaged: Boolean(localProxyProc),
            httpPort: LOCAL_HTTP_PORT,
            proxyPort: LOCAL_PROXY_PORT,
            currentJob: currentJob ? currentJob.label : null,
            chrome: findChromeBinary()
        }));
    }

    if (req.method === 'GET' && reqUrl.pathname === '/api/network') {
        return sendJson(res, 200, getLocalNetworkInfo());
    }

    if (req.method === 'GET' && reqUrl.pathname === '/api/profiles') {
        return sendJson(res, 200, getSecurityProfiles());
    }

    if (req.method === 'GET' && reqUrl.pathname === '/api/scan') {
        broadcastLog('[SCAN] Đang quét mạng Wi-Fi/LAN tìm TV Samsung...', 'status');
        const data = await scanLanForTvs();
        if (data.error) {
            broadcastLog(`[SCAN] ${data.error}`, 'warn');
        } else {
            broadcastLog(`[SCAN] Quét xong ${data.subnet || 'LAN'}: tìm thấy ${data.tvs.length} TV Samsung.`, data.tvs.length ? 'success' : 'warn');
        }
        return sendJson(res, 200, data);
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/tv/connect') {
        const body = await readJsonBody(req);
        const ip = normalizeTvIp(body.ip);
        if (!ip || !isValidIpv4(ip)) {
            return sendJson(res, 400, { ok: false, error: 'Địa chỉ IPv4 của TV không hợp lệ (vd: 192.168.1.50).' });
        }
        broadcastLog(`[SDB] Đang kết nối SDB & lấy DUID của TV ${ip}...`, 'status');
        const result = await connectAndGetDuid(ip);
        if (result.logs) {
            for (const line of result.logs.split(/\r?\n/)) {
                if (line.trim()) broadcastLog(line, 'log');
            }
        }
        if (result.duid) {
            const clipNote = result.copiedToClipboard ? ' (đã copy sẵn vào Clipboard)' : '';
            broadcastLog(`[DUID] ${result.duid}${clipNote}`, 'success');
        }
        if (!result.ok) {
            broadcastLog(`[SDB] ${result.error || 'Không kết nối được SDB tới TV.'}`, 'warn');
        }
        return sendJson(res, 200, Object.assign({}, result, result.ok ? {} : { logged: true }));
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/cert/open-manager') {
        const body = await readJsonBody(req);
        const duid = String(body.duid == null ? '' : body.duid).trim().slice(0, 128);
        let copiedToClipboard = false;
        const pasteKey = process.platform === 'darwin' ? 'Cmd+V' : 'Ctrl+V';

        if (duid) {
            copiedToClipboard = await copyToClipboard(duid);
            if (copiedToClipboard) {
                broadcastLog(`[CERT] Đã copy DUID (${duid}) vào Clipboard. Mở Certificate Manager — bấm ${pasteKey} vào ô DUID.`, 'success');
            } else {
                broadcastLog(`[CERT] Mở Certificate Manager. DUID của bạn: ${duid} (hãy copy thủ công và bấm ${pasteKey}).`, 'warn');
            }
        } else {
            broadcastLog('[CERT] Đang mở Tizen Certificate Manager...', 'status');
        }

        const r = openCertManager();
        if (!r || !r.ok) {
            const errMsg = (r && r.error) || 'Không tìm thấy Tizen Certificate Manager. Hãy cài Samsung Certificate Extension trước.';
            broadcastLog(`[CERT] ${errMsg}`, 'error');
            return sendJson(res, 200, { ok: false, error: errMsg, copiedToClipboard, logged: true });
        }

        return sendJson(res, 200, { ok: true, path: r.path, copiedToClipboard, pasteKey });
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/cert/open-pkg-manager') {
        await readJsonBody(req);
        broadcastLog('[PKG] Đang mở Tizen Package Manager...', 'status');
        const r = openPackageManager();
        if (!r || !r.ok) {
            const errMsg = (r && r.error) || 'Không tìm thấy Tizen Package Manager. Hãy kiểm tra cài đặt Tizen Studio.';
            broadcastLog(`[PKG] ${errMsg}`, 'error');
            return sendJson(res, 200, { ok: false, error: errMsg, logged: true });
        }
        broadcastLog(`[PKG] Đã mở Package Manager (${r.path || 'GUI'}).`, 'success');
        return sendJson(res, 200, { ok: true, path: r.path });
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/action') {
        const body = await readJsonBody(req);
        const action = String(body.action || '').trim();
        const rawProfile = body.profile !== undefined && body.profile !== null ? String(body.profile).trim() : '';

        if (action === 'build') {
            if (rawProfile && !isValidProfileName(rawProfile)) {
                return sendJson(res, 400, { ok: false, error: 'Tên Certificate Profile không hợp lệ.' });
            }
            const env = rawProfile ? { TIZEN_PROFILE: rawProfile } : {};
            return sendJson(res, 200, startSingleScriptJob('Build YouTubePremium.wgt', path.join('scripts', 'build.js'), [], env));
        }

        if (action === 'build-mods') {
            return sendJson(res, 200, startSingleScriptJob('Build Mods nhanh', path.join('scripts', 'build.js'), ['--mods-only']));
        }

        if (action === 'ota-publish') {
            return sendJson(res, 200, startSingleScriptJob('Publish OTA lên GitHub', path.join('scripts', 'ota-publish.js')));
        }

        if (action === 'install-cert-ext') {
            return sendJson(res, 200, startSingleScriptJob('Cài Samsung Certificate Extension', path.join('scripts', 'install-tizen-cert.js')));
        }

        if (action === 'auto-deploy') {
            const ip = normalizeTvIp(body.ip);
            if (!ip || !isValidIpv4(ip)) {
                return sendJson(res, 400, { ok: false, error: 'Vui lòng chọn TV hoặc nhập địa chỉ IPv4 hợp lệ.' });
            }
            if (rawProfile && !isValidProfileName(rawProfile)) {
                return sendJson(res, 400, { ok: false, error: 'Tên Certificate Profile không hợp lệ.' });
            }
            return sendJson(res, 200, startAutoDeployJob(ip, rawProfile));
        }

        if (action === 'start-local-proxy') {
            return sendJson(res, 200, await startLocalProxy(true));
        }

        if (action === 'stop-local-proxy') {
            return sendJson(res, 200, await stopLocalProxy());
        }

        if (action === 'test-chrome') {
            return sendJson(res, 200, await launchChromeTestMode());
        }

        if (action === 'stop-job') {
            return sendJson(res, 200, stopCurrentJob());
        }

        return sendJson(res, 400, { ok: false, error: `Action không hợp lệ: ${action}` });
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
}

const server = http.createServer((req, res) => {
    Promise.resolve()
        .then(() => handleRequest(req, res))
        .catch((err) => {
            const status = err && err.statusCode ? err.statusCode : 500;
            const message = err && err.message ? err.message : 'Internal Server Error';
            if (status >= 500) {
                broadcastLog(`[ERROR] HTTP ${status}: ${message}`, 'error');
            }
            const extraHeaders = status === 413 ? { Connection: 'close' } : {};
            sendJson(res, status, { ok: false, error: message }, extraHeaders);
        });
});

server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
        console.error(`[ERROR] Cổng ${PORT} đã được tiến trình khác sử dụng (EADDRINUSE).`);
        console.error(`        Hãy tắt phiên Control Center cũ hoặc chạy trên cổng khác: YTP_UI_PORT=${PORT + 1} npm run ui`);
    } else {
        console.error(`[ERROR] Không thể khởi động Control Center: ${err ? err.message : String(err)}`);
    }
    process.exit(1);
});

function gracefulShutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[SHUTDOWN] Nhận tín hiệu ${signal}, đang dọn dẹp tiến trình con...`);

    if (currentJob) {
        currentJob.cancelled = true;
        if (currentJob.child) killProcessTree(currentJob.child);
        currentJob = null;
    }

    if (localProxyProc) {
        localProxyProc._stopping = true;
        killProcessTree(localProxyProc);
        localProxyProc = null;
    }

    for (const res of sseClients) {
        try { res.end(); } catch (e) {}
    }
    sseClients.clear();

    const forceTimer = setTimeout(() => process.exit(0), 1500);
    forceTimer.unref();
    server.close(() => process.exit(0));
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

server.listen(PORT, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${PORT}`;
    let osLabel = process.platform;
    try {
        osLabel = inspectEnvironment().osLabel || osLabel;
    } catch (e) {
        // ignore startup inspection error
    }
    console.log('============================================================');
    console.log(`  YouTube Premium — Local TV Control Center (${osLabel})`);
    console.log(`  Mở giao diện tại: ${url}`);
    console.log('============================================================');
    if (process.env.YTP_NO_OPEN !== '1') {
        openExternal(url);
    }
});
