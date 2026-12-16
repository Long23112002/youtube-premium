'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '../..');

function isValidIpv4(ip) {
    if (typeof ip !== 'string' || !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip)) {
        return false;
    }
    const parts = ip.split('.');
    for (const part of parts) {
        const n = Number(part);
        if (!Number.isInteger(n) || n < 0 || n > 255 || String(n) !== part) {
            return false;
        }
    }
    return true;
}

function isValidProfileName(name) {
    return typeof name === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(name);
}

function quoteWinCmdArg(arg) {
    const s = String(arg);
    if (/[\r\n\0]/.test(s)) {
        throw new Error('Invalid control character in command argument');
    }
    if (s.includes('"')) {
        throw new Error('Double quote is not allowed in Windows batch argument');
    }
    if (s === '' || /[\s&|<>^()!;,=%]/.test(s)) {
        return `"${s}"`;
    }
    return s;
}

function isWinBatchFile(bin) {
    return process.platform === 'win32' && /\.(bat|cmd)$/i.test(String(bin || ''));
}

function spawnTool(bin, args = [], opts = {}) {
    const safeArgs = Array.isArray(args) ? args.map(String) : [];
    const spawnOpts = Object.assign({}, opts);
    delete spawnOpts.timeout;
    delete spawnOpts.input;

    if (isWinBatchFile(bin)) {
        const comspec = process.env.ComSpec || 'cmd.exe';
        const quotedBin = `"${String(bin).replace(/"/g, '')}"`;
        const parts = [quotedBin, ...safeArgs.map(quoteWinCmdArg)];
        const fullCmd = `"${parts.join(' ')}"`;
        return spawn(
            comspec,
            ['/d', '/s', '/c', fullCmd],
            Object.assign(spawnOpts, {
                shell: false,
                windowsVerbatimArguments: true
            })
        );
    }

    return spawn(bin, safeArgs, Object.assign(spawnOpts, { shell: false }));
}

function execTool(bin, args = [], opts = {}) {
    return new Promise((resolve) => {
        const timeoutMs = typeof opts.timeout === 'number' ? opts.timeout : 15000;
        let child;
        try {
            child = spawnTool(bin, args, Object.assign({ stdio: ['pipe', 'pipe', 'pipe'] }, opts));
        } catch (err) {
            return resolve({
                ok: false,
                code: 1,
                stdout: '',
                stderr: err && err.message ? err.message : String(err)
            });
        }

        let stdout = '';
        let stderr = '';
        let settled = false;
        let timer = null;

        const finish = (ok, code, extraErr) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            resolve({
                ok,
                code,
                stdout,
                stderr: extraErr ? (stderr ? `${stderr}\n${extraErr}` : extraErr) : stderr
            });
        };

        if (timeoutMs > 0) {
            timer = setTimeout(() => {
                try { child.kill('SIGTERM'); } catch (_) {}
                setTimeout(() => {
                    try { child.kill('SIGKILL'); } catch (_) {}
                }, 1000).unref();
                finish(false, 124, `Command timed out after ${timeoutMs}ms`);
            }, timeoutMs);
            if (timer.unref) timer.unref();
        }

        if (child.stdout) {
            child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
        }
        if (child.stderr) {
            child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
        }

        if (child.stdin) {
            child.stdin.on('error', () => {});
            if (opts.input !== undefined && opts.input !== null) {
                child.stdin.end(String(opts.input));
            } else {
                child.stdin.end();
            }
        }

        child.on('error', (err) => {
            finish(false, 1, err && err.message ? err.message : String(err));
        });

        child.on('close', (code) => {
            const exitCode = typeof code === 'number' ? code : 1;
            finish(exitCode === 0, exitCode, null);
        });
    });
}

function firstExisting(candidates) {
    for (const p of candidates) {
        if (p && fs.existsSync(p)) return p;
    }
    return candidates.find(Boolean) || '';
}

function uniquePaths(list) {
    const seen = new Set();
    const out = [];
    for (const item of list) {
        if (!item) continue;
        const resolved = path.resolve(item);
        const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
        if (!seen.has(key)) {
            seen.add(key);
            out.push(resolved);
        }
    }
    return out;
}

