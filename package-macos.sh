#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BRAIN="$ROOT/brain"
SHELL="$ROOT/shells/macos"
OUT="$ROOT/release-macos"
APP="$OUT/Marrow.app"
RES="$APP/Contents/Resources"
MACOS="$APP/Contents/MacOS"
FRAMEWORKS="$APP/Contents/Frameworks"
VERSION="${MARROW_VERSION:-}"
CHANNEL="${MARROW_RELEASE_CHANNEL:-stable}"
ARTIFACT_BASE_URL="${MARROW_ARTIFACT_BASE_URL:-}"
MIN_SUPPORTED_VERSION="${MARROW_MIN_SUPPORTED_VERSION:-}"
ROLLOUT_PERCENT="${MARROW_ROLLOUT_PERCENT:-100}"
RELEASE_NOTES_FILE="${MARROW_RELEASE_NOTES_FILE:-}"
SPARKLE_FEED_URL="${MARROW_SPARKLE_FEED_URL:-}"
SPARKLE_PUBLIC_ED_KEY="${MARROW_SPARKLE_PUBLIC_ED_KEY:-}"
SPARKLE_GENERATE_APPCAST="${MARROW_SPARKLE_GENERATE_APPCAST:-auto}"
DMG_ROOT="$OUT/dmg-root"
SIGN_IDENTITY="${MARROW_CODESIGN_IDENTITY:--}"
NOTARIZE="${MARROW_NOTARIZE:-auto}"
NOTARY_PROFILE="${MARROW_NOTARY_PROFILE:-}"
APPLE_ID="${MARROW_APPLE_ID:-}"
APPLE_TEAM_ID="${MARROW_APPLE_TEAM_ID:-}"
APPLE_PASSWORD="${MARROW_APP_SPECIFIC_PASSWORD:-}"
MACOS_ARCHES="${MARROW_MACOS_ARCHES:-universal}"
NODE_VERSION="${MARROW_NODE_VERSION:-}"
NODE_DOWNLOAD="${MARROW_BUNDLE_NODE_DOWNLOAD:-1}"
ALLOW_HOST_FALLBACK="${MARROW_MACOS_ALLOW_HOST_FALLBACK:-0}"
BUNDLE_LOCAL_BRAIN="${MARROW_PACKAGE_LOCAL_BRAIN:-0}"

need() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1" >&2
    exit 1
  fi
}

if [ "$(uname -s)" != "Darwin" ]; then
  echo "This script must run on macOS. Use the macOS builder zip on a Mac to produce the DMG." >&2
  exit 1
fi

need node
need npm
need swift
need zip
need hdiutil
need codesign
need curl
need tar
if [ "$CHANNEL" != "dev" ] || [ "$NOTARIZE" = "1" ]; then
  need xcrun
fi

if [ -z "$VERSION" ]; then
  VERSION="$(node -p "require('$BRAIN/package.json').version")"
fi
if [ -z "$VERSION" ]; then
  echo "Version is required." >&2
  exit 1
fi
if [ -z "$MIN_SUPPORTED_VERSION" ]; then
  MIN_SUPPORTED_VERSION="$VERSION"
fi
if [ -z "$SPARKLE_FEED_URL" ] && [ -n "$ARTIFACT_BASE_URL" ]; then
  SPARKLE_FEED_URL="${ARTIFACT_BASE_URL%/}/appcast.xml"
fi
if [ -z "$SPARKLE_PUBLIC_ED_KEY" ] && [ "$CHANNEL" != "dev" ]; then
  echo "MARROW_SPARKLE_PUBLIC_ED_KEY is required for stable/beta Sparkle builds." >&2
  exit 1
fi
if [ -z "$SPARKLE_FEED_URL" ] && [ "$CHANNEL" != "dev" ]; then
  echo "MARROW_SPARKLE_FEED_URL or MARROW_ARTIFACT_BASE_URL is required for stable/beta builds." >&2
  exit 1
fi
if [ "$CHANNEL" != "dev" ] && [ "$SIGN_IDENTITY" = "-" ]; then
  echo "MARROW_CODESIGN_IDENTITY must be a Developer ID Application identity for stable/beta builds." >&2
  exit 1
