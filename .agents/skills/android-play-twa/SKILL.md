---
name: android-play-twa
description: >-
  Use this skill when modifying the Android Trusted Web Activity wrapper under android/,
  adaptive launcher icons, Play Store listing assets, Digital Asset Links,
  android/scripts/check-aab-compliance.py, or .github/workflows/release-android.yml.
---

# Android TWA & Google Play Runbook (`dev.mowery.recipes`)

`Recipes` (`dev.mowery.recipes`) is a thin Trusted Web Activity built with Gradle `9.1.0`, AGP `9.0.1`, and `com.google.androidbrowserhelper:androidbrowserhelper:2.8.0`. Web and recipe updates go live immediately via GitHub Pages; only ship a new `.aab` when changing Android manifest entries, icons, target SDK, or launcher behavior.

## 1. Toolchain & Environment

- **JDK 21** (Temurin): `~/.local/jdks/temurin-21`
- **Android SDK (API 36)**: `~/Android/Sdk` (`compileSdk = 36`, `targetSdk = 36`, `minSdk = 29`)
- **Upload keystore & credentials** (local only, never committed): `~/.android/keyrings/mowery-recipes-upload.jks` and `~/.android/keyrings/mowery-recipes-upload.env` (`chmod 600`)
- **Archived bundles**: `~/.android/keyrings/mowery-recipes-1.0.0.aab`, `~/.android/keyrings/mowery-recipes-1.0.1.aab`, `~/.android/keyrings/mowery-recipes-1.0.2.aab`, `~/.android/keyrings/mowery-recipes-1.0.3.aab`
- **Shell exports**:

```bash
export JAVA_HOME="$HOME/.local/jdks/temurin-21"
export ANDROID_HOME="$HOME/Android/Sdk"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$PATH"
```

## 2. Manifest & Lifecycle Invariants

- **Required TWA components** in `android/app/src/main/AndroidManifest.xml`:
  - Use upstream `com.google.androidbrowserhelper.trusted.LauncherActivity` directly (no custom `OfflineFirstTwaLauncherActivity`).
  - Declare `com.google.androidbrowserhelper.trusted.ManageDataLauncherActivity` and wire `android:manageSpaceActivity` to avoid launch crashes (`IllegalArgumentException` when Chrome/Android resolves site data management).
  - Keep `com.google.androidbrowserhelper.trusted.FocusActivity`, `androidx.core.content.FileProvider` (`@xml/filepaths` for `twa_splash/`), `androix.browser.trusted.NAVIGATION_BAR_DIVIDER_COLOR{,_DARK}` (exact upstream `androix` spelling), `LAUNCH_HANDLER_CLIENT_MODE=navigate-existing`, `METADATA_SHARE_TARGET` (`@string/share_target`, `ACTION_SEND` `text/plain`), and `ShortcutTrampolineActivity` shortcuts in `@xml/shortcuts`.
  - Omit unused `NotificationPermissionRequestActivity`, `DelegationService`, and `WebViewFallbackActivity`.
- **App Links isolation**: Scope intent filters away from `/cliploop/app` so `dev.mowery.cliploop` keeps ownership.
- **Zero permissions**: Declare zero `<uses-permission>` entries (no `INTERNET`, `ACCESS_NETWORK_STATE`, or `POST_NOTIFICATIONS`); Chrome renders the site and handles networking and offline Service Worker caching.
- **Digital Asset Links**: Keep both `dev.mowery.cliploop` and `dev.mowery.recipes` (`handle_all_urls`) plus `delegate_permission/common.query_webapk` for `/manifest.webmanifest`, `/de/manifest.webmanifest`, and `/pt-br/manifest.webmanifest` in `static/.well-known/assetlinks.json`. Use `bun run play:fingerprint "<SHA256>"` when adding Play App Signing certificates.
- **Lint config**: `android/app/build.gradle.kts` disables `AndroidGradlePluginVersion`, `GradleDependency`, `NewerVersionAvailable`, and `OldTargetApi` so GitHub Actions runners with newer SDK metadata do not fail `lintDebug` on `targetSdk = 36`.

## 3. Adaptive Icons, PWA Icons, & Play Graphics

- **Vector adaptive icon XMLs**:
  - `android/app/src/main/res/drawable/ic_launcher_background.xml` — Full-bleed royal plum background (`#4A1D8E` / `#5E2CA5`).
  - `android/app/src/main/res/drawable/ic_launcher_foreground.xml` — Safe-zone scaled open book mark.
  - `android/app/src/main/res/drawable/ic_launcher_monochrome.xml` — `evenOdd` monochrome vector for Android themed icons.
  - `android/app/src/main/res/mipmap-anydpi/ic_launcher.xml` and `ic_launcher_round.xml`.
- **Generated PNG & SVG assets** (from `scripts/generate-play-assets.ts`):
  - `bun run play:icons` — Fast (`--icons-only`, no Playwright): regenerates `mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher{,_round}.png`, `512×512` `icon.png` for `en-US`, `de-DE`, and `pt-BR`, and unified PWA assets in `static/` (`favicon.svg`, `favicon.ico`, `apple-touch-icon.png`, `icon_{192,512}.png`, `maskable_icon_{192,512}.png`).
  - `bun run play:assets` — Full run via Playwright: regenerates icons, `1024×500` feature graphics, phone screenshots (`1080×1920`), and 10-inch tablet screenshots (`1920×1200`) under `android/fastlane/metadata/android/{en-US,de-DE,pt-BR}/images/`.

## 4. Verification & Release Runbook

- **Automated guards**:
  - `android/app/src/test/kotlin/dev/mowery/recipes/RouteScopeTest.kt` guards App Links exclusions, zero `<uses-permission>` entries, `LauncherActivity` / `ManageDataLauncherActivity`, omitted unused components, and adaptive icon XML declarations.
  - `android/scripts/check-aab-compliance.py` checks both the built `.aab` (passing `--require-signed` in release CI) and `AndroidManifest.xml` (zero OS permissions, `LauncherActivity`, `ManageDataLauncherActivity`, `androix` divider keys, `ShortcutTrampolineActivity`, bounds-checked ELF64 alignment).
- **Local checks**:

```bash
bun run check:android
python3 android/scripts/check-aab-compliance.py
```

- **Headless emulator smoke test** (for manifest, icon, or launcher changes): build an R8-minified release APK, install it on an AVD, launch it, verify an empty crash buffer in `adb logcat`, and confirm `Launching Trusted Web Activity` handoff to Chrome.
- **Release**: push a SemVer tag (`git tag vX.Y.Z && git push origin vX.Y.Z`) or dispatch `.github/workflows/release-android.yml`. The workflow computes a monotonic `versionCode` (`MAJOR*10000 + MINOR*100 + PATCH`), checks compliance, publishes a GitHub Release with SHA-256 checksums, uploads the `.aab` with `r0adkll/upload-google-play@v1` (`tracks:`), and syncs Play listings via `android/scripts/sync-play-listing.py`.
