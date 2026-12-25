# Google Play Store Publishing Guide (`dev.mowery.recipes`)

**Recipes** (`dev.mowery.recipes`) is a thin **Trusted Web Activity (TWA)** wrapper built with Google's official `com.google.androidbrowserhelper:androidbrowserhelper` library (`2.8.0`). It launches `https://mowery.dev/?source=pwa` fullscreen in Chrome without a URL bar, reusing the live PWA's Service Worker, offline cache, scaling, conversions, kitchen timers, and translations.

Recipe updates and web deployments go live **instantly** without uploading a new Android App Bundle. You only need to ship a new `.aab` when changing Android manifest settings, icons, target SDK, or launcher behavior.

---

## Current status

- **Play Console app:** `Recipes` (`dev.mowery.recipes`, App ID `4972641530432641388`, direct Production access).
- **Signing & keystore:**
  - Upload keystore: `~/.android/keyrings/mowery-recipes-upload.jks` (alias `recipes`, passwords in `~/.android/keyrings/mowery-recipes-upload.env`, `chmod 600` — **back up both files offline**).
  - Upload key SHA-256: `B7:23:FE:9C:FB:64:FD:1D:7A:36:C1:19:6B:51:33:64:B7:95:F4:02:F7:26:D2:E5:F3:54:FD:07:25:B9:4E:2A`
  - Play App Signing SHA-256: `96:3D:8C:B3:77:A3:95:E0:1D:F2:E4:24:2E:14:99:0E:93:28:3C:D8:00:07:BC:0A:42:EE:05:4E:35:96:F5:6A`
  - Archived signed bundles: `~/.android/keyrings/mowery-recipes-1.0.0.aab` (343 KB), `~/.android/keyrings/mowery-recipes-1.0.1.aab` (350 KB), `~/.android/keyrings/mowery-recipes-1.0.2.aab`, and `~/.android/keyrings/mowery-recipes-1.0.3.aab`.
- **GitHub Actions secrets** on `jermowery/jermowery.github.io`:
  - `KEYSTORE_BASE64`, `KEY_ALIAS`, `KEYSTORE_PASSWORD`, `KEY_PASSWORD`, `PLAY_SERVICE_ACCOUNT_JSON` (`cliploop-play-publisher@android-video-to-gif.iam.gserviceaccount.com`, granted app permissions on `dev.mowery.recipes`).
- **Digital Asset Links & deep links:**
  - Live at `https://mowery.dev/.well-known/assetlinks.json`, verifying both `dev.mowery.recipes` fingerprints while preserving `dev.mowery.cliploop`.
  - Play Console Deep Links reports **All links working — No issues found** across all 9 recipe paths. `/cliploop/app` stays owned by `dev.mowery.cliploop`.
- **Zero tracking & privacy policy:**
  - Google Analytics is removed from `mowery.dev`. Localized privacy policies live at `https://mowery.dev/privacy/`, `/de/privacy/`, and `/pt-br/privacy/`.
  - All 10 App Content declarations are complete: no ads, no data collected or shared, Food & Drink category, All Ages IARC rating.
- **Store listings, protections, & releases:**
  - Localized listings for `en-US`, `de-DE`, and `pt-BR` sync via `android/scripts/sync-play-listing.py` (`title.txt` = `Recipes`, short/full descriptions, full-bleed purple `512×512` icon, `1024×500` feature graphic, four `1080×1920` phone screenshots, and two `1920×1200` 7-inch and 10-inch tablet screenshots per locale).
  - Store category: `Food & Drink`. Tags: `Food & drink`, `Recipe`.
  - Protections (`Protected with Play`): Play App Signing, automatic protection (`Installer checks`), and always-on Play Store protections are active. Pre-launch reports run automatically on uploads.
  - Internal testing opt-in: `https://play.google.com/apps/internaltest/4701698028145812094` (testers: `jermowery@gmail.com`, `jeremy@mowery.dev`).
  - Release `1.0.0` (`10000`) is live on Production (`Available on Google Play`, 178 countries/regions).
  - Release `1.0.1` (`10001`) fixed the launch crash (`ManageDataLauncherActivity`) and shipped the full-bleed purple open-book adaptive icon (`ic_launcher_background.xml`, enlarged safe-zone `ic_launcher_foreground.xml`, `evenOdd` `ic_launcher_monochrome.xml`, regenerated legacy mipmaps, and Play Store `icon.png`).
  - Release `1.0.2` (`10002`) removes all Android `<uses-permission>` entries and switches to upstream `com.google.androidbrowserhelper.trusted.LauncherActivity` directly (dropping `ACCESS_NETWORK_STATE`, `OfflineFirstTwaLauncherActivity.kt`, `NotificationPermissionRequestActivity`, `DelegationService`, and `WebViewFallbackActivity`). Both invariants are guarded by `RouteScopeTest.kt` and `android/scripts/check-aab-compliance.py`.
  - Release `1.0.3` (`10003`) fixes dark-mode navigation bar divider styling (`androix.browser.trusted.NAVIGATION_BAR_DIVIDER_COLOR{,_DARK}`), adds `LAUNCH_HANDLER_CLIENT_MODE=navigate-existing`, switches app shortcuts to `ShortcutTrampolineActivity`, adds `ACTION_SEND` (`text/plain`) Share Target support via `@string/share_target`, and polishes bare-root App Links.