fi
if [ "$CHANNEL" != "dev" ] && [ "$ARTIFACT_BASE_URL" = "" ]; then
  echo "MARROW_ARTIFACT_BASE_URL is required for stable/beta builds." >&2
  exit 1
fi
if [ "$NOTARIZE" = "auto" ]; then
  if [ "$CHANNEL" = "dev" ]; then
    NOTARIZE="0"
  else
    NOTARIZE="1"
  fi
fi
if [ "$NOTARIZE" = "1" ] && [ -z "$NOTARY_PROFILE" ]; then
  if [ -z "$APPLE_ID" ] || [ -z "$APPLE_TEAM_ID" ] || [ -z "$APPLE_PASSWORD" ]; then
    echo "Notarization needs MARROW_NOTARY_PROFILE or MARROW_APPLE_ID, MARROW_APPLE_TEAM_ID, and MARROW_APP_SPECIFIC_PASSWORD." >&2
    exit 1
  fi
fi

ZIP="$OUT/Marrow-$VERSION-macos.zip"
SPARKLE_ZIP="$OUT/Marrow-$VERSION-macos-sparkle.zip"
DMG="$OUT/Marrow-$VERSION-macos.dmg"
MANIFEST="$OUT/Marrow-$VERSION-macos.manifest.json"
RELEASE_SQL="$OUT/Marrow-$VERSION-macos.release.sql"
LATEST_ZIP="$OUT/Marrow-macos.zip"
LATEST_SPARKLE_ZIP="$OUT/Marrow-macos-sparkle.zip"
LATEST_DMG="$OUT/Marrow-macos.dmg"
LATEST_MANIFEST="$OUT/Marrow-macos.manifest.json"
SPARKLE_UPDATES="$OUT/sparkle-updates"
SPARKLE_APPCAST="$OUT/appcast.xml"

rm -rf "$APP" "$ZIP" "$SPARKLE_ZIP" "$DMG" "$DMG_ROOT"
mkdir -p "$MACOS" "$FRAMEWORKS" "$RES/brain" "$OUT"

host_arch() {
  case "$(uname -m)" in
    arm64) echo "arm64" ;;
    x86_64) echo "x64" ;;
    *) uname -m ;;
  esac
}

swift_build_output() {
  find "$SHELL/.build" -type f -name Marrow -perm -111 2>/dev/null \
    | grep -E '/(release|Release)/Marrow$' \
    | head -n 1
}

node_pkg_arches() {
  case "$MACOS_ARCHES" in
    universal) echo "x64 arm64" ;;
    x64|darwin-x64|intel|x86_64) echo "x64" ;;
    arm64|darwin-arm64|apple-silicon) echo "arm64" ;;
    host) host_arch ;;
    *) echo "$MACOS_ARCHES" | tr ',' ' ' ;;
  esac
}

bundle_node_arch() {
  local arch="$1"
  local target="$RES/brain/node/darwin-$arch"
  mkdir -p "$target"
  if [ "$NODE_DOWNLOAD" = "1" ]; then
    local tarball="$OUT/node-v$NODE_VERSION-darwin-$arch.tar.gz"
    local url="https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-darwin-$arch.tar.gz"
    echo "    downloading Node $NODE_VERSION for darwin-$arch"
    curl -fsSL "$url" -o "$tarball"
    tar -xzf "$tarball" -C "$OUT"
    cp "$OUT/node-v$NODE_VERSION-darwin-$arch/bin/node" "$target/node"
    rm -rf "$OUT/node-v$NODE_VERSION-darwin-$arch" "$tarball"
  else
    if [ "$(host_arch)" != "$arch" ]; then
      echo "MARROW_BUNDLE_NODE_DOWNLOAD=0 can only bundle host arch ($(host_arch)); missing darwin-$arch Node." >&2
      exit 1
    fi
    cp "$(command -v node)" "$target/node"
  fi
  chmod +x "$target/node"
}

