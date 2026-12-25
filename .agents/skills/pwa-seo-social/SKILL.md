---
name: pwa-seo-social
description: >-
  Use this skill when modifying the Service Worker (src/sw/sw.ts), offline recipe bundle,
  manifest.webmanifest, Schema.org Recipe JSON-LD, hreflang/sitemap/RSS, or 1200x630
  OpenGraph social preview card generation.
---

# PWA, Search Engine & Social Sharing Runbook

## 1. Critical Root Files

Every build into `dist/` must contain:
- `dist/CNAME` (`mowery.dev`)
- `dist/.well-known/assetlinks.json` (Android Digital Asset Links verifying **both** `dev.mowery.cliploop` and `dev.mowery.recipes` for `delegate_permission/common.handle_all_urls`, plus `delegate_permission/common.query_webapk` for `/manifest.webmanifest`, `/de/manifest.webmanifest`, and `/pt-br/manifest.webmanifest`). Keep `include-hidden-files: true` on `actions/upload-pages-artifact` in `.github/workflows/deploy.yml` so `.well-known/` is deployed to GitHub Pages.
- `dist/robots.txt` (`User-agent: *` + `Allow: /` + `Sitemap: https://mowery.dev/sitemap.xml`)
- `dist/sitemap.xml` and `dist/feed.xml`
- Localized manifests: `dist/manifest.webmanifest`, `dist/de/manifest.webmanifest`, and `dist/pt-br/manifest.webmanifest` (emitted by `renderWebManifest(locale)` in `src/build/templates.ts`, sharing `"id": "/?source=pwa"` and `"scope": "/"`):
  - Unified royal-plum open-book favicons and manifest icons generated via `bun run play:icons` / `bun run play:assets`: `/favicon.svg` (`sizes: "any"`, `purpose: "any"`), `/favicon.ico` (`16×16` + `32×32` PNG-ICO), `/apple-touch-icon.png` (opaque `180×180`), `/icon_{192,512}.png` (`purpose: "any"`), and `/maskable_icon_{192,512}.png` (`purpose: "maskable"`, safe-zone scaled).
  - Separate `"purpose": "any"` and `"purpose": "maskable"` icon objects and `"launch_handler"`.
  - `"prefer_related_applications": true` with both Google Play (`dev.mowery.recipes`) and `webapp` entries in `related_applications`.
  - Richer Install UI `screenshots` (`narrow` and `wide` localized WebP images emitted under `dist/pwa/{en,de,pt-br}/`) and shortcut `icons`.
  - `GET` `share_target` pointing to `/?source=share`, `/de/?source=share`, or `/pt-br/?source=share`, parsed by `extractInitialSearchQuery()` in `src/client/app.ts`.
- Localized zero-tracking privacy pages at `dist/privacy/`, `dist/de/privacy/`, and `dist/pt-br/privacy/` (backing Google Play Data Safety).
- `dist/404.html` (themed 404 page with Dice-bigram fuzzy recipe recovery)
- `dist/sw.js`, `dist/offline-shell.html`, per-locale `dist/recipes-offline.{en,de,pt-br}.json`, and full `dist/recipes-offline.json`
- Content-hashed `dist/css/style.<hash>.css` and `dist/js/app.<hash>.js` (plus unhashed fallback copies)

## 2. Online-First Service Worker (`src/sw/sw.ts`) & Client Shell

- Stamp `CACHE_NAME = "mowery-recipes-<buildHash>"` via `Bun.build({ define: ... })`, enable **Navigation Preload** (`self.registration.navigationPreload.enable()`), and purge older caches on `activate`.
- **Pre-cache during `install` vs background warm-up on `activate`**: Keep the blocking `install` list compact (core shell HTML, localized manifests, `/offline-shell.html`, `/404.html`, hashed CSS/JS, `/favicon.ico`, `/favicon.svg`, `/apple-touch-icon.png`, and 192px icons), and warm `/recipes-offline.{en,de,pt-br}.json` + `/recipes-offline.json` non-blockingly on `activate`. Never call `cache.addAll()` on 150+ individual recipe HTML pages or glob strings (`/*.webp`).
- **Navigation / HTML fetch strategy**:
  1. Await `event.preloadResponse` when available, otherwise `fetchWithTimeout(request, 2500)`.
  2. Cache and return the network response **only** when `response.ok` (`status === 200`; never cache `404` responses as valid recipes).
  3. On timeout or offline failure: return `caches.match(normalizedUrl)` if previously visited; for query-string catalog navigations (such as `share_target` `/?source=share&q=...`), fall back to the path-only cached catalog URL (`/`, `/de/`, `/pt-br/`); otherwise for `/recipes/<slug>/` (including `/de/recipes/<slug>/` and `/pt-br/recipes/<slug>/`) return cached `/offline-shell.html`, which hydrates the recipe from `/recipes-offline.<locale>.json` / `/recipes-offline.json`.
- **Theme & native app linkage**: Keep `<meta name="theme-color">` synced dynamically in `src/build/templates.ts` and `src/client/app.ts` (`#faf7f2` light / `#161412` dark). Hide `#play-store-footer-link` automatically via `@media (display-mode: standalone)` in `static/css/style.css` and `setupRelatedAppDetection()` (`navigator.getInstalledRelatedApps()`) in `src/client/app.ts`.

## 3. Search Engine & Social Unfurl Requirements

Every recipe page (`dist/**/recipes/<slug>/index.html`) must emit:
1. `<meta name="robots" content="index, follow">`
2. `<link rel="canonical" href="https://mowery.dev/...">` plus `<link rel="alternate" hreflang="...">` for `en`, `de`, `pt-BR`, and `x-default`.
3. Valid `<script type="application/ld+json">` with `@context: "https://schema.org"`, `@type: "Recipe"`, `name`, `description`, `author`, `inLanguage`, absolute `image` URLs, `recipeIngredient` (`string[]`), `recipeInstructions` (`HowToStep[]`), and ISO-8601 `totalTime` when step durations are present.
4. Guaranteed `< 150 KB` `1200×630` social preview card (`og:image`, `og:image:width="1200"`, `og:image:height="630"`, `twitter:card="summary_large_image"`):
   - Photo recipes: `ffmpeg`-cropped `1200×630` `.jpg` (`< 120 KB`, ensuring WhatsApp/iMessage/Slack/Discord never drop oversized `.webp` originals).
   - Photo-less recipes: `1200×630` `.png` rendered from SVG via `@resvg/resvg-wasm` displaying recipe title, author, tags, and `mowery.dev` branding.

## 4. Verification

```bash
bun run build
bun run check
```
