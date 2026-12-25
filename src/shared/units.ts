import type { CanonicalUnit, Locale, TempUnit, UnitSystem } from "./types.ts";

const UNICODE_FRACTIONS: Readonly<Record<string, number>> = {
  "¼": 1 / 4,
  "½": 1 / 2,
  "¾": 3 / 4,
  "⅐": 1 / 7,
  "⅑": 1 / 9,
  "⅒": 1 / 10,
  "⅓": 1 / 3,
  "⅔": 2 / 3,
  "⅕": 1 / 5,
  "⅖": 2 / 5,
  "⅗": 3 / 5,
  "⅘": 4 / 5,
  "⅙": 1 / 6,
  "⅚": 5 / 6,
  "⅛": 1 / 8,
  "⅜": 3 / 8,
  "⅝": 5 / 8,
  "⅞": 7 / 8,
};

interface DisplayFraction {
  readonly value: number;
  readonly glyph: string;
}

const DISPLAY_FRACTIONS: readonly DisplayFraction[] = [
  { value: 1 / 8, glyph: "⅛" },
  { value: 1 / 6, glyph: "⅙" },
  { value: 1 / 4, glyph: "¼" },
  { value: 1 / 3, glyph: "⅓" },
  { value: 3 / 8, glyph: "⅜" },
  { value: 1 / 2, glyph: "½" },
  { value: 5 / 8, glyph: "⅝" },
  { value: 2 / 3, glyph: "⅔" },
  { value: 3 / 4, glyph: "¾" },
  { value: 5 / 6, glyph: "⅚" },
  { value: 7 / 8, glyph: "⅞" },
];

export function parseNumberOrFraction(raw: string): number | undefined {
  const cleaned = raw.trim();
  if (cleaned === "") {
    return undefined;
  }

  const singleGlyph = UNICODE_FRACTIONS[cleaned];
  if (singleGlyph !== undefined) {
    return singleGlyph;
  }

  // e.g. "1½" or "1 ½"
  const unicodeMixed = /^(\d+)\s*([¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])$/u.exec(cleaned);
  if (unicodeMixed !== null) {
    const wholeStr = unicodeMixed[1];
    const fracGlyph = unicodeMixed[2];
    if (wholeStr !== undefined && fracGlyph !== undefined) {
      const fracVal = UNICODE_FRACTIONS[fracGlyph];
      if (fracVal !== undefined) {
        return Number.parseInt(wholeStr, 10) + fracVal;
      }
    }
  }

  // e.g. "1 1/2"
  const asciiMixed = /^(\d+)\s+(\d+)\/(\d+)$/.exec(cleaned);
  if (asciiMixed !== null) {
    const whole = Number.parseInt(asciiMixed[1] ?? "0", 10);
    const num = Number.parseInt(asciiMixed[2] ?? "0", 10);
    const den = Number.parseInt(asciiMixed[3] ?? "1", 10);
    if (den > 0) {
      return whole + num / den;
    }
  }

  // e.g. "3/4"
  const asciiSimple = /^(\d+)\/(\d+)$/.exec(cleaned);
  if (asciiSimple !== null) {
    const num = Number.parseInt(asciiSimple[1] ?? "0", 10);
    const den = Number.parseInt(asciiSimple[2] ?? "1", 10);
    if (den > 0) {
      return num / den;
    }
  }

  // e.g. "1.5" or "1,5" (German/Portuguese decimal comma)
  const normalizedDecimal = cleaned.replace(",", ".");
  if (/^\d+(?:\.\d+)?$/.test(normalizedDecimal)) {
    const parsed = Number.parseFloat(normalizedDecimal);
    return Number.isFinite(parsed) ? parsed : undefined;
  }

  return undefined;
}

export function formatMixedFraction(value: number): string {
  if (!Number.isFinite(value) || value <= 0) {
    return "0";
  }

  const whole = Math.floor(value + 1e-6);
  const remainder = value - whole;

  if (remainder < 0.04) {
    if (whole === 0) {
      if (value < 0.005) {
        return "< 0.01";
      }
      const roundedSmall = Math.round(value * 100) / 100;
      return String(roundedSmall).replace(/\.0+$/, "");
    }
    return String(whole);
  }
  if (remainder > 0.96) {
    return String(whole + 1);
  }

  let bestMatch: DisplayFraction | undefined;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const candidate of DISPLAY_FRACTIONS) {
    const diff = Math.abs(remainder - candidate.value);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestMatch = candidate;
    }
  }

  if (bestMatch !== undefined && bestDiff <= 0.045) {
    return whole > 0 ? `${whole} ${bestMatch.glyph}` : bestMatch.glyph;
  }

  const rounded = Math.round(value * 100) / 100;
  return String(rounded).replace(/\.0+$/, "");
}

