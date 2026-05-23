param(
  [string]$Configuration = "Release",
  [string]$Runtime = "win-x64",
  [string]$OutputRoot = "",
  [string]$Version = "",
  [string]$Channel = "stable",
  [string]$ArtifactBaseUrl = "",
  [string]$PublisherDn = "",
  [string]$PublisherDisplayName = "Bad Theory Labs",
  [string]$PackageName = "BadTheoryLabs.Marrow",
  [string]$CertificateThumbprint = "",
  [switch]$CreateDevCertificate,
  [switch]$TrustDevCertificate,
  [string]$TimestampUrl = "http://timestamp.digicert.com"
)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$brain = Join-Path $root "brain"
$packaging = Join-Path $root "packaging/windows"

if (-not $OutputRoot) {
  $OutputRoot = Join-Path $root "release-msix"
}

if (-not $Version) {
  Push-Location $brain
  $Version = (node -p "require('./package.json').version").Trim()
  Pop-Location
}
if (-not $Version) { throw "Version is required." }
if (-not $PublisherDn) {
  throw "PublisherDn is required. Example: -PublisherDn 'CN=Bad Theory Labs, O=Bad Theory Labs, C=US'"
}

$Channel = $Channel.Trim().ToLowerInvariant()
if (-not $ArtifactBaseUrl -and $Channel -ne "dev") {
  throw "ArtifactBaseUrl is required for stable/beta MSIX releases."
}
if (-not $CertificateThumbprint -and $Channel -ne "dev") {
  throw "CertificateThumbprint is required for stable/beta MSIX releases. Use -Channel dev for unsigned local packaging."
}
$devCertificatePath = Join-Path $OutputRoot "$PackageName-dev-signing.cer"
$versionCore = ($Version -split "[-+]")[0]
$parts = @($versionCore.Split("."))
while ($parts.Count -lt 4) { $parts += "0" }
$version4 = ($parts[0..3] -join ".")
$processorArchitecture = if ($Runtime -match "arm64") { "arm64" } elseif ($Runtime -match "x86") { "x86" } else { "x64" }
$artifactPrefix = "Marrow-$Version-windows-$Runtime"
$stage = Join-Path $OutputRoot "msix-stage"
$msix = Join-Path $OutputRoot "$artifactPrefix.msix"
$appInstaller = Join-Path $OutputRoot "$artifactPrefix.appinstaller"
$latestAppInstaller = Join-Path $OutputRoot "Marrow-windows-$Runtime.appinstaller"
$manifestJson = Join-Path $OutputRoot "$artifactPrefix.msix.manifest.json"
$releaseSql = Join-Path $OutputRoot "$artifactPrefix.msix.release.sql"

function Find-Tool([string]$name, [string[]]$extraGlobs = @()) {
  $cmd = Get-Command $name -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($glob in $extraGlobs) {
    $match = Get-ChildItem -Path $glob -ErrorAction SilentlyContinue |
      Sort-Object FullName -Descending |
      Select-Object -First 1
    if ($match) { return $match.FullName }
  }
  return ""
}

function Get-WindowsSdkRoots() {
  $roots = New-Object System.Collections.Generic.List[string]
  foreach ($regPath in @(
    "HKLM:\SOFTWARE\Microsoft\Windows Kits\Installed Roots",
    "HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows Kits\Installed Roots"
  )) {
    $props = Get-ItemProperty $regPath -ErrorAction SilentlyContinue
    if ($props -and $props.KitsRoot10) { $roots.Add($props.KitsRoot10) }
  }
  foreach ($fallback in @(
    "${env:ProgramFiles(x86)}\Windows Kits\10",
    "${env:ProgramFiles}\Windows Kits\10",
    "C:\Windows Kits\10"
  )) {
    if ($fallback) { $roots.Add($fallback) }
  }
  $roots |
    Where-Object { $_ -and (Test-Path $_) } |
    ForEach-Object { (Resolve-Path $_).Path } |
    Sort-Object -Unique
}

function Reset-Dir([string]$path) {
  if (Test-Path $path) { Remove-Item -LiteralPath $path -Recurse -Force }
  New-Item -ItemType Directory -Path $path -Force | Out-Null
}

function Copy-Dir([string]$from, [string]$to) {
  if (-not (Test-Path $from)) { throw "Missing path: $from" }
  New-Item -ItemType Directory -Path $to -Force | Out-Null
  Copy-Item -Path (Join-Path $from "*") -Destination $to -Recurse -Force
}

