import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LoadedLocaleRecipe } from "../src/build/content-loader.ts";
import { readLocalImageDimensions } from "../src/build/image-dimensions.ts";
import {
  renderRecipeMarkdown,
  resolveRecipeImageSrc,
  sanitizeRecipeUrl,
  sanitizeRenderedHtml,
} from "../src/build/markdown.ts";
import { buildSocialCardSvg } from "../src/build/social-cards.ts";
import {
  buildRecipeSchemaJsonLd,
  escapeJsonForScriptTag,
  renderRssFeedXml,
  renderSitemapXml,
} from "../src/build/templates.ts";
import {
  estimateIsoTotalTime,
  formatTimerClock,
  parseStepDurations,
} from "../src/shared/durations.ts";
import { UI_STRINGS, localizeTagLabel } from "../src/shared/i18n.ts";
import {
  annotateIngredientListItemHtml,
  annotateTemperaturesInHtml,
  isUnitOnlyParenthetical,
  parseIngredientLine,
} from "../src/shared/recipe-parser.ts";
import {
  convertOvenTemp,
  formatMixedFraction,
  formatScaledIngredientQuantity,
  isKnownLiquid,
  lookupStapleGramsPerCup,
  normalizeUnit,
  parseNumberOrFraction,
} from "../src/shared/units.ts";

describe("fraction & number parsing/formatting", () => {
  test("parses ASCII, Unicode, mixed fractions, and decimals", () => {
    expect(parseNumberOrFraction("3/4")).toBeCloseTo(0.75);
    expect(parseNumberOrFraction("1 1/2")).toBeCloseTo(1.5);
    expect(parseNumberOrFraction("½")).toBeCloseTo(0.5);
    expect(parseNumberOrFraction("1½")).toBeCloseTo(1.5);
    expect(parseNumberOrFraction("1 ½")).toBeCloseTo(1.5);
    expect(parseNumberOrFraction("2,5")).toBeCloseTo(2.5);
  });

  test("formats mixed fractions instead of improper fractions like 15/8", () => {
    // 3/4 cup scaled by 5/2 = 15/8 = 1.875 -> "1 ⅞"
    expect(formatMixedFraction((0.75 * 5) / 2)).toBe("1 ⅞");
    expect(formatMixedFraction(1.75)).toBe("1 ¾");
    expect(formatMixedFraction(2)).toBe("2");
    expect(formatMixedFraction(0.5)).toBe("½");
  });

  test("never formats tiny positive values (< 0.04) as '0'", () => {
    expect(formatMixedFraction(0.03)).toBe("0.03");
    expect(formatMixedFraction(0.02)).toBe("0.02");
    expect(formatMixedFraction(0.004)).toBe("< 0.01");
    expect(formatMixedFraction(0)).toBe("0");
    expect(formatMixedFraction(1.01)).toBe("1");
  });
});

