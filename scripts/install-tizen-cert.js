#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const {
    resolveTizenPaths,
    inspectEnvironment,
    getSecurityProfiles,
    spawnTool,
    execTool,
    openExternal,
    openCertManager
} = require('./lib/tizen-env');

const TIZEN_DOWNLOAD_URL = 'https://developer.tizen.org/development/tizen-studio/download';

function parseArgs(argv) {
    const flags = {
        check: false,
        openManager: false,
        openDownload: false,
        skipTvExt: false,
        help: false
    };
    for (const arg of argv) {
        if (arg === '--check' || arg === '-c') {
            flags.check = true;
        } else if (arg === '--open-manager' || arg === '--open') {
            flags.openManager = true;
        } else if (arg === '--open-download') {
            flags.openDownload = true;
        } else if (arg === '--skip-tv-ext') {
            flags.skipTvExt = true;
        } else if (arg === '-h' || arg === '--help') {
            flags.help = true;
        } else {
            console.error(`[LỖI] Tham số không hợp lệ: ${arg}`);
            console.error('Chạy `node scripts/install-tizen-cert.js --help` để xem hướng dẫn.');
            process.exit(1);
        }
    }
    return flags;
}

function printHelp() {
    console.log([
        'Công cụ kiểm tra & cài đặt Samsung Certificate Extension / Tizen TV SDK (Windows, macOS, Linux)',
        '',
        'Cách dùng:',
        '  node scripts/install-tizen-cert.js [tùy chọn]',
        '',
        'Tùy chọn:',
        '  --check           Chỉ kiểm tra trạng thái các gói & chứng chỉ (không cài đặt)',
        '  --open-manager    Mở Tizen Certificate Manager ngay sau khi hoàn tất',
        '  --open-download   Mở trang tải Tizen Studio nếu máy chưa cài Tizen Studio',
        '  --skip-tv-ext     Bỏ qua gói TV Extensions (chỉ cài WebCLI/SDB + Cert Manager + Samsung Cert Ext)',
        '  -h, --help        Hiển thị hướng dẫn này'
    ].join('\n'));
}

function parseLocalInstalledPackages(tizenStudioDir) {
    const installed = new Map();
    if (!tizenStudioDir) return installed;

    const infoDir = path.join(tizenStudioDir, '.info');
    if (fs.existsSync(infoDir)) {
        try {
            for (const entry of fs.readdirSync(infoDir, { withFileTypes: true })) {
                if (entry.isDirectory()) {
                    installed.set(entry.name.toLowerCase(), {
                        name: entry.name,
                        label: '',
                        version: ''
                    });
                }
            }
        } catch (_) {
            // ignore
        }
    }

    const listPath = path.join(infoDir, 'installedpackage.list');
    if (!fs.existsSync(listPath)) return installed;

    try {
        const raw = fs.readFileSync(listPath, 'utf8');
        let current = null;
        for (const rawLine of raw.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line) {
                if (current && current.name) {
                    installed.set(current.name.toLowerCase(), current);
                }
                current = null;
                continue;
            }
            const pkgMatch = line.match(/^Package\s*:\s*(.+)$/i);
            if (pkgMatch) {
                if (current && current.name) {
                    installed.set(current.name.toLowerCase(), current);
                }
                current = { name: pkgMatch[1].trim(), label: '', version: '' };
                continue;
            }
            if (!current) continue;
            const labelMatch = line.match(/^Label\s*:\s*(.+)$/i);
            if (labelMatch) {
                current.label = labelMatch[1].trim();
                continue;
            }
            const verMatch = line.match(/^Version\s*:\s*(.+)$/i);
            if (verMatch) {
                current.version = verMatch[1].trim();
            }
        }
        if (current && current.name) {
            installed.set(current.name.toLowerCase(), current);
        }
    } catch (_) {
        // ignore parse errors
    }

    return installed;
}

