# AGENTS.md — `mowery.dev` Recipes

Context, architectural invariants, and daily commands for coding agents working in `mowery.dev` (`jermowery/jermowery.github.io`).

---

## 1. Project Overview

`mowery.dev` is a static, multilingual (`en`, `de`, `pt-BR`), online-first Progressive Web App cookbook deployed to GitHub Pages.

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
  - `recipe-parser.ts` — Heading-agnostic ingredient bullet detection, quantity/range/Unicode-fraction parsing, parenthetical dual-unit deduplication, inline instruction temperature tagging, and Schema.org `recipeIngredient` / `HowToStep` extraction.
  - `i18n.ts` — UI string translations and locale route helpers for `en` (`/`), `de` (`/de/`), and `pt-BR` (`/pt-br/`).
- `src/build/` — Static site compiler internals:
  - `content-loader.ts` — Forgiving frontmatter parser, locale fallback resolver, and search-corpus builder.
  - `markdown.ts` — Custom `Bun.markdown.render` pipeline with heading-hierarchy clamping, ingredient/temperature DOM tagging, and aspect-ratio LQIP image frames.
  - `image-dimensions.ts` — Header-level WebP/PNG dimension reader plus cached `600w` `-thumb.webp` `srcset` and `24px` blur-up WebP data-URI generator.
  - `social-cards.ts` — `< 150 KB` `1200×630` OpenGraph card generator (`ffmpeg` JPEG crops for photo recipes, `@resvg/resvg-wasm` branded PNG cards for photo-less recipes).
  - `templates.ts` — Accessible HTML shell, catalog/tag/detail pages, custom fuzzy-recovery `404.html`, `offline-shell.html`, Schema.org `Recipe` JSON-LD (including `totalTime`), `sitemap.xml`, `feed.xml`, and `robots.txt`.
- `src/client/app.ts` — Browser progressive enhancement bundled to content-hashed `dist/js/app.<hash>.js` (plus `dist/js/app.js`) via `Bun.build` (WAI-ARIA 1.2 search autocomplete combobox, scaling/unit/temp controls synced to `?scale=&units=&temp=` URLs, Copy Ingredients, tap-to-check ingredients/steps, persistent cross-page Web Audio kitchen timers, Screen Wake Lock, 3-option `System | Light | Dark` theme selector, View Transitions, and fuzzy 404 recipe suggestions).
- `src/sw/sw.ts` — Strict WebWorker-typed Service Worker compiled to `dist/sw.js` (Navigation Preload, `2.5s` `NetworkFirst` for HTML/JSON, compact `install` precache of core shell + `/offline-shell.html` + `/404.html` + hashed CSS/JS, and non-blocking background `activate` warm-up of `/recipes-offline.{en,de,pt-br}.json` and `/recipes-offline.json`).
- `static/` — Static root assets copied verbatim to `dist/` (`CNAME`, `.well-known/assetlinks.json`, compressed PWA icons, `manifest.webmanifest`, `css/style.css` + content-hashed `css/style.<hash>.css`).
- `scripts/` — CLI entry points:
  - `build.ts` — Full static build into `dist/`.
  - `dev.ts` — Local `Bun.serve` preview server on `dist/` (port `4321`, serving `dist/404.html` on unknown routes).
  - `check-recipes.ts` — Validates absence of legacy Hugo artifacts, all recipe folders/frontmatter/images, required root domain files, and baseline HTML accessibility invariants across every generated `.html` file in `dist/`.
  - `sync-content.ts` — Self-healing frontmatter/folder normalizer, GitHub Issue Form recipe importer, and hash-protected non-blocking Gemini REST translator (`gemini-helium` default).
- `tests/` — `bun test` suites (`parser.test.ts`, `recipes.test.ts`, `sync-content.test.ts`, and `a11y.test.ts` running real headless Chromium & Firefox Playwright + `axe-core` WCAG 2.2 AA scans).
- `android/` — Thin Trusted Web Activity (`dev.mowery.recipes`, Gradle `9.1.0` + AGP `9.0.1` + `androidbrowserhelper:2.8.0`) wrapping `https://mowery.dev/?source=pwa` with an offline-first retry screen (`OfflineFirstTwaLauncherActivity.kt`), localized Play Store metadata/assets (`android/fastlane/metadata/android/{en-US,de-DE,pt-BR}/`), and automated tag releases (`.github/workflows/release-android.yml`).
- `.agents/skills/` — Workspace agent skills for recipe authoring, parser/unit changes, PWA/SEO/social cards, accessibility, and plain writing.

---

## 3. Non-Negotiable Invariants

