---
name: recipe-content
description: >-
  Use this skill when adding, editing, migrating, normalizing, or translating recipe
  Markdown files and images under content/recipes/ or modifying scripts/sync-content.ts
  and scripts/check-recipes.ts.
---

# Recipe Content & Translation Runbook

## 1. Directory & File Layout

Every recipe lives in its own slug folder:

```text
content/recipes/<slug>/
├── en.md          # English Markdown
├── de.md          # German Markdown
├── pt-BR.md       # Brazilian Portuguese Markdown (pt-br.md also accepted on disk)
└── photo.webp     # Optional co-located image(s), shared across all locales
```

- Keep `<slug>` lowercase (`a-z`, `0-9`, `_`, `-`). Never rename existing slugs without adding a static redirect page, so shared `/recipes/<slug>/` links never break.
- Write plain CommonMark/GFM Markdown only. Do not introduce shortcodes or custom HTML inside recipe bodies; use standard blockquotes (`> **Note:** ...`) for callouts and relative paths (`![Alt](./photo.webp)`) for images.

## 2. Forgiving Frontmatter Schema

```yaml
---
title: "Banana Bread (Laura)"
author: "Laura Vonessen"
date: 2020-07-18
description: "Originally stolen from Matt, this recipe adds Laura's twist."
servings: 8
tags:
  - breakfast
  - dessert
---
```

- Only `title` is expected from human authors (and falls back to the first `# Heading` or title-cased `<slug>` if omitted).
- `images` / `featured_image` are optional: if omitted, the builder picks the first image file in `content/recipes/<slug>/` (sorted alphabetically) for hero display and social OpenGraph generation.

## 3. Translation Provenance & Human Override Protection

Auto-generated translations include:

```yaml
translation_status: "auto"   # "human" | "auto" | "fallback"
translated_from: "en"        # "en" | "de" | "pt-BR"
source_body_hash: "<v2:sha256>" # v2 frontmatter-aware hash (legacy raw 64-char hex body hash also accepted)
ai_body_hash: "<v2:sha256>"     # v2 hash of AI title + description + trimmed body (legacy body hash accepted)
```

**Critical Rule**: Before modifying or re-translating any locale file in `src/sync/translate.ts` (re-exported by `scripts/sync-content.ts`):
1. Check `matchesRecipeContentHash(ai_body_hash, title, description, body)`.
2. If `translation_status === "human"`, `ai_body_hash` is absent, or the hash does not match, a human wrote or edited the file. Set `translation_status: "human"`, strip provenance hashes, and **never overwrite the body**.
3. `src/sync/yaml.ts` never overwrites disk files on lossy YAML salvage; `src/sync/media.ts` enforces SSRF checks (HTTPS, allowlist, private IP/DNS blocking, manual redirects, byte cap, timeout, magic bytes) and collision-safe WebP renaming; `src/sync/issue.ts` sanitizes raw HTML/dangerous URLs and strips broken Markdown/HTML attachment links.

## 4. CI Issue Ingestion & Dynamic Counts

When updating `scripts/sync-content.ts`, `scripts/check-recipes.ts`, or tests:
- **Issue Form hygiene**: Strip pasted timer-chip UI lines (such as `⏱` buttons copied from rendered recipe pages) and promote bare subheadings cleanly during Issue Form import.
- **CLI-only runner outputs**: Write to `$GITHUB_OUTPUT` only inside the CLI entry point (`runCli()`), never in exported helpers imported by unit tests.
- **Dynamic recipe counts**: Never hardcode total recipe counts in tests or validation scripts; derive counts from `content/recipes/` on disk so new recipes from Issue Form runs do not break CI.

## 5. Verification

```bash
bun run check:recipes
bun test
bun run build
```