function hasLocalSamsungCertExt(localPkgs) {
    if (localPkgs.has('cert-add-on') || localPkgs.has('samsung-certificate-extension')) {
        return true;
    }
    for (const pkg of localPkgs.values()) {
        if (/samsung\s*certificate\s*extension/i.test(pkg.label || '') || /cert[-_]?add[-_]?on|samsung.*cert/i.test(pkg.name || '')) {
            return true;
        }
    }
    return false;
}

function parseShowPkgsOutput(output) {
    const rows = [];
    for (const rawLine of String(output || '').split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        if (/^(status|display|package manager|---)/i.test(line)) continue;

        let cols = rawLine.split('\t').map((c) => c.trim()).filter((c) => c.length > 0);
        if (cols.length < 2) {
            cols = line.split(/\s{2,}/).map((c) => c.trim()).filter((c) => c.length > 0);
        }
        if (cols.length < 2) continue;

        const status = cols[0].toLowerCase();
        if (status !== 'i' && status !== 'ni') continue;

        rows.push({
            installed: status === 'i',
            status,
            name: cols[1],
            version: cols[2] || '',
            component: cols.slice(3).join(' ')
        });
    }
    return rows;
}

function parseExtraListOutput(output) {
    const extras = [];
    let cur = null;

    const pushCur = () => {
        if (cur && cur.index) {
            extras.push(cur);
        }
        cur = null;
    };

    for (const rawLine of String(output || '').split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) {
            pushCur();
            continue;
        }
        const m = line.match(/^([A-Za-z]+)\s*:\s*(.*)$/);
        if (!m) continue;
        const key = m[1].toLowerCase();
        const val = m[2].trim();
        if (key === 'index') {
            pushCur();
            cur = { index: val, name: '', repository: '', activate: false, isDefault: false };
        } else if (cur) {
            if (key === 'name') cur.name = val;
            else if (key === 'repository') cur.repository = val;
            else if (key === 'activate') cur.activate = /^true$/i.test(val);
            else if (key === 'default') cur.isDefault = /^true$/i.test(val);
        }
    }
    pushCur();
    return extras;
}

function runStreamingTool(bin, args, opts = {}) {
    return new Promise((resolve) => {
        let child;
        try {
            child = spawnTool(bin, args, Object.assign({ stdio: ['pipe', 'pipe', 'pipe'] }, opts));
        } catch (err) {
            const msg = err && err.message ? err.message : String(err);
            console.error(`[LỖI] Không thể chạy ${bin}: ${msg}`);
            return resolve({ ok: false, code: 1, stdout: '', stderr: msg });
        }

        let stdout = '';
        let stderr = '';
        let settled = false;
        const timeoutMs = typeof opts.timeout === 'number' ? opts.timeout : 600000;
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
                finish(false, 124, `Lệnh quá thời gian chờ (${Math.round(timeoutMs / 1000)}s)`);
            }, timeoutMs);
            if (timer.unref) timer.unref();
        }

        if (child.stdout) {
            child.stdout.on('data', (chunk) => {
                const text = chunk.toString('utf8');
                stdout += text;
                process.stdout.write(text);
            });
        }
        if (child.stderr) {
            child.stderr.on('data', (chunk) => {
                const text = chunk.toString('utf8');
                stderr += text;
                process.stderr.write(text);
            });
        }
        if (child.stdin) {
            child.stdin.on('error', () => {});
            child.stdin.end();
        }

        child.on('error', (err) => {
            const msg = err && err.message ? err.message : String(err);
            console.error(`[LỖI] ${msg}`);
            finish(false, 1, msg);
        });
        child.on('close', (code) => {
            const exitCode = typeof code === 'number' ? code : 1;
            finish(exitCode === 0, exitCode, null);
        });
    });
}