1. **Preserve Domain, Zero Tracking, & Android App Links**:
   - `dist/CNAME` (`mowery.dev`) and `dist/.well-known/assetlinks.json` (verifying **both** `dev.mowery.cliploop` and `dev.mowery.recipes`) **must** exist at the root of every build output without dropping either package.
   - Keep `android/app/src/main/AndroidManifest.xml` App Links scoped away from `/cliploop/app` so ClipLoop remains owned by `dev.mowery.cliploop`.
   - Zero analytics, cookies, or tracking scripts (`googletagmanager.com` / `google-analytics.com` forbidden in generated HTML and enforced by `scripts/check-recipes.ts`), backing the localized `/privacy/`, `/de/privacy/`, and `/pt-br/privacy/` pages and Play Data Safety declaration.
   - Preserve existing `/recipes/<slug>/` URL slugs so historical links and bookmarks never 404.
2. **Strictest TypeScript & Biome Cleanliness**:
   - Never use `any`, `@ts-ignore`, `@ts-expect-error`, or non-null assertions (`!`). Both `tsconfig.json` (DOM/Bun) and `src/sw/tsconfig.json` (WebWorker) must pass `tsc --noEmit` with zero errors.
3. **Human Translations Always Win (`ai_body_hash` Invariant)**:
   - Auto-translated files carry `translation_status: "auto"` and `ai_body_hash` (SHA-256 of the trimmed AI Markdown body).
   - Before overwriting any file in `scripts/sync-content.ts`, compute `sha256(currentBody.trim())`. If `translation_status === "human"`, `ai_body_hash` is missing, or the current body hash differs from `ai_body_hash`, promote `translation_status` to `"human"` and **never overwrite the file**.
   - Gemini translation failures (missing/expired `GEMINI_API_KEY`, quota, network error) must **never** fail the build or block deployment; fall back cleanly to the source language.
4. **Heal, Never Break Builds on Contributor Input**:
   - Contributors edit Markdown via GitHub's web UI or Issue Form. Never require shortcodes or custom syntax beyond plain Markdown.
   - `1×` scale + `Original` units must display the author's exact original ingredient text. Cross-dimension `cups ↔ grams` conversion runs **only** for unambiguous staples in `src/shared/units.ts`; never guess weights or milliliters for ambiguous items (`1½ cup mashed bananas`, `same amount of milk`).
5. **Accessibility & Kitchen Touch Ergonomics**:
   - All generated pages must pass `tests/a11y.test.ts` (real headless Chromium & Firefox `axe-core` scan for `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`, `best-practice`, and `target-size` across light, dark, forced-colors, print, `360×640` mobile, and `320px` reflow viewports) with zero violations.
   - Maintain the three-option theme selector (`System` | `Light` | `Dark`) using native `<button type="button">` elements with `aria-pressed` that never preview/change theme on focus, native `<input type="checkbox">` inside `<li>` items (never `<li role="checkbox">`), `>= 44×44` CSS pixel (`2.75rem`) touch targets, `>= 4.5:1` text contrast and `>= 3:1` control border contrast in both themes, sequential heading levels, core readability with JavaScript disabled, and accessible `@media print` styles (including expanded external link URLs and un-stuck columns).

---

## 4. Essential Commands

```bash
# Run all checks (Biome lint/format, both TS configs, tests, and recipe validator)
bun run check

# Auto-fix formatting and lint issues
bun run fix

# Build production static site into dist/
bun run build

# Run test suite
bun test

# Start local preview server
bun run dev
```

---

## 5. Jujutsu (`jj`) Workflow & Workspace Skills

- This repository uses **Jujutsu (`jj`)** colocated with Git. Always pass `--no-pager` and `-m "..."` in non-interactive shell sessions, and prefer `jj` over mutating `git` commands (`jj status`, `jj diff`, `jj commit -m "..."`).
- Because `jj` snapshots working-copy changes without firing `.git/hooks/pre-commit`, always run `bun run fix && bun run check && bun run build` before finalizing a `jj` change.
- Load relevant workspace skills in `.agents/skills/` before modifying specialized areas:
  - `.agents/skills/recipe-content/SKILL.md` — Adding, migrating, healing, or translating recipes in `content/recipes/`.
  - `.agents/skills/recipe-parser-units/SKILL.md` — Modifying ingredient parsing, fraction math, scaling, or culinary density/unit conversions.
  - `.agents/skills/pwa-seo-social/SKILL.md` — Modifying `/sw.js`, `/recipes-offline*.json`, `404.html`, Schema.org `Recipe` JSON-LD, `hreflang`, or `1200×630` social OG cards.
  - `.agents/skills/frontend-a11y/SKILL.md`, `axe-rules/SKILL.md`, `forms/SKILL.md`, `progressive-enhancement/SKILL.md`, `touch-pointer/SKILL.md`, `keyboard/SKILL.md`, `light-dark-mode/SKILL.md`, `color-contrast/SKILL.md`, `print/SKILL.md`, `image-alt-text/SKILL.md` — UI and accessibility standards.
  - `.agents/skills/humanizer/SKILL.md` & `plain-language/SKILL.md` — Writing clear, non-slop documentation and contributor-facing UI copy.
