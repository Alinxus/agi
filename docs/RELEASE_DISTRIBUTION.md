# Marrow Release and Distribution

Marrow should ship like a product, not as an ad hoc executable.

The release system has three jobs:

- Build signed, versioned artifacts for each platform.
- Publish release metadata that the cloud, website, and desktop app can trust.
- Give users a stable install/update path that does not change every release.

## Release Channels

Use the same channels everywhere:

- `stable`: normal users.
- `beta`: trusted users who want newer builds.
- `dev`: internal smoke tests.

The cloud API exposes product release metadata:

```text
GET /v1/releases?platform=windows&channel=stable
GET /v1/releases?platform=macos&channel=stable
```

The desktop "Check for Updates" flow uses this endpoint for release notes and
download metadata. The platform-native updaters should own installation.

## Distribution Decision

The target production distribution stack is:

- Windows: MSIX plus App Installer (`.appinstaller`) for install and updates.
- macOS: Sparkle 2 appcast updates for the direct-download app.

The current zip/setup/dmg outputs are transitional artifacts. Keep them because
they are useful for internal builds, early testers, and fallback downloads, but
do not build a permanent custom updater around them.

Why this direction:

- MSIX gives Windows a modern package format with reliable install/uninstall,
  signing, clean versioning, and App Installer update settings.
- Sparkle is the standard direct-download macOS updater path and works with
  signed update archives and appcast feeds.
- Both approaches let Marrow feel like installed software instead of a folder
  of files.

Important caveat: Marrow must validate that MSIX packaging does not break its
local brain process, accessibility/screen automation, browser sidecars, or
user-owned `%USERPROFILE%\.marrow` data model. If MSIX containerization blocks
a core desktop-operator feature, use MSIX with external location or keep a
signed installer fallback for that channel.

## Artifact Shape

Every packaging run should produce versioned artifacts plus stable aliases.

Windows transitional artifacts:

```text
release/
  Marrow-0.1.0-windows-win-x64.zip
  Marrow-Setup-0.1.0-windows-win-x64.exe
  Marrow-0.1.0-windows-win-x64.manifest.json
  Marrow-0.1.0-windows-win-x64.release.sql
  Marrow-windows-win-x64.zip
  Marrow-Setup-windows-win-x64.exe
  Marrow-windows-win-x64.manifest.json
```

Windows production target:

```text
release/
  Marrow-0.1.0-windows-win-x64.msix
  Marrow-0.1.0-windows-win-x64.msixbundle
  Marrow-0.1.0-windows-win-x64.appinstaller
  Marrow-windows-win-x64.appinstaller
```

Starter template: `packaging/windows/Marrow.appinstaller.template.xml`.

macOS transitional artifacts:

```text
release-macos/
  Marrow-0.1.0-macos.zip
  Marrow-0.1.0-macos.dmg
  Marrow-0.1.0-macos.manifest.json
  Marrow-0.1.0-macos.release.sql
  Marrow-macos.zip
  Marrow-macos.dmg
  Marrow-macos.manifest.json
```

macOS production target:

```text
release-macos/
  Marrow-0.1.0-macos.zip
  appcast-stable.xml
  appcast-beta.xml
```

Starter template: `packaging/macos/appcast.template.xml`.

The stable aliases are for website/download links. The versioned artifacts are
for auditability and rollback.

## Build Commands

Windows transitional build:

```powershell
.\package-windows.ps1 `
  -Version 0.1.0 `
  -Channel stable `
  -ArtifactBaseUrl "https://downloads.example.com/marrow"
```

macOS transitional build:

```bash
MARROW_VERSION=0.1.0 \
MARROW_RELEASE_CHANNEL=stable \
MARROW_ARTIFACT_BASE_URL="https://downloads.example.com/marrow" \
./package-macos.sh
```

If `Version` / `MARROW_VERSION` is omitted, the packaging scripts use
`brain/package.json`.

## Publishing to Cloud

Each packaging script writes a `.release.sql` file that upserts one row into
`app_releases`.

Example:

```bash
wrangler d1 execute marrow-prod --remote --file release/Marrow-0.1.0-windows-win-x64.release.sql
```

The cloud release record is product metadata. It should point to the primary
installer/update entry:

- Windows now: setup exe. Windows target: `.appinstaller`.
- macOS now: dmg. macOS target: Sparkle appcast/update archive.

The full `.manifest.json` remains useful for website rendering, checksums,
artifact lists, rollout controls, and future server-side release automation.

## Code Signing

Startup-grade distribution requires signing.

Windows:

- Sign `Marrow.msix` and the `.appinstaller` flow with a trusted certificate.
- Keep Authenticode-signed setup exe/zip artifacts as fallback downloads.
- Publish a stable `.appinstaller` URL per channel, for example:
  `https://downloads.example.com/marrow/windows/stable/Marrow.appinstaller`.

macOS:

- Sign with Developer ID.
- Notarize the app/update archive before publishing stable builds.
- Add Sparkle 2 to `Marrow.app`, set `SUFeedURL`, and ship an EdDSA public key.
- Publish appcasts per channel, for example:
  `https://downloads.example.com/marrow/macos/stable/appcast.xml`.
- Keep unsigned builds in `dev` only.

## Updater Roadmap

Phase 1: Update check. Implemented.

- "Check for Updates" exists in the Windows tray, Windows pill menu, and macOS
  menu-bar menu.
- It fetches `/v1/releases`.
- It compares semantic versions.
- It shows release notes and a download button.

Phase-1 hardening now in place:

- Windows update checks download the selected artifact and verify SHA-256 before launching it when release metadata provides a hash.
- Release manifests and cloud release rows include SHA-256 for primary artifacts.
- Settings surfaces expose update checks from the shell menu. Release-channel selection is still a phase-2 polish item, not a stable blocker.

Phase 2: Real platform updater.

- Windows: produce signed `Marrow.msix` and `Marrow.appinstaller`, then make
  "Check for Updates" open the App Installer flow for the configured channel.
- macOS: integrate Sparkle 2 and generate signed appcasts from the notarized
  `.zip` or `.dmg`.
- Keep `/v1/releases` as product metadata for website, release notes, rollout,
  and kill-switch decisions.

Phase 3: Background updates.

- Windows: configure App Installer automatic update policy.
- macOS: enable Sparkle automatic checks.
- Add rollback policy and staged rollout controls before enabling this for
  `stable`.

Do not fake silent auto-update before signing and rollback are in place.