function discoverTargets(rows, localPkgs, paths, skipTvExt) {
    const findRow = (pred) => rows.find(pred) || null;

    // 1. SDB / WebCLI
    const sdbRow = findRow((r) => /^sdb$/i.test(r.name)) || findRow((r) => /^webcli$/i.test(r.name));
    const sdbInstalled = Boolean(
        (paths.hasSdb && paths.hasTizen) ||
        (sdbRow && sdbRow.installed) ||
        (localPkgs.has('sdb') && (localPkgs.has('webcli') || localPkgs.has('new-web-cli')))
    );

    // 2. Certificate Manager
    const certMgrRow = findRow((r) => /^certificate[-_]?manager$/i.test(r.name) || /^certificate\s+manager$/i.test(r.component));
    const certMgrInstalled = Boolean(
        paths.hasCertMgr ||
        (certMgrRow && certMgrRow.installed)
    );

    // 3. Samsung Certificate Extension
    const samsungCertRow = findRow((r) =>
        /samsung[-_]?cert|samsungcertificate|^cert[-_]?add[-_]?on$/i.test(r.name) ||
        /samsung\s+certificate\s+extension/i.test(r.component)
    );
    const samsungCertInstalled = Boolean(
        hasLocalSamsungCertExt(localPkgs) ||
        (samsungCertRow && samsungCertRow.installed)
    );

    // 4. TV Extensions (prefer lightweight WebAppDevelopment sub-package to avoid multi-GB emulator)
    const tvWebRow = findRow((r) => /^tv[-_]?samsung[-_]?public[-_]?webappdevelopment$/i.test(r.name));
    const tvPublicRow = findRow((r) => /^tv[-_]?samsung[-_]?public$/i.test(r.name));
    const tvGenericRow = findRow((r) =>
        !/emulator/i.test(r.name) &&
        (/tizen[-_]?tv[-_]?extension|tv[-_]?samsung/i.test(r.name) || /tv\s+extensions?/i.test(r.component))
    );
    const tvRow = tvWebRow || tvPublicRow || tvGenericRow;
    const tvInstalled = Boolean(
        (tvWebRow && tvWebRow.installed) ||
        (tvPublicRow && tvPublicRow.installed) ||
        (tvGenericRow && tvGenericRow.installed) ||
        Array.from(localPkgs.keys()).some((k) => /tv[-_]?samsung|tv[-_]?extension/i.test(k))
    );

    const targets = [
        {
            id: 'webcli-sdb',
            label: 'Tizen Web CLI & SDB',
            pkgName: sdbRow ? sdbRow.name : 'WebCLI',
            installed: sdbInstalled,
            required: true,
            detail: sdbInstalled
                ? `tizen=${paths.hasTizen ? 'OK' : 'thiếu'}, sdb=${paths.hasSdb ? 'OK' : 'thiếu'}`
                : 'Cần để đóng gói .wgt và kết nối SDB tới TV'
        },
        {
            id: 'cert-manager',
            label: 'Certificate Manager',
            pkgName: certMgrRow ? certMgrRow.name : 'Certificate-Manager',
            installed: certMgrInstalled,
            required: true,
            detail: paths.hasCertMgr ? paths.certMgrBin : 'Công cụ tạo & quản lý hồ sơ chứng chỉ'
        },
        {
            id: 'samsung-cert-ext',
            label: 'Samsung Certificate Extension',
            pkgName: samsungCertRow ? samsungCertRow.name : 'cert-add-on',
            installed: samsungCertInstalled,
            required: true,
            detail: samsungCertInstalled
                ? (localPkgs.get('cert-add-on') ? `cert-add-on v${localPkgs.get('cert-add-on').version || '?'}` : 'Đã cài')
                : 'Bắt buộc để tạo chứng chỉ Samsung TV (Distributor + DUID)'
        }
    ];

    if (!skipTvExt) {
        targets.push({
            id: 'tv-extensions',
            label: 'Samsung TV Extensions',
            pkgName: tvRow ? tvRow.name : 'TV-SAMSUNG-Public-WebAppDevelopment',
            installed: tvInstalled,
            required: false,
            detail: tvRow ? `${tvRow.name} (${tvRow.component || tvRow.version || 'TV SDK'})` : 'Tiện ích mở rộng cho Samsung Smart TV'
        });
    }

    return targets;
}

