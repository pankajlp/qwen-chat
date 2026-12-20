#!/bin/sh
# Build bin/QwenHands.app from bin/QwenHands.swift (needs Xcode command-line tools).
# macOS ties the Accessibility / Screen Recording permissions to this build: after a
# rebuild you may have to turn Qwen Hands off and on again in System Settings.
cd "$(dirname "$0")" || exit 1
set -e
APP=QwenHands.app
mkdir -p "$APP/Contents/MacOS"
swiftc -O -o "$APP/Contents/MacOS/QwenHands" QwenHands.swift
cat > "$APP/Contents/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.qwenchat.hands</string>
  <key>CFBundleName</key><string>Qwen Hands</string>
  <key>CFBundleDisplayName</key><string>Qwen Hands</string>
  <key>CFBundleExecutable</key><string>QwenHands</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSUIElement</key><true/>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSCalendarsFullAccessUsageDescription</key><string>Qwen Chat uses this to read your calendar and add events when you ask it to.</string>
  <key>NSRemindersFullAccessUsageDescription</key><string>Qwen Chat uses this to read your reminders and add new ones when you ask it to.</string>
  <key>NSAppleEventsUsageDescription</key><string>Qwen Chat uses this to read and add your reminders, calendar events and notes when you ask it to.</string>
</dict></plist>
EOF
codesign --force --sign - --identifier com.qwenchat.hands "$APP"
echo "built bin/$APP"
