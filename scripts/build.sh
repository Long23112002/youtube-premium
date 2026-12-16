#!/bin/bash
set -euo pipefail
export NODE_OPTIONS="${NODE_OPTIONS:-} --dns-result-order=ipv4first"

MODS_ONLY=0
ALLOW_UNSIGNED="${YTP_ALLOW_UNSIGNED:-0}"
for arg in "$@"; do
    case "$arg" in
        --mods-only)
            MODS_ONLY=1
            ;;
        --allow-unsigned)
            ALLOW_UNSIGNED=1
            ;;
        -h|--help)
            echo "Usage: bash scripts/build.sh [--mods-only] [--allow-unsigned]"
            echo "  --mods-only       Build mods/ and sync ota/ manifest only (no Tizen Studio required)"
            echo "  --allow-unsigned  Allow packaging unsigned .wgt when no Tizen cert profile is configured"
            exit 0
            ;;
        *)
            echo "ERROR: Unknown option: $arg" >&2
            exit 1
            ;;
    esac
done

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
TIZEN_BIN="${TIZEN_BIN:-$HOME/tizen-studio/tools/ide/bin/tizen}"
PROFILES_XML="${TIZEN_PROFILES_XML:-$HOME/tizen-studio-data/profile/profiles.xml}"
if [ -n "${TIZEN_PROFILE:-}" ]; then
    PROFILE="$TIZEN_PROFILE"
else
    DETECTED_PROFILE="$(node -e '
const fs = require("fs");
const p = process.argv[1];
if (!fs.existsSync(p)) process.exit(0);
const xml = fs.readFileSync(p, "utf8");
const active = (xml.match(/active="([^"]+)"/) || [])[1] || "";
const names = [...xml.matchAll(/<profile\s+name="([^"]+)"/g)].map(m => m[1]);
if (active && names.includes(active)) { console.log(active); process.exit(0); }
if (names.length) { console.log(names[0]); process.exit(0); }
' "$PROFILES_XML" 2>/dev/null || true)"
    PROFILE="${DETECTED_PROFILE:-TV01}"
fi
STAGE_DIR="$ROOT_DIR/standalone/.wgt-stage"
RELEASE_DIR="$ROOT_DIR/release"

print_size_summary() {
    node -e '
const fs = require("fs");
const fmt = (bytes) => bytes >= 1024 * 1024
  ? `${(bytes / (1024 * 1024)).toFixed(2)} MB (${(bytes / 1024).toFixed(1)} KB)`
  : `${(bytes / 1024).toFixed(1)} KB`;
console.log("");
console.log("==> Build size summary:");
for (const arg of process.argv.slice(1)) {
  const idx = arg.indexOf("=");
  const label = arg.slice(0, idx);
  const filePath = arg.slice(idx + 1);
  if (fs.existsSync(filePath)) {
    const size = fs.statSync(filePath).size;
    console.log(`  - ${label.padEnd(34)} ${fmt(size)}`);
  } else {
    console.log(`  - ${label.padEnd(34)} (missing)`);
  }
}
' "$@"
}

if [ "$MODS_ONLY" -eq 1 ]; then
    echo "==> [1/1] Building mods/ (userScript.js)..."
else
    echo "==> [1/4] Building mods/ (userScript.js)..."
fi
cd "$ROOT_DIR/mods"
[ -d node_modules ] || npm install
npm run build

echo "==> Checking OTA manifest (ota/version.json + ota/userScript.js)..."
mkdir -p "$ROOT_DIR/ota"
if [ ! -f "$ROOT_DIR/ota/userScript.js" ] || ! cmp -s "$ROOT_DIR/dist/userScript.js" "$ROOT_DIR/ota/userScript.js"; then
    cp "$ROOT_DIR/dist/userScript.js" "$ROOT_DIR/ota/userScript.js"
fi
node -e '
const fs = require("fs");
const crypto = require("crypto");
const pkg = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const content = fs.readFileSync(process.argv[2], "utf8");
const manifestPath = process.argv[3];
const hash = crypto.createHash("sha256").update(content, "utf8").digest("hex");
const version = pkg.version || "1.0.0";
const url = "https://raw.githubusercontent.com/Long23112002/youtube-premium/main/ota/userScript.js";