copy_brain_payload() {
  local target="$1"
  rm -rf "$target"
  mkdir -p "$target"
  cp -R "$BRAIN/dist" "$target/dist"
  cp -R "$BRAIN/skills" "$target/skills"
  mkdir -p "$target/dist/brain"
  cp -R "$BRAIN/skills" "$target/dist/brain/skills"
  cp "$BRAIN/package.json" "$target/package.json"
  cp "$BRAIN/package-lock.json" "$target/package-lock.json"
  [ -f "$BRAIN/.env.example" ] && cp "$BRAIN/.env.example" "$target/.env.example"
  [ -f "$ROOT/browser_sidecar.py" ] && cp "$ROOT/browser_sidecar.py" "$target/dist/browser_sidecar.py"
}

install_brain_deps_for_arch() {
  local target="$1"
  local arch="$2"
  echo "    installing production deps for darwin-$arch"
  pushd "$target" >/dev/null
  npm install --omit=dev --os=darwin --cpu="$arch"
  popd >/dev/null
}

notary_submit() {
  local target="$1"
  if [ "$NOTARIZE" != "1" ]; then
    return 0
  fi

  echo "==> Notarizing $(basename "$target")"
  if [ -n "$NOTARY_PROFILE" ]; then
    xcrun notarytool submit "$target" --keychain-profile "$NOTARY_PROFILE" --wait
  else
    xcrun notarytool submit "$target" --apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" --password "$APPLE_PASSWORD" --wait
  fi
}

staple_target() {
  local target="$1"
  if [ "$NOTARIZE" != "1" ]; then
    return 0
  fi

  echo "==> Stapling $(basename "$target")"
  xcrun stapler staple "$target"
}

if [ "$BUNDLE_LOCAL_BRAIN" = "1" ]; then
  echo "==> Building local brain fallback"
  pushd "$BRAIN" >/dev/null
  if [ -f package-lock.json ]; then
    npm ci
  else
    npm install
  fi
  npm run build
  popd >/dev/null
else
  echo "==> Cloud-only package: skipping local Node brain bundle"
fi

echo "==> Building macOS shell"
pushd "$SHELL" >/dev/null
if [ "$MACOS_ARCHES" = "universal" ]; then
  if swift build -c release --arch arm64 --arch x86_64; then
    :
  else
    if [ "$ALLOW_HOST_FALLBACK" = "1" ]; then
      echo "Universal Swift build failed; falling back to host architecture." >&2
      swift build -c release
    else
      echo "Universal Swift build failed. Install full Xcode/CLT or set MARROW_MACOS_ARCHES=host for local-only dev builds." >&2
      exit 1
    fi
  fi
else
  case "$MACOS_ARCHES" in
    x64|darwin-x64|intel|x86_64) swift build -c release --arch x86_64 ;;
    arm64|darwin-arm64|apple-silicon) swift build -c release --arch arm64 ;;
    host) swift build -c release ;;
    *) swift build -c release ;;
  esac
fi
popd >/dev/null

BIN="$(swift_build_output)"
if [ ! -x "$BIN" ]; then
  echo "Missing Swift build output under $SHELL/.build" >&2
  exit 1
fi
cp "$BIN" "$MACOS/Marrow"
chmod +x "$MACOS/Marrow"
if command -v lipo >/dev/null 2>&1; then
  echo "    app executable archs: $(lipo -archs "$MACOS/Marrow" 2>/dev/null || true)"
fi

SPARKLE_FRAMEWORK="$(find "$SHELL/.build" -type d -name Sparkle.framework 2>/dev/null | head -n 1 || true)"
if [ -z "$SPARKLE_FRAMEWORK" ]; then
  echo "Missing Sparkle.framework from SwiftPM build output." >&2
  exit 1
fi
cp -R "$SPARKLE_FRAMEWORK" "$FRAMEWORKS/Sparkle.framework"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Marrow</string>
  <key>CFBundleDisplayName</key><string>Marrow</string>
  <key>CFBundleIdentifier</key><string>com.badtheorylabs.marrow</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleExecutable</key><string>Marrow</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>Marrow listens only when push-to-talk or voice mode is enabled.</string>
  <key>NSScreenCaptureDescription</key><string>Marrow uses screen context to understand what you are working on.</string>
  <key>NSAppleEventsUsageDescription</key><string>Marrow may use automation to help with local apps after your approval.</string>
  <key>SUFeedURL</key><string>$SPARKLE_FEED_URL</string>
  <key>SUPublicEDKey</key><string>$SPARKLE_PUBLIC_ED_KEY</string>
  <key>SUEnableInstallerLauncherService</key><true/>