export function formatMetricNumber(value: number, roundKitchenGrams = false): string {
  if (!Number.isFinite(value) || value <= 0) {
    return "0";
  }
  if (roundKitchenGrams) {
    if (value >= 100) {
      return String(Math.round(value / 5) * 5);
    }
    if (value >= 15) {
      return String(Math.round(value));
    }
  }
  if (value >= 10) {
    return String(Math.round(value));
  }
  const oneDec = Math.round(value * 10) / 10;
  return Number.isInteger(oneDec) ? String(oneDec) : oneDec.toFixed(1);
}

const UNIT_ALIASES: ReadonlyArray<readonly [RegExp, CanonicalUnit]> = [
  [/^(?:teaspoons?|tsps?|tl|teelöffel|colher(?:es)?\s+(?:de\s+chá|\(chá\)))$/iu, "tsp"],
  [
    /^(?:tablespoons?|tbsps?|tbs?|tb|el|esslöffel|colher(?:es)?\s+(?:de\s+sopa|\(sopa\)))$/iu,
    "tbsp",
  ],
  [/^(?:fluid\s+ounces?|fl\.?\s*oz\.?)$/iu, "fl_oz"],
  [/^(?:cups?|c\.?|tassen?|xícara(?:s)?(?:\s+de\s+chá)?)$/iu, "cup"],
  [/^(?:pints?|pt\.?)$/iu, "pint"],
  [/^(?:quarts?|qt\.?)$/iu, "quart"],
  [/^(?:liters?|litres?|l)$/iu, "liter"],
  [/^(?:milliliters?|millilitres?|ml)$/iu, "ml"],
  [/^(?:grams?|gramm|gramas?|g)$/iu, "g"],
  [/^(?:kilograms?|kilogramm|quilos?|kg)$/iu, "kg"],
  [/^(?:ounces?|oz\.?)$/iu, "oz"],
  [/^(?:pounds?|lbs?\.?|pfund|libras?)$/iu, "lb"],
  [/^(?:sticks?|stangen?|tabletes?)$/iu, "stick"],
  [
    /^(?:cans?\s+(?:of\s+)?(?:sweetened\s+)?condensed\s+milk|latas?\s+de\s+leite\s+condensado)$/iu,
    "can_condensed_milk",
  ],
  [
    /^(?:päckchen\s+vanillezucker|packets?\s+(?:of\s+)?vanilla\s+sugar|sachês?\s+de\s+açúcar\s+(?:de\s+)?baunilha)$/iu,
    "packet_vanilla_sugar",
  ],
  [/^(?:pinch(?:es)?|prise(?:n)?|pitada(?:s)?)$/iu, "pinch"],
  [/^(?:dash(?:es)?|spritzer)$/iu, "dash"],
  [/^(?:cloves?|zehen?|dentes?)$/iu, "clove"],
];

export function normalizeUnit(rawUnit: string): CanonicalUnit | undefined {
  const trimmed = rawUnit.trim().replace(/\.$/, "");
  if (trimmed === "") {
    return undefined;
  }
  // Preserve case distinction for single-letter "T" (Tablespoon) vs "t" (teaspoon)
  if (trimmed === "T") {
    return "tbsp";
  }
  if (trimmed === "t") {
    return "tsp";
  }
  for (const [pattern, canonical] of UNIT_ALIASES) {
    if (pattern.test(trimmed)) {
      return canonical;
    }
  }
  return undefined;
}

interface UnitLabels {
  readonly singular: string;
  readonly plural: string;
}

