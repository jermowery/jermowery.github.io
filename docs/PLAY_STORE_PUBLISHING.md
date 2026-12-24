# Google Play Store Publishing Guide (`dev.mowery.recipes`)

**Recipes** (`dev.mowery.recipes`) is a thin **Trusted Web Activity (TWA)** wrapper built with Google's official `com.google.androidbrowserhelper:androidbrowserhelper` library (`2.8.0`). It launches `https://mowery.dev/?source=pwa` fullscreen in Chrome without a URL bar, reusing the live PWA's Service Worker, offline cache, scaling, conversions, kitchen timers, and translations.

Recipe updates and web deployments go live **instantly** without uploading a new Android App Bundle. You only need to ship a new `.aab` when changing Android manifest settings, icons, target SDK, or launcher behavior.

---

## Already Completed Automatically

- Upload keystore generated at `~/.android/keyrings/mowery-recipes-upload.jks` (alias `recipes`, passwords in `~/.android/keyrings/mowery-recipes-upload.env` with `chmod 600` — **back up both files offline!**).
- GitHub Actions signing secrets configured on `jermowery/jermowery.github.io`:
  - `KEYSTORE_BASE64`, `KEY_ALIAS`, `KEYSTORE_PASSWORD`, `KEY_PASSWORD`
- Signed first-upload Android App Bundle ready at:
  - `~/.android/keyrings/mowery-recipes-1.0.0.aab`
- Digital Asset Links updated at `static/.well-known/assetlinks.json` (preserving `dev.mowery.cliploop` alongside `dev.mowery.recipes`).
- Google Analytics removed from `mowery.dev`; localized zero-tracking privacy policies live at:
  - `https://mowery.dev/privacy/`
  - `https://mowery.dev/de/privacy/`
  - `https://mowery.dev/pt-br/privacy/`
- Localized Play Store copy & graphics staged under `android/fastlane/metadata/android/{en-US,de-DE,pt-BR}/`:
  - `title.txt`: `Recipes`
  - `short_description.txt` & `full_description.txt`
  - `images/icon.png` (`512x512` opaque PNG)
  - `images/featureGraphic.png` (`1024x500` PNG)
  - `images/phoneScreenshots/*.png` (`1080x1920`, 4 per locale)
  - `images/tenInchScreenshots/*.png` (`1920x1200`, 2 per locale)

---

## One-Time Google Play Console Steps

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