</dict>
</plist>
PLIST

[ -f "$ROOT/THIRD_PARTY_NOTICES.md" ] && cp "$ROOT/THIRD_PARTY_NOTICES.md" "$RES/THIRD_PARTY_NOTICES.md"
if [ "$BUNDLE_LOCAL_BRAIN" = "1" ]; then
  echo "==> Staging local brain fallback"
  copy_brain_payload "$RES/brain"

  echo "==> Installing production brain dependencies"
  pushd "$RES/brain" >/dev/null
  npm install --omit=dev
  popd >/dev/null

  echo "==> Bundling Node runtime"
  mkdir -p "$RES/brain/node"
  if [ -z "$NODE_VERSION" ]; then
    NODE_VERSION="$(node -p "process.versions.node")"
  fi
  for arch in $(node_pkg_arches); do
    bundle_node_arch "$arch"
  done
  HOST_NODE_ARCH="$(host_arch)"
  if [ -x "$RES/brain/node/darwin-$HOST_NODE_ARCH/node" ]; then
    cp "$RES/brain/node/darwin-$HOST_NODE_ARCH/node" "$RES/brain/node/node"
  else
    cp "$(command -v node)" "$RES/brain/node/node"
  fi
  chmod +x "$RES/brain/node/node"

  echo "==> Staging architecture-specific brain bundles"
  for arch in $(node_pkg_arches); do
    ARCH_BRAIN="$RES/brain-darwin-$arch"
    copy_brain_payload "$ARCH_BRAIN"
    install_brain_deps_for_arch "$ARCH_BRAIN" "$arch"
    mkdir -p "$ARCH_BRAIN/node"
    cp "$RES/brain/node/darwin-$arch/node" "$ARCH_BRAIN/node/node"
    chmod +x "$ARCH_BRAIN/node/node"
  done
fi

cat > "$OUT/Install-Marrow.command" <<'INSTALL'
#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
APP="$DIR/Marrow.app"
if [ ! -d "$APP" ]; then
  echo "Marrow.app was not found beside this installer."
  read -r -p "Press Enter to close..."
  exit 1
fi

DEST_DIR="/Applications"
if [ ! -w "$DEST_DIR" ]; then
  DEST_DIR="$HOME/Applications"
  mkdir -p "$DEST_DIR"
fi
DEST="$DEST_DIR/Marrow.app"

osascript -e 'quit app "Marrow"' >/dev/null 2>&1 || true
rm -rf "$DEST"
cp -R "$APP" "$DEST"
xattr -dr com.apple.quarantine "$DEST" >/dev/null 2>&1 || true

echo "Marrow installed to: $DEST"
echo "Opening Marrow now..."
open "$DEST"
read -r -p "Press Enter to close..."
INSTALL

cat > "$OUT/Uninstall-Marrow.command" <<'UNINSTALL'
#!/usr/bin/env bash
set -euo pipefail

osascript -e 'quit app "Marrow"' >/dev/null 2>&1 || true
rm -rf "/Applications/Marrow.app" "$HOME/Applications/Marrow.app"

echo "Marrow app removed."
echo "User settings were kept at: $HOME/.marrow"
echo "To delete user settings too, run: rm -rf \"$HOME/.marrow\""
read -r -p "Press Enter to close..."
UNINSTALL

cat > "$OUT/Diagnose-Marrow.command" <<'DIAGNOSE'
#!/usr/bin/env bash
set -u

DIR="$(cd "$(dirname "$0")" && pwd)"
APP="${1:-}"
if [ -z "$APP" ]; then
  if [ -d "$DIR/Marrow.app" ]; then
    APP="$DIR/Marrow.app"
  elif [ -d "/Applications/Marrow.app" ]; then
    APP="/Applications/Marrow.app"
  elif [ -d "$HOME/Applications/Marrow.app" ]; then
    APP="$HOME/Applications/Marrow.app"
  else
    APP="/Applications/Marrow.app"
  fi
fi