function printMissingTizenInstructions(openDownload) {
    const isWin = process.platform === 'win32';
    console.error('');
    console.error('❌ Không tìm thấy Tizen Studio (package-manager-cli) trên máy tính.');
    console.error('');
    if (isWin) {
        console.error('Cách cài đặt nhanh trên Windows:');
        console.error('  1) Khuyên dùng: Chạy file setup-windows.bat ở thư mục gốc dự án để tải & cài tự động.');
        console.error(`  2) Hoặc tải thủ công Tizen Studio Web CLI tại: ${TIZEN_DOWNLOAD_URL}`);
        console.error('     và cài đặt vào thư mục mặc định C:\\tizen-studio.');
    } else {
        console.error('Cách cài đặt trên macOS / Linux:');
        console.error(`  1) Tải Tizen Studio Web CLI tại: ${TIZEN_DOWNLOAD_URL}`);
        console.error('  2) Cài đặt vào thư mục mặc định ~/tizen-studio (hoặc đặt biến môi trường TIZEN_STUDIO_DIR).');
    }
    console.error('  3) Sau khi cài xong, chạy lại: node scripts/install-tizen-cert.js');
    console.error('');

    if (openDownload) {
        console.log(`==> Đang mở trang tải Tizen Studio: ${TIZEN_DOWNLOAD_URL}`);
        openExternal(TIZEN_DOWNLOAD_URL);
    }
}

function printCertProfileSummary() {
    const sec = getSecurityProfiles();
    console.log('');
    console.log('==> Trạng thái Samsung Certificate Profile:');
    console.log(`    File profiles.xml : ${sec.profilesXml}`);
    if (sec.certReady && sec.activeProfileInfo) {
        console.log(`    [OK] Profile '${sec.activeProfileInfo.name}' đã đầy đủ Author + Samsung Distributor Certificate.`);
    } else if (sec.profiles.length > 0 && sec.activeProfileInfo) {
        const p = sec.activeProfileInfo;
        console.log(`    [CHƯA ĐỦ] Profile '${p.name}': author.p12=${p.authorExists ? 'OK' : 'THIẾU'}, distributor.p12=${p.distributorExists ? 'OK' : 'THIẾU'}, Samsung=${p.isSamsungDistributor ? 'OK' : 'KHÔNG'}.`);
    } else {
        console.log('    [CHƯA TẠO] Chưa có Security Profile trong profiles.xml.');
        if (sec.orphanedCerts.length > 0) {
            for (const c of sec.orphanedCerts) {
                console.log(`    - Phát hiện thư mục chứng chỉ cũ '${c.folder}': author.p12=${c.hasAuthor ? 'OK' : 'THIẾU'}, distributor.p12=${c.hasDistributor ? 'OK' : 'THIẾU'}`);
            }
        }
    }

    console.log('');
    console.log('ℹ️  Lưu ý bảo mật & tạo chứng chỉ TV Samsung:');
    console.log('   - Không bao giờ chia sẻ hoặc commit các tệp chứng chỉ riêng (*.p12, *.pri, *.crt, *.key) lên Git.');
    console.log('   - Samsung yêu cầu tự đăng nhập tài khoản Samsung miễn phí và dán DUID của TV trong Certificate Manager');
    console.log('     (1. Chọn Samsung → 2. Chọn TV → 3. Tạo Author Cert → 4. Dán DUID TV vào Distributor Cert).');
}

