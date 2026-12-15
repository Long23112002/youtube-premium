#!/usr/bin/env node
"use strict";

const http = require('http');
const net = require('net');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.YTP_UI_PORT || 8188);
const SDB_BIN = process.env.SDB_BIN || path.join(os.homedir(), 'tizen-studio/tools/sdb');
const TIZEN_BIN = process.env.TIZEN_BIN || path.join(os.homedir(), 'tizen-studio/tools/ide/bin/tizen');
const CERT_MGR_APP = path.join(os.homedir(), 'tizen-studio/tools/certificate-manager/Certificate-manager.app');
const PROFILES_XML = path.join(os.homedir(), 'tizen-studio-data/profile/profiles.xml');

let currentJob = null;
const sseClients = new Set();

function broadcastLog(line, type = 'log') {
    const payload = `data: ${JSON.stringify({ type, line, ts: new Date().toLocaleTimeString() })}\n\n`;
    for (const res of sseClients) {
        try {
            res.write(payload);
        } catch (e) {
            sseClients.delete(res);
        }
    }
}

function execAsync(bin, args, opts = {}) {
    return new Promise((resolve) => {
        execFile(bin, args, Object.assign({ timeout: 15000 }, opts), (err, stdout, stderr) => {
            resolve({
                ok: !err,
                code: err && typeof err.code === 'number' ? err.code : (err ? 1 : 0),
                stdout: String(stdout || ''),
                stderr: String(stderr || '')
            });
        });
    });
}

