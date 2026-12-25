# AGENTS.md — `mowery.dev` Recipes

Context, architectural invariants, and daily commands for coding agents working in `mowery.dev` (`jermowery/jermowery.github.io`).

---

## 1. Project Overview

`mowery.dev` is a static, multilingual (`en`, `de`, `pt-BR`), online-first Progressive Web App cookbook deployed to GitHub Pages and wrapped as the `Recipes` Android TWA (`dev.mowery.recipes`) on Google Play.

- **Runtime & bundler**: **Bun `1.4.3`** (`Bun.YAML`, `Bun.markdown.render`, `Bun.build`, `bun test`, `Bun.serve`). Zero runtime npm dependencies (`@resvg/resvg-wasm` is used at build time to render `1200×630` social preview PNG cards).
- **Language**: Strictest **TypeScript** across build scripts (`scripts/`), shared parser/units (`src/shared/`), browser scripts (`src/client/`), Service Worker (`src/sw/`), and tests (`tests/`). No `.js` source files.
- **Content source of truth**: Plain Markdown files in per-recipe folders (`content/recipes/<slug>/{en,de,pt-BR}.md`) with co-located images in the same folder.

---

## 2. Repository Structure

- `content/recipes/<slug>/` — One directory per recipe:
  - `en.md`, `de.md`, `pt-BR.md` — Human-authored or CI-translated recipe Markdown files.
  - `*.webp` (or `.jpg`/`.png` normalized to `.webp`) — Co-located recipe photos shared across all locales of `<slug>`.
- `src/shared/` — Pure TypeScript shared between the static builder, browser bundle, and test suite:
  - `types.ts` — Core domain types (`Locale`, `RecipeFrontmatter`, `ParsedRecipe`, `OfflineRecipeBundle`, `UnitSystem`, `TempUnit`).
  - `units.ts` — Exact rational arithmetic, mixed-fraction formatting (`1 ¾`, never `15/8`), `Original | US | Metric` + `°F | °C` unit conversion, and conservative baking-staple density table.
  - `recipe-parser.ts` — Heading-agnostic ingredient bullet detection, Unicode-aware quantity/range/fraction parsing, loose-list & bold-quantity annotation, parenthetical dual-unit deduplication, inline instruction temperature tagging, and Schema.org `recipeIngredient` / `HowToStep` extraction.
  - `durations.ts` — Shared EN/DE/PT-BR step-duration parser (fractions, mixed numbers, ranges, word durations) and ISO-8601 `totalTime` estimator.
  - `i18n.ts` — UI string translations, `localizeTagLabel()`, and locale route helpers for `en` (`/`), `de` (`/de/`), and `pt-BR` (`/pt-br/`).
- `src/sync/` — Modular content sync pipeline re-exported by `scripts/sync-content.ts`:
  - `yaml.ts` — Forgiving frontmatter parser/serializer (preserves valid YAML/nested maps, never overwrites on lossy salvage), `v2:` frontmatter-aware hashing (with legacy body-only compatibility), and slug capping.
  - `media.ts` — SSRF-hardened image downloader (`https:`, host allowlist, private IP/DNS blocking, manual redirect validation, streaming byte cap, timeout, magic-byte check), safe `-protocol_whitelist file` `ffmpeg` fallback, and collision-safe WebP normalization.
  - `issue.ts` — GitHub Issue Form parser, HTML/URL sanitizer, broken attachment stripper, fractional servings, and `:` bullets/steps.
  - `translate.ts` — Non-blocking Gemini REST translator (`gemini-helium` default, timeout + output sanitization) enforcing the human-override invariant.
- `src/build/` — Static site compiler internals:
  - `content-loader.ts` — Forgiving frontmatter parser, locale fallback resolver, and search-corpus builder.
  - `markdown.ts` — Custom `Bun.markdown.render` pipeline with heading-hierarchy clamping, ingredient/temperature DOM tagging, and aspect-ratio LQIP image frames.
  - `image-dimensions.ts` — Header-level WebP/PNG dimension reader plus cached `600w` `-thumb.webp` `srcset` and `24px` blur-up WebP data-URI generator.
  - `social-cards.ts` — `< 150 KB` `1200×630` OpenGraph card generator (`ffmpeg` JPEG crops for photo recipes, `@resvg/resvg-wasm` branded PNG cards for photo-less recipes).
  - `templates.ts` — Accessible HTML shell (dynamic light/dark `<meta name="theme-color">`, `#play-store-footer-link`), catalog/tag/detail pages, localized `/privacy/` pages, custom fuzzy-recovery `404.html`, `offline-shell.html`, Schema.org `Recipe` JSON-LD (including `totalTime`), `sitemap.xml`, `feed.xml`, `robots.txt`, and `renderWebManifest(locale)` (shared `id`/`scope`, `prefer_related_applications: true`, `play` + `webapp` `related_applications`, Richer Install UI screenshots, shortcut icons, and `GET` `share_target`).
