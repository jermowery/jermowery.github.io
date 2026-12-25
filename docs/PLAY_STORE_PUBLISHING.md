# Google Play Store Publishing Guide (`dev.mowery.recipes`)

**Recipes** (`dev.mowery.recipes`) is a thin **Trusted Web Activity (TWA)** wrapper built with Google's official `com.google.androidbrowserhelper:androidbrowserhelper` library (`2.8.0`). It launches `https://mowery.dev/?source=pwa` fullscreen in Chrome without a URL bar, reusing the live PWA's Service Worker, offline cache, scaling, conversions, kitchen timers, and translations.

Recipe updates and web deployments go live **instantly** without uploading a new Android App Bundle. You only need to ship a new `.aab` when changing Android manifest settings, icons, target SDK, or launcher behavior.

---

## Status (Completed)

- **Play Console App:** `Recipes` (`dev.mowery.recipes`, App ID `4972641530432641388`, direct Production access).
- **Signing & Keystore:**
  - Upload keystore: `~/.android/keyrings/mowery-recipes-upload.jks` (alias `recipes`, passwords in `~/.android/keyrings/mowery-recipes-upload.env`, `chmod 600` — **back up both files offline!**).
  - Upload key SHA-256: `B7:23:FE:9C:FB:64:FD:1D:7A:36:C1:19:6B:51:33:64:B7:95:F4:02:F7:26:D2:E5:F3:54:FD:07:25:B9:4E:2A`
  - Play App Signing SHA-256: `96:3D:8C:B3:77:A3:95:E0:1D:F2:E4:24:2E:14:99:0E:93:28:3C:D8:00:07:BC:0A:42:EE:05:4E:35:96:F5:6A`
  - First-upload signed bundle (343 KB): `~/.android/keyrings/mowery-recipes-1.0.0.aab`
- **GitHub Actions Secrets** on `jermowery/jermowery.github.io`:
  - `KEYSTORE_BASE64`, `KEY_ALIAS`, `KEYSTORE_PASSWORD`, `KEY_PASSWORD`, `PLAY_SERVICE_ACCOUNT_JSON` (`cliploop-play-publisher@android-video-to-gif.iam.gserviceaccount.com`, granted 9 app permissions on `dev.mowery.recipes`).
- **Digital Asset Links & Deep Links:**
  - Live at `https://mowery.dev/.well-known/assetlinks.json` (both `dev.mowery.recipes` fingerprints + `dev.mowery.cliploop` preserved).
  - Play Console Deep Links reports **All links working — No issues found** across all 9 recipe paths (keeping `/cliploop/app` owned by `dev.mowery.cliploop`).
- **Zero Tracking & Privacy Policy:**
  - Google Analytics removed from `mowery.dev`; localized privacy policies live at `https://mowery.dev/privacy/`, `/de/privacy/`, and `/pt-br/privacy/`.
  - All 10 App Content declarations completed (No ads, No data collected/shared, Food & Drink category, All ages IARC).
- **Localized Store Listings & Releases:**
  - Synced via `android/scripts/sync-play-listing.py` for `en-US`, `de-DE`, and `pt-BR` (`title.txt` = `Recipes`, short/full descriptions, full-bleed purple `512×512` icon, `1024×500` feature graphic, four `1080×1920` phone screenshots, and two `1920×1200` 7-inch & 10-inch tablet screenshots per locale).
  - Store tags: `Food & drink`, `Recipe` (Category: `Food & Drink`).
  - Protections (`Protected with Play`): Play App Signing + Automatic protection (`Installer checks`) + always-on Play Store protections; Pre-launch reports enabled automatically on uploads.
  - Internal testing opt-in link: `https://play.google.com/apps/internaltest/4701698028145812094` (testers: `jermowery@gmail.com`, `jeremy@mowery.dev`).
  - Release `1.0.0` (`10000`) went live on Production (`Available on Google Play`, 178 countries/regions); `1.0.1` (`10001`) fixes a launch crash (declaring `ManageDataLauncherActivity` and `NotificationPermissionRequestActivity` + `isFinishing` guard in `OfflineFirstTwaLauncherActivity.kt`) and ships the full-bleed adaptive icon (`ic_launcher_background.xml`, enlarged safe-zone `ic_launcher_foreground.xml`, `evenOdd` `ic_launcher_monochrome.xml`, regenerated legacy mipmaps, and Play Store `icon.png`). Both regressions are guarded in `RouteScopeTest.kt` and `android/scripts/check-aab-compliance.py`.
- **Web ↔ Android App Linkage & PWA Features:**
  - Localized Web App Manifests live at `/manifest.webmanifest`, `/de/manifest.webmanifest`, and `/pt-br/manifest.webmanifest` (sharing `"id": "/?source=pwa"` and `"scope": "/"`).
  - Each manifest sets `"prefer_related_applications": true` and lists both Google Play (`dev.mowery.recipes`) and `webapp` in `related_applications`; `static/.well-known/assetlinks.json` includes `delegate_permission/common.query_webapk` for all three manifests alongside `delegate_permission/common.handle_all_urls`.
  - Enabled Richer Install UI (`narrow` + `wide` localized WebP screenshots and shortcut icons), Web Share Target (`GET` to `/?source=share` / `/de/?source=share` / `/pt-br/?source=share` with offline catalog fallback in `sw.ts`), dynamic light/dark `<meta name="theme-color">` (`#faf7f2` / `#161412`), Kitchen Timer app badging & haptics, and a footer Google Play link hidden automatically in standalone/TWA or when `navigator.getInstalledRelatedApps()` detects an installed copy.

---

## Automated Future Releases

Recipe and site updates deploy directly to Android users without a new Play Store release. Only ship a new `.aab` when changing Android manifest settings, icons, target SDK, or launcher behavior:

```bash
git tag v1.0.1
git push origin v1.0.1
```

`.github/workflows/release-android.yml` will build, verify (`check-aab-compliance.py`), publish a GitHub Release, upload the `.aab` to Google Play, and sync localized store listings automatically.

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
   - **Data Safety:** **No data collected, no data shared** (zero analytics, zero cookies, zero accounts, only `ACCESS_NETWORK_STATE` permission).
5. **Upload Store Listing Assets** (or automate with step 6):
   - Copy text and PNGs from `android/fastlane/metadata/android/{en-US,de-DE,pt-BR}/`.
6. **Optional — Enable Automated Releases via Service Account**:
   - In Play Console -> **Users and permissions -> Invite new users**, grant your Google Play API service account email access to **Recipes** (`dev.mowery.recipes`), and save the JSON key as GitHub secret `PLAY_SERVICE_ACCOUNT_JSON` on `jermowery/jermowery.github.io`:
     ```bash
     gh secret set PLAY_SERVICE_ACCOUNT_JSON -R jermowery/jermowery.github.io < play-service-account.json
     ```
   - After that, pushing a tag (`git tag v1.0.1 && git push origin v1.0.1`) runs `.github/workflows/release-android.yml` to build, verify, release on GitHub, upload `.aab`, and sync Play listings for `en-US`, `de-DE`, and `pt-BR`.
   - Note: `dev.mowery.recipes` keeps its own App Links path rules so `https://mowery.dev/cliploop/app` stays owned by `dev.mowery.cliploop`.
