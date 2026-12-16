#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
    ROOT_DIR,
    isValidProfileName,
    spawnTool,
    resolveTizenPaths,
    getSecurityProfiles,
    inspectWgt
} = require('./lib/tizen-env');

const IS_WIN = process.platform === 'win32';
const NPM_BIN = IS_WIN ? 'npm.cmd' : 'npm';
const NPX_BIN = IS_WIN ? 'npx.cmd' : 'npx';
const OTA_URL = 'https://raw.githubusercontent.com/Long23112002/youtube-premium/main/ota/userScript.js';

function parseArgs(argv) {
    let modsOnly = false;
    let allowUnsigned = process.env.YTP_ALLOW_UNSIGNED === '1';

    for (const arg of argv) {
        if (arg === '--mods-only') {
            modsOnly = true;
        } else if (arg === '--allow-unsigned') {
            allowUnsigned = true;
        } else if (arg === '-h' || arg === '--help') {
            console.log('Usage: node scripts/build.js [--mods-only] [--allow-unsigned]');
            console.log('  --mods-only       Build mods/ and sync ota/ manifest only (no Tizen Studio required)');
            console.log('  --allow-unsigned  Allow packaging unsigned .wgt when no Tizen cert profile is configured');
            process.exit(0);
        } else {
            console.error(`ERROR: Unknown option: ${arg}`);
            process.exit(1);
        }
    }

    return { modsOnly, allowUnsigned };
}

function getBuildEnv() {
    const env = Object.assign({}, process.env);
    const existing = env.NODE_OPTIONS || '';
    if (!existing.includes('--dns-result-order=ipv4first')) {
        env.NODE_OPTIONS = `${existing} --dns-result-order=ipv4first`.trim();
    }
    return env;
}

function runInherited(bin, args, cwd) {
    return new Promise((resolve, reject) => {
        const child = spawnTool(bin, args, {
            cwd,
            env: getBuildEnv(),
            stdio: 'inherit'
        });
        child.on('error', (err) => reject(err));
        child.on('close', (code) => {
            if (code === 0) resolve();
            else reject(new Error(`Command failed (${bin} ${args.join(' ')}) with exit code ${code}`));
        });
    });
}

function formatSize(bytes) {
    if (bytes >= 1024 * 1024) {
        return `${(bytes / (1024 * 1024)).toFixed(2)} MB (${(bytes / 1024).toFixed(1)} KB)`;
    }
    return `${(bytes / 1024).toFixed(1)} KB`;
}

function printSizeSummary(items) {
    console.log('');
    console.log('==> Build size summary:');
    for (const [label, filePath] of items) {
        if (fs.existsSync(filePath)) {
            const size = fs.statSync(filePath).size;
            console.log(`  - ${label.padEnd(34)} ${formatSize(size)}`);
        } else {
            console.log(`  - ${label.padEnd(34)} (missing)`);
        }
    }
}

function syncOtaArtifacts() {
    console.log('==> Checking OTA manifest (ota/version.json + ota/userScript.js)...');
    const distScriptPath = path.join(ROOT_DIR, 'dist', 'userScript.js');
    const otaDir = path.join(ROOT_DIR, 'ota');
    const otaScriptPath = path.join(otaDir, 'userScript.js');
    const manifestPath = path.join(otaDir, 'version.json');
    const pkgPath = path.join(ROOT_DIR, 'package.json');

    if (!fs.existsSync(distScriptPath)) {
        throw new Error(`Missing built userScript at ${distScriptPath}`);
    }

    fs.mkdirSync(otaDir, { recursive: true });
    const distBuf = fs.readFileSync(distScriptPath);
    let needCopy = true;
    if (fs.existsSync(otaScriptPath)) {
        try {
            const otaBuf = fs.readFileSync(otaScriptPath);
            if (distBuf.equals(otaBuf)) needCopy = false;
        } catch (_) {
            needCopy = true;
        }
    }
    if (needCopy) {
        fs.writeFileSync(otaScriptPath, distBuf);
    }

    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const version = pkg.version || '1.0.0';
    const hash = crypto.createHash('sha256').update(distBuf).digest('hex');

    let prev = null;
    if (fs.existsSync(manifestPath)) {
        try {
            prev = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        } catch (_) {
            prev = null;
        }
    }

    if (prev && prev.version === version && prev.sha256 === hash && prev.url === OTA_URL) {
        console.log(`[OTA] Manifest unchanged: v${version} (${hash.slice(0, 12)})`);
        return;
    }

    const manifest = {
        version,
        sha256: hash,
        updatedAt: new Date().toISOString(),
        url: OTA_URL
    };
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    console.log(`[OTA] Manifest updated: v${manifest.version} (${hash.slice(0, 12)})`);
}