describe("ingredient line parsing & edge cases", () => {
  test("parses standard, attached metric, optional, and ranged ingredients", () => {
    const flour = parseIngredientLine("2 cups flour (or 1.5 c flour + 1 c oats)");
    expect(flour?.minQty).toBe(2);
    expect(flour?.unit).toBe("cup");
    expect(flour?.parentheticalAlt).toBeUndefined();

    const cheese = parseIngredientLine(
      "40-80 g (1 1/2 - 4 oz, 1/2 to 1 cup) freshly grated parmesan cheese",
    );
    expect(cheese?.minQty).toBe(40);
    expect(cheese?.maxQty).toBe(80);
    expect(cheese?.unit).toBe("g");
    expect(cheese?.parentheticalAlt).toBe("(1 1/2 - 4 oz, 1/2 to 1 cup)");

    const optVanilla = parseIngredientLine("(optional) 2 Tbsp vanilla sugar");
    expect(optVanilla?.rawPrefix).toBe("(optional) ");
    expect(optVanilla?.minQty).toBe(2);
    expect(optVanilla?.unit).toBe("tbsp");

    const condensed = parseIngredientLine("1 can of condensed milk");
    expect(condensed?.unit).toBe("can_condensed_milk");
  });

  test("allows sized-package counts like '2 14-oz cans' while rejecting pan dimensions", () => {
    const cans = parseIngredientLine("2 14-oz cans diced tomatoes");
    expect(cans?.minQty).toBe(2);
    expect(cans?.itemText).toBe("14-oz cans diced tomatoes");

    const creamCheese = parseIngredientLine("2 8-oz packages cream cheese");
    expect(creamCheese?.minQty).toBe(2);

    expect(parseIngredientLine("Lightly grease 9x5 loaf pan")).toBeUndefined();
    expect(parseIngredientLine("9x5 loaf pan")).toBeUndefined();
    expect(parseIngredientLine("9 × 13 baking dish")).toBeUndefined();
    expect(parseIngredientLine("8-inch spring-form pan")).toBeUndefined();
    expect(parseIngredientLine("35-45 minutes")).toBeUndefined();
    expect(parseIngredientLine("1,5 Std. köcheln")).toBeUndefined();
    expect(parseIngredientLine("same amount of milk")).toBeUndefined();
    expect(parseIngredientLine("A broiling pan")).toBeUndefined();
    expect(parseIngredientLine("salt, to taste")).toBeUndefined();
  });

  test("handles DE & PT-BR accented units and case-insensitive EL/Esslöffel", () => {
    expect(normalizeUnit("EL")).toBe("tbsp");
    expect(normalizeUnit("Esslöffel")).toBe("tbsp");
    expect(normalizeUnit("TL")).toBe("tsp");
    expect(normalizeUnit("T")).toBe("tbsp");
    expect(normalizeUnit("t")).toBe("tsp");
    expect(normalizeUnit("Tasse")).toBe("cup");
    expect(normalizeUnit("Tassen")).toBe("cup");
    expect(normalizeUnit("Stange")).toBe("stick");
    expect(normalizeUnit("Stangen")).toBe("stick");
    expect(normalizeUnit("Pfund")).toBe("lb");
    expect(normalizeUnit("Spritzer")).toBe("dash");
    expect(normalizeUnit("tablete")).toBe("stick");
    expect(normalizeUnit("tabletes")).toBe("stick");
    expect(normalizeUnit("libra")).toBe("lb");
    expect(normalizeUnit("libras")).toBe("lb");
    expect(normalizeUnit("xícara")).toBe("cup");
    expect(normalizeUnit("xícaras")).toBe("cup");
    expect(normalizeUnit("colher de sopa")).toBe("tbsp");
    expect(normalizeUnit("colher (sopa)")).toBe("tbsp");
    expect(normalizeUnit("colheres (sopa)")).toBe("tbsp");
    expect(normalizeUnit("colher (chá)")).toBe("tsp");
    expect(normalizeUnit("colheres (chá)")).toBe("tsp");
    expect(parseIngredientLine("4 colheres (sopa) de grãos de pimenta-verde")?.unit).toBe("tbsp");
    expect(parseIngredientLine("1 colher (chá) de sal")?.unit).toBe("tsp");
    expect(normalizeUnit("sachê de açúcar baunilha")).toBe("packet_vanilla_sugar");
    expect(normalizeUnit("sachê de açúcar de baunilha")).toBe("packet_vanilla_sugar");

    const deTbsp = parseIngredientLine("2 EL Olivenöl");
    expect(deTbsp?.minQty).toBe(2);
    expect(deTbsp?.unit).toBe("tbsp");

    const deEssl = parseIngredientLine("3 Esslöffel Zucker");
    expect(deEssl?.unit).toBe("tbsp");

    const ptCup = parseIngredientLine("2 xícaras de farinha de trigo");
    expect(ptCup?.minQty).toBe(2);
    expect(ptCup?.unit).toBe("cup");

    const ptAlt = parseIngredientLine("1 xícara (240 ml) de leite");
    expect(ptAlt?.unit).toBe("cup");
    expect(ptAlt?.parentheticalAlt).toBe("(240 ml)");
  });

  test("handles Päckchen Backpulver and prevents duplicate Vanillezucker labels", () => {
    const bakingPowder = parseIngredientLine("1 Päckchen Backpulver");
    expect(bakingPowder?.unit).toBeUndefined();
    const scaledBp = formatScaledIngredientQuantity({
      minQty: bakingPowder?.minQty ?? 1,
      itemText: bakingPowder?.itemText ?? "",
      scale: 2,
      system: "metric",
      locale: "de",
    });
    expect(scaledBp.text).toBe("2");
    expect(scaledBp.text).not.toContain("Vanillezucker");

    const vanillaPacket = parseIngredientLine("1 Päckchen Vanillezucker");
    expect(vanillaPacket?.unit).toBe("packet_vanilla_sugar");
    const scaledVs = formatScaledIngredientQuantity({
      minQty: vanillaPacket?.minQty ?? 1,
      ...(vanillaPacket?.unit !== undefined ? { unit: vanillaPacket.unit } : {}),
      ...(vanillaPacket?.rawUnitText !== undefined
        ? { rawUnitText: vanillaPacket.rawUnitText }
        : {}),
      itemText: vanillaPacket?.itemText ?? "",
      scale: 1,
      system: "metric",
      locale: "de",
    });
    expect(scaledVs.text).toBe("8 g Vanillezucker");
    expect(scaledVs.text).not.toContain("Vanillezucker Vanillezucker");

    // Even if itemText already carries Vanillezucker, don't duplicate it
    const noDup = formatScaledIngredientQuantity({
      minQty: 1,
      unit: "packet_vanilla_sugar",
      rawUnitText: "Päckchen",
      itemText: "Vanillezucker",
      scale: 1,
      system: "metric",
      locale: "de",
    });
    expect(noDup.text).toBe("8 g");
  });

  test("distinguishes unit-only parentheticals from author notes", () => {
    expect(isUnitOnlyParenthetical("(1 lb)")).toBe(true);
    expect(isUnitOnlyParenthetical("(2 oz, 1/4 cup)")).toBe(true);
    expect(isUnitOnlyParenthetical("(3/4 cup)")).toBe(true);
    expect(isUnitOnlyParenthetical("(2 xícaras)")).toBe(true);
    expect(isUnitOnlyParenthetical("(3-4)")).toBe(false);
    expect(isUnitOnlyParenthetical("(or 1.5 c flour + 1 c oats)")).toBe(false);
  });
});