function getLocalNetworkInfo() {
    const ifaces = os.networkInterfaces();
    const candidates = [];
    for (const [name, addrs] of Object.entries(ifaces)) {
        for (const info of addrs || []) {
            if (info.family === 'IPv4' && !info.internal) {
                const parts = info.address.split('.');
                const subnet = `${parts[0]}.${parts[1]}.${parts[2]}`;
                candidates.push({
                    iface: name,
                    ip: info.address,
                    subnet,
                    priority: name === 'en0' ? 0 : (name.startsWith('en') ? 1 : 2)
                });
            }
        }
    }
    candidates.sort((a, b) => a.priority - b.priority);
    return {
        primary: candidates[0] || null,
        interfaces: candidates
    };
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

function fetchSamsungTvInfo(ip, timeoutMs = 700) {
    return new Promise((resolve) => {
        const req = http.get(`http://${ip}:8001/api/v2/`, { timeout: timeoutMs }, (res) => {
            if (res.statusCode !== 200) {
                res.resume();
                return resolve(null);
            }
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => {
                try {
                    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                    const dev = data.device || {};
                    const rawId = dev.duid || dev.id || data.id || '';
                    const cleanDuid = rawId.replace(/^uuid:/i, '');
                    resolve({
                        ip,
                        name: dev.name || data.name || 'Samsung Smart TV',
                        modelName: dev.modelName || dev.model || 'Unknown',
                        os: dev.OS || 'Tizen',
                        developerMode: dev.developerMode === '1',
                        developerIP: dev.developerIP || '',
                        duid: cleanDuid,
                        wifiMac: dev.wifiMac || ''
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
    if (!netInfo.primary) {
        return { error: 'Không tìm thấy kết nối Wi-Fi/LAN trên máy Mac.', tvs: [] };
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

async function connectAndGetDuid(ip) {
    const logs = [];
    const tvApi = await fetchSamsungTvInfo(ip, 1200);
    const conn = await execAsync(SDB_BIN, ['connect', `${ip}:26101`]);
    logs.push(`$ sdb connect ${ip}:26101\n${(conn.stdout + conn.stderr).trim()}`);

    const cap = await execAsync(SDB_BIN, ['-s', `${ip}:26101`, 'capability']);
    let sdbDuid = '';
    const capMatch = cap.stdout.match(/duid\s*[:=]\s*([A-Za-z0-9_-]+)/i);
    if (capMatch) {
        sdbDuid = capMatch[1].trim();
    }

    if (!sdbDuid) {
        const devId = await execAsync(SDB_BIN, ['-s', `${ip}:26101`, 'shell', '0', 'getduid']);
        const m = (devId.stdout + devId.stderr).match(/([A-Z0-9]{10,40})/);
        if (m) sdbDuid = m[1];
    }

    const duid = sdbDuid || (tvApi && tvApi.duid) || '';
    const connected = conn.stdout.toLowerCase().includes('connected') || cap.ok;

    // Auto-copy DUID to macOS clipboard for instant paste into Certificate Manager
    if (duid) {
        await new Promise((resolve) => {
            const p = spawn('pbcopy');
            p.stdin.end(duid);
            p.on('close', resolve);
            p.on('error', resolve);
        });
    }

    return {
        ok: connected,
        ip,
        duid,
        copiedToClipboard: Boolean(duid),
        tvInfo: tvApi,
        logs: logs.join('\n')
    };
}

async function getSecurityProfiles() {
    const res = await execAsync(TIZEN_BIN, ['security-profiles', 'list']);
    const profiles = [];
    const lines = res.stdout.replace(/\r/g, '').split('\n');
    let pastHeader = false;
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        if (line.startsWith('[Profile Name]')) {
            pastHeader = true;
            continue;
        }
        if (!pastHeader) continue;
        const parts = line.split(/\s+/);
        if (parts[0]) {
            profiles.push({ name: parts[0], active: parts[1] === 'O' });
        }
    }

    let xmlInfo = {};
    try {
        if (fs.existsSync(PROFILES_XML)) {
            const xml = fs.readFileSync(PROFILES_XML, 'utf8');
            const activeMatch = xml.match(/active="([^"]+)"/);
            xmlInfo.active = activeMatch ? activeMatch[1] : '';
            const distMatch = xml.match(/key="([^"]*distributor[^"]*\.p12)"/i);
            xmlInfo.distributorCert = distMatch ? distMatch[1] : '';
            xmlInfo.isSamsungDistributor = Boolean(
                xmlInfo.distributorCert &&
                xmlInfo.distributorCert.includes('SamsungCertificate')
            );
        }
    } catch (e) {
        // ignore
    }

    return {
        profiles,
        activeProfile: (profiles.find(p => p.active) || {}).name || xmlInfo.active || 'TV01',
        isSamsungDistributor: Boolean(xmlInfo.isSamsungDistributor),
        distributorCert: xmlInfo.distributorCert || ''
    };
}

function runStreamingCommand(label, cmd, args, envExtra = {}) {
    if (currentJob) {
        return { ok: false, error: `Đang có tiến trình chạy: ${currentJob.label}` };
    }

    broadcastLog(`\n▶ Bắt đầu: ${label}`, 'status');
    const child = spawn(cmd, args, {
        cwd: ROOT_DIR,
        env: Object.assign({}, process.env, envExtra),
        stdio: ['ignore', 'pipe', 'pipe']
    });

    currentJob = { label, child };

    child.stdout.on('data', d => {
        for (const line of d.toString().split('\n')) {
            if (line.trim()) broadcastLog(line, 'log');
        }
    });
    child.stderr.on('data', d => {
        for (const line of d.toString().split('\n')) {
            if (line.trim()) broadcastLog(line, 'warn');
        }
    });
    child.on('close', (code) => {
        if (code === 0) {
            broadcastLog(`✅ Hoàn tất: ${label}`, 'success');
        } else {
            broadcastLog(`❌ Thất bại (${label}) — exit code ${code}`, 'error');
        }
        currentJob = null;
    });
    child.on('error', (err) => {
        broadcastLog(`❌ Lỗi chạy lệnh: ${err.message}`, 'error');
        currentJob = null;
    });

    return { ok: true, started: label };
}

async function runAutoDeployPipeline(ip, profile) {
    if (currentJob) {
        return { ok: false, error: `Đang có tiến trình chạy: ${currentJob.label}` };
    }

    const targetProfile = profile || 'TV01';
    broadcastLog(`\n🚀 BẮT ĐẦU TỰ ĐỘNG HÓA LÊN TV (${ip}) — Profile: ${targetProfile}`, 'status');

    // Step 1: Connect SDB & grab DUID
    broadcastLog(`[1/3] Kết nối SDB & tự động lấy DUID từ TV ${ip}...`, 'status');
    const conn = await connectAndGetDuid(ip);
    broadcastLog(conn.logs, 'log');
    if (conn.duid) {
        broadcastLog(`🔑 Đã lấy DUID: ${conn.duid} (đã tự copy vào Clipboard!)`, 'success');
    } else {
        broadcastLog(`⚠️ Chưa lấy được DUID (hãy kiểm tra TV đã bật Developer Mode và nhập Host PC IP chưa).`, 'warn');
    }

    if (!conn.ok) {
        broadcastLog(`❌ Không kết nối được SDB tới ${ip}:26101. Hãy bật Developer Mode trên TV, nhập Host PC IP rồi khởi động lại TV.`, 'error');
        return { ok: false, error: 'SDB connection failed' };
    }

    // Step 2 & 3: Build + Deploy
    const script = `
set -euo pipefail
export TIZEN_PROFILE="${targetProfile}"
echo "[2/3] Đang build & ký YouTubePremium.wgt (Profile: $TIZEN_PROFILE)..."
bash scripts/build.sh
echo "[3/3] Đang cài đặt YouTubePremium.wgt lên TV ${ip}:26101..."
bash scripts/deploy-tv.sh "${ip}"
`;
    return runStreamingCommand(`Tự động build & cài lên TV ${ip}`, 'bash', ['-c', script]);
}

function readJsonBody(req) {
    return new Promise((resolve) => {
        const chunks = [];
        req.on('data', c => chunks.push(c));
        req.on('end', () => {
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
            } catch (e) {
                resolve({});
            }
        });
    });
}

function sendJson(res, status, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
    });
    res.end(body);
}

const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url, `http://127.0.0.1:${PORT}`);

    if (req.method === 'GET' && reqUrl.pathname === '/') {
        const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/api/events') {
        res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive'
        });
        res.write(`data: ${JSON.stringify({ type: 'status', line: 'Đã kết nối log realtime.', ts: new Date().toLocaleTimeString() })}\n\n`);
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/api/network') {
        return sendJson(res, 200, getLocalNetworkInfo());
    }

    if (req.method === 'GET' && reqUrl.pathname === '/api/profiles') {
        const data = await getSecurityProfiles();
        return sendJson(res, 200, data);
    }

    if (req.method === 'GET' && reqUrl.pathname === '/api/scan') {
        broadcastLog('🔍 Đang quét mạng Wi-Fi/LAN tìm TV Samsung...', 'status');
        const data = await scanLanForTvs();
        broadcastLog(`📡 Quét xong ${data.subnet || 'LAN'}: tìm thấy ${data.tvs.length} TV Samsung.`, data.tvs.length ? 'success' : 'warn');
        return sendJson(res, 200, data);
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/tv/connect') {
        const body = await readJsonBody(req);
        if (!body.ip) return sendJson(res, 400, { ok: false, error: 'Thiếu IP TV' });
        broadcastLog(`🔌 Đang kết nối SDB & lấy DUID của TV ${body.ip}...`, 'status');
        const result = await connectAndGetDuid(body.ip.trim());
        broadcastLog(result.logs, 'log');
        if (result.duid) {
            broadcastLog(`🔑 DUID: ${result.duid} (đã copy sẵn vào Clipboard!)`, 'success');
        }
        return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/cert/open-manager') {
        const body = await readJsonBody(req);
        if (body.duid) {
            await new Promise((resolve) => {
                const p = spawn('pbcopy');
                p.stdin.end(String(body.duid));
                p.on('close', resolve);
                p.on('error', resolve);
            });
            broadcastLog(`📋 Đã copy DUID (${body.duid}) vào Clipboard. Mở Certificate Manager — bạn chỉ cần Cmd+V vào ô DUID!`, 'success');
        }
        spawn('open', [CERT_MGR_APP], { detached: true, stdio: 'ignore' }).unref();
        return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/action') {
        const body = await readJsonBody(req);
        const action = body.action;

        if (action === 'build') {
            const env = body.profile ? { TIZEN_PROFILE: body.profile } : {};
            return sendJson(res, 200, runStreamingCommand('Build YouTubePremium.wgt', 'bash', ['scripts/build.sh'], env));
        }

        if (action === 'ota-publish') {
            return sendJson(res, 200, runStreamingCommand('Publish OTA lên GitHub', 'bash', ['scripts/ota-publish.sh']));
        }

        if (action === 'auto-deploy') {
            if (!body.ip) return sendJson(res, 400, { ok: false, error: 'Vui lòng chọn TV hoặc nhập IP TV' });
            const r = await runAutoDeployPipeline(body.ip.trim(), body.profile);
            return sendJson(res, 200, r);
        }

        if (action === 'test-chrome') {
            broadcastLog('🖥️ Mở Google Chrome chế độ Samsung TV qua local proxy (127.0.0.1:8101)...', 'status');
            const cmd = `
if ! lsof -i :8101 >/dev/null 2>&1; then
  nohup bash scripts/test-local.sh >/tmp/ytp-local-proxy.log 2>&1 &
  sleep 2
fi
if [ -d "/Applications/Google Chrome.app" ]; then
  open -na "Google Chrome" --args \
    --proxy-server="http://127.0.0.1:8101" \
    --ignore-certificate-errors \
    --user-data-dir="${ROOT_DIR}/.local-test/chrome-profile" \
    --user-agent="Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36" \
    "https://www.youtube.com/tv"
else
  open "http://127.0.0.1:8100/tv"
fi
`;
            return sendJson(res, 200, runStreamingCommand('Mở Chrome Test chế độ TV', 'bash', ['-c', cmd]));
        }

        return sendJson(res, 400, { ok: false, error: 'Action không hợp lệ' });
    }

    res.writeHead(404);
    res.end('Not Found');
});

server.listen(PORT, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${PORT}`;
    console.log(`============================================================`);
    console.log(`  YouTube Premium — Local TV Control Center`);
    console.log(`  Mở giao diện tại: ${url}`);
    console.log(`============================================================`);
    if (process.env.YTP_NO_OPEN !== '1') {
        spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
});