function findInDirCaseInsensitive(dir, names) {
    if (!dir || !fs.existsSync(dir)) return '';
    for (const name of names) {
        const direct = path.join(dir, name);
        if (fs.existsSync(direct)) return direct;
    }
    try {
        const lowerSet = new Set(names.map((n) => n.toLowerCase()));
        for (const entry of fs.readdirSync(dir)) {
            if (lowerSet.has(entry.toLowerCase())) {
                return path.join(dir, entry);
            }
        }
    } catch (_) {
        // ignore
    }
    return '';
}

function hasTizenStudioMarkers(dir) {
    if (!dir || !fs.existsSync(dir)) return false;
    const markers = process.platform === 'win32'
        ? [
            path.join(dir, 'tools', 'ide', 'bin', 'tizen.bat'),
            path.join(dir, 'tools', 'ide', 'bin', 'tizen.exe'),
            path.join(dir, 'tools', 'sdb.exe'),
            path.join(dir, 'package-manager', 'package-manager-cli.bat')
        ]
        : [
            path.join(dir, 'tools', 'ide', 'bin', 'tizen'),
            path.join(dir, 'tools', 'sdb'),
            path.join(dir, 'package-manager', 'package-manager-cli.bin')
        ];
    return markers.some((m) => fs.existsSync(m));
}

function resolveTizenPaths() {
    const home = os.homedir();
    const isWin = process.platform === 'win32';
    const isMac = process.platform === 'darwin';

    const studioCandidates = uniquePaths([
        process.env.TIZEN_STUDIO_DIR,
        ...(isWin
            ? [
                'C:\\tizen-studio',
                path.join(home, 'tizen-studio'),
                'D:\\tizen-studio',
                process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'tizen-studio') : ''
            ]
            : isMac
                ? [path.join(home, 'tizen-studio'), '/Applications/tizen-studio']
                : [path.join(home, 'tizen-studio'), '/opt/tizen-studio'])
    ]);

    let tizenStudioDir = studioCandidates.find(hasTizenStudioMarkers)
        || studioCandidates.find((d) => fs.existsSync(d))
        || studioCandidates[0]
        || path.join(home, 'tizen-studio');

    // If user specified TIZEN_BIN or SDB_BIN explicitly, infer studio dir when default doesn't exist
    if (!hasTizenStudioMarkers(tizenStudioDir)) {
        if (process.env.TIZEN_BIN && fs.existsSync(process.env.TIZEN_BIN)) {
            tizenStudioDir = path.resolve(path.dirname(process.env.TIZEN_BIN), '../../..');
        } else if (process.env.SDB_BIN && fs.existsSync(process.env.SDB_BIN)) {
            tizenStudioDir = path.resolve(path.dirname(process.env.SDB_BIN), '..');
        }
    }

    const dataCandidates = uniquePaths([
        process.env.TIZEN_DATA_DIR,
        ...(isWin
            ? [
                'C:\\tizen-studio-data',
                path.join(home, 'tizen-studio-data'),
                'D:\\tizen-studio-data',
                process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'tizen-studio-data') : ''
            ]
            : [path.join(home, 'tizen-studio-data')])
    ]);

    const tizenDataDir = dataCandidates.find((d) => fs.existsSync(path.join(d, 'profile', 'profiles.xml')))
        || dataCandidates.find((d) => fs.existsSync(d))
        || dataCandidates[0]
        || path.join(home, 'tizen-studio-data');

    const tizenBin = process.env.TIZEN_BIN
        ? path.resolve(process.env.TIZEN_BIN)
        : firstExisting(
            isWin
                ? [
                    path.join(tizenStudioDir, 'tools', 'ide', 'bin', 'tizen.bat'),
                    path.join(tizenStudioDir, 'tools', 'ide', 'bin', 'tizen.exe')
                ]
                : [path.join(tizenStudioDir, 'tools', 'ide', 'bin', 'tizen')]
        );

    const sdbBin = process.env.SDB_BIN
        ? path.resolve(process.env.SDB_BIN)
        : path.join(tizenStudioDir, 'tools', isWin ? 'sdb.exe' : 'sdb');

    const certMgrDir = path.join(tizenStudioDir, 'tools', 'certificate-manager');
    let certMgrBin = '';
    if (isWin) {
        certMgrBin = findInDirCaseInsensitive(certMgrDir, [
            'Certificate-Manager.exe',
            'certificate-manager.exe',
            'Certificate-Manager.bat',
            'certificate-manager.bat'
        ]) || path.join(certMgrDir, 'Certificate-Manager.exe');
    } else if (isMac) {
        certMgrBin = findInDirCaseInsensitive(certMgrDir, [
            'Certificate-manager.app',
            'certificate-manager.app',
            'certificate-manager'
        ]) || path.join(certMgrDir, 'Certificate-manager.app');
    } else {
        certMgrBin = findInDirCaseInsensitive(certMgrDir, [
            'certificate-manager',
            'certificate-manager.sh'
        ]) || path.join(certMgrDir, 'certificate-manager');
    }

    const pkgMgrDir = path.join(tizenStudioDir, 'package-manager');
    const pkgMgrCli = isWin
        ? firstExisting([
            path.join(pkgMgrDir, 'package-manager-cli.bat'),
            path.join(pkgMgrDir, 'package-manager-cli.exe')
        ])
        : firstExisting([
            path.join(pkgMgrDir, 'package-manager-cli.bin'),
            path.join(pkgMgrDir, 'package-manager-cli')
        ]);

    const pkgMgrGui = isWin
        ? firstExisting([
            path.join(pkgMgrDir, 'package-manager.exe'),
            path.join(pkgMgrDir, 'package-manager.bat')
        ])
        : isMac
            ? firstExisting([
                path.join(pkgMgrDir, 'package-manager.app'),
                path.join(pkgMgrDir, 'package-manager.bin')
            ])
            : firstExisting([
                path.join(pkgMgrDir, 'package-manager.bin'),
                path.join(pkgMgrDir, 'package-manager')
            ]);

    const profilesXml = process.env.TIZEN_PROFILES_XML
        ? path.resolve(process.env.TIZEN_PROFILES_XML)
        : path.join(tizenDataDir, 'profile', 'profiles.xml');

    return {
        tizenStudioDir,
        tizenDataDir,
        tizenBin,
        sdbBin,
        certMgrBin,
        pkgMgrCli,
        pkgMgrGui,
        profilesXml,
        hasTizen: Boolean(tizenBin && fs.existsSync(tizenBin)),
        hasSdb: Boolean(sdbBin && fs.existsSync(sdbBin)),
        hasCertMgr: Boolean(certMgrBin && fs.existsSync(certMgrBin)),
        hasPkgMgr: Boolean((pkgMgrCli && fs.existsSync(pkgMgrCli)) || (pkgMgrGui && fs.existsSync(pkgMgrGui)))
    };
}

