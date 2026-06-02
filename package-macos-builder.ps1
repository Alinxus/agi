param(
  [string]$OutputRoot = ""
)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $OutputRoot) {
  $OutputRoot = Join-Path $root "release-macos-builder"
}

$stage = Join-Path $OutputRoot "Marrow-macos-builder"
$zip = Join-Path $OutputRoot "Marrow-macos-builder.zip"

function Reset-Dir([string]$path) {
  $resolvedParent = Resolve-Path (Split-Path -Parent $path) -ErrorAction SilentlyContinue
  if ($resolvedParent -and -not ((Join-Path $resolvedParent.Path "")).StartsWith((Join-Path (Resolve-Path $root).Path ""), [StringComparison]::OrdinalIgnoreCase)) {
    throw "Refusing to reset path outside repo: $path"
  }
  if (Test-Path $path) { Remove-Item -LiteralPath $path -Recurse -Force }
  New-Item -ItemType Directory -Path $path -Force | Out-Null
}

function Copy-DirFiltered([string]$from, [string]$to, [string[]]$extraExcludeDirs = @()) {
  if (-not (Test-Path $from)) { throw "Missing path: $from" }
  New-Item -ItemType Directory -Path $to -Force | Out-Null
  $excludeDirs = @("node_modules", "dist", ".build", "bin", "obj", ".git", ".next", "release", "release-macos", "release-macos-builder") + $extraExcludeDirs
  $excludeFiles = @("*.log", "*.tmp", "*.zip", "*.dmg", "*.exe", "*.dll", "*.pdb", ".env", ".env.local")
  $args = @($from, $to, "/E", "/NFL", "/NDL", "/NJH", "/NJS", "/NP", "/XD") + $excludeDirs + @("/XF") + $excludeFiles
  robocopy @args | Out-Null
  if ($LASTEXITCODE -gt 7) { throw "robocopy failed copying $from to $to with exit code $LASTEXITCODE" }
}

function Write-LfFile([string]$path, [string]$content) {
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($path, $content.Replace("`r`n", "`n"), $utf8NoBom)
}

New-Item -ItemType Directory -Path $OutputRoot -Force | Out-Null
Reset-Dir $stage

Write-Host "==> Staging macOS builder kit"
$agiStage = Join-Path $stage "agi"
New-Item -ItemType Directory -Path $agiStage -Force | Out-Null

Copy-Item (Join-Path $root "package-macos.sh") $agiStage -Force
if (Test-Path (Join-Path $root "browser_sidecar.py")) {
  Copy-Item (Join-Path $root "browser_sidecar.py") $agiStage -Force
}
if (Test-Path (Join-Path $root "THIRD_PARTY_NOTICES.md")) {
  Copy-Item (Join-Path $root "THIRD_PARTY_NOTICES.md") $agiStage -Force
}

Copy-DirFiltered (Join-Path $root "protocol") (Join-Path $agiStage "protocol")
Copy-DirFiltered (Join-Path $root "brain") (Join-Path $agiStage "brain")
Copy-DirFiltered (Join-Path $root "shells/macos") (Join-Path $agiStage "shells/macos")

$devBuildCommand = @'
#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR/agi"
chmod +x ./package-macos.sh
export MARROW_RELEASE_CHANNEL="${MARROW_RELEASE_CHANNEL:-dev}"
export MARROW_SPARKLE_GENERATE_APPCAST="${MARROW_SPARKLE_GENERATE_APPCAST:-0}"
export MARROW_NOTARIZE="${MARROW_NOTARIZE:-0}"
./package-macos.sh

echo
echo "Dev build complete. Outputs:"
echo "  $DIR/agi/release-macos/Marrow-macos.zip"
echo "  $DIR/agi/release-macos/Marrow-macos.dmg"
'@
Write-LfFile (Join-Path $stage "Build-Marrow-Dev.command") $devBuildCommand
Copy-Item (Join-Path $stage "Build-Marrow-Dev.command") (Join-Path $stage "Build-Marrow-DMG.command") -Force

$productionBuildCommand = @'
#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="$DIR/marrow-macos-release.env"

if [ ! -f "$ENV_FILE" ]; then
  cp "$DIR/marrow-macos-release.env.example" "$ENV_FILE"
  echo "Created $ENV_FILE"
  echo "Edit it with your Developer ID, Sparkle key, feed URL, and notarization settings, then rerun this command."
  exit 1
fi

set -a
source "$ENV_FILE"
set +a