echo "Marrow macOS diagnostics"
echo "========================"
echo "Date: $(date)"
echo "macOS: $(sw_vers -productVersion 2>/dev/null || true)"
echo "Machine: $(uname -m)"
echo "App: $APP"
echo

if [ ! -d "$APP" ]; then
  echo "ERROR: Marrow.app not found."
  read -r -p "Press Enter to close..."
  exit 1
fi

echo "App executable:"
file "$APP/Contents/MacOS/Marrow" 2>/dev/null || echo "missing"
echo
echo "Cloud brain mode:"
echo "Production packages do not bundle or start Node."
echo
echo "Bundled Node runtimes:"
for node in \
  "$APP/Contents/Resources/brain/node/node" \
  "$APP/Contents/Resources/brain/node/darwin-x64/node" \
  "$APP/Contents/Resources/brain/node/darwin-arm64/node"; do
  if [ -x "$node" ]; then
    file "$node"
    "$node" --version 2>/dev/null || true
  else
    echo "missing or not executable: $node"
  fi
done
echo

echo "Packaged brain server:"
ls -l "$APP/Contents/Resources/brain/dist/server.js" "$APP/Contents/Resources/brain/dist/brain/src/server.js" 2>/dev/null || true
ls -ld "$APP/Contents/Resources/brain-darwin-x64" "$APP/Contents/Resources/brain-darwin-arm64" 2>/dev/null || true
ls -l "$APP/Contents/Resources/brain-darwin-x64/node/node" "$APP/Contents/Resources/brain-darwin-arm64/node/node" 2>/dev/null || true
echo

if ! pgrep -x Marrow >/dev/null 2>&1; then
  echo "Marrow is not running. Opening it for a startup test..."
  open "$APP"
  sleep 6
fi

echo "Running processes:"
pgrep -fl "Marrow|node.*marrow|node.*server.js" || true
echo
echo "Brain port:"
if nc -z 127.0.0.1 7700 >/dev/null 2>&1; then
  echo "Local fallback is listening on ws://localhost:7700"
else
  echo "No local fallback brain is listening. This is expected for cloud-only packages."
fi
echo
echo "~/.marrow/macos.log tail:"
tail -n 80 "$HOME/.marrow/macos.log" 2>/dev/null || echo "no macos.log"
echo
echo "~/.marrow/brain-macos.log tail:"
tail -n 120 "$HOME/.marrow/brain-macos.log" 2>/dev/null || echo "no brain-macos.log"
echo
read -r -p "Press Enter to close..."
DIAGNOSE

cat > "$OUT/instructions.txt" <<'README'
Marrow for macOS - quick start
==============================

Version: $VERSION
Channel: $CHANNEL

Recommended install from the DMG
--------------------------------

1. Open Marrow-macos.dmg.
2. Drag Marrow.app to Applications, or double-click Install-Marrow.command.
3. If macOS blocks it, Control-click Marrow.app, choose Open, then confirm.
4. Open Settings from the menu-bar icon and sign in to Marrow Cloud.
5. Use Control+Option+Space as push-to-talk. Release the keys when done speaking.
6. Use the Marrow menu-bar island/icon for Settings, Privacy Permissions, or Quit.

Permissions
-----------

Grant these in System Settings > Privacy & Security:

- Accessibility: lets Marrow inspect and control UI when you approve automation.
- Screen Recording: lets Marrow understand the visible screen.
- Microphone: lets Marrow hear push-to-talk voice input.

What to configure
-----------------

Normal users should not need API keys. Marrow Cloud provides hosted models and
voice after sign-in and email verification.

Only configure provider keys if you specifically want bring-your-own-provider
mode:

- OpenAI API key, Anthropic API key, OpenRouter API key, Gemini key, DeepSeek key,
  Groq key, Mistral key, or local Ollama.
- DEFAULT_MODEL controls cheap/background work.
- AGENT_MODEL controls Marrow's main agent.
- OLLAMA_BASE_URL can point at a local Ollama server, usually http://localhost:11434.

Recommended for voice:

- Deepgram API key for low-latency speech-to-text.
- DEEPGRAM_TTS=1 if you want Deepgram text-to-speech.

Optional integrations:

- Email: EMAIL_ADDRESS and EMAIL_PASSWORD. For Gmail, use an app password.
- Google Calendar: GOOGLE_CALENDAR_CLIENT_ID, GOOGLE_CALENDAR_CLIENT_SECRET,
  GOOGLE_CALENDAR_REFRESH_TOKEN.
- Spotify: SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET, SPOTIFY_REFRESH_TOKEN.
- Notifications: SLACK_WEBHOOK_URL, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID,
  MARROW_WEBHOOK_URL.
- Search/memory: EXA_API_KEY, RETAINDB_API_KEY.

Where settings live
-------------------

Marrow stores user secrets locally at:

  ~/.marrow/.env

Personal instructions are stored at:

  ~/.marrow/custom_capabilities.md

After changing Settings while Marrow is already running, quit and reopen Marrow so
the cloud connection reloads the updated device session.

Security notes
--------------

- Do not share a zip or dmg that already contains your own .env or API keys.
- Marrow connects to Marrow Cloud by default.
- Email sends, calendar writes, external messages, purchases, deletes, and other
  sensitive actions should require explicit review before they happen.

Troubleshooting
---------------

- If Marrow does not start, check:
  ~/.marrow/macos.log
  ~/.marrow/brain-macos.log
- Or run Diagnose-Marrow.command from the DMG/build folder and send the output.
- If voice does not work, confirm Microphone permission and Deepgram/OpenAI key.
- If screen understanding or clicking does not work, confirm Screen Recording and
  Accessibility permissions, then quit and reopen Marrow.
- If macOS says the app is damaged or cannot be opened, run:
  xattr -dr com.apple.quarantine /Applications/Marrow.app
- The DMG is intended to be universal for Intel and Apple Silicon. If it only
  works on the Mac that built it, rebuild with MARROW_MACOS_ARCHES=universal.
README
cp "$OUT/instructions.txt" "$OUT/README.txt"
sed -i '' "s/Version: \\\$VERSION/Version: $VERSION/" "$OUT/instructions.txt" "$OUT/README.txt"
sed -i '' "s/Channel: \\\$CHANNEL/Channel: $CHANNEL/" "$OUT/instructions.txt" "$OUT/README.txt"
chmod +x "$OUT/Install-Marrow.command" "$OUT/Uninstall-Marrow.command" "$OUT/Diagnose-Marrow.command"

echo "==> Signing app"
codesign --force --deep --sign "$SIGN_IDENTITY" "$APP"

if [ "$NOTARIZE" = "1" ]; then
  APP_NOTARY_ZIP="$OUT/Marrow-$VERSION-macos-notary.zip"
  rm -f "$APP_NOTARY_ZIP"
  echo "==> Creating app notarization archive"
  ditto -c -k --keepParent "$APP" "$APP_NOTARY_ZIP"
  notary_submit "$APP_NOTARY_ZIP"
  staple_target "$APP"
fi

echo "==> Creating zip"
pushd "$OUT" >/dev/null
zip -qry "$(basename "$ZIP")" "Marrow.app" "Install-Marrow.command" "Uninstall-Marrow.command" "Diagnose-Marrow.command" "instructions.txt" "README.txt"
popd >/dev/null
cp "$ZIP" "$LATEST_ZIP"

echo "==> Creating Sparkle update zip"
pushd "$OUT" >/dev/null
zip -qry "$(basename "$SPARKLE_ZIP")" "Marrow.app"
popd >/dev/null
cp "$SPARKLE_ZIP" "$LATEST_SPARKLE_ZIP"

find_sparkle_tool() {
  if [ -n "${MARROW_SPARKLE_GENERATE_APPCAST_PATH:-}" ] && [ -x "${MARROW_SPARKLE_GENERATE_APPCAST_PATH:-}" ]; then
    echo "$MARROW_SPARKLE_GENERATE_APPCAST_PATH"
    return 0
  fi
  find "$SHELL/.build" -type f -name generate_appcast 2>/dev/null | while IFS= read -r tool; do
    if [ -x "$tool" ]; then
      echo "$tool"
      break
    fi
  done
}

