#!/usr/bin/env bash
# Checks a sideloadable IPA before it is published: one app for real iPhones, with its icon and every page of the APK,
# and no entitlements (a free Apple ID cannot grant any).  Usage: tools/check-ipa.sh IPA
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
unzip -q "$1" -d "$work/ipa"
[ "$(ls "$work/ipa")" = Payload ] && [ "$(ls "$work/ipa/Payload" | wc -l | tr -d ' ')" = 1 ] || { echo "error: not a single Payload/<Name>.app" >&2; exit 1; }
app=$(echo "$work"/ipa/Payload/*.app)
get() { plutil -extract "$1" raw -o - "$app/Info.plist"; }
[ "$(get CFBundleIdentifier)" = dev.rosebutton.apk ] || { echo "error: another app" >&2; exit 1; }
[ "$(lipo -archs "$app/$(get CFBundleExecutable)")" = arm64 ] || { echo "error: not arm64 only" >&2; exit 1; }
[ "$(get DTPlatformName)" = iphoneos ] || { echo "error: not built for iPhone" >&2; exit 1; }
[ -f "$app/Assets.car" ] && get CFBundleIcons >/dev/null || { echo "error: no app icon" >&2; exit 1; }
python3 "$here/assets.py" "$work/assets"
diff -r "$work/assets" "$app/assets"
[ ! -e "$app/embedded.mobileprovision" ] && [ ! -e "$app/PlugIns" ] || { echo "error: a profile or an extension" >&2; exit 1; }
codesign --verify --strict "$app"
if codesign --display --entitlements - --xml "$app" 2>/dev/null | grep -q '<key>'; then echo "error: entitlements" >&2; exit 1; fi
echo "ok: $(get CFBundleIdentifier) $(get CFBundleShortVersionString) ($(get CFBundleVersion)), iOS $(get MinimumOSVersion)+"
