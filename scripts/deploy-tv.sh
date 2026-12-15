#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SDB_BIN="${SDB_BIN:-$HOME/tizen-studio/tools/sdb}"
TIZEN_BIN="${TIZEN_BIN:-$HOME/tizen-studio/tools/ide/bin/tizen}"
WGT_FILE="$ROOT_DIR/release/YouTubePremium.wgt"
TV_IP="${1:-}"

if [ -z "$TV_IP" ]; then
    echo "Cách dùng: npm run deploy:tv -- <IP_TV>"
    echo "Ví dụ:     npm run deploy:tv -- 192.168.1.50"
    exit 1
fi

if [ ! -f "$WGT_FILE" ]; then
    echo "Chưa có file .wgt, đang chạy build trước..."
    bash "$ROOT_DIR/scripts/build.sh"
fi

echo "==> Kết nối tới TV Samsung tại $TV_IP:26101 ..."
"$SDB_BIN" connect "$TV_IP:26101"
"$SDB_BIN" devices

echo "==> Cài đặt $WGT_FILE lên TV ..."
"$TIZEN_BIN" install -n "$WGT_FILE" -t "$TV_IP:26101"
echo "✅ Đã cài YouTube Premium lên TV thành công!"