- `src/client/` — Modular browser progressive enhancement (`app.ts` entry plus `dom.ts`, `search.ts`, `offline.ts`, `units-scale.ts`, `checklists.ts`, `share.ts`, `timers.ts`) bundled to content-hashed `dist/js/app.<hash>.js` (plus `dist/js/app.js`) via `Bun.build` (WAI-ARIA 1.2 DOM-built search autocomplete combobox, `?source=share` handling, scaling/unit/temp controls synced to URLs, Copy Ingredients, per-locale tap-to-check lists, `localStorage`-synced Web Audio kitchen timers with Reset/Minimize/Expand + `setAppBadge` + `vibrate`, serialized Screen Wake Lock, 3-option `System | Light | Dark` theme selector, `getInstalledRelatedApps()` detection, View Transitions, and fuzzy 404 recovery).
- `src/sw/sw.ts` — Strict WebWorker-typed Service Worker compiled to `dist/sw.js` (Navigation Preload w/ timeout, `AbortSignal.timeout()`, `!response.redirected` guard, `safeCachePut()`, `5xx` cache fallback, query-stripped HTML keys, cache-first hashed CSS/JS, stable `mowery-recipes-images-v1` cache, deduplicated `WARM_URLS` on `activate`, `{ cache: "reload" }` precaching, and path-only offline catalog fallback).
- `static/` — Static root assets copied verbatim to `dist/` (`CNAME`, `.well-known/assetlinks.json`, royal-plum open-book PWA favicons/icons `favicon.svg`, `favicon.ico`, `apple-touch-icon.png`, `icon_{192,512}.png`, `maskable_icon_{192,512}.png`, `manifest.webmanifest`, `css/style.css` + content-hashed `css/style.<hash>.css`).
- `scripts/` — CLI entry points:
  - `build.ts` — Full static build into `dist/` (including localized manifests emitted only to `dist/`, cached WebP Richer Install UI screenshots under `dist/pwa/{en,de,pt-br}/`, deduplicated `SW_WARM_URLS`, and content-based `buildHash` — never mutating tracked `static/manifest.webmanifest`).
  - `dev.ts` — Local `Bun.serve` preview server on `dist/` (port `4321`, serving `dist/404.html` on unknown routes).
  - `check-recipes.ts` — Validates absence of legacy Hugo artifacts, all recipe folders/frontmatter/images/HTML safety, required root domain files (including `assetlinks.json` entries for `dev.mowery.cliploop`, `dev.mowery.recipes`, and `query_webapk`), and baseline HTML accessibility invariants across every generated `.html` file in `dist/`.
  - `sync-content.ts` — Thin CLI wrapper re-exporting `src/sync/{yaml,media,issue,translate}.ts` (writes `$GITHUB_OUTPUT` only in CLI mode).
  - `generate-play-assets.ts` — Generates legacy `mdpi`–`xxxhdpi` Android mipmap PNGs, `512×512` Play Store icons, and unified PWA favicons/manifest icons (`favicon.svg`, `favicon.ico`, `apple-touch-icon.png`, `icon_{192,512}.png`, `maskable_icon_{192,512}.png`) with `--icons-only`, or full localized Play Store graphics (icons, feature graphics, phone and tablet screenshots) via Playwright.
  - `add-play-fingerprint.ts` — Adds a Play App Signing SHA-256 fingerprint to `static/.well-known/assetlinks.json` without dropping existing packages or `query_webapk` statements.