if [ "$SPARKLE_GENERATE_APPCAST" != "0" ]; then
  GENERATE_APPCAST="$(find_sparkle_tool || true)"
  if [ -n "$GENERATE_APPCAST" ] && [ -n "$SPARKLE_PUBLIC_ED_KEY" ]; then
    echo "==> Generating Sparkle appcast"
    mkdir -p "$SPARKLE_UPDATES"
    cp "$SPARKLE_ZIP" "$SPARKLE_UPDATES/$(basename "$SPARKLE_ZIP")"
    if [ -n "$RELEASE_NOTES_FILE" ] && [ -f "$RELEASE_NOTES_FILE" ]; then
      case "$RELEASE_NOTES_FILE" in
        *.html) cp "$RELEASE_NOTES_FILE" "$SPARKLE_UPDATES/$(basename "$SPARKLE_ZIP" .zip).html" ;;
        *.md) cp "$RELEASE_NOTES_FILE" "$SPARKLE_UPDATES/$(basename "$SPARKLE_ZIP" .zip).md" ;;
      esac
    fi
    APPCAST_ARGS=()
    if [ -n "$ARTIFACT_BASE_URL" ]; then
      APPCAST_ARGS+=(--download-url-prefix "${ARTIFACT_BASE_URL%/}/")
    fi
    "$GENERATE_APPCAST" "${APPCAST_ARGS[@]}" "$SPARKLE_UPDATES"
    if [ -f "$SPARKLE_UPDATES/appcast.xml" ]; then
      cp "$SPARKLE_UPDATES/appcast.xml" "$SPARKLE_APPCAST"
    fi
  elif [ "$CHANNEL" != "dev" ]; then
    echo "Sparkle appcast generation failed: generate_appcast tool or signing key is unavailable." >&2
    echo "Set MARROW_SPARKLE_GENERATE_APPCAST=0 only for non-production/manual-feed builds." >&2
    exit 1
  else
    echo "Skipping Sparkle appcast generation for dev build."
  fi
fi

echo "==> Creating dmg"
mkdir -p "$DMG_ROOT"
cp -R "$APP" "$DMG_ROOT/Marrow.app"
cp "$OUT/Install-Marrow.command" "$DMG_ROOT/Install-Marrow.command"
cp "$OUT/Uninstall-Marrow.command" "$DMG_ROOT/Uninstall-Marrow.command"
cp "$OUT/Diagnose-Marrow.command" "$DMG_ROOT/Diagnose-Marrow.command"
cp "$OUT/instructions.txt" "$DMG_ROOT/instructions.txt"
cp "$OUT/README.txt" "$DMG_ROOT/README.txt"
ln -s /Applications "$DMG_ROOT/Applications"
hdiutil create -volname "Marrow" -srcfolder "$DMG_ROOT" -ov -format UDZO "$DMG" >/dev/null
rm -rf "$DMG_ROOT"
if [ "$SIGN_IDENTITY" != "-" ]; then
  echo "==> Signing dmg"
  codesign --force --sign "$SIGN_IDENTITY" "$DMG"
fi
notary_submit "$DMG"
staple_target "$DMG"
cp "$DMG" "$LATEST_DMG"

echo "==> Writing release manifest"
export MARROW_MANIFEST_PATH="$MANIFEST"
export MARROW_RELEASE_SQL_PATH="$RELEASE_SQL"
export MARROW_PACKAGE_VERSION="$VERSION"
export MARROW_PACKAGE_CHANNEL="$CHANNEL"
export MARROW_PACKAGE_PLATFORM="macos"
export MARROW_PACKAGE_ZIP="$ZIP"
export MARROW_PACKAGE_SPARKLE_ZIP="$SPARKLE_ZIP"
export MARROW_PACKAGE_DMG="$DMG"
export MARROW_PACKAGE_BASE_URL="$ARTIFACT_BASE_URL"
export MARROW_PACKAGE_MIN_VERSION="$MIN_SUPPORTED_VERSION"
export MARROW_PACKAGE_ROLLOUT="$ROLLOUT_PERCENT"
export MARROW_PACKAGE_NOTES_FILE="$RELEASE_NOTES_FILE"
export MARROW_PACKAGE_SPARKLE_FEED_URL="$SPARKLE_FEED_URL"
node <<'NODE'
const fs = require("fs")
const crypto = require("crypto")
const path = require("path")

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")
}
function size(file) {
  return fs.statSync(file).size
}
function joinUrl(base, leaf) {
  return base ? `${base.replace(/\/+$/, "")}/${leaf}` : leaf
}
function sqlQuote(value) {
  return `'${String(value ?? "").replace(/'/g, "''")}'`
}