function Write-Template([string]$templatePath, [string]$outPath, [hashtable]$values) {
  $text = Get-Content -Raw -Path $templatePath
  foreach ($key in $values.Keys) {
    $text = $text.Replace("{{$key}}", [string]$values[$key])
  }
  Set-Content -Path $outPath -Value $text -Encoding UTF8
}

function Sha256([string]$path) {
  (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash.ToLowerInvariant()
}

function Join-Url([string]$base, [string]$leaf) {
  if (-not $base) { return $leaf }
  return $base.TrimEnd("/") + "/" + $leaf
}

function SqlQuote([string]$value) {
  if ($null -eq $value) { return "''" }
  "'" + $value.Replace("'", "''") + "'"
}

function Ensure-DevCertificate() {
  if (-not $CreateDevCertificate) { return "" }

  $existing = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert -ErrorAction SilentlyContinue |
    Where-Object { $_.Subject -eq $PublisherDn } |
    Sort-Object NotAfter -Descending |
    Select-Object -First 1

  $cert = $existing
  if (-not $cert) {
    Write-Host "==> Creating development code-signing certificate"
    $cert = New-SelfSignedCertificate `
      -Type CodeSigningCert `
      -Subject $PublisherDn `
      -CertStoreLocation Cert:\CurrentUser\My `
      -KeyAlgorithm RSA `
      -KeyLength 2048 `
      -HashAlgorithm SHA256 `
      -KeyExportPolicy Exportable `
      -NotAfter (Get-Date).AddYears(2)
  }

  New-Item -ItemType Directory -Path $OutputRoot -Force | Out-Null
  Export-Certificate -Cert $cert -FilePath $devCertificatePath -Force | Out-Null

  if ($TrustDevCertificate) {
    Write-Host "==> Trusting development certificate for current user"
    Import-Certificate -FilePath $devCertificatePath -CertStoreLocation Cert:\CurrentUser\TrustedPeople | Out-Null
  }

  return $cert.Thumbprint
}

$sdkRoots = @(Get-WindowsSdkRoots)
$makeAppxGlobs = @()
$signToolGlobs = @()
foreach ($sdkRoot in $sdkRoots) {
  $makeAppxGlobs += (Join-Path $sdkRoot "bin\*\x64\makeappx.exe")
  $makeAppxGlobs += (Join-Path $sdkRoot "App Certification Kit\makeappx.exe")
  $signToolGlobs += (Join-Path $sdkRoot "bin\*\x64\signtool.exe")
  $signToolGlobs += (Join-Path $sdkRoot "App Certification Kit\signtool.exe")
}

$makeAppx = Find-Tool "makeappx.exe" $makeAppxGlobs
$signTool = Find-Tool "signtool.exe" $signToolGlobs
if (-not $makeAppx) { throw "makeappx.exe not found. Install the Windows SDK or add makeappx.exe to PATH." }

if (-not $CertificateThumbprint) {
  $CertificateThumbprint = Ensure-DevCertificate
}
if (-not $signTool -and $CertificateThumbprint) { throw "signtool.exe not found. Install the Windows SDK or add signtool.exe to PATH." }

Write-Host "==> Building transitional Windows bundle"
& (Join-Path $root "package-windows.ps1") `
  -Configuration $Configuration `
  -Runtime $Runtime `
  -OutputRoot $OutputRoot `
  -Version $Version `
  -Channel $Channel `
  -ArtifactBaseUrl $ArtifactBaseUrl

$bundle = Join-Path $OutputRoot "Marrow"
if (-not (Test-Path (Join-Path $bundle "Marrow.exe"))) {
  throw "Expected staged bundle missing: $bundle"
}

Write-Host "==> Staging MSIX layout"
Reset-Dir $stage
Copy-Dir $bundle $stage
$assets = Join-Path $stage "Assets"
New-Item -ItemType Directory -Path $assets -Force | Out-Null

# Minimal placeholder assets. Replace with real brand assets before stable.
Add-Type -AssemblyName System.Drawing
foreach ($asset in @(
  @{ Name = "StoreLogo.png"; Width = 50; Height = 50 },
  @{ Name = "Square44x44Logo.png"; Width = 44; Height = 44 },
  @{ Name = "Square150x150Logo.png"; Width = 150; Height = 150 },
  @{ Name = "Wide310x150Logo.png"; Width = 310; Height = 150 }
)) {
  $bitmap = New-Object System.Drawing.Bitmap $asset["Width"], $asset["Height"]
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.Clear([System.Drawing.Color]::FromArgb(16, 16, 18))
  $brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(109, 114, 255))
  $diameter = [Math]::Min($asset["Width"], $asset["Height"]) - 12
  $graphics.FillEllipse($brush, 6, 6, $diameter, $diameter)
  $graphics.Dispose()
  $bitmap.Save((Join-Path $assets $asset["Name"]), [System.Drawing.Imaging.ImageFormat]::Png)
  $bitmap.Dispose()
}