- `tests/` — `bun test` suites (`parser.test.ts`, `recipes.test.ts`, `sync-content.test.ts`, and `a11y.test.ts` running real headless Chromium & Firefox Playwright + `axe-core` WCAG 2.2 AA scans).
- `android/` — Thin Trusted Web Activity (`dev.mowery.recipes`, Gradle `9.1.0` + AGP `9.0.1` + `androidbrowserhelper:2.8.0`) wrapping `https://mowery.dev/?source=pwa`:
  - Uses upstream `com.google.androidbrowserhelper.trusted.LauncherActivity` directly with zero `<uses-permission>` entries, `AndroidManifest.xml` (declaring `FocusActivity`, `ManageDataLauncherActivity`, `FileProvider`, `ShortcutTrampolineActivity` shortcuts, `ACTION_SEND` `text/plain` share target via `@string/share_target`, `LAUNCH_HANDLER_CLIENT_MODE=navigate-existing`, upstream `androix.browser.trusted.NAVIGATION_BAR_DIVIDER_COLOR{,_DARK}` keys, and App Links scoped away from `/cliploop/app`), and full-bleed adaptive icon XMLs (`drawable/ic_launcher_{background,foreground,monochrome}.xml`, `mipmap-anydpi/ic_launcher*.xml`).
  - `app/src/test/kotlin/dev/mowery/recipes/RouteScopeTest.kt` — Unit tests guarding App Links exclusions, `ManageDataLauncherActivity`, `androix` keys, share target, trampoline shortcuts, and adaptive icon declarations.
  - `scripts/check-aab-compliance.py` (`--require-signed` in release CI) & `scripts/sync-play-listing.py` — Release AAB/manifest compliance gate and localized Play listing uploader (`android/fastlane/metadata/android/{en-US,de-DE,pt-BR}/`).
  - Automated tag/manual releases in `.github/workflows/release-android.yml` (SHA-pinned actions, strict SemVer, required signing secrets); web CI in `.github/workflows/deploy.yml` (SHA-pinned actions, isolated `ingest-external-issue` job without secrets/Chromium, `android-check` job, single-build deploy, Chromium + Firefox `axe-core`).
- `.agents/skills/` — Workspace agent skills for recipe authoring, parser/unit changes, PWA/SEO/social cards, Android/Play TWA releases, accessibility, and plain writing.

---

## 3. Non-Negotiable Invariants

1. **Preserve Domain, Zero Tracking, & Android App Links**:
   - `dist/CNAME` (`mowery.dev`) and `dist/.well-known/assetlinks.json` (verifying **both** `dev.mowery.cliploop` and `dev.mowery.recipes`, plus `delegate_permission/common.query_webapk` for `/manifest.webmanifest`, `/de/manifest.webmanifest`, and `/pt-br/manifest.webmanifest`) **must** exist at the root of every build output without dropping any statement.
   - Keep `include-hidden-files: true` on `actions/upload-pages-artifact` in `.github/workflows/deploy.yml` so `.well-known/` is never stripped from GitHub Pages.
   - Keep `android/app/src/main/AndroidManifest.xml` App Links scoped away from `/cliploop/app`, use upstream `com.google.androidbrowserhelper.trusted.LauncherActivity` with zero Android `<uses-permission>` entries, declare `ManageDataLauncherActivity` (omitting unused `NotificationPermissionRequestActivity`, `DelegationService`, and `WebViewFallbackActivity`), and keep full-bleed adaptive icon XMLs (`drawable/ic_launcher_{background,foreground,monochrome}.xml` and `mipmap-anydpi/ic_launcher*.xml`).
   - Zero analytics, cookies, or tracking scripts (`googletagmanager.com` / `google-analytics.com` forbidden in generated HTML and enforced by `scripts/check-recipes.ts`), backing the localized `/privacy/`, `/de/privacy/`, and `/pt-br/privacy/` pages and Play Data Safety declaration.
   - Preserve existing `/recipes/<slug>/` URL slugs so historical links and bookmarks never 404.
2. **Strictest TypeScript & Biome Cleanliness**:
   - Never use `any`, `@ts-ignore`, `@ts-expect-error`, or non-null assertions (`!`). Both `tsconfig.json` (DOM/Bun) and `src/sw/tsconfig.json` (WebWorker) must pass `tsc --noEmit` with zero errors.
3. **Human Translations Always Win (`ai_body_hash` Invariant)**:
   - Auto-translated files carry `translation_status: "auto"` and `ai_body_hash` (`v2:<sha256>` over trimmed title, description, and Markdown body; legacy 64-char hex body-only hashes remain accepted for backward compatibility with unchanged existing recipes).
   - Before overwriting any file in `src/sync/translate.ts`, verify `matchesRecipeContentHash(...)`. If `translation_status === "human"`, `ai_body_hash` is missing, or the current hash differs from `ai_body_hash`, promote `translation_status` to `"human"` and **never overwrite the file**.
   - Gemini translation failures (missing/expired `GEMINI_API_KEY`, quota, network error) must **never** fail the build or block deployment; fall back cleanly to the source language.
