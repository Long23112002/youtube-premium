#!/usr/bin/env node
'use strict';

const path = require('path');
const {
    ROOT_DIR,
    isValidIpv4,
    spawnTool,
    execTool,
    resolveTizenPaths,
    inspectWgt
} = require('./lib/tizen-env');

function runStreamed(bin, args, cwd) {
    return new Promise((resolve) => {
        let output = '';
        const child = spawnTool(bin, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
        if (child.stdout) {
            child.stdout.on('data', (chunk) => {
                const s = chunk.toString('utf8');
                output += s;
                process.stdout.write(s);
            });
        }
        if (child.stderr) {
            child.stderr.on('data', (chunk) => {
                const s = chunk.toString('utf8');
                output += s;
                process.stderr.write(s);
            });
        }
        child.on('error', (err) => {
            const msg = err && err.message ? err.message : String(err);
            console.error(msg);
            resolve({ ok: false, code: 1, output: `${output}\n${msg}` });
        });
        child.on('close', (code) => {
            const exitCode = typeof code === 'number' ? code : 1;
            resolve({ ok: exitCode === 0, code: exitCode, output });
        });
    });
}

function normalizeTvIp(raw) {
    if (!raw || typeof raw !== 'string') return '';
    return raw.trim().replace(/:26101$/, '');
}

async function main() {
    const rawArg = process.argv[2];
    const tvIp = normalizeTvIp(rawArg);

    if (!tvIp || rawArg === '-h' || rawArg === '--help') {
        console.log('Cách dùng: npm run deploy:tv -- <IP_TV>');
        console.log('Ví dụ:     npm run deploy:tv -- 192.168.1.50');
        process.exit(rawArg === '-h' || rawArg === '--help' ? 0 : 1);
    }

    if (!isValidIpv4(tvIp)) {
        console.error(`❌ Địa chỉ IP TV không hợp lệ: "${rawArg}" (ví dụ hợp lệ: 192.168.1.50)`);
        process.exit(1);
    }

    const tizenPaths = resolveTizenPaths();
    if (!tizenPaths.hasSdb) {
        console.error(`❌ Không tìm thấy công cụ SDB tại: ${tizenPaths.sdbBin}`);
        console.error('Hãy cài Tizen Studio (trên Windows chạy setup-windows.bat) hoặc đặt biến SDB_BIN.');
        process.exit(1);
    }
    if (!tizenPaths.hasTizen) {
        console.error(`❌ Không tìm thấy Tizen CLI tại: ${tizenPaths.tizenBin}`);
        console.error('Hãy cài Tizen Studio (trên Windows chạy setup-windows.bat) hoặc đặt biến TIZEN_BIN.');
        process.exit(1);
    }

    const wgtPath = path.join(ROOT_DIR, 'release', 'YouTubePremium.wgt');
    let wgt = inspectWgt(wgtPath);

    if (!wgt.exists) {
        console.log('Chưa có file release/YouTubePremium.wgt, đang chạy build trước...');
        const buildRes = await runStreamed(process.execPath, [path.join(ROOT_DIR, 'scripts', 'build.js')], ROOT_DIR);
        if (!buildRes.ok) {
            process.exit(buildRes.code || 1);
        }
        wgt = inspectWgt(wgtPath);
    }

    if (!wgt.exists) {
        console.error(`❌ Không tìm thấy file gói cài đặt: ${wgtPath}`);
        process.exit(1);
    }

    if (!wgt.signed) {
        console.error('❌ File release/YouTubePremium.wgt CHƯA ĐƯỢC KÝ (thiếu author-signature.xml hoặc signature1.xml)!');
        console.error('   TV Samsung sẽ từ chối cài đặt gói chưa ký.');
        console.error('   Hãy tạo/khôi phục Samsung Certificate Profile trong Certificate Manager (Author + Distributor có DUID TV),');
        console.error('   sau đó chạy lại "npm run build" rồi deploy lại.');
        process.exit(1);
    }

    const target = `${tvIp}:26101`;
    console.log(`==> Kết nối tới TV Samsung tại ${target} ...`);
    const conn = await execTool(tizenPaths.sdbBin, ['connect', target], { timeout: 15000 });
    const connOut = `${conn.stdout}\n${conn.stderr}`.trim();
    if (connOut) console.log(connOut);

    const connFailed = /disconnected|not connected|failed|unable|cannot|error|refused|timed out/i.test(connOut)
        || (!/connected to/i.test(connOut) && !conn.ok);

    if (connFailed) {
        console.error('');
        console.error(`❌ Không thể kết nối SDB tới TV ${target}.`);
        console.error('   Hãy kiểm tra:');
        console.error('   1) TV Samsung và máy tính đang cùng mạng Wi-Fi/LAN.');
        console.error('   2) Trên TV đã bật Apps → Developer Mode (nhập 12345) và điền đúng Host PC IP.');
        console.error('   3) Đã khởi động lại TV sau khi nhập Host PC IP (giữ nút nguồn trên remote ~3 giây).');
        process.exit(1);
    }

    const devs = await execTool(tizenPaths.sdbBin, ['devices'], { timeout: 10000 });
    if (devs.stdout.trim()) console.log(devs.stdout.trim());

    console.log(`==> Cài đặt ${wgtPath} lên TV ${target} ...`);
    const installRes = await runStreamed(
        tizenPaths.tizenBin,
        ['install', '-n', wgtPath, '-t', target],
        ROOT_DIR
    );

    if (!installRes.ok || /failed|error\s*code|install failed/i.test(installRes.output)) {
        if (/-12|certificate|signature|duid|author|distributor|check certificate/i.test(installRes.output)) {
            console.error('');
            console.error('❌ Lỗi chứng chỉ Samsung (-12 / Check certificate error)!');
            console.error('   Nguyên nhân: DUID của TV chưa được thêm vào Distributor Certificate của profile đang dùng.');
            console.error('   Cách khắc phục:');
            console.error('   1) Chạy "npm run ui" → bấm "Lấy DUID" để copy DUID của TV.');
            console.error('   2) Bấm "Mở Certificate Manager" → chọn Profile Samsung → Distributor Certificate → dán DUID TV → Finish.');
            console.error('   3) Chạy lại "npm run build" rồi "npm run deploy:tv -- ' + tvIp + '".');
        }
        process.exit(installRes.code || 1);
    }

    console.log('✅ Đã cài YouTube Premium lên TV thành công!');
}

main().catch((err) => {
    console.error(`❌ Deploy thất bại: ${err && err.message ? err.message : err}`);
    process.exit(1);
});