function decodeXmlEntities(str) {
    return String(str || '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'");
}

function parseXmlAttributes(attrText) {
    const attrs = {};
    const re = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let m;
    while ((m = re.exec(attrText)) !== null) {
        attrs[m[1].toLowerCase()] = decodeXmlEntities(m[2] !== undefined ? m[2] : m[3]);
    }
    return attrs;
}

function parseProfilesXml(xmlPath) {
    const result = {
        active: '',
        profiles: []
    };
    if (!xmlPath || !fs.existsSync(xmlPath)) {
        return result;
    }
    try {
        const xml = fs.readFileSync(xmlPath, 'utf8');
        const rootMatch = xml.match(/<profiles\b([^>]*)>/i);
        if (rootMatch) {
            const rootAttrs = parseXmlAttributes(rootMatch[1]);
            result.active = rootAttrs.active || '';
        }

        const profileRe = /<profile\b([^>]*)>([\s\S]*?)<\/profile>/gi;
        let pm;
        while ((pm = profileRe.exec(xml)) !== null) {
            const pAttrs = parseXmlAttributes(pm[1]);
            const name = pAttrs.name || '';
            if (!name) continue;

            const block = pm[2];
            let authorCert = '';
            let distributorCert = '';

            const itemRe = /<profileitem\b([^>]*)\/?\s*>/gi;
            let im;
            while ((im = itemRe.exec(block)) !== null) {
                const iAttrs = parseXmlAttributes(im[1]);
                const dist = String(iAttrs.distributor || '').trim();
                const key = (iAttrs.key || '').trim();
                if (dist === '0' && key) {
                    authorCert = key;
                } else if (dist === '1' && key) {
                    distributorCert = key;
                }
            }

            const authorExists = Boolean(authorCert && fs.existsSync(authorCert));
            const distributorExists = Boolean(distributorCert && fs.existsSync(distributorCert));
            const isSamsungDistributor = Boolean(distributorCert && /SamsungCertificate/i.test(distributorCert));
            const ready = Boolean(authorExists && distributorExists && isSamsungDistributor);

            result.profiles.push({
                name,
                active: name === result.active,
                authorCert,
                distributorCert,
                authorExists,
                distributorExists,
                isSamsungDistributor,
                ready
            });
        }
    } catch (_) {
        // ignore parse errors
    }
    return result;
}

function scanOrphanedSamsungCerts() {
    const home = os.homedir();
    const baseDirs = uniquePaths([
        path.join(home, 'SamsungCertificate'),
        ...(process.platform === 'win32' ? ['C:\\SamsungCertificate', 'D:\\SamsungCertificate'] : [])
    ]);

    const found = [];
    const seenFolders = new Set();

    for (const baseDir of baseDirs) {
        if (!fs.existsSync(baseDir)) continue;
        let entries;
        try {
            entries = fs.readdirSync(baseDir, { withFileTypes: true });
        } catch (_) {
            continue;
        }
        for (const ent of entries) {
            if (!ent.isDirectory()) continue;
            const folderPath = path.join(baseDir, ent.name);
            const key = process.platform === 'win32' ? folderPath.toLowerCase() : folderPath;
            if (seenFolders.has(key)) continue;
            seenFolders.add(key);

            let files = [];
            try {
                files = fs.readdirSync(folderPath);
            } catch (_) {
                continue;
            }
            const hasAuthor = files.some((f) => /^author.*\.p12$/i.test(f));
            const hasDistributor = files.some((f) => /^distributor.*\.p12$/i.test(f));
            if (hasAuthor || hasDistributor) {
                found.push({
                    folder: ent.name,
                    path: folderPath,
                    hasAuthor,
                    hasDistributor
                });
            }
        }
    }

    return found;
}

function getSecurityProfiles() {
    const paths = resolveTizenPaths();
    const parsed = parseProfilesXml(paths.profilesXml);
    const orphanedCerts = scanOrphanedSamsungCerts();

    const activeProfileInfo = parsed.profiles.find((p) => p.active)
        || parsed.profiles[0]
        || null;
    const activeProfile = activeProfileInfo ? activeProfileInfo.name : (parsed.active || '');

    return {
        profiles: parsed.profiles,
        activeProfile,
        activeProfileInfo,
        isSamsungDistributor: Boolean(activeProfileInfo && activeProfileInfo.isSamsungDistributor),
        certReady: Boolean(activeProfileInfo && activeProfileInfo.ready),
        distributorCert: (activeProfileInfo && activeProfileInfo.distributorCert) || '',
        profilesXml: paths.profilesXml,
        orphanedCerts
    };
}

function readZipEntries(zipPath) {
    if (!zipPath || !fs.existsSync(zipPath)) return null;
    let buf;
    try {
        buf = fs.readFileSync(zipPath);
    } catch (_) {
        return null;
    }
    if (buf.length < 22) return null;

    // Locate End of Central Directory (EOCD) record signature 0x06054b50
    const minOffset = Math.max(0, buf.length - 65557);
    let eocdOffset = -1;
    for (let i = buf.length - 22; i >= minOffset; i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) {
            const commentLen = buf.readUInt16LE(i + 20);
            if (i + 22 + commentLen === buf.length) {
                eocdOffset = i;
                break;
            }
        }
    }
    if (eocdOffset < 0) return null;

    const totalEntries = buf.readUInt16LE(eocdOffset + 10);
    const cdSize = buf.readUInt32LE(eocdOffset + 12);
    const cdOffset = buf.readUInt32LE(eocdOffset + 16);
    if (cdOffset + cdSize > buf.length) return null;

    const entries = [];
    let offset = cdOffset;
    const cdEnd = cdOffset + cdSize;
    for (let i = 0; i < totalEntries && offset + 46 <= cdEnd; i++) {
        if (buf.readUInt32LE(offset) !== 0x02014b50) {
            return null;
        }
        const nameLen = buf.readUInt16LE(offset + 28);
        const extraLen = buf.readUInt16LE(offset + 30);
        const commentLen = buf.readUInt16LE(offset + 32);
        const nameStart = offset + 46;
        const nameEnd = nameStart + nameLen;
        if (nameEnd > buf.length) return null;
        entries.push(buf.slice(nameStart, nameEnd).toString('utf8'));
        offset = nameEnd + extraLen + commentLen;
    }

    return entries;
}

