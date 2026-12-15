#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

echo "==> Building latest userScript.js & OTA manifest..."
npm run build

echo "==> Publishing OTA update to GitHub (origin main)..."
git add ota/version.json ota/userScript.js
if git diff --cached --quiet; then
    echo "ℹ️ Không có thay đổi nào mới trong ota/ để publish."
    exit 0
fi

MSG="${1:-OTA update $(date '+%Y-%m-%d %H:%M')}"
git commit -m "$MSG"
git push origin main
echo "✅ Đã phát hành bản cập nhật OTA lên GitHub! TV Samsung sẽ tự cập nhật ở lần mở app tiếp theo."