const version = process.env.MARROW_PACKAGE_VERSION
const channel = process.env.MARROW_PACKAGE_CHANNEL || "stable"
const platform = process.env.MARROW_PACKAGE_PLATFORM || "macos"
const baseUrl = process.env.MARROW_PACKAGE_BASE_URL || ""
const minSupportedVersion = process.env.MARROW_PACKAGE_MIN_VERSION || version
const rolloutPercent = Number(process.env.MARROW_PACKAGE_ROLLOUT || "100")
const zip = process.env.MARROW_PACKAGE_ZIP
const sparkleZip = process.env.MARROW_PACKAGE_SPARKLE_ZIP
const dmg = process.env.MARROW_PACKAGE_DMG
const notesFile = process.env.MARROW_PACKAGE_NOTES_FILE || ""
const sparkleFeedUrl = process.env.MARROW_PACKAGE_SPARKLE_FEED_URL || ""
const publishedAt = new Date().toISOString()
const notes = notesFile && fs.existsSync(notesFile)
  ? fs.readFileSync(notesFile, "utf8").trim()
  : `Marrow ${version} for macOS.`

const artifacts = [
  {
    kind: "app_zip",
    filename: path.basename(zip),
    url: joinUrl(baseUrl, path.basename(zip)),
    sha256: sha256(zip),
    size_bytes: size(zip),
  },
  {
    kind: "sparkle_zip",
    filename: path.basename(sparkleZip),
    url: joinUrl(baseUrl, path.basename(sparkleZip)),
    sha256: sha256(sparkleZip),
    size_bytes: size(sparkleZip),
  },
  {
    kind: "dmg",
    filename: path.basename(dmg),
    url: joinUrl(baseUrl, path.basename(dmg)),
    sha256: sha256(dmg),
    size_bytes: size(dmg),
  },
]

const primary = artifacts.find((a) => a.kind === "dmg") || artifacts[0]
const id = `marrow-${platform}-${channel}-${version}`
const manifest = {
  schema_version: 1,
  app: "marrow",
  platform,
  channel,
  version,
  update_system: "sparkle",
  sparkle_feed_url: sparkleFeedUrl,
  min_supported_version: minSupportedVersion,
  rollout_percent: rolloutPercent,
  published_at: publishedAt,
  notes,
  artifacts,
  cloud_release: {
    id,
    channel_slug: channel,
    platform,
    version,
    artifact_url: primary.url,
    sha256: primary.sha256,
    min_supported_version: minSupportedVersion,
    rollout_percent: rolloutPercent,
    published_at: publishedAt,
  },
}

fs.writeFileSync(process.env.MARROW_MANIFEST_PATH, JSON.stringify(manifest, null, 2) + "\n")
fs.writeFileSync(
  process.env.MARROW_RELEASE_SQL_PATH,
  `INSERT OR REPLACE INTO app_releases\n` +
    `  (id, channel_slug, platform, version, artifact_url, sha256, notes, min_supported_version, rollout_percent, published_at)\n` +
    `VALUES\n` +
    `  (${sqlQuote(id)}, ${sqlQuote(channel)}, ${sqlQuote(platform)}, ${sqlQuote(version)}, ${sqlQuote(primary.url)}, ${sqlQuote(primary.sha256)}, ${sqlQuote(notes)}, ${sqlQuote(minSupportedVersion)}, ${rolloutPercent}, ${sqlQuote(publishedAt)});\n`
)
NODE
cp "$MANIFEST" "$LATEST_MANIFEST"

echo ""
echo "Done."
echo "App: $APP"
echo "Zip: $ZIP"
echo "Sparkle Zip: $SPARKLE_ZIP"
echo "DMG: $DMG"
[ -f "$SPARKLE_APPCAST" ] && echo "Appcast: $SPARKLE_APPCAST"
echo "Manifest: $MANIFEST"
echo "Release SQL: $RELEASE_SQL"