const UNIT_DISPLAY: Readonly<Record<Locale, Readonly<Record<CanonicalUnit, UnitLabels>>>> = {
  en: {
    tsp: { singular: "tsp", plural: "tsp" },
    tbsp: { singular: "Tbsp", plural: "Tbsp" },
    fl_oz: { singular: "fl oz", plural: "fl oz" },
    cup: { singular: "cup", plural: "cups" },
    pint: { singular: "pint", plural: "pints" },
    quart: { singular: "quart", plural: "quarts" },
    liter: { singular: "L", plural: "L" },
    ml: { singular: "ml", plural: "ml" },
    g: { singular: "g", plural: "g" },
    kg: { singular: "kg", plural: "kg" },
    oz: { singular: "oz", plural: "oz" },
    lb: { singular: "lb", plural: "lb" },
    stick: { singular: "stick", plural: "sticks" },
    can_condensed_milk: {
      singular: "can condensed milk",
      plural: "cans condensed milk",
    },
    packet_vanilla_sugar: {
      singular: "packet vanilla sugar",
      plural: "packets vanilla sugar",
    },
    pinch: { singular: "pinch", plural: "pinches" },
    dash: { singular: "dash", plural: "dashes" },
    clove: { singular: "clove", plural: "cloves" },
  },
  de: {
    tsp: { singular: "TL", plural: "TL" },
    tbsp: { singular: "EL", plural: "EL" },
    fl_oz: { singular: "fl oz", plural: "fl oz" },
    cup: { singular: "Tasse", plural: "Tassen" },
    pint: { singular: "Pint", plural: "Pints" },
    quart: { singular: "Quart", plural: "Quarts" },
    liter: { singular: "l", plural: "l" },
    ml: { singular: "ml", plural: "ml" },
    g: { singular: "g", plural: "g" },
    kg: { singular: "kg", plural: "kg" },
    oz: { singular: "oz", plural: "oz" },
    lb: { singular: "Pfund", plural: "Pfund" },
    stick: { singular: "Stange", plural: "Stangen" },
    can_condensed_milk: {
      singular: "Dose Kondensmilch",
      plural: "Dosen Kondensmilch",
    },
    packet_vanilla_sugar: {
      singular: "Päckchen Vanillezucker",
      plural: "Päckchen Vanillezucker",
    },
    pinch: { singular: "Prise", plural: "Prisen" },
    dash: { singular: "Spritzer", plural: "Spritzer" },
    clove: { singular: "Zehe", plural: "Zehen" },
  },
  "pt-BR": {
    tsp: { singular: "colher de chá", plural: "colheres de chá" },
    tbsp: { singular: "colher de sopa", plural: "colheres de sopa" },
    fl_oz: { singular: "fl oz", plural: "fl oz" },
    cup: { singular: "xícara", plural: "xícaras" },
    pint: { singular: "pint", plural: "pints" },
    quart: { singular: "quart", plural: "quarts" },
    liter: { singular: "L", plural: "L" },
    ml: { singular: "ml", plural: "ml" },
    g: { singular: "g", plural: "g" },
    kg: { singular: "kg", plural: "kg" },
    oz: { singular: "oz", plural: "oz" },
    lb: { singular: "libra", plural: "libras" },
    stick: { singular: "tablete", plural: "tabletes" },
    can_condensed_milk: {
      singular: "lata de leite condensado",
      plural: "latas de leite condensado",
    },
    packet_vanilla_sugar: {
      singular: "sachê de açúcar baunilha",
      plural: "sachês de açúcar baunilha",
    },
    pinch: { singular: "pitada", plural: "pitadas" },
    dash: { singular: "pitada", plural: "pitadas" },
    clove: { singular: "dente", plural: "dentes" },
  },
};

export function formatUnitLabel(
  unit: CanonicalUnit,
  amount: number,
  locale: Locale = "en",
): string {
  const labels = UNIT_DISPLAY[locale][unit];
  return amount <= 1.02 ? labels.singular : labels.plural;
}

/**
 * Curated high-confidence grams-per-US-cup table for unambiguous baking staples.
 * Chunky or ambiguous produce/items intentionally stay omitted so we never fabricate weights.
 */
interface StapleDensityRule {
  readonly pattern: RegExp;
  readonly exclude?: RegExp;
  readonly gramsPerCup: number;
}