cd "$DIR/agi"
chmod +x ./package-macos.sh
export MARROW_RELEASE_CHANNEL="${MARROW_RELEASE_CHANNEL:-stable}"
export MARROW_SPARKLE_GENERATE_APPCAST="${MARROW_SPARKLE_GENERATE_APPCAST:-auto}"
export MARROW_NOTARIZE="${MARROW_NOTARIZE:-1}"
./package-macos.sh

echo
echo "Production build complete. Upload these files together:"
echo "  $DIR/agi/release-macos/Marrow-macos.dmg"
echo "  $DIR/agi/release-macos/Marrow-macos-sparkle.zip"
echo "  $DIR/agi/release-macos/appcast.xml"
echo "  $DIR/agi/release-macos/Marrow-macos.manifest.json"
echo "  $DIR/agi/release-macos/Marrow-<version>-macos.release.sql"
'@
Write-LfFile (Join-Path $stage "Build-Marrow-Production.command") $productionBuildCommand

$sparkleKeysCommand = @'
#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR/agi/shells/macos"

echo "Resolving Sparkle tools..."
swift package resolve
swift build -c release

TOOL="$(find .build -type f -name generate_keys 2>/dev/null | head -n 1 || true)"
if [ -z "$TOOL" ]; then
  echo "Could not find Sparkle generate_keys under shells/macos/.build."
  echo "Install Sparkle tools manually or check the SwiftPM build output."
  exit 1
fi

"$TOOL"
'@
Write-LfFile (Join-Path $stage "Generate-Sparkle-Keys.command") $sparkleKeysCommand

$diagnoseBuiltCommand = @'
#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
DIAG="$DIR/agi/release-macos/Diagnose-Marrow.command"

if [ ! -x "$DIAG" ]; then
  echo "No diagnostic command found yet. Build the DMG first:"
  echo "  ./Build-Marrow-Dev.command"
  exit 1
fi

"$DIAG"
'@
Write-LfFile (Join-Path $stage "Diagnose-Built-Marrow.command") $diagnoseBuiltCommand

$releaseEnvExample = @'
# Marrow macOS production release settings.
# Copy to marrow-macos-release.env, fill values, then run Build-Marrow-Production.command.

MARROW_RELEASE_CHANNEL=stable
MARROW_VERSION=

# Public URL prefix where release files will be uploaded.
# Example: https://downloads.example.com/marrow/macos/stable
MARROW_ARTIFACT_BASE_URL=

# Sparkle appcast URL used by the installed app.
# Example: https://downloads.example.com/marrow/macos/stable/appcast.xml
MARROW_SPARKLE_FEED_URL=

# Sparkle EdDSA public key. Generate with Generate-Sparkle-Keys.command.
MARROW_SPARKLE_PUBLIC_ED_KEY=

# Apple Developer ID Application signing identity.
# Example: Developer ID Application: Bad Theory Labs, LLC (TEAMID1234)
MARROW_CODESIGN_IDENTITY=

# Notarization. Prefer a notarytool keychain profile for CI.
MARROW_NOTARIZE=1
MARROW_NOTARY_PROFILE=

# Alternative notarization credentials if no keychain profile is configured.
MARROW_APPLE_ID=
MARROW_APPLE_TEAM_ID=
MARROW_APP_SPECIFIC_PASSWORD=

# Optional rollout metadata.
MARROW_MIN_SUPPORTED_VERSION=
MARROW_ROLLOUT_PERCENT=100
MARROW_RELEASE_NOTES_FILE=
'@
Write-LfFile (Join-Path $stage "marrow-macos-release.env.example") $releaseEnvExample

$instructions = @'
Marrow macOS builder kit
========================

This zip is meant to be opened on a Mac. It contains the source files and scripts
needed to build a shareable Marrow.app, Marrow-macos.zip, and Marrow-macos.dmg.

What you need on the Mac
------------------------

1. macOS 13 or newer.
2. Xcode Command Line Tools:
     xcode-select --install
3. Node.js 20+:
     brew install node
   or install from nodejs.org.

Build the DMG
-------------

1. Unzip Marrow-macos-builder.zip.
2. Open Terminal in the unzipped Marrow-macos-builder folder.
3. For a local/dev DMG, run:

     chmod +x Build-Marrow-Dev.command Diagnose-Built-Marrow.command agi/package-macos.sh
     ./Build-Marrow-Dev.command

