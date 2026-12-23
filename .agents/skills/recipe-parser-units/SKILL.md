---
name: recipe-parser-units
description: >-
  Use this skill when modifying ingredient parsing, fraction formatting, recipe scaling,
  temperature conversion, or culinary unit/density conversions in src/shared/recipe-parser.ts
  or src/shared/units.ts.
---

# Recipe Parser, Scaling & Unit Conversion Runbook

## 1. Real-World Recipe Structure Rules

Recipes in `content/recipes/` are written casually by family contributors:
- **Do not require an `## Ingredients` heading.** Recipes use headings like `## In a large bowl mix:`, `## The Marinade`, `### 9-Inch`, `# Ingredients`, or nested subsections (`### Dough`, `### Filling`).
- Treat unordered list items (`<ul><li>`) outside `Equipment` and `Notes` sections as candidate ingredient lines when they begin with a quantity expression (including `Optionally <qty>`).
- **Never mangle non-ingredient numbers**:
  - Pan and cut dimensions (`9x5`, `8-inch`, `1-inch`)
  - Durations (`35-45 minutes`, `6 hours`, `1:20 minutes`)
  - Historical scaling asides (`(for original double recipe, 10-15 carrots)`)
  - Unquantified or relative lines (`salt, to taste`, `same amount of milk`, `A broiling pan`)
- At `1×` scale and `Original` unit mode, rendered text must match the author's original prose verbatim.

## 2. Fraction & Quantity Formatting

- Parse integers (`2`), decimals (`1.5`), ASCII fractions (`3/4`, `1 1/2`), Unicode vulgar fractions (`¼`, `⅓`, `½`, `⅔`, `¾`, `⅛`, `⅜`, `⅝`, `⅞`, `1½`), and ranges (`40-80 g`, `3-4`).
- Format US/count quantities using clean mixed vulgar fractions (`1 ¾ cups`, `½ tsp`), never improper fractions (`7/4` or `15/8`).
- Format Metric quantities (`g`, `kg`, `ml`, `L`) as clean rounded integers or single-decimal values (`120 g`, `1.5 kg`; round converted gram equivalents >= 50 g to the nearest `5 g`).

## 3. Conservative Unit Conversion Policy

1. **Exact conversions (always safe)**:
   - Mass ↔ Mass: `g` / `kg` ↔ `oz` / `lb`, plus `1 US stick butter = 113 g` (`½ cup` / `4 oz`).
   - Liquid Volume ↔ Liquid Volume: `ml` / `L` ↔ `fl oz` / `cup` / `pint` / `quart` when the ingredient is a known liquid (`water`, `milk`, `cream`, `oil`, `wine`, `sekt`, `juice`, `broth`, `vinegar`, `soy sauce`).
   - Oven Temperatures: `°F` ↔ `°C` inside instruction prose (`375°F`, `400 F`, `150°C`), snapped to `5°` oven increments.
2. **Cross-dimension Volume ↔ Weight (`cups ↔ grams`)**:
   - Convert **only** when the normalized ingredient matches an unambiguous staple in the density dictionary (`flour`, `sugar`, `brown sugar`, `powdered sugar`, `butter`, `oats`, `cocoa powder`, `14 oz can condensed milk = 397 g`, German `Päckchen` vanilla sugar `= 8 g`).
   - Mark density-converted values clearly with a leading tilde (`~240 g`) and `.is-approx` styling (never use hover-only HTML `title` attributes, which fail touch/keyboard accessibility rules).
   - Leave ambiguous/chunky volume measures (`1½ cup mashed overripe bananas`, `½ butternut squash`) and `< 1 tbsp` spice measures (`¼ tsp nutmeg`, `½ tsp baking soda`) in their original units.
3. **Parenthetical Dual-Unit Deduplication**:
   - When an author already wrote manual conversions (`60 g (2 oz, 1/4 cup) flour` or `150g sugar (3/4 cup)`), show the full string in `Original` mode and suppress the redundant parenthetical conversion when `Metric` or `US` mode is active.

## 4. Verification

Always run tests across all real recipes after any parser or unit change:

```bash
bun test tests/parser.test.ts tests/recipes.test.ts
bun run typecheck
```