function uWord(alternatives: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{N}])`, "iu");
}

const STAPLE_DENSITY_RULES: readonly StapleDensityRule[] = [
  {
    pattern: uWord(
      "(?:powdered|confectioners'?|icing)\\s+sugar|puderzucker|açúcar\\s+de\\s+confeiteiro",
    ),
    gramsPerCup: 120,
  },
  {
    pattern: uWord("brown\\s+sugar|brauner\\s+zucker|açúcar\\s+mascavo"),
    gramsPerCup: 213,
  },
  {
    pattern: uWord("(?:granulated\\s+|white\\s+|caster\\s+)?sugar|zucker|açúcar"),
    exclude: uWord(
      "vanilla\\s+sugar|vanillezucker|vanillinzucker|açúcar\\s+(?:de\\s+)?baunilha|crystal\\s+sugar",
    ),
    gramsPerCup: 200,
  },
  {
    pattern: uWord(
      "(?:all[- ]purpose\\s+|wheat\\s+|bread\\s+|cake\\s+|plain\\s+)?flour|mehl|farinha\\s+de\\s+trigo|farinha",
    ),
    exclude: uWord(
      "almond|hazelnut|coconut|oat|rice|corn|tapioca|mandel|kokos|maisstärke|semmelbrösel|paniermehl|farinha\\s+de\\s+(?:rosca|amêndoas?|amendoa|tapioca|coco|aveia|arroz|milho|mandioca)",
    ),
    gramsPerCup: 120,
  },
  {
    pattern: uWord("(?:rolled\\s+|old[- ]fashioned\\s+|quick\\s+)?oats|haferflocken|aveia"),
    gramsPerCup: 90,
  },
  {
    pattern: uWord("cocoa(?:\\s+powder)?|kakao(?:pulver)?|cacau"),
    exclude: uWord("butter|kakaobutter|manteiga\\s+de\\s+cacau"),
    gramsPerCup: 85,
  },
  {
    pattern: uWord("(?:unsalted\\s+|salted\\s+|melted\\s+|softened\\s+)?butter|manteiga"),
    exclude: uWord(
      "peanut|almond|cashew|apple|cocoa|butternut|erdnuss|mandel|manteiga\\s+de\\s+(?:amendoim|cacau|amêndoas?)",
    ),
    gramsPerCup: 227,
  },
];

const KNOWN_LIQUID_PATTERN = uWord(
  "water|milk|buttermilk|cream|half\\s+and\\s+half|oil|olive\\s+oil|vegetable\\s+oil|wine|sekt|juice|broth|stock|vinegar|soy\\s+sauce|wasser|milch|buttermilch|kokosmilch|sahne|öl|olivenöl|sonnenblumenöl|rapsöl|pflanzenöl|sesamöl|wein|weißwein|rotwein|saft|apfelsaft|zitronensaft|orangensaft|brühe|gemüsebrühe|hühnerbrühe|essig|sojasoße|água|leite|creme\\s+de\\s+leite|óleo|azeite|vinho|suco|caldo|vinagre|shoyu",
);

const CONDENSED_MILK_RE = uWord("condensed\\s+milk|kondensmilch|leite\\s+condensado");
const VANILLA_SUGAR_RE = uWord(
  "vanilla\\s+sugar|vanillezucker|vanillinzucker|açúcar\\s+(?:de\\s+)?baunilha",
);
const BUTTER_RE = uWord("butter|manteiga");

export function lookupStapleGramsPerCup(itemText: string): number | undefined {
  const cleaned = itemText.trim();
  for (const rule of STAPLE_DENSITY_RULES) {
    if (rule.pattern.test(cleaned)) {
      if (rule.exclude?.test(cleaned)) {
        continue;
      }
      return rule.gramsPerCup;
    }
  }
  return undefined;
}

export function isKnownLiquid(itemText: string): boolean {
  if (CONDENSED_MILK_RE.test(itemText)) {
    return false;
  }
  return KNOWN_LIQUID_PATTERN.test(itemText);
}

const VOLUME_TO_ML: Readonly<Partial<Record<CanonicalUnit, number>>> = {
  tsp: 4.92892,
  tbsp: 14.7868,
  fl_oz: 29.5735,
  cup: 236.588,
  pint: 473.176,
  quart: 946.353,
  liter: 1000,
  ml: 1,
};

const MASS_TO_GRAMS: Readonly<Partial<Record<CanonicalUnit, number>>> = {
  g: 1,
  kg: 1000,
  oz: 28.3495,
  lb: 453.592,
  stick: 113.4,
  can_condensed_milk: 397,
  packet_vanilla_sugar: 8,
};

export interface FormattedQuantityResult {
  readonly text: string;
  readonly approximate: boolean;
  readonly suppressParenthetical: boolean;
}

function formatRangeOrSingle(
  minVal: number,
  maxVal: number | undefined,
  formatter: (v: number) => string,
): string {
  const first = formatter(minVal);
  if (maxVal === undefined || Math.abs(maxVal - minVal) < 1e-4) {
    return first;
  }
  return `${first}–${formatter(maxVal)}`;
}

export function formatScaledIngredientQuantity(options: {
  readonly minQty: number;
  readonly maxQty?: number;
  readonly unit?: CanonicalUnit;
  readonly rawUnitText?: string;
  readonly itemText: string;
  readonly scale: number;
  readonly system: UnitSystem;
  readonly locale?: Locale;
}): FormattedQuantityResult {
  const locale = options.locale ?? "en";
  const scaledMin = options.minQty * options.scale;
  const scaledMax = options.maxQty !== undefined ? options.maxQty * options.scale : undefined;
  const unit = options.unit;

  // Unitless count (e.g. "2 eggs", "3-4 bananas")
  if (unit === undefined) {
    return {
      text: formatRangeOrSingle(scaledMin, scaledMax, formatMixedFraction),
      approximate: false,
      suppressParenthetical: false,
    };
  }

  // "As Written" mode: scale in original unit, stepping down tiny US volume if helpful
  if (options.system === "original") {
    const isMetricUnit = unit === "g" || unit === "kg" || unit === "ml" || unit === "liter";
    const numStr = formatRangeOrSingle(
      scaledMin,
      scaledMax,
      isMetricUnit ? (v) => formatMetricNumber(v, false) : formatMixedFraction,
    );
    const maxForPlural = scaledMax ?? scaledMin;
    const unitStr =
      Math.abs(options.scale - 1) < 1e-6 && options.rawUnitText !== undefined
        ? options.rawUnitText
        : formatUnitLabel(unit, maxForPlural, locale);
    return {
      text: `${numStr} ${unitStr}`.trim(),
      approximate: false,
      suppressParenthetical: false,
    };
  }

  // Keep small spoon/pinch/clove measures as-is across modes so we don't output "1.2 g nutmeg"
  if (
    unit === "pinch" ||
    unit === "dash" ||
    unit === "clove" ||
    unit === "tsp" ||
    (unit === "tbsp" && scaledMin < 2 && lookupStapleGramsPerCup(options.itemText) === undefined)
  ) {
    const numStr = formatRangeOrSingle(scaledMin, scaledMax, formatMixedFraction);
    const unitStr = formatUnitLabel(unit, scaledMax ?? scaledMin, locale);
    return {
      text: `${numStr} ${unitStr}`,
      approximate: false,
      suppressParenthetical: false,
    };
  }

  if (options.system === "metric") {
    // 1. Direct mass -> g / kg
    const massFactor = MASS_TO_GRAMS[unit];
    if (massFactor !== undefined) {
      const gMin = scaledMin * massFactor;
      const gMax = scaledMax !== undefined ? scaledMax * massFactor : undefined;
      if (gMin >= 1000 && (gMax === undefined || gMax >= 1000)) {
        const numStr = formatRangeOrSingle(
          gMin / 1000,
          gMax !== undefined ? gMax / 1000 : undefined,
          (v) => formatMetricNumber(v, false),
        );
        const hasCondensed = CONDENSED_MILK_RE.test(options.itemText);
        const hasVanilla = VANILLA_SUGAR_RE.test(options.itemText);
        const suffix =
          unit === "can_condensed_milk" && !hasCondensed
            ? locale === "de"
              ? " Kondensmilch"
              : locale === "pt-BR"
                ? " de leite condensado"
                : " condensed milk"
            : unit === "packet_vanilla_sugar" && !hasVanilla
              ? locale === "de"
                ? " Vanillezucker"
                : locale === "pt-BR"
                  ? " de açúcar baunilha"
                  : " vanilla sugar"
              : "";
        return {
          text: `${numStr} kg${suffix}`,
          approximate: false,
          suppressParenthetical: true,
        };
      }
      const numStr = formatRangeOrSingle(gMin, gMax, (v) =>
        formatMetricNumber(v, unit !== "g" && unit !== "packet_vanilla_sugar"),
      );
      const hasCondensed = CONDENSED_MILK_RE.test(options.itemText);
      const hasVanilla = VANILLA_SUGAR_RE.test(options.itemText);
      const suffix =
        unit === "can_condensed_milk" && !hasCondensed
          ? locale === "de"
            ? " Kondensmilch"
            : locale === "pt-BR"
              ? " de leite condensado"
              : " condensed milk"
          : unit === "packet_vanilla_sugar" && !hasVanilla
            ? locale === "de"
              ? " Vanillezucker"
              : locale === "pt-BR"
                ? " de açúcar baunilha"
                : " vanilla sugar"
            : "";
      return {
        text: `${numStr} g${suffix}`,
        approximate: unit === "can_condensed_milk",
        suppressParenthetical: true,
      };
    }

    // 2. Volume -> check if already ml/liter
    if (unit === "ml" || unit === "liter") {
      const mlMin = unit === "liter" ? scaledMin * 1000 : scaledMin;
      const mlMax =
        scaledMax !== undefined ? (unit === "liter" ? scaledMax * 1000 : scaledMax) : undefined;
      if (mlMin >= 1000) {
        return {
          text: `${formatRangeOrSingle(
            mlMin / 1000,
            mlMax !== undefined ? mlMax / 1000 : undefined,
            (v) => formatMetricNumber(v, false),
          )} ${formatUnitLabel("liter", (mlMax ?? mlMin) / 1000, locale)}`,
          approximate: false,
          suppressParenthetical: true,
        };
      }
      return {
        text: `${formatRangeOrSingle(mlMin, mlMax, (v) => formatMetricNumber(v, false))} ml`,
        approximate: false,
        suppressParenthetical: true,
      };
    }

    // 3. US volume -> check high-confidence dry staple density FIRST
    const volMl = VOLUME_TO_ML[unit];
    if (volMl !== undefined) {
      const cupsMin = (scaledMin * volMl) / 236.588;
      const cupsMax = scaledMax !== undefined ? (scaledMax * volMl) / 236.588 : undefined;
      const density = lookupStapleGramsPerCup(options.itemText);
      if (density !== undefined && cupsMin >= 0.12) {
        const gMin = cupsMin * density;
        const gMax = cupsMax !== undefined ? cupsMax * density : undefined;
        return {
          text: `~${formatRangeOrSingle(gMin, gMax, (v) => formatMetricNumber(v, true))} g`,
          approximate: true,
          suppressParenthetical: true,
        };
      }

      // 4. Known liquid -> ml / L
      if (
        isKnownLiquid(options.itemText) ||
        unit === "fl_oz" ||
        unit === "pint" ||
        unit === "quart"
      ) {
        const mlMin = scaledMin * volMl;
        const mlMax = scaledMax !== undefined ? scaledMax * volMl : undefined;
        const roundMl = (v: number): string =>
          v >= 50 ? String(Math.round(v / 5) * 5) : formatMetricNumber(v, false);
        if (mlMin >= 1000) {
          return {
            text: `${formatRangeOrSingle(
              mlMin / 1000,
              mlMax !== undefined ? mlMax / 1000 : undefined,
              (v) => formatMetricNumber(v, false),
            )} ${formatUnitLabel("liter", (mlMax ?? mlMin) / 1000, locale)}`,
            approximate: false,
            suppressParenthetical: true,
          };
        }
        return {
          text: `${formatRangeOrSingle(mlMin, mlMax, roundMl)} ml`,
          approximate: false,
          suppressParenthetical: true,
        };
      }
    }

    // 5. Ambiguous dry/chunky volume (e.g. "1½ cup mashed bananas"): keep original unit cleanly scaled
    const fallbackNum = formatRangeOrSingle(scaledMin, scaledMax, formatMixedFraction);
    return {
      text: `${fallbackNum} ${formatUnitLabel(unit, scaledMax ?? scaledMin, locale)}`,
      approximate: false,
      suppressParenthetical: false,
    };
  }

  // US Customary mode ("us")
  // 1. Metric mass (g / kg) -> US baking cup (if staple) or lb / oz
  if (unit === "g" || unit === "kg") {
    const gMin = unit === "kg" ? scaledMin * 1000 : scaledMin;
    const gMax =
      scaledMax !== undefined ? (unit === "kg" ? scaledMax * 1000 : scaledMax) : undefined;
    const density = lookupStapleGramsPerCup(options.itemText);
    if (density !== undefined && gMin >= 15) {
      // Special-case butter into sticks or tbsp when clean, otherwise cups
      if (BUTTER_RE.test(options.itemText) && gMin <= 240) {
        const tbspMin = gMin / 14.175;
        const tbspMax = gMax !== undefined ? gMax / 14.175 : undefined;
        if (tbspMin < 6) {
          return {
            text: `~${formatRangeOrSingle(tbspMin, tbspMax, formatMixedFraction)} ${formatUnitLabel("tbsp", tbspMax ?? tbspMin, locale)}`,
            approximate: true,
            suppressParenthetical: true,
          };
        }
      }
      const cupsMin = gMin / density;
      const cupsMax = gMax !== undefined ? gMax / density : undefined;
      return {
        text: `~${formatRangeOrSingle(cupsMin, cupsMax, formatMixedFraction)} ${formatUnitLabel("cup", cupsMax ?? cupsMin, locale)}`,
        approximate: true,
        suppressParenthetical: true,
      };
    }

    const ozMin = gMin / 28.3495;
    const ozMax = gMax !== undefined ? gMax / 28.3495 : undefined;
    if (ozMin >= 16) {
      const lbMin = gMin / 453.592;
      const lbMax = gMax !== undefined ? gMax / 453.592 : undefined;
      return {
        text: `${formatRangeOrSingle(lbMin, lbMax, (v) => formatMetricNumber(v, false))} ${formatUnitLabel("lb", lbMax ?? lbMin, locale)}`,
        approximate: false,
        suppressParenthetical: true,
      };
    }
    return {
      text: `${formatRangeOrSingle(ozMin, ozMax, (v) => formatMetricNumber(v, false))} ${formatUnitLabel("oz", ozMax ?? ozMin, locale)}`,
      approximate: false,
      suppressParenthetical: true,
    };
  }

  // 2. Metric liquid volume (ml / L) -> US cups / fl oz / tbsp
  if (unit === "ml" || unit === "liter") {
    const mlMin = unit === "liter" ? scaledMin * 1000 : scaledMin;
    const mlMax =
      scaledMax !== undefined ? (unit === "liter" ? scaledMax * 1000 : scaledMax) : undefined;
    if (mlMin < 60) {
      const tbspMin = mlMin / 14.7868;
      const tbspMax = mlMax !== undefined ? mlMax / 14.7868 : undefined;
      return {
        text: `${formatRangeOrSingle(tbspMin, tbspMax, formatMixedFraction)} ${formatUnitLabel("tbsp", tbspMax ?? tbspMin, locale)}`,
        approximate: false,
        suppressParenthetical: true,
      };
    }
    const cupsMin = mlMin / 236.588;
    const cupsMax = mlMax !== undefined ? mlMax / 236.588 : undefined;
    return {
      text: `${formatRangeOrSingle(cupsMin, cupsMax, formatMixedFraction)} ${formatUnitLabel("cup", cupsMax ?? cupsMin, locale)}`,
      approximate: false,
      suppressParenthetical: true,
    };
  }

  if (unit === "packet_vanilla_sugar") {
    const tspMin = scaledMin * 2;
    const tspMax = scaledMax !== undefined ? scaledMax * 2 : undefined;
    const suffix = VANILLA_SUGAR_RE.test(options.itemText)
      ? ""
      : locale === "de"
        ? " Vanillezucker"
        : locale === "pt-BR"
          ? " de açúcar baunilha"
          : " vanilla sugar";
    return {
      text: `~${formatRangeOrSingle(tspMin, tspMax, formatMixedFraction)} ${formatUnitLabel("tsp", tspMax ?? tspMin, locale)}${suffix}`,
      approximate: true,
      suppressParenthetical: true,
    };
  }

  // Already a US unit: scale with clean mixed fractions
  const usNum = formatRangeOrSingle(scaledMin, scaledMax, formatMixedFraction);
  return {
    text: `${usNum} ${formatUnitLabel(unit, scaledMax ?? scaledMin, locale)}`,
    approximate: false,
    suppressParenthetical: true,
  };
}

export function convertOvenTemp(value: number, from: "F" | "C", target: TempUnit): string {
  if (target === "original" || target === from) {
    return `${Math.round(value)}°${from}`;
  }
  if (from === "F" && target === "C") {
    const rawC = ((value - 32) * 5) / 9;
    const snapped = Math.round(rawC / 5) * 5;
    return `${snapped}°C`;
  }
  const rawF = (value * 9) / 5 + 32;
  const snapped = Math.round(rawF / 5) * 5;
  return `${snapped}°F`;
}