describe("conservative unit conversions, Unicode liquids, density exclusions & temperature tagging", () => {
  test("recognizes DE and PT-BR liquids with Unicode word boundaries", () => {
    expect(isKnownLiquid("Öl")).toBe(true);
    expect(isKnownLiquid("öl")).toBe(true);
    expect(isKnownLiquid("Olivenöl")).toBe(true);
    expect(isKnownLiquid("Sonnenblumenöl")).toBe(true);
    expect(isKnownLiquid("água morna")).toBe(true);
    expect(isKnownLiquid("óleo vegetal")).toBe(true);
    expect(isKnownLiquid("azeite de oliva")).toBe(true);
    expect(isKnownLiquid("leite condensado")).toBe(false);
    expect(isKnownLiquid("Kondensmilch")).toBe(false);
  });

  test("rejects density false positives for non-wheat flours, nut butters, and vanilla sugar", () => {
    expect(lookupStapleGramsPerCup("farinha de rosca")).toBeUndefined();
    expect(lookupStapleGramsPerCup("farinha de amêndoa")).toBeUndefined();
    expect(lookupStapleGramsPerCup("farinha de amêndoas")).toBeUndefined();
    expect(lookupStapleGramsPerCup("farinha de tapioca")).toBeUndefined();
    expect(lookupStapleGramsPerCup("manteiga de amendoim")).toBeUndefined();
    expect(lookupStapleGramsPerCup("açúcar de baunilha")).toBeUndefined();
    expect(lookupStapleGramsPerCup("farinha de trigo")).toBe(120);
    expect(lookupStapleGramsPerCup("manteiga sem sal")).toBe(227);
  });

  test("converts high-confidence baking staples between US cups and Metric grams", () => {
    const flourToMetric = formatScaledIngredientQuantity({
      minQty: 2,
      unit: "cup",
      rawUnitText: "cups",
      itemText: "flour",
      scale: 1,
      system: "metric",
    });
    expect(flourToMetric.text).toBe("~240 g");
    expect(flourToMetric.approximate).toBe(true);

    const stickToMetric = formatScaledIngredientQuantity({
      minQty: 0.5,
      unit: "stick",
      rawUnitText: "stick",
      itemText: "butter",
      scale: 2,
      system: "metric",
    });
    expect(stickToMetric.text).toBe("115 g");
  });

  test("converts >= 1000 ml cleanly to liters", () => {
    const broth = formatScaledIngredientQuantity({
      minQty: 1500,
      unit: "ml",
      rawUnitText: "ml",
      itemText: "water",
      scale: 1,
      system: "metric",
      locale: "en",
    });
    expect(broth.text).toBe("1.5 L");

    const waterCups = formatScaledIngredientQuantity({
      minQty: 5,
      unit: "cup",
      rawUnitText: "cups",
      itemText: "water",
      scale: 1,
      system: "metric",
      locale: "de",
    });
    expect(waterCups.text).toBe("1.2 l");
  });

  test("leaves ambiguous chunky volume items and small spice spoons in original units", () => {
    const bananas = formatScaledIngredientQuantity({
      minQty: 1.5,
      unit: "cup",
      rawUnitText: "cup",
      itemText: "mashed overripe bananas (3-4)",
      scale: 1,
      system: "metric",
    });
    expect(bananas.text).toBe("1 ½ cups");
    expect(bananas.approximate).toBe(false);

    const halfCupSugar = formatScaledIngredientQuantity({
      minQty: 60,
      unit: "g",
      rawUnitText: "g",
      itemText: "flour",
      scale: 1,
      system: "us",
    });
    expect(halfCupSugar.text).toBe("~½ cup");

    const nutmeg = formatScaledIngredientQuantity({
      minQty: 0.25,
      unit: "tsp",
      rawUnitText: "tsp",
      itemText: "grated nutmeg",
      scale: 1,
      system: "metric",
    });
    expect(nutmeg.text).toBe("¼ tsp");
  });

  test("annotates dual, explicit, and bare preheat oven temperatures", () => {
    const dual = annotateTemperaturesInHtml("Preheat the oven to 150°C/300°F (or see step 8)");
    expect(dual).toContain('data-temp-val="150"');
    expect(dual).toContain('data-temp-unit="C"');

    const bare = annotateTemperaturesInHtml("<p>Preheat oven to 325</p>");
    expect(bare).toContain('data-temp-val="325"');
    expect(bare).toContain('data-temp-unit="F"');

    expect(convertOvenTemp(375, "F", "C")).toBe("190°C");
    expect(convertOvenTemp(150, "C", "F")).toBe("300°F");
  });

  test("preserves exact original text and handles loose lists & leading bold/em tags", () => {
    const line = "60 g (2 oz, 1/4 cup) flour";
    const { annotatedHtml } = annotateIngredientListItemHtml(line);
    expect(annotatedHtml).toContain('class="ing-qty"');
    expect(annotatedHtml).toContain('class="ing-alt"');
    expect(annotatedHtml.replace(/<[^>]+>/g, "")).toBe(line);

    const looseList = annotateIngredientListItemHtml("<p>4 boneless steaks (3/4 inch thick)</p>\n");
    expect(looseList.parsed?.minQty).toBe(4);
    expect(looseList.annotatedHtml).toContain('<p><span class="ing-qty"');

    const boldFull = annotateIngredientListItemHtml("<strong>2 cups</strong> flour");
    expect(boldFull.parsed?.minQty).toBe(2);
    expect(boldFull.parsed?.unit).toBe("cup");
    expect(boldFull.annotatedHtml).toBe(
      '<strong><span class="ing-qty" data-min="2" data-orig="2 cups" data-item="flour" data-unit="cup" data-raw-unit="cups">2 cups</span></strong> flour',
    );

    const boldNum = annotateIngredientListItemHtml("<strong>2</strong> cups flour");
    expect(boldNum.parsed?.minQty).toBe(2);
    expect(boldNum.annotatedHtml).toContain('<span class="ing-qty"');
    expect(boldNum.annotatedHtml).toContain("<strong>2</strong> cups</span> flour");

    const looseEm = annotateIngredientListItemHtml("<p><em>1/2 cup</em> sugar</p>");
    expect(looseEm.parsed?.minQty).toBe(0.5);
    expect(looseEm.annotatedHtml).toContain('<p><em><span class="ing-qty"');
  });
});