4. **Heal, Never Break Builds on Contributor Input**:
   - Contributors edit Markdown via GitHub's web UI or Issue Form. Never require shortcodes or custom syntax beyond plain Markdown.
   - Never hardcode recipe counts in tests or validators; compute expected counts dynamically from `content/recipes/` so Issue Form PRs and new recipes never fail CI.
   - Keep `GITHUB_OUTPUT` writes strictly inside CLI execution in `scripts/sync-content.ts` so unit tests never pollute runner outputs.
   - `1×` scale + `Original` units must display the author's exact original ingredient text. Cross-dimension `cups ↔ grams` conversion runs **only** for unambiguous staples in `src/shared/units.ts`; never guess weights or milliliters for ambiguous items (`1½ cup mashed bananas`, `same amount of milk`).
5. **Accessibility & Kitchen Touch Ergonomics**:
   - All generated pages must pass `tests/a11y.test.ts` (real headless Chromium & Firefox `axe-core` scan for `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`, `best-practice`, and `target-size` across light, dark, forced-colors, print, `360×640` mobile, and `320px` reflow viewports) with zero violations.
   - Maintain the three-option theme selector (`System` | `Light` | `Dark`) using native `<button type="button">` elements with `aria-pressed` that never preview/change theme on focus, native `<input type="checkbox">` inside `<li>` items (never `<li role="checkbox">`), `>= 44×44` CSS pixel (`2.75rem`) touch targets, `>= 4.5:1` text contrast and `>= 3:1` control border contrast in both themes, sequential heading levels, core readability with JavaScript disabled, and accessible `@media print` styles (including expanded external link URLs and un-stuck columns).

---

## 4. Essential Commands

```bash
# Run all web checks (Biome lint/format, both TS configs, tests, and recipe validator)
bun run check

# Run web checks plus Android lint and unit tests
bun run check:all

# Run Android lint and unit tests only
bun run check:android

# Auto-fix formatting and lint issues
bun run fix

# Build production static site into dist/
bun run build

# Regenerate Android mipmap PNGs and 512x512 Play Store icons
bun run play:icons

# Regenerate all localized Play Store graphics (icons, feature graphics, screenshots)
bun run play:assets

# Add a Play App Signing SHA-256 fingerprint to static/.well-known/assetlinks.json
bun run play:fingerprint "<PLAY_APP_SIGNING_SHA256>"

# Run test suite
bun test

# Start local preview server
bun run dev

# Remove local build and thumbnail caches (dist/ and .cache/)
bun run clean
```

---

## 5. Jujutsu (`jj`) Workflow & Workspace Skills

- This repository uses **Jujutsu (`jj`)** colocated with Git. Always pass `--no-pager` and `-m "..."` in non-interactive shell sessions, and prefer `jj` over mutating `git` commands (`jj status`, `jj diff`, `jj commit -m "..."`).
- Before pushing `main`, run `jj --no-pager --config git.subprocess=true git fetch` and rebase if `main@origin` moved (`jj --no-pager rebase -d main@origin`).
- Because `jj` snapshots working-copy changes without firing `.git/hooks/pre-commit`, always run `bun run fix && bun run build && bun run check:all` before finalizing a `jj` change (note `.githooks/pre-commit` runs Android checks only when staged paths touch `android/`).
- Load relevant workspace skills in `.agents/skills/` before modifying specialized areas:
  - `.agents/skills/recipe-content/SKILL.md` — Adding, migrating, healing, or translating recipes in `content/recipes/`.
  - `.agents/skills/recipe-parser-units/SKILL.md` — Modifying ingredient parsing, fraction math, scaling, or culinary density/unit conversions.
  - `.agents/skills/pwa-seo-social/SKILL.md` — Modifying `/sw.js`, `/recipes-offline*.json`, localized manifests, `assetlinks.json`, `/privacy/`, `404.html`, Schema.org `Recipe` JSON-LD, `hreflang`, or `1200×630` social OG cards.
  - `.agents/skills/android-play-twa/SKILL.md` — Modifying `android/`, adaptive icons, TWA manifest/lifecycle, `check-aab-compliance.py`, Play assets, or `.github/workflows/release-android.yml`.
  - `.agents/skills/frontend-a11y/SKILL.md`, `axe-rules/SKILL.md`, `forms/SKILL.md`, `progressive-enhancement/SKILL.md`, `touch-pointer/SKILL.md`, `keyboard/SKILL.md`, `light-dark-mode/SKILL.md`, `color-contrast/SKILL.md`, `print/SKILL.md`, `image-alt-text/SKILL.md` — UI and accessibility standards.
  - `.agents/skills/humanizer/SKILL.md` & `plain-language/SKILL.md` — Writing clear, non-slop documentation and contributor-facing UI copy.
