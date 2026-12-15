#!/bin/bash
set -euo pipefail
export NODE_OPTIONS="${NODE_OPTIONS:-} --dns-result-order=ipv4first"

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
TIZEN_BIN="${TIZEN_BIN:-$HOME/tizen-studio/tools/ide/bin/tizen}"
PROFILE="${TIZEN_PROFILE:-TV01}"
STAGE_DIR="$ROOT_DIR/standalone/.wgt-stage"
RELEASE_DIR="$ROOT_DIR/release"

echo "==> [1/4] Building mods/ (userScript.js)..."
cd "$ROOT_DIR/mods"
[ -d node_modules ] || npm install
npm run build

echo "==> [2/4] Building service/ (DIAL fallback)..."
cd "$ROOT_DIR/service"
[ -d node_modules ] || npm install
npx rollup -c rollup.config.js

echo "==> [3/4] Building standalone/service/ (hardened proxy + bundled userScript)..."
cd "$ROOT_DIR/standalone/service"
[ -d node_modules ] || npm install
npm run build

echo "==> [4/4] Staging & packaging YouTubePremium.wgt (Profile: $PROFILE)..."
rm -rf "$STAGE_DIR"
mkdir -p "$STAGE_DIR/service/dist" "$RELEASE_DIR"

cp "$ROOT_DIR/standalone/config.xml" "$STAGE_DIR/"
cp "$ROOT_DIR/standalone/index.html" "$STAGE_DIR/"
cp "$ROOT_DIR/standalone/icon.png" "$STAGE_DIR/"
cp "$ROOT_DIR/standalone/icon_16b9.png" "$STAGE_DIR/"
cp "$ROOT_DIR/standalone/service/dist/index.js" "$STAGE_DIR/service/dist/"

if [ ! -x "$TIZEN_BIN" ]; then
    echo "ERROR: Tizen CLI not found at $TIZEN_BIN"
    exit 1
fi

"$TIZEN_BIN" package -t wgt -s "$PROFILE" -o "$RELEASE_DIR" -- "$STAGE_DIR"

# Normalize output filename to YouTubePremium.wgt
BUILT_WGT="$(ls -t "$RELEASE_DIR"/*.wgt | head -n 1)"
if [ "$BUILT_WGT" != "$RELEASE_DIR/YouTubePremium.wgt" ]; then
    mv -f "$BUILT_WGT" "$RELEASE_DIR/YouTubePremium.wgt"
fi

rm -rf "$STAGE_DIR"
echo ""
echo "✅ Build xong: $RELEASE_DIR/YouTubePremium.wgt ($(du -h "$RELEASE_DIR/YouTubePremium.wgt" | awk '{print $1}'))"