- **Web ↔ Android linkage & PWA features:**
  - Localized Web App Manifests live at `/manifest.webmanifest`, `/de/manifest.webmanifest`, and `/pt-br/manifest.webmanifest` (all sharing `"id": "/?source=pwa"` and `"scope": "/"`).
  - PWA favicons (`/favicon.svg`, `/favicon.ico`, `/apple-touch-icon.png`) and manifest icons (`/icon_{192,512}.png`, `/maskable_icon_{192,512}.png`) are generated from the same royal-plum open-book artwork as the Android listing via `bun run play:icons` / `bun run play:assets`.
  - Each manifest sets `"prefer_related_applications": true` and lists both Google Play (`dev.mowery.recipes`) and `webapp` in `related_applications`.
  - `static/.well-known/assetlinks.json` includes `delegate_permission/common.query_webapk` for all three manifests alongside `delegate_permission/common.handle_all_urls`.
  - Manifests and client code enable Richer Install UI (`narrow` + `wide` localized WebP screenshots and shortcut icons), Web Share Target (`GET` to `/?source=share`, `/de/?source=share`, or `/pt-br/?source=share` with offline catalog fallback in `src/sw/sw.ts`), dynamic light/dark `<meta name="theme-color">` (`#faf7f2` / `#161412`), Kitchen Timer app badging and haptics, and a footer Play Store link (`#play-store-footer-link`) that hides automatically in standalone/TWA mode or when `navigator.getInstalledRelatedApps()` detects an installed copy.

---

## Automated future releases

Recipe and site updates deploy directly to Android users without a new Play Store release. Ship a new `.aab` only when changing Android manifest settings, icons, target SDK, or launcher behavior.

Tag a release to trigger `.github/workflows/release-android.yml`:

```bash
git tag v1.0.4
git push origin v1.0.4
```

You can also run `.github/workflows/release-android.yml` manually via `workflow_dispatch` and choose the target `version`, `track` (`internal`, `alpha`, `beta`, or `production`), and `status` (`completed` or `draft`).

On each release run (using SHA-pinned actions and concurrency guarding), the workflow runs `lintDebug`, `testDebugUnitTest`, `assembleRelease`, and `bundleRelease`; requires signing secrets and verifies the signed bundle and manifest with `android/scripts/check-aab-compliance.py --require-signed`; publishes a GitHub Release with SHA-256 checksums; uploads the `.aab`, mapping file, and release notes to Google Play via `r0adkll/upload-google-play` (`tracks:`); and syncs localized store listings with `android/scripts/sync-play-listing.py` when Play upload succeeds.

---

## Initial Setup Reference (If Rebuilding From Scratch)

Google Play requires creating the app shell and uploading the first `.aab` manually once before automated API publishing works:

1. **Create app** in [Google Play Console](https://play.google.com/console):
   - **App name:** `Recipes` (if unavailable globally, adjust only the Play Store listing title — the launcher label stays `Recipes`)
   - **Default language:** English (United States)
   - **App or game:** App
   - **Free or paid:** Free
2. **Enroll in Play App Signing** (recommended default) and upload `~/.android/keyrings/mowery-recipes-1.0.0.aab` to **Internal testing** (or **Closed testing** if your personal account requires the 12-tester / 14-day requirement).
3. **Add Play App Signing SHA-256 fingerprint to `assetlinks.json`** (crucial to hide Chrome's URL bar for Play Store installs!):
   - In Play Console -> **Release -> Setup -> App integrity**, copy the **App signing key certificate** SHA-256 fingerprint (not the upload key).
   - Run from `/home/jermowery/repos/mowery.dev`:
     ```bash
     bun run play:fingerprint "<PLAY_APP_SIGNING_SHA256>"
     jj --no-pager commit -m "chore(android): add Play App Signing fingerprint for dev.mowery.recipes"
     jj --no-pager bookmark set main -r @-
     jj --no-pager --config git.subprocess=true git push -b main
     ```
4. **Complete App Content Declarations**:
   - **Privacy Policy URL:** `https://mowery.dev/privacy/`
   - **App Access:** All functionality is available without login or special access.
   - **Ads:** No, my app does not contain ads.
   - **Content Rating (IARC):** Utility / Food & Drink -> All Ages.
   - **Target Audience:** General public (no child-directed appeal).
   - **Data Safety:** **No data collected, no data shared** (zero analytics, zero cookies, zero accounts, zero Android permissions).
5. **Upload Store Listing Assets** (or automate with step 6):
   - Copy text and PNGs from `android/fastlane/metadata/android/{en-US,de-DE,pt-BR}/`.
6. **Optional — Enable Automated Releases via Service Account**:
   - In Play Console -> **Users and permissions -> Invite new users**, grant your Google Play API service account email access to **Recipes** (`dev.mowery.recipes`), and save the JSON key as GitHub secret `PLAY_SERVICE_ACCOUNT_JSON` on `jermowery/jermowery.github.io`:
     ```bash
     gh secret set PLAY_SERVICE_ACCOUNT_JSON -R jermowery/jermowery.github.io < play-service-account.json
     ```
   - After that, pushing a tag (`git tag v1.0.4 && git push origin v1.0.4`) runs `.github/workflows/release-android.yml` to build, verify, release on GitHub, upload `.aab`, and sync Play listings for `en-US`, `de-DE`, and `pt-BR`.
   - Note: `dev.mowery.recipes` keeps its own App Links path rules so `https://mowery.dev/cliploop/app` stays owned by `dev.mowery.cliploop`.