let prev = null;
if (fs.existsSync(manifestPath)) {
  try {
    prev = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (_) {
    prev = null;
  }
}

if (prev && prev.version === version && prev.sha256 === hash && prev.url === url) {
  console.log("[OTA] Manifest unchanged: v" + version + " (" + hash.slice(0, 12) + ")");
  process.exit(0);
}

const manifest = {
  version,
  sha256: hash,
  updatedAt: new Date().toISOString(),
  url
};
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
console.log("[OTA] Manifest updated: v" + manifest.version + " (" + hash.slice(0, 12) + ")");
' "$ROOT_DIR/package.json" "$ROOT_DIR/ota/userScript.js" "$ROOT_DIR/ota/version.json"

if [ "$MODS_ONLY" -eq 1 ]; then
    print_size_summary \
        "dist/userScript.js=$ROOT_DIR/dist/userScript.js" \
        "ota/userScript.js=$ROOT_DIR/ota/userScript.js"
    echo ""
    echo "✅ Build mods xong (không cần Tizen Studio)."
    exit 0
fi

echo "==> [2/4] Building service/ (DIAL fallback)..."
cd "$ROOT_DIR/service"
[ -d node_modules ] || npm install
npx rollup -c rollup.config.js

echo "==> [3/4] Building standalone/service/ (hardened proxy + bundled userScript)..."
cd "$ROOT_DIR/standalone/service"
[ -d node_modules ] || npm install
npm run build

echo "==> [4/4] Staging & packaging YouTubePremium.wgt (Profile: $PROFILE)..."
trap 'rm -rf "$STAGE_DIR"' EXIT
STAGE_SRC="$STAGE_DIR/src"
STAGE_OUT="$STAGE_DIR/out"
rm -rf "$STAGE_DIR"
mkdir -p "$STAGE_SRC/service/dist" "$STAGE_OUT" "$RELEASE_DIR"

cp "$ROOT_DIR/standalone/config.xml" "$STAGE_SRC/"
cp "$ROOT_DIR/standalone/index.html" "$STAGE_SRC/"
cp "$ROOT_DIR/standalone/icon.png" "$STAGE_SRC/"
cp "$ROOT_DIR/standalone/icon_16b9.png" "$STAGE_SRC/"
cp "$ROOT_DIR/standalone/service/dist/index.js" "$STAGE_SRC/service/dist/"

if [ ! -x "$TIZEN_BIN" ]; then
    echo "ERROR: Tizen CLI not found at $TIZEN_BIN" >&2
    exit 1
fi

"$TIZEN_BIN" package -t wgt -s "$PROFILE" -o "$STAGE_OUT" -- "$STAGE_SRC"

# Normalize output filename to YouTubePremium.wgt
shopt -s nullglob
BUILT_WGTS=("$STAGE_OUT"/*.wgt)
shopt -u nullglob
if [ "${#BUILT_WGTS[@]}" -eq 0 ]; then
    echo "ERROR: No .wgt package produced in $STAGE_OUT" >&2
    exit 1
fi
BUILT_WGT="${BUILT_WGTS[0]}"

# Hard verification: Tizen CLI exits 0 even when the profile is missing and produces an unsigned .wgt!
echo "==> Verifying .wgt signature (author-signature.xml + signature1.xml)..."
WGT_LIST="$(unzip -l "$BUILT_WGT")"
MISSING_SIGS=()
if ! printf '%s\n' "$WGT_LIST" | grep -qE '(^|[[:space:]])author-signature\.xml$'; then
    MISSING_SIGS+=("author-signature.xml")
fi
if ! printf '%s\n' "$WGT_LIST" | grep -qE '(^|[[:space:]])signature1\.xml$'; then
    MISSING_SIGS+=("signature1.xml")
fi

if [ "${#MISSING_SIGS[@]}" -gt 0 ]; then
    if [ "$ALLOW_UNSIGNED" = "1" ]; then
        echo "⚠️  WARNING: Unsigned .wgt (--allow-unsigned enabled) — thiếu: ${MISSING_SIGS[*]}" >&2
        echo "⚠️  File .wgt chưa ký KHÔNG thể cài lên TV Samsung thật." >&2
    else
        echo "" >&2
        echo "❌ ERROR: Gói .wgt CHƯA ĐƯỢC KÝ — thiếu: ${MISSING_SIGS[*]}" >&2
        echo "   Tizen CLI đã bỏ qua bước ký với profile '$PROFILE' (nhưng vẫn trả về exit 0)." >&2
        echo "" >&2
        echo "   Danh sách security profiles hiện có:" >&2
        "$TIZEN_BIN" security-profiles list >&2 || true
        echo "" >&2
        echo "   Cách khắc phục:" >&2
        echo "   1) Mở Tizen Certificate Manager (hoặc chạy 'npm run ui' → Add DUID) để tạo/khôi phục" >&2
        echo "      Samsung Certificate Profile gồm đủ Author + Distributor Certificate (có DUID TV)." >&2
        echo "   2) Chạy lại: TIZEN_PROFILE=<tên_profile> npm run build" >&2
        echo "   3) Nếu chỉ muốn build test cục bộ không cài TV: bash scripts/build.sh --allow-unsigned" >&2
        exit 1
    fi
else
    echo "✅ Signature verified: author-signature.xml + signature1.xml (Profile: $PROFILE)"
fi

mv -f "$BUILT_WGT" "$RELEASE_DIR/YouTubePremium.wgt"

print_size_summary \
    "dist/userScript.js=$ROOT_DIR/dist/userScript.js" \
    "standalone/service/dist/index.js=$ROOT_DIR/standalone/service/dist/index.js" \
    "release/YouTubePremium.wgt=$RELEASE_DIR/YouTubePremium.wgt"
echo ""
echo "✅ Build xong: $RELEASE_DIR/YouTubePremium.wgt"