describe("shared step duration parser & i18n keys", () => {
  test("parses fractions like '1/2 hour' as 30 minutes (not 2 hours)", () => {
    const halfHr = parseStepDurations("Simmer for 1/2 hour until thick.");
    expect(halfHr.length).toBe(1);
    expect(halfHr[0]?.seconds).toBe(1800);
    expect(halfHr[0]?.shortLabel).toBe("30m");

    const unicodeHalf = parseStepDurations("Chill for ½ hr.");
    expect(unicodeHalf[0]?.seconds).toBe(1800);

    const mixed = parseStepDurations("Bake for 1 1/2 hours.");
    expect(mixed[0]?.seconds).toBe(5400);
    expect(mixed[0]?.shortLabel).toBe("1h 30m");

    const range = parseStepDurations("Bake 30-40 minutes.");
    expect(range[0]?.minSeconds).toBe(1800);
    expect(range[0]?.maxSeconds).toBe(2400);
    expect(range[0]?.shortLabel).toBe("30m");

    const de = parseStepDurations("1,5 Std. ziehen lassen, dann 10 bis 15 Minuten backen.");
    expect(de.map((d) => d.seconds)).toEqual([5400, 600]);

    const pt = parseStepDurations("Asse por 25 a 30 minutos e descanse meia hora.");
    expect(pt.map((d) => d.seconds)).toEqual([1500, 1800]);

    expect(formatTimerClock(1800)).toBe("30:00");
    expect(formatTimerClock(3661)).toBe("1:01:01");
    expect(estimateIsoTotalTime(["Simmer for 1/2 hour", "Bake 10-20 minutes"])).toBe("PT45M");
  });

  test("localizes tags and provides new UI strings across all locales", () => {
    expect(localizeTagLabel("dinner", "de")).toBe("Abendessen");
    expect(localizeTagLabel("dinner", "pt-BR")).toBe("Jantar");
    expect(localizeTagLabel("dessert", "pt-BR")).toBe("Sobremesa");
    expect(localizeTagLabel("custom-tag", "de")).toBe("custom-tag");

    for (const loc of ["en", "de", "pt-BR"] as const) {
      const s = UI_STRINGS[loc];
      expect(s.timerReset.length).toBeGreaterThan(0);
      expect(s.timerMinimize.length).toBeGreaterThan(0);
      expect(s.timerExpand.length).toBeGreaterThan(0);
      expect(s.clearTagFilter.length).toBeGreaterThan(0);
      expect(s.tempUnitChanged("C")).toContain("°C");
      expect(s.tempUnitChanged("F")).toContain("°F");
      expect(s.unitSystemNames.metric.length).toBeGreaterThan(0);
    }
  });
});

