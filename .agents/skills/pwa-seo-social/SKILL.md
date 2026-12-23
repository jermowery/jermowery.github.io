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
- `dist/.well-known/assetlinks.json` (Android Digital Asset Links for `dev.mowery.cliploop`)
- `dist/robots.txt` (`User-agent: *` + `Allow: /` + `Sitemap: https://mowery.dev/sitemap.xml`)
- `dist/sitemap.xml` and `dist/feed.xml`
- `dist/manifest.webmanifest` (with separate `"purpose": "any"` and `"purpose": "maskable"` icon objects and `"launch_handler"`)
- `dist/404.html` (themed 404 page with Dice-bigram fuzzy recipe recovery)
- `dist/sw.js`, `dist/offline-shell.html`, per-locale `dist/recipes-offline.{en,de,pt-br}.json`, and full `dist/recipes-offline.json`
- Content-hashed `dist/css/style.<hash>.css` and `dist/js/app.<hash>.js` (plus unhashed fallback copies)

## 2. Online-First Service Worker (`src/sw/sw.ts`)

- Stamp `CACHE_NAME = "mowery-recipes-<buildHash>"` via `Bun.build({ define: ... })`, enable **Navigation Preload** (`self.registration.navigationPreload.enable()`), and purge older caches on `activate`.
- **Pre-cache during `install` vs background warm-up on `activate`**: Keep the blocking `install` list compact (core shell HTML, `/offline-shell.html`, `/404.html`, hashed CSS/JS, manifest, and 192px icons), and warm `/recipes-offline.{en,de,pt-br}.json` + `/recipes-offline.json` non-blockingly on `activate`. Never call `cache.addAll()` on 150+ individual recipe HTML pages or glob strings (`/*.webp`).
- **Navigation / HTML fetch strategy**:
  1. Await `event.preloadResponse` when available, otherwise `fetchWithTimeout(request, 2500)`.
  2. Cache and return the network response **only** when `response.ok` (`status === 200`; never cache `404` responses as valid recipes).
  3. On timeout or offline failure: return `caches.match(normalizedUrl)` if previously visited; otherwise for `/recipes/<slug>/` (including `/de/recipes/<slug>/` and `/pt-br/recipes/<slug>/`) return cached `/offline-shell.html`, which hydrates the recipe from `/recipes-offline.<locale>.json` / `/recipes-offline.json`.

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