function inspectWgt(wgtPath) {
    const targetPath = wgtPath || path.join(ROOT_DIR, 'release', 'YouTubePremium.wgt');
    if (!fs.existsSync(targetPath)) {
        return {
            exists: false,
            path: targetPath,
            size: 0,
            hasAuthorSig: false,
            hasDistributorSig: false,
            signed: false
        };
    }

    let size = 0;
    try {
        size = fs.statSync(targetPath).size;
    } catch (_) {
        size = 0;
    }

    const entries = readZipEntries(targetPath) || [];
    const hasAuthorSig = entries.includes('author-signature.xml');
    const hasDistributorSig = entries.includes('signature1.xml');

    return {
        exists: true,
        path: targetPath,
        size,
        hasAuthorSig,
        hasDistributorSig,
        signed: hasAuthorSig && hasDistributorSig
    };
}

function readOtaManifest() {
    const manifestPath = path.join(ROOT_DIR, 'ota', 'version.json');
    if (!fs.existsSync(manifestPath)) return null;
    try {
        return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch (_) {
        return null;
    }
}

function inspectEnvironment() {
    const paths = resolveTizenPaths();
    const sec = getSecurityProfiles();
    const wgt = inspectWgt(path.join(ROOT_DIR, 'release', 'YouTubePremium.wgt'));
    const ota = readOtaManifest();
    const platform = process.platform;
    const isWindows = platform === 'win32';
    const isMac = platform === 'darwin';
    const osLabel = isWindows ? 'Windows' : (isMac ? 'macOS' : 'Linux');

    const issues = [];
    if (!paths.hasTizen) {
        issues.push(
            isWindows
                ? 'Chưa tìm thấy Tizen Studio CLI (tizen.bat). Hãy chạy setup-windows.bat hoặc cài Tizen Studio vào C:\\tizen-studio.'
                : 'Chưa tìm thấy Tizen Studio CLI (tizen). Hãy cài Tizen Studio vào ~/tizen-studio hoặc cấu hình TIZEN_STUDIO_DIR.'
        );
    }
    if (!paths.hasSdb) {
        issues.push('Chưa tìm thấy công cụ SDB để kết nối và lấy DUID TV Samsung.');
    }
    if (!paths.hasCertMgr) {
        issues.push('Chưa cài Certificate Manager / Samsung Certificate Extension. Bấm "Cài Samsung Cert Ext" để cài tự động.');
    }

    if (sec.profiles.length === 0) {
        if (sec.orphanedCerts.length > 0) {
            const summary = sec.orphanedCerts
                .map((c) => {
                    const missing = [];
                    if (!c.hasAuthor) missing.push('author.p12');
                    if (!c.hasDistributor) missing.push('distributor.p12');
                    return missing.length ? `${c.folder} (thiếu ${missing.join(', ')})` : c.folder;
                })
                .join(', ');
            issues.push(
                `Chưa có Security Profile trong profiles.xml (phát hiện thư mục chứng chỉ: ${summary}). Hãy mở Certificate Manager để tạo lại Samsung Certificate Profile gồm Author + Distributor (có DUID TV).`
            );
        } else {
            issues.push('Chưa có Samsung Certificate Profile trong profiles.xml. Hãy mở Certificate Manager để tạo profile (Author + Distributor với DUID TV).');
        }
    } else if (!sec.certReady && sec.activeProfileInfo) {
        const p = sec.activeProfileInfo;
        const reasons = [];
        if (!p.authorExists) reasons.push('thiếu author.p12');
        if (!p.distributorExists) reasons.push('thiếu distributor.p12');
        if (p.distributorExists && !p.isSamsungDistributor) reasons.push('chưa dùng Samsung Distributor Certificate');
        issues.push(
            `Profile '${p.name}' chưa sẵn sàng cài TV (${reasons.join(', ') || 'chưa hợp lệ'}). Hãy mở Certificate Manager để bổ sung DUID TV vào Distributor Certificate.`
        );
    }

    if (wgt.exists && !wgt.signed) {
        issues.push('File release/YouTubePremium.wgt hiện tại CHƯA ĐƯỢC KÝ (thiếu author-signature.xml / signature1.xml) và sẽ bị TV Samsung từ chối cài đặt.');
    }

    return Object.assign(
        {
            platform,
            osLabel,
            isWindows,
            isMac,
            nodeVersion: process.version
        },
        paths,
        sec,
        {
            wgt,
            ota,
            issues
        }
    );
}

function tryClipboardCmd(bin, args, text) {
    return new Promise((resolve) => {
        let child;
        try {
            child = spawn(bin, args, { stdio: ['pipe', 'ignore', 'ignore'], shell: false, windowsHide: true });
        } catch (_) {
            return resolve(false);
        }
        let settled = false;
        const done = (ok) => {
            if (settled) return;
            settled = true;
            resolve(ok);
        };
        child.on('error', () => done(false));
        child.on('close', (code) => done(code === 0));
        if (child.stdin) {
            child.stdin.on('error', () => {});
            child.stdin.end(String(text));
        }
    });
}

async function copyToClipboard(text) {
    if (text === undefined || text === null || String(text).length === 0) {
        return false;
    }
    const str = String(text);
    if (process.platform === 'win32') {
        return tryClipboardCmd('clip', [], str);
    }
    if (process.platform === 'darwin') {
        return tryClipboardCmd('pbcopy', [], str);
    }
    if (await tryClipboardCmd('wl-copy', [], str)) return true;
    if (await tryClipboardCmd('xclip', ['-selection', 'clipboard'], str)) return true;
    if (await tryClipboardCmd('xsel', ['--clipboard', '--input'], str)) return true;
    return false;
}

function openExternal(target) {
    if (!target || typeof target !== 'string') return false;
    try {
        let child;
        if (process.platform === 'win32') {
            const comspec = process.env.ComSpec || 'cmd.exe';
            const cleanTarget = target.replace(/[\r\n\0"]/g, '');
            child = spawn(
                comspec,
                ['/d', '/s', '/c', `"start "" "${cleanTarget}""`],
                { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true }
            );
        } else if (process.platform === 'darwin') {
            child = spawn('open', [target], { detached: true, stdio: 'ignore' });
        } else {
            child = spawn('xdg-open', [target], { detached: true, stdio: 'ignore' });
        }
        child.on('error', () => {});
        child.unref();
        return true;
    } catch (_) {
        return false;
    }
}

function launchGuiTool(toolPath, notFoundMsg) {
    if (!toolPath || !fs.existsSync(toolPath)) {
        return { ok: false, path: toolPath || '', error: notFoundMsg };
    }
    try {
        if (process.platform === 'darwin' && /\.app$/i.test(toolPath)) {
            const ok = openExternal(toolPath);
            return { ok, path: toolPath, error: ok ? null : `Không thể mở ${toolPath}` };
        }
        const cwd = path.dirname(toolPath);
        const child = isWinBatchFile(toolPath)
            ? spawnTool(toolPath, [], { detached: true, stdio: 'ignore', cwd })
            : spawn(toolPath, [], { detached: true, stdio: 'ignore', cwd, shell: false });
        child.on('error', () => {});
        child.unref();
        return { ok: true, path: toolPath, error: null };
    } catch (err) {
        return { ok: false, path: toolPath, error: err && err.message ? err.message : String(err) };
    }
}

function openCertManager() {
    const paths = resolveTizenPaths();
    return launchGuiTool(
        paths.certMgrBin,
        'Không tìm thấy Certificate Manager. Hãy cài đặt Samsung Certificate Extension trong Tizen Studio.'
    );
}

function openPackageManager() {
    const paths = resolveTizenPaths();
    return launchGuiTool(
        paths.pkgMgrGui,
        'Không tìm thấy Tizen Package Manager. Hãy kiểm tra cài đặt Tizen Studio.'
    );
}

function findExecutableInPath(names) {
    const pathEnv = process.env.PATH || '';
    const dirs = pathEnv.split(path.delimiter).filter(Boolean);
    for (const name of names) {
        for (const dir of dirs) {
            const full = path.join(dir, name);
            if (fs.existsSync(full)) return full;
        }
    }
    return '';
}

function findChromeBinary() {
    if (process.platform === 'darwin') {
        const home = os.homedir();
        const macCandidates = [
            { bin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', name: 'Google Chrome' },
            { bin: path.join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'), name: 'Google Chrome' },
            { bin: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', name: 'Microsoft Edge' },
            { bin: '/Applications/Chromium.app/Contents/MacOS/Chromium', name: 'Chromium' }
        ];
        return macCandidates.find((c) => fs.existsSync(c.bin)) || null;
    }

    if (process.platform === 'win32') {
        const roots = uniquePaths([
            process.env.PROGRAMFILES,
            process.env['PROGRAMFILES(X86)'],
            process.env.LOCALAPPDATA,
            'C:\\Program Files',
            'C:\\Program Files (x86)'
        ]);
        const winCandidates = [];
        for (const r of roots) {
            winCandidates.push({ bin: path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'), name: 'Google Chrome' });
        }
        for (const r of roots) {
            winCandidates.push({ bin: path.join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), name: 'Microsoft Edge' });
        }
        for (const r of roots) {
            winCandidates.push({ bin: path.join(r, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'), name: 'Brave' });
        }
        return winCandidates.find((c) => fs.existsSync(c.bin)) || null;
    }

    const linuxSpecs = [
        { names: ['google-chrome', 'google-chrome-stable'], name: 'Google Chrome' },
        { names: ['chromium', 'chromium-browser'], name: 'Chromium' },
        { names: ['microsoft-edge', 'microsoft-edge-stable'], name: 'Microsoft Edge' }
    ];
    for (const spec of linuxSpecs) {
        const found = findExecutableInPath(spec.names);
        if (found) return { bin: found, name: spec.name };
    }
    return null;
}

const VIRTUAL_IFACE_RE = /(vethernet|wsl|hyper-v|docker|^br-|^veth|^vmnet|^vbox|^utun|^tun\d|^tap\d|tailscale|zerotier|wireguard|^wg\d|^awdl|^llw|^bridge|^lo$|loopback|npcap|virtualbox|vmware|nordlynx|hamachi)/i;

function isPrivateLanIp(ip) {
    if (ip.startsWith('192.168.') || ip.startsWith('10.')) return true;
    const m = ip.match(/^172\.(\d+)\./);
    if (m) {
        const second = Number(m[1]);
        return second >= 16 && second <= 31;
    }
    return false;
}

function scoreInterface(name, ip) {
    let score = 20;
    if (/^(en0|wi-?fi|wireless|wlan\d*|wlp\w*)$/i.test(name) || /wi-?fi|wireless/i.test(name)) {
        score = 0;
    } else if (/^(ethernet|en\d+|eth\d+|enp\w*)$/i.test(name) || /ethernet/i.test(name)) {
        score = 5;
    }
    if (!isPrivateLanIp(ip)) {
        score += 10;
    }
    return score;
}

function getLocalNetworkInfo() {
    const ifaces = os.networkInterfaces();
    const candidates = [];

    for (const [name, addrs] of Object.entries(ifaces || {})) {
        if (VIRTUAL_IFACE_RE.test(name)) continue;
        for (const info of addrs || []) {
            const isV4 = info.family === 'IPv4' || info.family === 4;
            if (!isV4 || info.internal) continue;
            if (!info.address || info.address.startsWith('169.254.')) continue;

            const parts = info.address.split('.');
            if (parts.length !== 4) continue;
            const subnet = `${parts[0]}.${parts[1]}.${parts[2]}`;
            candidates.push({
                iface: name,
                ip: info.address,
                subnet,
                netmask: info.netmask || '255.255.255.0',
                cidr: info.cidr || `${info.address}/24`,
                priority: scoreInterface(name, info.address)
            });
        }
    }

    candidates.sort((a, b) => a.priority - b.priority || a.iface.localeCompare(b.iface));

    return {
        primary: candidates[0] || null,
        interfaces: candidates
    };
}

module.exports = {
    ROOT_DIR,
    isValidIpv4,
    isValidProfileName,
    spawnTool,
    execTool,
    resolveTizenPaths,
    parseProfilesXml,
    getSecurityProfiles,
    readZipEntries,
    inspectWgt,
    inspectEnvironment,
    copyToClipboard,
    openExternal,
    openCertManager,
    openPackageManager,
    findChromeBinary,
    getLocalNetworkInfo
};