4. The default build targets both Intel and Apple Silicon. To force a local-only
   build for the current Mac, run:

     MARROW_MACOS_ARCHES=host ./Build-Marrow-Dev.command

5. When it finishes, upload/share:

     agi/release-macos/Marrow-macos.dmg

   The script also creates:

     agi/release-macos/Marrow-macos.zip
     agi/release-macos/Marrow.app
     agi/release-macos/Diagnose-Marrow.command

Production Sparkle release
--------------------------

1. Run Generate-Sparkle-Keys.command once on the release Mac and store the
   generated private key securely.
2. Copy marrow-macos-release.env.example to marrow-macos-release.env.
3. Fill in:
   - MARROW_ARTIFACT_BASE_URL
   - MARROW_SPARKLE_FEED_URL
   - MARROW_SPARKLE_PUBLIC_ED_KEY
   - MARROW_CODESIGN_IDENTITY
   - either MARROW_NOTARY_PROFILE or Apple notarization credentials
4. Run:

     chmod +x Build-Marrow-Production.command agi/package-macos.sh
     ./Build-Marrow-Production.command

5. Upload together:
   - agi/release-macos/Marrow-macos.dmg
   - agi/release-macos/Marrow-macos-sparkle.zip
   - agi/release-macos/appcast.xml
   - agi/release-macos/Marrow-macos.manifest.json

Install/test locally
--------------------

1. Open agi/release-macos/Marrow-macos.dmg.
2. Drag Marrow.app to Applications, or run Install-Marrow.command.
3. Control-click Marrow.app and choose Open if macOS blocks unsigned apps.
4. Grant permissions in System Settings > Privacy & Security:
   - Accessibility
   - Screen Recording
   - Microphone
5. Open Settings from the Marrow menu-bar icon and sign in to Marrow Cloud.
   New accounts must verify email before hosted models and voice turn on.

Optional custom provider settings
---------------------------------

Normal users should not need API keys. Marrow Cloud provides hosted models and
voice after sign-in.

Only add custom keys if you specifically want to test bring-your-own-provider
mode:

- OPENAI_API_KEY
- ANTHROPIC_API_KEY
- OPENROUTER_API_KEY
- GOOGLE_API_KEY / GEMINI_API_KEY
- DEEPSEEK_API_KEY
- GROQ_API_KEY
- MISTRAL_API_KEY
- OLLAMA_BASE_URL for local Ollama

Recommended:

- DEFAULT_MODEL for cheaper/background calls.
- AGENT_MODEL for the stronger main agent.
- DEEPGRAM_API_KEY for low-latency push-to-talk voice.

Optional:

- EMAIL_ADDRESS and EMAIL_PASSWORD for email.
- Google Calendar keys.
- Spotify keys.
- Slack/Telegram/webhook notification keys.
- EXA_API_KEY and RETAINDB_API_KEY.

Important security note
-----------------------

Do not put your own .env/API keys in this builder zip before sharing it. The
builder intentionally excludes .env files. Custom user secrets, if needed, live at:

  ~/.marrow/.env

Troubleshooting
---------------

- If the build fails at swift, run xcode-select --install and retry.
- If the build fails at npm, make sure Node.js is installed and run:
    cd agi/brain && npm ci
- If the app opens but the brain is offline, check:
    ~/.marrow/macos.log
    ~/.marrow/brain-macos.log
- Or run:
    chmod +x Diagnose-Built-Marrow.command
    ./Diagnose-Built-Marrow.command
- If the app does absolutely nothing on another Mac, ask them to run:
    file /Applications/Marrow.app/Contents/MacOS/Marrow
    file /Applications/Marrow.app/Contents/Resources/brain/node/darwin-x64/node
    file /Applications/Marrow.app/Contents/Resources/brain/node/darwin-arm64/node
  The first file should include both x86_64 and arm64 for a universal build.
- If screen understanding/clicking fails, grant Screen Recording and Accessibility,
  then quit and reopen Marrow.
'@
Write-LfFile (Join-Path $stage "instructions.txt") $instructions
Copy-Item (Join-Path $stage "instructions.txt") (Join-Path $stage "README.txt") -Force

Write-Host "==> Creating macOS builder zip"
if (Test-Path $zip) { Remove-Item -LiteralPath $zip -Force }
Compress-Archive -Path $stage -DestinationPath $zip -Force

Write-Host ""
Write-Host "Done."
Write-Host "Folder: $stage"
Write-Host "Zip:    $zip"