async function main() {
    const flags = parseArgs(process.argv.slice(2));
    if (flags.help) {
        printHelp();
        process.exit(0);
    }

    const env = inspectEnvironment();
    const paths = resolveTizenPaths();

    console.log(`==> Kiểm tra môi trường Tizen Studio (${env.osLabel}, Node ${env.nodeVersion})`);
    if (!paths.pkgMgrCli || !fs.existsSync(paths.pkgMgrCli)) {
        printMissingTizenInstructions(flags.openDownload);
        process.exit(1);
    }

    console.log(`    Thư mục Tizen Studio : ${paths.tizenStudioDir}`);
    console.log(`    Package Manager CLI  : ${paths.pkgMgrCli}`);

    // Step 1: Check Extension SDK repositories
    console.log('');
    console.log('==> [1/3] Kiểm tra kho Extension SDK (Samsung Certificate Extension & TV SDK)...');
    const extraRes = await execTool(paths.pkgMgrCli, ['extra', '--list', '--detail'], { timeout: 60000 });
    const extras = extraRes.ok ? parseExtraListOutput(extraRes.stdout) : [];
    const certExtra = extras.find((e) => /samsung\s+certificate\s+extension/i.test(e.name));
    const tvExtra = extras.find((e) => /samsung\s+tizen\s+tv|tv\s+extension/i.test(e.name));

    if (certExtra) {
        console.log(`    - Extra #${certExtra.index}: ${certExtra.name} (Activate=${certExtra.activate ? 'true' : 'false'})`);
    }
    if (tvExtra) {
        console.log(`    - Extra #${tvExtra.index}: ${tvExtra.name} (Activate=${tvExtra.activate ? 'true' : 'false'})`);
    }

    if (!flags.check) {
        const toActivate = [certExtra, tvExtra].filter((e) => e && !e.activate);
        for (const ext of toActivate) {
            console.log(`==> Đang kích hoạt kho Extension #${ext.index} (${ext.name})...`);
            await runStreamingTool(paths.pkgMgrCli, ['extra', '-act', ext.index], { timeout: 60000 });
        }
    }

    // Step 2: Query installed & available packages
    console.log('');
    console.log('==> [2/3] Đang truy vấn danh sách gói từ Tizen Package Manager (show-pkgs)...');
    const showRes = await execTool(paths.pkgMgrCli, ['show-pkgs'], { timeout: 120000 });
    if (!showRes.ok && !showRes.stdout) {
        console.error(`[LỖI] Không thể chạy show-pkgs (mã thoát ${showRes.code}).`);
        if (showRes.stderr) console.error(showRes.stderr.trim());
        process.exit(1);
    }

    const rows = parseShowPkgsOutput(showRes.stdout);
    const localPkgs = parseLocalInstalledPackages(paths.tizenStudioDir);
    const targets = discoverTargets(rows, localPkgs, paths, flags.skipTvExt);

    console.log('');
    console.log('==> Trạng thái các thành phần Tizen / Samsung Certificate:');
    for (const t of targets) {
        const tag = (t.installed ? '[ĐÃ CÀI]' : (t.required ? '[THIẾU]' : '[CHƯA CÀI]')).padEnd(10);
        console.log(`    ${tag} ${t.label.padEnd(30)} (${t.pkgName}) — ${t.detail}`);
    }

    if (flags.check) {
        printCertProfileSummary();
        if (flags.openManager) {
            const opened = openCertManager();
            console.log(opened.ok
                ? `==> Đã mở Certificate Manager: ${opened.path}`
                : `[CẢNH BÁO] Không mở được Certificate Manager: ${opened.error}`);
        }
        process.exit(0);
    }

    // Step 3: Install missing packages
    const missing = targets.filter((t) => !t.installed);
    if (missing.length === 0) {
        console.log('');
        console.log('✅ Tất cả thành phần Tizen CLI, Certificate Manager, Samsung Certificate Extension & TV Extensions đã sẵn sàng!');
    } else {
        console.log('');
        console.log(`==> [3/3] Tiến hành cài đặt ${missing.length} gói còn thiếu...`);

        const failedRequired = [];
        const failedOptional = [];

        for (const item of missing) {
            console.log('');
            console.log(`==> Đang cài đặt ${item.label} (${item.pkgName})...`);
            let res = await runStreamingTool(
                paths.pkgMgrCli,
                ['install', '--accept-license', '--no-java-check', item.pkgName],
                { timeout: 600000 }
            );

            let combined = `${res.stdout}\n${res.stderr}`;
            let looksFailed = !res.ok || /cannot find|not found|failed to install|installation failed/i.test(combined);

            if (looksFailed && item.id === 'samsung-cert-ext') {
                const altPkg = /^cert-add-on$/i.test(item.pkgName)
                    ? 'Samsung-Certificate-Extension'
                    : 'cert-add-on';
                console.log(`==> Thử lại tên gói dự phòng cho Samsung Certificate Extension (${altPkg})...`);
                res = await runStreamingTool(
                    paths.pkgMgrCli,
                    ['install', '--accept-license', '--no-java-check', altPkg],
                    { timeout: 600000 }
                );
                combined = `${res.stdout}\n${res.stderr}`;
                looksFailed = !res.ok || /cannot find|not found|failed to install|installation failed/i.test(combined);
            }

            if (looksFailed) {
                if (item.required) {
                    failedRequired.push(item);
                } else {
                    failedOptional.push(item);
                }
                console.error(`[CẢNH BÁO] Cài đặt '${item.pkgName}' không hoàn tất (exit=${res.code}).`);
            } else {
                console.log(`✅ Đã cài xong ${item.label} (${item.pkgName}).`);
            }
        }

        // Re-check local installation state after install commands
        const updatedPaths = resolveTizenPaths();
        const updatedLocal = parseLocalInstalledPackages(updatedPaths.tizenStudioDir);

        if (failedRequired.length > 0) {
            const stillMissing = failedRequired.filter((item) => {
                if (item.id === 'samsung-cert-ext') return !hasLocalSamsungCertExt(updatedLocal);
                if (item.id === 'cert-manager') return !updatedPaths.hasCertMgr;
                if (item.id === 'webcli-sdb') return !(updatedPaths.hasTizen && updatedPaths.hasSdb);
                return true;
            });

            if (stillMissing.length > 0) {
                console.error('');
                console.error('⚠️  Một số gói bắt buộc chưa cài được tự động qua CLI:');
                for (const m of stillMissing) {
                    console.error(`    - ${m.label} (${m.pkgName})`);
                }
                console.error('');
                console.error('Cách cài bổ sung bằng giao diện Package Manager:');
                console.error('  1) Mở Tizen Package Manager (bấm "Mở Package Manager" trên Control Center).');
                console.error('  2) Tab "Main SDK" → cài "Tizen SDK tools" → "Certificate Manager".');
                console.error('  3) Tab "Extension SDK" → bật & bấm Install "Samsung Certificate Extension" và "TV Extensions".');
                printCertProfileSummary();
                process.exit(1);
            }
        }

        if (failedOptional.length > 0) {
            console.log('');
            console.log('ℹ️  Lưu ý: Gói tùy chọn sau chưa cài được (không ảnh hưởng tới việc ký chứng chỉ & cài app lên TV):');
            for (const f of failedOptional) {
                console.log(`    - ${f.label} (${f.pkgName})`);
            }
        }
    }

    printCertProfileSummary();

    if (flags.openManager) {
        console.log('');
        const opened = openCertManager();
        if (opened.ok) {
            console.log(`==> Đã mở Certificate Manager: ${opened.path}`);
        } else {
            console.error(`[CẢNH BÁO] Không mở được Certificate Manager: ${opened.error}`);
        }
    }
}

main().catch((err) => {
    console.error('[LỖI]', err && err.stack ? err.stack : err);
    process.exit(1);
});
