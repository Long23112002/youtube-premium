#!/usr/bin/env node
'use strict';

const path = require('path');
const {
    ROOT_DIR,
    spawnTool,
    execTool
} = require('./lib/tizen-env');

function formatTimestamp(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function runInherited(bin, args, cwd) {
    return new Promise((resolve, reject) => {
        const child = spawnTool(bin, args, { cwd, stdio: 'inherit' });
        child.on('error', reject);
        child.on('close', (code) => {
            if (code === 0) resolve();
            else reject(new Error(`Command failed (${bin} ${args.join(' ')}) with exit code ${code}`));
        });
    });
}

async function main() {
    const argv = process.argv.slice(2);
    let dryRun = false;
    const msgParts = [];

    for (const arg of argv) {
        if (arg === '--dry-run') {
            dryRun = true;
        } else if (arg === '-h' || arg === '--help') {
            console.log('Usage: node scripts/ota-publish.js [--dry-run] [commit message]');
            process.exit(0);
        } else {
            msgParts.push(arg);
        }
    }

    const commitMsg = msgParts.join(' ').trim() || `OTA update ${formatTimestamp(new Date())}`;

    console.log('==> Building latest userScript.js & OTA manifest (--mods-only)...');
    await runInherited(process.execPath, [path.join(ROOT_DIR, 'scripts', 'build.js'), '--mods-only'], ROOT_DIR);

    // Check current branch is main
    const branchRes = await execTool('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ROOT_DIR, timeout: 10000 });
    if (!branchRes.ok) {
        throw new Error(`Không thể kiểm tra nhánh git hiện tại: ${branchRes.stderr.trim()}`);
    }
    const branch = branchRes.stdout.trim();
    if (branch !== 'main') {
        console.error(`❌ Đang ở nhánh '${branch}' (không phải 'main'). Hãy chuyển về nhánh 'main' trước khi publish OTA.`);
        process.exit(1);
    }

    // Check no unrelated staged files exist in index
    const stagedRes = await execTool('git', ['diff', '--cached', '--name-only'], { cwd: ROOT_DIR, timeout: 10000 });
    if (!stagedRes.ok) {
        throw new Error(`Không thể kiểm tra git index: ${stagedRes.stderr.trim()}`);
    }
    const allowedOta = new Set(['ota/version.json', 'ota/userScript.js']);
    const unrelatedStaged = stagedRes.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s && !allowedOta.has(s));

    if (unrelatedStaged.length > 0) {
        console.error('❌ Phát hiện các file khác đang được git stage (không thuộc ota/):');
        for (const f of unrelatedStaged) console.error(`   - ${f}`);
        console.error('Hãy unstage hoặc commit riêng các file đó trước khi publish OTA.');
        process.exit(1);
    }

    console.log('==> Checking OTA diff for GitHub (origin main)...');
    const addRes = await execTool('git', ['add', 'ota/version.json', 'ota/userScript.js'], { cwd: ROOT_DIR, timeout: 10000 });
    if (!addRes.ok) {
        throw new Error(`git add thất bại: ${addRes.stderr.trim()}`);
    }

    const diffQuiet = await execTool('git', ['diff', '--cached', '--quiet'], { cwd: ROOT_DIR, timeout: 10000 });
    if (diffQuiet.ok) {
        console.log('ℹ️ Không có thay đổi nào mới trong ota/ để publish.');
        return;
    }

    if (dryRun) {
        const statRes = await execTool('git', ['diff', '--cached', '--stat'], { cwd: ROOT_DIR, timeout: 10000 });
        console.log('[DRY-RUN] Thay đổi OTA sẽ được publish:');
        console.log(statRes.stdout.trim());
        await execTool('git', ['reset', 'HEAD', '--', 'ota/version.json', 'ota/userScript.js'], { cwd: ROOT_DIR, timeout: 10000 });
        return;
    }

    console.log(`==> Committing & pushing OTA update: "${commitMsg}"`);
    await runInherited('git', ['commit', '-m', commitMsg], ROOT_DIR);
    await runInherited('git', ['push', 'origin', 'main'], ROOT_DIR);
    console.log('✅ Đã phát hành bản cập nhật OTA lên GitHub! TV Samsung sẽ tự cập nhật ở lần mở app tiếp theo.');
}

main().catch((err) => {
    console.error(`❌ Publish OTA thất bại: ${err && err.message ? err.message : err}`);
    process.exit(1);
});
