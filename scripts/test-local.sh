#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BUNDLE="$ROOT_DIR/standalone/service/dist/index.js"
SHARE_DIR="$ROOT_DIR/.local-test"

if [ ! -f "$BUNDLE" ]; then
    echo "Chưa có bản build, đang build trước..."
    bash "$ROOT_DIR/scripts/build.sh"
fi

mkdir -p "$SHARE_DIR"

echo "============================================================"
echo "  YouTube Premium — Local Test Server (macOS)"
echo "============================================================"
echo "  1) Mở nhanh trên trình duyệt (không cần cài CA cert):"
echo "     http://127.0.0.1:8100/tv"
echo ""
echo "  2) Hoặc test chế độ Cobalt HTTPS Proxy giống hệt TV:"
echo "     open -na \"Google Chrome\" --args --proxy-server=\"http://127.0.0.1:8101\" --ignore-certificate-errors --user-data-dir=\"$SHARE_DIR/chrome-profile\" \"https://www.youtube.com/tv\""
echo ""
echo "  Nhấn Ctrl+C để dừng."
echo "============================================================"

YTP_LOCAL_TEST=1 \
YTP_SHARE_DIR="$SHARE_DIR" \
YTP_PROXY_HOST=127.0.0.1 \
YTP_PROXY_PORT=8101 \
YTP_HTTP_PORT=8100 \
exec node "$BUNDLE"