Write-Template `
  (Join-Path $packaging "Package.appxmanifest.template.xml") `
  (Join-Path $stage "AppxManifest.xml") `
  @{
    PACKAGE_NAME = $PackageName
    PUBLISHER_DN = $PublisherDn
    PUBLISHER_DISPLAY_NAME = $PublisherDisplayName
    VERSION_4_PART = $version4
  }

Write-Host "==> Creating MSIX"
if (Test-Path $msix) { Remove-Item -LiteralPath $msix -Force }
& $makeAppx pack /d $stage /p $msix /o
if ($LASTEXITCODE -ne 0) { throw "makeappx.exe failed with exit code $LASTEXITCODE." }
if (-not (Test-Path $msix)) { throw "MSIX was not created: $msix" }

if ($CertificateThumbprint) {
  Write-Host "==> Signing MSIX"
  & $signTool sign /fd SHA256 /sha1 $CertificateThumbprint /tr $TimestampUrl /td SHA256 $msix
  if ($LASTEXITCODE -ne 0) { throw "signtool.exe failed with exit code $LASTEXITCODE." }
} else {
  Write-Warning "MSIX is unsigned. Pass -CertificateThumbprint for stable/beta releases."
}

Write-Host "==> Writing App Installer file"
$msixUrl = Join-Url $ArtifactBaseUrl (Split-Path -Leaf $msix)
$appInstallerUrl = Join-Url $ArtifactBaseUrl (Split-Path -Leaf $latestAppInstaller)
Write-Template `
  (Join-Path $packaging "Marrow.appinstaller.template.xml") `
  $appInstaller `
  @{
    VERSION_4_PART = $version4
    APPINSTALLER_URL = $appInstallerUrl
    PACKAGE_NAME = $PackageName
    PUBLISHER_DN = $PublisherDn
    PROCESSOR_ARCHITECTURE = $processorArchitecture
    MSIX_URL = $msixUrl
  }
Copy-Item $appInstaller $latestAppInstaller -Force

$publishedAt = (Get-Date).ToUniversalTime().ToString("o")
$sha = Sha256 $msix
$releaseId = "marrow-windows-msix-$Runtime-$Channel-$Version"
$primaryUrl = $appInstallerUrl
$record = [ordered]@{
  schema_version = 1
  app = "marrow"
  platform = "windows"
  runtime = $Runtime
  channel = $Channel
  version = $Version
  update_system = "msix_appinstaller"
  appinstaller_url = $appInstallerUrl
  artifacts = @(
    [ordered]@{
      kind = "msix"
      filename = Split-Path -Leaf $msix
      url = $msixUrl
      sha256 = $sha
      size_bytes = (Get-Item -LiteralPath $msix).Length
    },
    [ordered]@{
      kind = "appinstaller"
      filename = Split-Path -Leaf $appInstaller
      url = $primaryUrl
      sha256 = Sha256 $appInstaller
      size_bytes = (Get-Item -LiteralPath $appInstaller).Length
    }
  )
}
$record | ConvertTo-Json -Depth 8 | Set-Content -Path $manifestJson -Encoding UTF8

$sql = @"
INSERT OR REPLACE INTO app_releases
  (id, channel_slug, platform, version, artifact_url, sha256, notes, min_supported_version, rollout_percent, published_at)
VALUES
  ($(SqlQuote $releaseId), $(SqlQuote $Channel), 'windows', $(SqlQuote $Version), $(SqlQuote $primaryUrl), $(SqlQuote $sha), 'Marrow $Version for Windows via MSIX/App Installer.', $(SqlQuote $Version), 100, $(SqlQuote $publishedAt));
"@
Set-Content -Path $releaseSql -Value $sql -Encoding UTF8

Write-Host ""
Write-Host "Done."
Write-Host "MSIX:         $msix"
Write-Host "AppInstaller: $appInstaller"
Write-Host "Manifest:     $manifestJson"
Write-Host "Release SQL:  $releaseSql"
if ($devCertificatePath -and (Test-Path $devCertificatePath)) {
  Write-Host "Dev cert:     $devCertificatePath"
}
