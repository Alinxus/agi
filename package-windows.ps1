param(
  [string]$Configuration = "Release",
  [string]$Runtime = "win-x64",
  [string]$OutputRoot = "",
  [switch]$FrameworkDependent,
  [string]$Version = "",
  [string]$Channel = "stable",
  [string]$ArtifactBaseUrl = "",
  [string]$MinSupportedVersion = "",
  [int]$RolloutPercent = 100,
  [string]$NotesFile = "",
  [switch]$BundleLocalBrain
)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = Split-Path -Parent $root
$brain = Join-Path $root "brain"
$shell = Join-Path $root "shells/windows"

if (-not $OutputRoot) {
  $OutputRoot = Join-Path $root "release"
}

$Version = $Version.Trim()
if (-not $Version) {
  Push-Location $brain
  $Version = (node -p "require('./package.json').version").Trim()
  Pop-Location
}
if (-not $Version) { throw "Version is required." }
if (-not $MinSupportedVersion) { $MinSupportedVersion = $Version }
$Channel = $Channel.Trim().ToLowerInvariant()
$artifactPrefix = "Marrow-$Version-windows-$Runtime"
$assemblyVersion = ($Version -split "[-+]")[0]
if (($assemblyVersion.Split(".").Count) -eq 3) { $assemblyVersion = "$assemblyVersion.0" }

$stage = Join-Path $OutputRoot "Marrow"
$zip = Join-Path $OutputRoot "$artifactPrefix.zip"
$setupExe = Join-Path $OutputRoot "Marrow-Setup-$Version-windows-$Runtime.exe"
$manifestPath = Join-Path $OutputRoot "$artifactPrefix.manifest.json"
$releaseSqlPath = Join-Path $OutputRoot "$artifactPrefix.release.sql"
$latestZip = Join-Path $OutputRoot "Marrow-windows-$Runtime.zip"
$latestSetupExe = Join-Path $OutputRoot "Marrow-Setup-windows-$Runtime.exe"
$latestManifest = Join-Path $OutputRoot "Marrow-windows-$Runtime.manifest.json"
$setupPayload = Join-Path $OutputRoot "setup-payload"

function Reset-Dir([string]$path) {
  if (Test-Path $path) { Remove-Item -LiteralPath $path -Recurse -Force }
  New-Item -ItemType Directory -Path $path | Out-Null
}

function Copy-Dir([string]$from, [string]$to) {
  if (-not (Test-Path $from)) { throw "Missing path: $from" }
  New-Item -ItemType Directory -Path $to -Force | Out-Null
  Copy-Item -Path (Join-Path $from "*") -Destination $to -Recurse -Force
}

