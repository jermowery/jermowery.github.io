# mowery.dev Recipes

This repository builds the family and friends cookbook at [mowery.dev](https://mowery.dev), available in English, German, and Brazilian Portuguese.

## Cookbook features

- **Scaling & unit conversions:** scale ingredients (`½×`, `1×`, `2×`, `3×`, or custom servings), switch between **As Written**, **US**, and **Metric** units plus **°F / °C** oven temperatures, and share links that preserve your active scale and unit choices.
- **Built for cooking:** tap ingredients and steps to check them off, start inline countdown timers (with app badge count and vibration feedback) directly from step durations, copy the scaled ingredient list in one click, and keep your screen awake while cooking.
- **Fast, offline-ready, & private:** installable Progressive Web App with instant search autocomplete, Web Share Target search, localized manifests (`en`, `de`, `pt-BR`), responsive `600w` thumbnails with blur-up placeholders, smooth view transitions, and full offline fallback. Zero analytics, cookies, or tracking — see the localized privacy pages at `/privacy/`, `/de/privacy/`, and `/pt-br/privacy/`.
- **Available on Android:** wrapped as a Trusted Web Activity on Google Play (`dev.mowery.recipes`, launcher name **Recipes**), linked to the web app with Digital Asset Links and `getInstalledRelatedApps()`.

## How to add or edit a recipe

You do not need to install anything on your computer to share a recipe. Pick whichever method below feels easier.

### Option A: Fill out the recipe form (easiest)

1. Open the **[Submit a New Recipe form](https://github.com/jermowery/jermowery.github.io/issues/new?template=add-recipe.yml)**.
2. Fill in the recipe title, your name, the ingredients, and the steps.
3. Have a photo? Drag and drop (or paste) up to 10 photos (JPEG, PNG, GIF, or WebP, max 10 MB each) straight into the **Notes & Photos** box. Fractional servings (`4.5`, `1 1/2`), subheadings, and `:` bullets/steps are supported.
4. Click **Submit new issue**.

GitHub formats your recipe, optimizes any photos, translates it into the other languages, and publishes it to [mowery.dev](https://mowery.dev) in about two minutes. When it finishes, it replies on your submission with the live link.

### Option B: Edit or add a Markdown file on GitHub

Every recipe lives in its own folder inside [`content/recipes/`](https://github.com/jermowery/jermowery.github.io/tree/main/content/recipes):

- `en.md` — English
- `de.md` — German (`Deutsch`)
- `pt-BR.md` — Brazilian Portuguese (`Português`)

**To fix or update an existing recipe:** click **Edit on GitHub** near the top of any recipe page on [mowery.dev](https://mowery.dev), edit the text, and commit your change.

**To add a new recipe by hand:** create a new file at `content/recipes/<recipe_name>/en.md` (use lowercase letters and underscores for `<recipe_name>`, like `grandmas_apple_pie`) and paste the template below:

```markdown
---
title: "Banana Bread (Grandma Lonergan's)"
author: "Matt Johnson"
date: 2020-07-18
description: "A family banana bread recipe with cinnamon."
servings: 8
tags:
  - bread
  - breakfast
  - dessert
  - family
---

## Ingredients

- 2 cups flour
- 1 tsp baking soda
- 1/2 tsp salt
- 1 1/2 cups mashed overripe bananas
- 1/2 cup sugar
- 2 eggs

## Instructions

1. Preheat the oven to 325°F and lightly grease a 9x5 loaf pan.
2. Whisk the dry ingredients together in a large bowl.
3. Mix the bananas, sugar, and eggs in a second bowl, then stir into the flour mixture just until moistened.
4. Bake for 60-70 minutes until a toothpick inserted in the center comes out clean.
```

**Adding photos to a folder:** upload any `.jpg`, `.png`, or `.webp` photo into the same `content/recipes/<recipe_name>/` folder (for example, `photo.jpg`). You can include it in the recipe body as `![Banana bread](./photo.jpg)` — GitHub automatically converts `.jpg` and `.png` files to `.webp` and updates the file link for you. If you drop a photo into the folder without linking it in the text, the site still uses it as the recipe's top photo and social preview image.

**How translations work:** write in English (`en.md`), German (`de.md`), or Portuguese (`pt-BR.md`). The build translates the missing languages automatically. If you ever edit an automatically translated file yourself, your wording becomes permanent and the translator will never overwrite it.

---

## Local development

Requires [Bun](https://bun.sh/) `1.4.3`, plus `cwebp` (`webp`) and `ffmpeg` on your `PATH` for image conversion and OpenGraph social cards.

```bash
# Install dependencies (and headless Chromium + Firefox once for browser accessibility tests)
bun install
bunx playwright install chromium firefox

# Build and start local preview server at http://localhost:4321/
bun run dev

# Run Biome lint/format check, TypeScript checks, unit + axe-core tests, and recipe/HTML validation
bun run check

# Run both web checks and Android Gradle lint + unit tests
bun run check:all

# Build static production site into dist/
bun run build

# Normalize recipe folders/frontmatter and update missing translations
bun run sync

# Remove local build and thumbnail caches (dist/ and .cache/)
bun run clean
```

### Android app (Google Play TWA)

The `android/` folder wraps [mowery.dev](https://mowery.dev) in a thin Trusted Web Activity (`dev.mowery.recipes`, launcher name **Recipes**) using Google's `androidbrowserhelper` library (`2.8.0`). Recipe changes deploy directly to Android users without releasing a new app bundle. See [docs/PLAY_STORE_PUBLISHING.md](./docs/PLAY_STORE_PUBLISHING.md) for signing, Play Console setup, and automated releases via `.github/workflows/release-android.yml`.

Local Android builds require JDK 21 (e.g. Temurin at `~/.local/jdks/temurin-21`) and the Android SDK for API 36 (e.g. `~/Android/Sdk`).

```bash
# Run Android lint and unit tests
bun run check:android

# Regenerate Android launcher mipmap PNGs and 512x512 Play Store icons (fast, no browser)
bun run play:icons

# Regenerate all Play Store listing graphics (icons, feature graphics, phone & tablet screenshots)
bun run play:assets

# Add a Play App Signing SHA-256 fingerprint to static/.well-known/assetlinks.json
bun run play:fingerprint "<PLAY_APP_SIGNING_SHA256>"
```

### Automatic translations (`GEMINI_API_KEY`)

In GitHub Actions, set the `GEMINI_API_KEY` repository secret so [`scripts/sync-content.ts`](./scripts/sync-content.ts) can translate new or updated recipes with Gemini (`gemini-helium` by default, configurable via `GEMINI_MODEL`). Translation errors or a missing `GEMINI_API_KEY` never fail the build; untranslated locales fall back to the original recipe language until translated.
