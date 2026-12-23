import { describe, expect, test } from "bun:test";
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

  test("rejects pan dimensions, durations, equipment, and relative lines", () => {
    expect(parseIngredientLine("Lightly grease 9x5 loaf pan")).toBeUndefined();
    expect(parseIngredientLine("9x5 loaf pan")).toBeUndefined();
    expect(parseIngredientLine("8-inch spring-form pan")).toBeUndefined();
    expect(parseIngredientLine("35-45 minutes")).toBeUndefined();
    expect(parseIngredientLine("same amount of milk")).toBeUndefined();
    expect(parseIngredientLine("A broiling pan")).toBeUndefined();
    expect(parseIngredientLine("salt, to taste")).toBeUndefined();
  });

  test("distinguishes unit-only parentheticals from author notes", () => {
    expect(isUnitOnlyParenthetical("(1 lb)")).toBe(true);
    expect(isUnitOnlyParenthetical("(2 oz, 1/4 cup)")).toBe(true);
    expect(isUnitOnlyParenthetical("(3/4 cup)")).toBe(true);
    expect(isUnitOnlyParenthetical("(3-4)")).toBe(false);
    expect(isUnitOnlyParenthetical("(or 1.5 c flour + 1 c oats)")).toBe(false);
  });
});

describe("conservative unit conversions & temperature tagging", () => {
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

  test("preserves exact original text at 1x + Original when annotating HTML", () => {
    const line = "60 g (2 oz, 1/4 cup) flour";
    const { annotatedHtml } = annotateIngredientListItemHtml(line);
    expect(annotatedHtml).toContain('class="ing-qty"');
    expect(annotatedHtml).toContain('class="ing-alt"');
    expect(annotatedHtml.replace(/<[^>]+>/g, "")).toBe(line);
  });
});
