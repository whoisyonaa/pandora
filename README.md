<p align="center"><img src="docs/assets/pandora-logo.png" width="88" alt="Pandora logo"></p>

# Pandora

A local-first password manager for Windows and Android. Use it offline, or sync your encrypted vault with WebDAV or your own Pandora Local Server. Neither sync service receives your master password or decrypted entries.

## Downloads

Choose the matching file from [GitHub Releases](https://github.com/whoisyonaa/pandora/releases). The v1.1.1 distribution includes different platform versions on purpose:

| Platform | File | What to expect |
| --- | --- | --- |
| Windows x64 | `Pandora-Setup-1.1.0.exe` | Install once, then open Pandora from the Start menu. This is not the portable build. The installer has no Authenticode signature. |
| Android | `Pandora-Android-1.1.1.apk` | Original Pandora app ID and release signer, with the corrected launcher, splash and sign-in branding. |
| Local Server | `Pandora-Local-Server-1.0.0.zip` | Standalone server. Node.js 24.14+ with `node:sqlite`; no npm packages required. |

Verify a download against the release's `SHA256SUMS.txt`. **Before updating, save an encrypted backup and make sure you know your master password. Do not uninstall the previous Android app to get around a signature mismatch.** A newer Android WebView is required; see the [release verification notes](docs/RELEASE-1.1.md).

## See it in use

The screens below come from test runs with fictional entries. The app UI shown is in Russian.

| Windows vault | Android launcher |
| --- | --- |
| [![Windows vault with a masked password and recovery codes](docs/demo/windows-vault.png)](docs/demo/windows-vault.png) | [![Pandora launcher icon before and after the Android branding fix](docs/demo/android-launcher-comparison.png)](docs/demo/android-launcher-comparison.png) |
| Search, folders, tags, favourites and one-time recovery codes. | Android 1.1.0, then 1.1.1 on a light and a dark AOSP launcher. |

- [Review a CSV before importing](docs/demo/windows-import.png), or [restore selected records from an encrypted backup](docs/demo/windows-selective-restore.png) without replacing the current vault.
- [Resolve conflicting sync changes field by field](docs/demo/windows-merge.png). Independent edits can merge automatically; known one-time recovery-code usage is synced.
- [Save a smart collection](docs/demo/windows-smart-collections.png) without moving records. The password generator can remember rules for individual sites.
- [See the Android vault layout](docs/demo/android-preview-vault.png) from an earlier Preview run. Android also has system Autofill without an intermediate clipboard copy and optional device-local PIN unlock.

## Self-hosted sync

Keep a vault entirely offline, connect an existing compatible WebDAV directory, or run [Pandora Local Server](pandora-local-server/README.md). The local server stores encrypted snapshots and revision metadata. It checks versions before accepting writes and handles one token per device. Use trusted HTTPS for clients; the default HTTP listener is for loopback checks only.

## Build and verification

From a clean checkout:

```sh
npm ci --ignore-scripts
npm run check
npm run test:live
node --test pandora-local-server/test/server.test.mjs
```

See the [engineering build guide](docs/BUILD.md), [migration and recovery guide](docs/MIGRATION.md), and [tested platforms and limits](docs/RELEASE-1.1.md). Tests use synthetic vaults, a private emulator and loopback servers. Pandora has not had an independent security audit.

Pandora and Local Server are marked **UNLICENSED**. Third-party components keep their own licenses.