function moveFileSafe(src, dest) {
    try {
        fs.renameSync(src, dest);
    } catch (err) {
        if (err && err.code === 'EXDEV') {
            fs.copyFileSync(src, dest);
            fs.unlinkSync(src);
        } else {
            // On Windows renameSync can fail if dest exists; overwrite cleanly
            fs.copyFileSync(src, dest);
            try { fs.unlinkSync(src); } catch (_) {}
        }
    }
}

async function main() {
    const { modsOnly, allowUnsigned } = parseArgs(process.argv.slice(2));

    // Step 1: mods/
    console.log(modsOnly
        ? '==> [1/1] Building mods/ (userScript.js)...'
        : '==> [1/4] Building mods/ (userScript.js)...');
    const modsDir = path.join(ROOT_DIR, 'mods');
    if (!fs.existsSync(path.join(modsDir, 'node_modules'))) {
        await runInherited(NPM_BIN, ['install'], modsDir);
    }
    await runInherited(NPM_BIN, ['run', 'build'], modsDir);

    syncOtaArtifacts();

    if (modsOnly) {
        printSizeSummary([
            ['dist/userScript.js', path.join(ROOT_DIR, 'dist', 'userScript.js')],
            ['ota/userScript.js', path.join(ROOT_DIR, 'ota', 'userScript.js')]
        ]);
        console.log('');
        console.log('✅ Build mods xong (không cần Tizen Studio).');
        return;
    }

    // Step 2: service/ (DIAL fallback)
    console.log('==> [2/4] Building service/ (DIAL fallback)...');
    const serviceDir = path.join(ROOT_DIR, 'service');
    if (!fs.existsSync(path.join(serviceDir, 'node_modules'))) {
        await runInherited(NPM_BIN, ['install'], serviceDir);
    }
    await runInherited(NPX_BIN, ['rollup', '-c', 'rollup.config.js'], serviceDir);

    // Step 3: standalone/service/
    console.log('==> [3/4] Building standalone/service/ (hardened proxy + bundled userScript)...');
    const standaloneSvcDir = path.join(ROOT_DIR, 'standalone', 'service');
    if (!fs.existsSync(path.join(standaloneSvcDir, 'node_modules'))) {
        await runInherited(NPM_BIN, ['install'], standaloneSvcDir);
    }
    await runInherited(NPM_BIN, ['run', 'build'], standaloneSvcDir);

    // Step 4: Stage, package & verify .wgt
    const tizenPaths = resolveTizenPaths();
    const sec = getSecurityProfiles();
    const profile = (process.env.TIZEN_PROFILE || sec.activeProfile || 'TV01').trim();

    if (!isValidProfileName(profile)) {
        throw new Error(`Invalid TIZEN_PROFILE name: ${profile}`);
    }
    if (!tizenPaths.hasTizen) {
        console.error(`ERROR: Tizen CLI not found at ${tizenPaths.tizenBin}`);
        console.error(IS_WIN
            ? 'Hãy chạy setup-windows.bat hoặc cài Tizen Studio vào C:\\tizen-studio.'
            : 'Hãy cài Tizen Studio vào ~/tizen-studio hoặc cấu hình TIZEN_BIN / TIZEN_STUDIO_DIR.');
        process.exit(1);
    }

    console.log(`==> [4/4] Staging & packaging YouTubePremium.wgt (Profile: ${profile})...`);
    const stageDir = path.join(ROOT_DIR, 'standalone', '.wgt-stage');
    const stageSrc = path.join(stageDir, 'src');
    const stageOut = path.join(stageDir, 'out');
    const releaseDir = path.join(ROOT_DIR, 'release');
    const releaseWgt = path.join(releaseDir, 'YouTubePremium.wgt');

    try {
        fs.rmSync(stageDir, { recursive: true, force: true });
        fs.mkdirSync(path.join(stageSrc, 'service', 'dist'), { recursive: true });
        fs.mkdirSync(stageOut, { recursive: true });
        fs.mkdirSync(releaseDir, { recursive: true });

        const filesToCopy = [
            [path.join(ROOT_DIR, 'standalone', 'config.xml'), path.join(stageSrc, 'config.xml')],
            [path.join(ROOT_DIR, 'standalone', 'index.html'), path.join(stageSrc, 'index.html')],
            [path.join(ROOT_DIR, 'standalone', 'icon.png'), path.join(stageSrc, 'icon.png')],
            [path.join(ROOT_DIR, 'standalone', 'icon_16b9.png'), path.join(stageSrc, 'icon_16b9.png')],
            [
                path.join(ROOT_DIR, 'standalone', 'service', 'dist', 'index.js'),
                path.join(stageSrc, 'service', 'dist', 'index.js')
            ]
        ];
        for (const [src, dest] of filesToCopy) {
            if (!fs.existsSync(src)) {
                throw new Error(`Missing required staging file: ${src}`);
            }
            fs.copyFileSync(src, dest);
        }

        await runInherited(
            tizenPaths.tizenBin,
            ['package', '-t', 'wgt', '-s', profile, '-o', stageOut, '--', stageSrc],
            ROOT_DIR
        );

        const produced = fs.readdirSync(stageOut).filter((f) => f.toLowerCase().endsWith('.wgt'));
        if (produced.length === 0) {
            throw new Error(`No .wgt package produced in ${stageOut}`);
        }
        const builtWgt = path.join(stageOut, produced[0]);

        console.log('==> Verifying .wgt signature (author-signature.xml + signature1.xml)...');
        const wgtInfo = inspectWgt(builtWgt);
        const missingSigs = [];
        if (!wgtInfo.hasAuthorSig) missingSigs.push('author-signature.xml');
        if (!wgtInfo.hasDistributorSig) missingSigs.push('signature1.xml');

        if (missingSigs.length > 0) {
            if (allowUnsigned) {
                console.warn(`⚠️  WARNING: Unsigned .wgt (--allow-unsigned enabled) — thiếu: ${missingSigs.join(', ')}`);
                console.warn('⚠️  File .wgt chưa ký KHÔNG thể cài lên TV Samsung thật.');
            } else {
                console.error('');
                console.error(`❌ ERROR: Gói .wgt CHƯA ĐƯỢC KÝ — thiếu: ${missingSigs.join(', ')}`);
                console.error(`   Tizen CLI đã bỏ qua bước ký với profile '${profile}' (nhưng vẫn trả về exit 0).`);
                console.error(`   profiles.xml: ${sec.profilesXml}`);
                if (sec.profiles.length === 0) {
                    console.error('   Hiện chưa có Security Profile nào trong profiles.xml.');
                } else {
                    const list = sec.profiles.map((p) => `${p.name}${p.active ? ' (active)' : ''}${p.ready ? ' [READY]' : ' [INCOMPLETE]'}`);
                    console.error(`   Profiles hiện có: ${list.join(', ')}`);
                }
                if (sec.orphanedCerts.length > 0) {
                    const orphans = sec.orphanedCerts.map((c) => `${c.folder} (author=${c.hasAuthor}, distributor=${c.hasDistributor})`);
                    console.error(`   Thư mục SamsungCertificate tìm thấy: ${orphans.join(', ')}`);
                }
                console.error('');
                console.error('   Cách khắc phục:');
                console.error('   1) Mở Tizen Certificate Manager (hoặc chạy "npm run ui" → Add DUID) để tạo/khôi phục');
                console.error('      Samsung Certificate Profile gồm đủ Author + Distributor Certificate (có DUID TV).');
                console.error('   2) Chạy lại: TIZEN_PROFILE=<tên_profile> npm run build');
                console.error('   3) Nếu chỉ build test cục bộ không cài TV: node scripts/build.js --allow-unsigned');
                process.exit(1);
            }
        } else {
            console.log(`✅ Signature verified: author-signature.xml + signature1.xml (Profile: ${profile})`);
        }

        moveFileSafe(builtWgt, releaseWgt);
    } finally {
        fs.rmSync(stageDir, { recursive: true, force: true });
    }

    printSizeSummary([
        ['dist/userScript.js', path.join(ROOT_DIR, 'dist', 'userScript.js')],
        ['standalone/service/dist/index.js', path.join(ROOT_DIR, 'standalone', 'service', 'dist', 'index.js')],
        ['release/YouTubePremium.wgt', releaseWgt]
    ]);
    console.log('');
    console.log(`✅ Build xong: ${releaseWgt}`);
}

main().catch((err) => {
    console.error(`❌ Build thất bại: ${err && err.message ? err.message : err}`);
    process.exit(1);
});
