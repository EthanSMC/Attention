#!/bin/bash
# Build in a fresh directory. No daemon, login item, developer key or global install.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
out=$1
core=$2
[[ "$out" = /* && "$out" == *.app && ! -e "$out" && -r "$core/package.json" ]]
mkdir -p "$out/Contents/MacOS" "$out/Contents/Resources/node_modules"
swiftc -parse-as-library -O -framework AppKit deploy/owner-reader/Reader.swift -o "$out/Contents/MacOS/AttentionReader"
apps/fetcher/node_modules/.bin/esbuild deploy/owner-reader/device.mjs --bundle --platform=node --target=node24 --format=cjs \
  --external:playwright-core --outfile="$out/Contents/Resources/read.cjs"
cp -R "$core" "$out/Contents/Resources/node_modules/playwright-core"
cat > "$out/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
<key>CFBundleName</key><string>Attention Reader</string>
<key>CFBundleDisplayName</key><string>Attention 公众号助手</string>
<key>CFBundleIdentifier</key><string>cn.noveltystudio.attention.OfficialReader</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleExecutable</key><string>AttentionReader</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
<key>LSUIElement</key><true/>
<key>LSMultipleInstancesProhibited</key><true/>
<key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST
plutil -lint "$out/Contents/Info.plist"
codesign --sign - --timestamp=none "$out"
codesign --verify --strict "$out"
env -i HOME="$HOME" PATH=/opt/homebrew/bin:/usr/bin:/bin /opt/homebrew/bin/node "$out/Contents/Resources/read.cjs" --rehearse