describe("security sanitization, JSON-LD escaping, social cards & image dimensions", () => {
  test("sanitizes raw HTML XSS payloads and blocks dangerous URLs/traversal", () => {
    const dirty =
      '<p>Hi</p><script>alert(1)</script><iframe src="https://evil.test"></iframe><img src="x" onerror="alert(2)"><a href="&#106;avascript:alert(3)">click</a>';
    const clean = sanitizeRenderedHtml(dirty);
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("<iframe");
    expect(clean).not.toContain("onerror");
    expect(clean.toLowerCase()).not.toContain("javascript:");
    expect(clean).toContain("<p>Hi</p>");

    expect(sanitizeRecipeUrl("javascript:alert(1)", "link")).toBe("");
    expect(sanitizeRecipeUrl("vbscript:msgbox(1)", "link")).toBe("");
    expect(sanitizeRecipeUrl("data:text/html,<script>alert(1)</script>", "link")).toBe("");
    expect(sanitizeRecipeUrl("data:image/svg+xml,<svg/>", "image")).toBe("");
    expect(sanitizeRecipeUrl("//evil.example/a.png", "image")).toBe("");
    expect(sanitizeRecipeUrl("//evil.example/page", "link")).toBe("");
    expect(sanitizeRecipeUrl("../../etc/passwd", "image")).toBe("");
    expect(sanitizeRecipeUrl("/%2e%2e/secret", "link")).toBe("");
    expect(resolveRecipeImageSrc("soup", "../other/pic.webp")).toBe("");
    expect(resolveRecipeImageSrc("soup", "//evil.com/pic.webp")).toBe("");
    expect(resolveRecipeImageSrc("soup", "./pic.webp")).toBe("/recipes/soup/pic.webp");

    const rendered = renderRecipeMarkdown(
      "xss-test",
      "## Steps\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(2))\n\n![evil](//evil.com/x.png)",
    );
    expect(rendered.html).not.toContain("<script");
    expect(rendered.html).not.toContain("javascript:");
    expect(rendered.html).not.toContain("evil.com");
  });

  test("escapes </SCRIPT>, <!--, and U+2028/U+2029 in JSON-LD", () => {
    const escaped = escapeJsonForScriptTag('{"a":"</SCRIPT><!--\u2028\u2029"}');
    expect(escaped).not.toContain("<");
    expect(escaped).not.toContain(">");
    expect(escaped).toContain("\\u003c/SCRIPT\\u003e");
    expect(escaped).toContain("\\u2028");
    expect(escaped).toContain("\\u2029");

    const mockRecipe: LoadedLocaleRecipe = {
      slug: "evil",
      locale: "en",
      sourceLocale: "en",
      fileExistsOnDisk: true,
      diskFileName: "en.md",
      frontmatter: {
        title: "Pie </SCRIPT><!-- test",
        tags: ["pie"],
        images: [],
        translationStatus: "human",
      },
      markdownBody: "",
      htmlBody: "",
      plainText: "",
      description: "Desc",
      schemaIngredients: ["1 cup flour"],
      schemaInstructions: ["Bake"],
      searchText: "",
      url: "/recipes/evil/",
      editUrl: "https://github.com/example",
    };
    const jsonLd = buildRecipeSchemaJsonLd(mockRecipe, "/og/en/evil.png");
    expect(jsonLd).not.toContain("</SCRIPT>");
    expect(jsonLd).not.toContain("<!--");
    expect(jsonLd).toContain("\\u003c/SCRIPT\\u003e");

    const xml = renderSitemapXml([
      {
        slug: "evil",
        folderPath: "",
        colocatedImages: [],
        imageVariants: [],
        byLocale: { en: mockRecipe, de: mockRecipe, "pt-BR": mockRecipe },
      },
    ]);
    expect(xml).toContain("<loc>https://mowery.dev/recipes/evil/</loc>");
    const rss = renderRssFeedXml([
      {
        slug: "evil",
        folderPath: "",
        colocatedImages: [],
        imageVariants: [],
        byLocale: { en: mockRecipe, de: mockRecipe, "pt-BR": mockRecipe },
      },
    ]);
    expect(rss).toContain("Pie &lt;/SCRIPT&gt;&lt;!-- test");
  });

  test("clamps overflowing tags in social card SVG and parses JPEG SOF dimensions", () => {
    const recipe: LoadedLocaleRecipe = {
      slug: "long-tags",
      locale: "de",
      sourceLocale: "de",
      fileExistsOnDisk: true,
      diskFileName: "de.md",
      frontmatter: {
        title: "Super Delicious German Recipe With Many Tags",
        tags: [
          "dinner",
          "extremely-long-category-tag-name-one",
          "extremely-long-category-tag-name-two",
          "breakfast",
        ],
        images: [],
        translationStatus: "human",
      },
      markdownBody: "",
      htmlBody: "",
      plainText: "",
      description: "Desc",
      schemaIngredients: [],
      schemaInstructions: [],
      searchText: "",
      url: "/de/recipes/long-tags/",
      editUrl: "https://github.com/example",
    };
    const svg = buildSocialCardSvg(recipe);
    expect(svg).toContain("ABENDESSEN");
    // Every rendered rect pill must stay inside card right margin (x + width <= 1112)
    for (const m of svg.matchAll(/<rect x="(\d+)" y="500" width="(\d+)"/g)) {
      const x = Number.parseInt(m[1] ?? "0", 10);
      const w = Number.parseInt(m[2] ?? "0", 10);
      expect(x + w).toBeLessThanOrEqual(1112);
    }

    // Minimal valid JPEG with SOF0 (width=640, height=480)
    const dir = mkdtempSync(join(tmpdir(), "mowery-img-test-"));
    try {
      const jpegPath = join(dir, "sample.jpg");
      const jpegBytes = new Uint8Array([
        0xff,
        0xd8, // SOI
        0xff,
        0xe0,
        0x00,
        0x04,
        0x00,
        0x00, // APP0 len=4
        0xff,
        0xc0,
        0x00,
        0x11, // SOF0 len=17
        0x08, // precision
        0x01,
        0xe0, // height = 480
        0x02,
        0x80, // width = 640
        0x03, // components
        0x01,
        0x22,
        0x00,
        0x02,
        0x11,
        0x01,
        0x03,
        0x11,
        0x01,
        0xff,
        0xd9, // EOI
      ]);
      writeFileSync(jpegPath, jpegBytes);
      expect(readLocalImageDimensions(jpegPath)).toEqual({ width: 640, height: 480 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