function Get-Sha256([string]$path) {
  if (-not (Test-Path $path)) { return "" }
  return (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash.ToLowerInvariant()
}

function Join-Url([string]$base, [string]$leaf) {
  if (-not $base) { return $leaf }
  return $base.TrimEnd("/") + "/" + $leaf
}

function SqlQuote([string]$value) {
  if ($null -eq $value) { return "NULL" }
  return "'" + $value.Replace("'", "''") + "'"
}

if ($BundleLocalBrain) {
  Write-Host "==> Building local brain fallback"
  Push-Location $brain
  if (-not (Test-Path (Join-Path $brain "node_modules"))) {
    npm ci
  }
  npm run build
  Pop-Location
} else {
  Write-Host "==> Cloud-only package: skipping local Node brain bundle"
}

Write-Host "==> Publishing Windows shell"
Push-Location $shell
$tempNugetConfig = Join-Path $env:TEMP "marrow-pack-nuget.config"
@"
<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <clear />
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />
  </packageSources>
</configuration>
"@ | Set-Content -Path $tempNugetConfig -Encoding UTF8

$publishArgs = @("publish", ".\Marrow.csproj", "-c", $Configuration, "-r", $Runtime, "--configfile", $tempNugetConfig, "-p:PublishSingleFile=false", "-p:Platform=x64")
$publishArgs += "-p:Version=$Version"
$publishArgs += "-p:AssemblyVersion=$assemblyVersion"
$publishArgs += "-p:FileVersion=$assemblyVersion"
if ($FrameworkDependent) {
  $publishArgs += "--self-contained"
  $publishArgs += "false"
} else {
  $publishArgs += "--self-contained"
  $publishArgs += "true"
}
dotnet @publishArgs
if ($LASTEXITCODE -ne 0 -and -not $FrameworkDependent) {
  Write-Host "Self-contained publish failed; retrying framework-dependent publish."
  dotnet publish .\Marrow.csproj -c $Configuration -r $Runtime --configfile $tempNugetConfig --self-contained false -p:PublishSingleFile=false -p:Platform=x64
}
Pop-Location

$publishDir = Join-Path $shell "bin/x64/$Configuration/net10.0-windows10.0.19041.0/$Runtime/publish"
if (-not (Test-Path $publishDir)) { throw "Publish output not found: $publishDir" }

Write-Host "==> Staging bundle"
Reset-Dir $stage
Copy-Dir $publishDir $stage
if (Test-Path (Join-Path $root "THIRD_PARTY_NOTICES.md")) {
  Copy-Item (Join-Path $root "THIRD_PARTY_NOTICES.md") $stage -Force
}

if ($BundleLocalBrain) {
  $bundleBrain = Join-Path $stage "brain"
  New-Item -ItemType Directory -Path $bundleBrain | Out-Null
  Copy-Dir (Join-Path $brain "dist") (Join-Path $bundleBrain "dist")
  Copy-Dir (Join-Path $brain "skills") (Join-Path $bundleBrain "skills")
  $compiledSkillDir = Join-Path $bundleBrain "dist/brain/skills"
  Copy-Dir (Join-Path $brain "skills") $compiledSkillDir
  if (Test-Path (Join-Path $root "browser_sidecar.py")) {
    Copy-Item (Join-Path $root "browser_sidecar.py") (Join-Path $bundleBrain "dist/browser_sidecar.py") -Force
  }
  Copy-Item (Join-Path $brain "package.json") $bundleBrain -Force
  Copy-Item (Join-Path $brain "package-lock.json") $bundleBrain -Force
  if (Test-Path (Join-Path $brain ".env.example")) {
    Copy-Item (Join-Path $brain ".env.example") $bundleBrain -Force
  }

  Write-Host "==> Installing production brain dependencies"
  Push-Location $bundleBrain
  npm install --omit=dev
  Pop-Location

  Write-Host "==> Bundling Node runtime"
  $nodeExe = (Get-Command node.exe -ErrorAction Stop).Source
  $nodeDir = Join-Path $bundleBrain "node"
  New-Item -ItemType Directory -Path $nodeDir -Force | Out-Null
  Copy-Item $nodeExe (Join-Path $nodeDir "node.exe") -Force
}

$installScript = @'
param(
  [switch]$Launch,
  [switch]$StartAtLogin
)

$ErrorActionPreference = "Stop"
$source = Split-Path -Parent $MyInvocation.MyCommand.Path
$installRoot = Join-Path $env:LOCALAPPDATA "Marrow"
$desktop = [Environment]::GetFolderPath("Desktop")
$startMenu = Join-Path ([Environment]::GetFolderPath("StartMenu")) "Programs"
$startMenuShortcut = Join-Path $startMenu "Marrow.lnk"
$desktopShortcut = Join-Path $desktop "Marrow.lnk"
$exe = Join-Path $installRoot "Marrow.exe"

function New-Shortcut([string]$path, [string]$target, [string]$workingDir) {
  $shell = New-Object -ComObject WScript.Shell
  $shortcut = $shell.CreateShortcut($path)
  $shortcut.TargetPath = $target
  $shortcut.WorkingDirectory = $workingDir
  $shortcut.IconLocation = $target
  $shortcut.Description = "Marrow local AI assistant"
  $shortcut.Save()
}

if (-not (Test-Path (Join-Path $source "Marrow.exe"))) {
  throw "Run this script from the extracted Marrow folder, beside Marrow.exe."
}

Get-Process -Name "Marrow" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 500

$sourcePath = (Resolve-Path $source).Path
$installPath = if (Test-Path $installRoot) { (Resolve-Path $installRoot).Path } else { "" }
if ((Test-Path $installRoot) -and ($sourcePath -ne $installPath)) {
  Remove-Item -LiteralPath $installRoot -Recurse -Force
}
New-Item -ItemType Directory -Path $installRoot -Force | Out-Null

if ($sourcePath -ne (Resolve-Path $installRoot).Path) {
  Copy-Item -Path (Join-Path $source "*") -Destination $installRoot -Recurse -Force
}

New-Item -ItemType Directory -Path $startMenu -Force | Out-Null
New-Shortcut -path $startMenuShortcut -target $exe -workingDir $installRoot
New-Shortcut -path $desktopShortcut -target $exe -workingDir $installRoot

if ($StartAtLogin) {
  New-Item -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Force | Out-Null
  Set-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "Marrow" -Value "`"$exe`""
}

Write-Host ""
Write-Host "Marrow installed to: $installRoot"
Write-Host "Shortcuts created:"
Write-Host "  $desktopShortcut"
Write-Host "  $startMenuShortcut"
Write-Host ""

if ($Launch) {
  Start-Process -FilePath $exe -WorkingDirectory $installRoot
}
'@
Set-Content -Path (Join-Path $stage "Install-Marrow.ps1") -Value $installScript -Encoding UTF8

$uninstallScript = @'
param(
  [switch]$DeleteUserData
)

$ErrorActionPreference = "Stop"
$installRoot = Join-Path $env:LOCALAPPDATA "Marrow"
$desktopShortcut = Join-Path ([Environment]::GetFolderPath("Desktop")) "Marrow.lnk"
$startMenuShortcut = Join-Path (Join-Path ([Environment]::GetFolderPath("StartMenu")) "Programs") "Marrow.lnk"
$runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"

Get-Process -Name "Marrow" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Remove-ItemProperty -Path $runKey -Name "Marrow" -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $desktopShortcut -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $startMenuShortcut -Force -ErrorAction SilentlyContinue

if (Test-Path $installRoot) {
  Remove-Item -LiteralPath $installRoot -Recurse -Force
}

if ($DeleteUserData) {
  Remove-Item -LiteralPath (Join-Path $env:USERPROFILE ".marrow") -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host "Marrow uninstalled. User settings in %USERPROFILE%\.marrow were kept unless -DeleteUserData was used."
'@
Set-Content -Path (Join-Path $stage "Uninstall-Marrow.ps1") -Value $uninstallScript -Encoding UTF8

$instructions = @"
Marrow for Windows - quick start
================================

Version: $Version
Channel: $Channel

Recommended install:
1. Double-click Marrow-Setup-$Version-windows-$Runtime.exe.
2. If Windows SmartScreen appears, choose More info -> Run anyway.
3. Marrow installs to %LOCALAPPDATA%\Marrow and creates Desktop/Start Menu shortcuts.
4. On first launch, sign in to Marrow Cloud from Settings.
5. Use Ctrl+Alt+Space as push-to-talk. Release the keys when you are done speaking.
6. Right-click the Marrow tray icon for Settings or Quit.

Portable zip mode:
1. Unzip the whole Marrow folder.
2. Double-click Marrow.exe, or run Install-Marrow.ps1 to copy it to %LOCALAPPDATA%\Marrow.
3. If Windows SmartScreen appears, choose More info -> Run anyway.
4. On first launch, sign in to Marrow Cloud from Settings.
5. Use Ctrl+Alt+Space as push-to-talk. Release the keys when you are done speaking.
6. Right-click the Marrow tray icon for Settings or Quit.

What to configure
-----------------

Required for the agent:
- OpenAI API key, Anthropic API key, OpenRouter API key, Gemini key, DeepSeek key,
  Groq key, or Mistral key.
- DEFAULT_MODEL controls cheap/background work. Example: gpt-4o-mini.
- AGENT_MODEL controls Marrow's main agent. Example: gpt-4o or another strong model.

Recommended for voice:
- Deepgram API key for low-latency speech-to-text.
- DEEPGRAM_TTS=1 if you want Deepgram text-to-speech.
- Without Deepgram, Marrow can still use OpenAI-backed voice pieces if OpenAI is set.

Optional integrations:
- Email: EMAIL_ADDRESS and EMAIL_PASSWORD. For Gmail, use an app password.
  IMAP/SMTP hosts are auto-detected for Gmail, Outlook, iCloud, and Yahoo.
- Google Calendar: GOOGLE_CALENDAR_CLIENT_ID, GOOGLE_CALENDAR_CLIENT_SECRET,
  GOOGLE_CALENDAR_REFRESH_TOKEN.
- Spotify: SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET, SPOTIFY_REFRESH_TOKEN.
- Slack/Telegram/Webhook notifications: SLACK_WEBHOOK_URL, TELEGRAM_BOT_TOKEN,
  TELEGRAM_CHAT_ID, MARROW_WEBHOOK_URL.
- Search/memory: EXA_API_KEY, RETAINDB_API_KEY.

Where settings live
-------------------

Marrow stores user secrets locally at:
  %USERPROFILE%\.marrow\.env

Personal instructions are stored at:
  %USERPROFILE%\.marrow\custom_capabilities.md

Production builds use the Marrow Cloud brain. Local brain fallback skills are
included only when the package is built with -BundleLocalBrain.

After changing Settings while Marrow is already running, quit and reopen Marrow so
the cloud connection reloads the updated device session.

Security notes
--------------

- Do not share a zip that already contains your own .env or API keys.
- Marrow connects to Marrow Cloud by default.
- Email sends, calendar writes, external messages, purchases, deletes, and other
  sensitive actions should require explicit review before they happen.

Troubleshooting
---------------

- If Marrow does not start, check:
  %USERPROFILE%\.marrow\crash.log
- If voice does not work, confirm your microphone permission and Deepgram/OpenAI key.
- If the brain is offline, confirm sign-in in Settings, then quit Marrow from the
  tray and reopen Marrow.exe.
"@
Set-Content -Path (Join-Path $stage "instructions.txt") -Value $instructions -Encoding UTF8
Set-Content -Path (Join-Path $stage "README.txt") -Value $instructions -Encoding UTF8

Write-Host "==> Creating zip"
New-Item -ItemType Directory -Path $OutputRoot -Force | Out-Null
if (Test-Path $zip) { Remove-Item -LiteralPath $zip -Force }
Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $zip -Force
Copy-Item $zip $latestZip -Force

Write-Host "==> Creating setup exe"
Reset-Dir $setupPayload
$setupSrc = Join-Path $setupPayload "src"
New-Item -ItemType Directory -Path $setupSrc -Force | Out-Null
@"
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <OutputType>WinExe</OutputType>
    <TargetFramework>net10.0-windows</TargetFramework>
    <UseWindowsForms>true</UseWindowsForms>
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
    <EnableDefaultCompileItems>false</EnableDefaultCompileItems>
    <AssemblyName>Marrow-Setup-windows-$Runtime</AssemblyName>
  </PropertyGroup>
  <ItemGroup>
    <Compile Include="Program.cs" />
  </ItemGroup>
</Project>
"@ | Set-Content -Path (Join-Path $setupSrc "MarrowSetup.csproj") -Encoding UTF8
@"
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Windows.Forms;

public static class Program
{
    [STAThread]
    public static int Main(string[] args)
    {
        try
        {
            var exeDir = AppContext.BaseDirectory;
            var zipName = "$(Split-Path -Leaf $zip)";
            var zip = Path.Combine(exeDir, zipName);
            if (!File.Exists(zip))
            {
                zip = Path.Combine(Environment.CurrentDirectory, zipName);
            }
            if (!File.Exists(zip))
            {
                MessageBox.Show("Put this setup exe beside " + zipName + " and run it again.", "Marrow Setup");
                return 1;
            }

            var extractRoot = Path.Combine(Path.GetTempPath(), "MarrowSetup-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(extractRoot);
            ZipFile.ExtractToDirectory(zip, extractRoot, true);
            var installer = Directory.GetFiles(extractRoot, "Install-Marrow.ps1", SearchOption.AllDirectories).FirstOrDefault();
            if (installer == null) throw new FileNotFoundException("Install-Marrow.ps1 missing from release zip.");

            var proc = Process.Start(new ProcessStartInfo
            {
                FileName = "powershell.exe",
                Arguments = "-NoProfile -ExecutionPolicy Bypass -File \"" + installer + "\" -Launch",
                UseShellExecute = false,
                CreateNoWindow = false,
            });
            proc?.WaitForExit();
            return proc?.ExitCode ?? 0;
        }
        catch (Exception ex)
        {
            MessageBox.Show(ex.Message, "Marrow Setup failed");
            return 1;
        }
    }
}
"@ | Set-Content -Path (Join-Path $setupSrc "Program.cs") -Encoding UTF8

if (Test-Path $setupExe) { Remove-Item -LiteralPath $setupExe -Force }
dotnet publish (Join-Path $setupSrc "MarrowSetup.csproj") -c Release -r $Runtime --self-contained true -p:PublishSingleFile=true -p:PublishTrimmed=false -o $setupPayload
$builtSetup = Join-Path $setupPayload "Marrow-Setup-windows-$Runtime.exe"
if (Test-Path $builtSetup) {
  Copy-Item $builtSetup $setupExe -Force
  Copy-Item $setupExe $latestSetupExe -Force
} else {
  Write-Warning "setup exe was not found after publish: $builtSetup"
}

Write-Host "==> Writing release manifest"
$publishedAt = (Get-Date).ToUniversalTime().ToString("o")
$zipName = Split-Path -Leaf $zip
$setupName = Split-Path -Leaf $setupExe
$zipSha = Get-Sha256 $zip
$setupSha = Get-Sha256 $setupExe
$notes = if ($NotesFile -and (Test-Path $NotesFile)) { (Get-Content -Raw -Path $NotesFile).Trim() } else { "Marrow $Version for Windows ($Runtime)." }
$primaryUrl = if (Test-Path $setupExe) { Join-Url $ArtifactBaseUrl $setupName } else { Join-Url $ArtifactBaseUrl $zipName }
$primarySha = if (Test-Path $setupExe) { $setupSha } else { $zipSha }

$artifacts = @(
  [ordered]@{
    kind = "portable_zip"
    filename = $zipName
    url = Join-Url $ArtifactBaseUrl $zipName
    sha256 = $zipSha
    size_bytes = (Get-Item -LiteralPath $zip).Length
  }
)
if (Test-Path $setupExe) {
  $artifacts += [ordered]@{
    kind = "setup_exe"
    filename = $setupName
    url = Join-Url $ArtifactBaseUrl $setupName
    sha256 = $setupSha
    size_bytes = (Get-Item -LiteralPath $setupExe).Length
  }
}

$manifest = [ordered]@{
  schema_version = 1
  app = "marrow"
  platform = "windows"
  runtime = $Runtime
  channel = $Channel
  version = $Version
  min_supported_version = $MinSupportedVersion
  rollout_percent = $RolloutPercent
  published_at = $publishedAt
  notes = $notes
  artifacts = $artifacts
  cloud_release = [ordered]@{
    id = "marrow-windows-$Runtime-$Channel-$Version"
    channel_slug = $Channel
    platform = "windows"
    version = $Version
    artifact_url = $primaryUrl
    sha256 = $primarySha
    min_supported_version = $MinSupportedVersion
    rollout_percent = $RolloutPercent
    published_at = $publishedAt
  }
}
$manifest | ConvertTo-Json -Depth 8 | Set-Content -Path $manifestPath -Encoding UTF8
Copy-Item $manifestPath $latestManifest -Force

$releaseId = "marrow-windows-$Runtime-$Channel-$Version"
$sql = @"
INSERT OR REPLACE INTO app_releases
  (id, channel_slug, platform, version, artifact_url, sha256, notes, min_supported_version, rollout_percent, published_at)
VALUES
  ($(SqlQuote $releaseId), $(SqlQuote $Channel), 'windows', $(SqlQuote $Version), $(SqlQuote $primaryUrl), $(SqlQuote $primarySha), $(SqlQuote $notes), $(SqlQuote $MinSupportedVersion), $RolloutPercent, $(SqlQuote $publishedAt));
"@
Set-Content -Path $releaseSqlPath -Value $sql -Encoding UTF8

Write-Host ""
Write-Host "Done."
Write-Host "Folder: $stage"
Write-Host "Zip:    $zip"
if (Test-Path $setupExe) { Write-Host "Setup:  $setupExe" }
Write-Host "Manifest: $manifestPath"
Write-Host "Release SQL: $releaseSqlPath"
