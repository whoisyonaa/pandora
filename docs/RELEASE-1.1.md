# Pandora 1.1 release verification

This distribution pairs Windows Setup **1.1.0**, Android **1.1.1** (versionCode 111), and standalone Local Server **1.0.0**. The Windows installer is unchanged by the Android branding update. Verify each download with the release checksum list.

## Windows Setup

The x64 NSIS installer has the previous Pandora product identity and installs the application once. Its 76 embedded files were decoded and compared with the unpacked copy. A separate test installer with its own identifier installed and removed the same application bytes without touching a real Pandora profile. The application started from that installed folder; the real installer was not run over a user's existing Windows installation. The setup has no Authenticode signature.

## Android

Version 1.1.1 uses the original Pandora artwork on the legacy launcher icon, adaptive and round icons, Android 13+ themed icons, native launch screen and in-app sign-in. The adaptive mark stays within the standard safe zone. The [launcher comparison](demo/android-launcher-comparison.png) shows the old launcher icon and the final one under the stock AOSP light and dark appearance. The [splash crop](demo/android-splash.png) comes from an actual cold launch of the signed build.

The APK has ID `com.pandora.passwords`. APK signature schemes v1, v2 and v3 were verified against the same single RSA-4096 certificate as official Pandora 0.2.0 and the 1.1.0 update:

```text
e35442840de5abb5b09ab2bf4ca2cc837a3a45ce9ca911bfa3852cc3229cf51a
```

The exact release APK was installed over the exact 1.1.0 build on a disposable AOSP 35 emulator. Android kept the application identity and first install time. A synthetic record opened after the update and again after restarting and unlocking. The protected Android sign-in screen was not copied from a real device. The installer minimum is API 23, but the interface requires a compatible, current WebView; system Autofill requires API 26 or newer. API 23's legacy v1 signing scheme reports warnings about standard META-INF metadata; API 24 and later use v2 or newer. Earlier APKs signed with a different key are not proven upgrade targets.

## Sync and recovery

Local regression runs cover 327 client tests and strict TypeScript, 25 live HTTPS scenarios, and 17 server cases including validation from the extracted ZIP. Earlier isolated Windows and Android runs covered recovery, merge, WebDAV, Android Autofill and the two clients syncing through a temporary TLS server. A setup smoke test, emulator tests and synthetic migration fixtures are not an independent security audit or a guarantee for all platforms and historic vault formats.

The public demonstrations show synthetic entries only. No production vault, server, physical test phone, signing material or real account was used for the images or migration tests.

[Back to Pandora](../README.md) · [Detailed test matrix (Russian)](VERIFICATION.md)
