import type { CanonicalUnit, IngredientToken } from "./types.ts";
import { normalizeUnit, parseNumberOrFraction } from "./units.ts";

const QTY_PART =
  "(?:\\d+\\s+\\d+\\/\\d+|\\d+\\/\\d+|\\d+\\s*[¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]|[¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]|\\d+(?:[.,]\\d+)?)";

const LEADING_PREFIX_RE = /^(?:(?:\(optional\)|optional:|optionally)\s+)/iu;

const QTY_RANGE_RE = new RegExp(
  `^(${QTY_PART})(?:\\s*(?:-|–|—|to|bis|a)\\s*(${QTY_PART}))?(?=\\s|$|[a-zA-ZäöüÄÖÜß()])`,
  "iu",
);

const MULTI_WORD_UNITS: readonly string[] = [
  "cans of sweetened condensed milk",
  "can of sweetened condensed milk",
  "cans sweetened condensed milk",
  "can sweetened condensed milk",
  "cans of condensed milk",
  "can of condensed milk",
  "cans condensed milk",
  "can condensed milk",
  "packets of vanilla sugar",
  "packet of vanilla sugar",
  "packets vanilla sugar",
  "packet vanilla sugar",
  "päckchen vanillezucker",
  "colheres de sopa",
  "colher de sopa",
  "colheres de chá",
  "colher de chá",
  "xícaras de chá",
  "xícara de chá",
  "fluid ounces",
  "fluid ounce",
  "fl. oz.",
  "fl. oz",
  "fl oz",
];

const NON_INGREDIENT_LINE_RE =
  /^(?:preheat\b|lightly\s+grease\b|bake\b|cook\b|stir\b|mix\b|combine\b|pour\b|let\s+cool\b)/iu;

const DIMENSION_FOLLOW_RE = /^(?:\s*(?:x|×|-|\s)\s*\d|\s*-?\s*inch(?:es)?\b)/iu;

const TIME_UNIT_FOLLOW_RE =
  /^\s*(?:minutes?|mins?|hours?|hrs?|seconds?|secs?|days?|minuten|stunden|minutos|horas)\b/iu;

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function stripHtmlTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&nbsp;", " ")
    .trim();
}

/**
 * Returns true ONLY when a parenthetical expression like "(1 lb)" or "(2 oz, 1/4 cup)"
 * consists strictly of alternate unit measurements rather than author notes like
 * "(3-4)" or "(or 1.5 c flour + 1 c oats --- delicious)".
 */
export function isUnitOnlyParenthetical(parenContent: string): boolean {
  const inner = parenContent
    .trim()
    .replace(/^\(|\)$/g, "")
    .trim();
  if (inner === "" || /\b(?:or|for|optional|about|approx|cut|peeled|melted)\b/iu.test(inner)) {
    return false;
  }

  const segments = inner.split(/\s*(?:,|;|(?<=[a-zA-Z.])\/)\s*/);
  if (segments.length === 0) {
    return false;
  }

  const segmentRe = new RegExp(
    `^(${QTY_PART})(?:\\s*(?:-|–|to)\\s*(${QTY_PART}))?\\s*([a-zA-ZäöüÄÖÜß.]+(?:\\s+[a-zA-ZäöüÄÖÜß.]+)?)$`,
    "iu",
  );

  for (const seg of segments) {
    const m = segmentRe.exec(seg.trim());
    if (m === null) {
      return false;
    }
    const unitPart = m[3];
    if (unitPart === undefined || normalizeUnit(unitPart) === undefined) {
      return false;
    }
  }
  return true;
}

export function parseIngredientLine(plainLine: string): IngredientToken | undefined {
  const trimmed = plainLine.trim();
  if (trimmed === "" || NON_INGREDIENT_LINE_RE.test(trimmed)) {
    return undefined;
  }

  let rawPrefix = "";
  let working = trimmed;

  const prefixMatch = LEADING_PREFIX_RE.exec(working);
  if (prefixMatch !== null) {
    rawPrefix = prefixMatch[0];
    working = working.slice(rawPrefix.length);
  }

  const qtyMatch = QTY_RANGE_RE.exec(working);
  if (qtyMatch === null) {
    return undefined;
  }

  const rawMin = qtyMatch[1];
  const rawMax = qtyMatch[2];
  if (rawMin === undefined) {
    return undefined;
  }

  const minQty = parseNumberOrFraction(rawMin);
  if (minQty === undefined || minQty <= 0) {
    return undefined;
  }

  const maxQty = rawMax !== undefined ? parseNumberOrFraction(rawMax) : undefined;
  const afterQty = working.slice(qtyMatch[0].length);

  // Reject dimensions like "9x5 loaf pan" or "8-inch pan" and durations like "30-40 minutes"
  if (DIMENSION_FOLLOW_RE.test(afterQty) || TIME_UNIT_FOLLOW_RE.test(afterQty)) {
    return undefined;
  }

  let rawUnitText: string | undefined;
  let unit: CanonicalUnit | undefined;

  const trimmedAfterQty = afterQty.trimStart();
  const leadingSpaceLen = afterQty.length - trimmedAfterQty.length;

  // 1. Check multi-word units first (e.g. "can of condensed milk", "fl oz")
  const lowerAfter = trimmedAfterQty.toLowerCase();
  for (const phrase of MULTI_WORD_UNITS) {
    if (lowerAfter.startsWith(phrase)) {
      const boundaryChar = trimmedAfterQty[phrase.length];
      if (boundaryChar === undefined || /\s|[(),.;]/.test(boundaryChar)) {
        const candidate = trimmedAfterQty.slice(0, phrase.length);
        const normalized = normalizeUnit(candidate);
        if (normalized !== undefined) {
          unit = normalized;
          rawUnitText = candidate;
          break;
        }
      }
    }
  }

  // 2. Check single-token unit (handles both "200g" attached and "2 cups" space-separated)
  if (unit === undefined) {
    const tokenMatch = /^([A-Za-zäöüÄÖÜß]+\.?)(?=\s|$|[(),.;/])/u.exec(trimmedAfterQty);
    if (tokenMatch !== null && tokenMatch[1] !== undefined) {
      const candidate = tokenMatch[1];
      // Single-letter "c" or "T" or "t" requires separating whitespace from the number ("2 c flour", not "2carrots")
      const requiresSpace =
        candidate.length === 1 &&
        candidate.toLowerCase() !== "g" &&
        candidate.toLowerCase() !== "l";
      if (!requiresSpace || leadingSpaceLen > 0) {
        const normalized = normalizeUnit(candidate);
        if (normalized !== undefined) {
          unit = normalized;
          rawUnitText = candidate;
        }
      }
    }
  }

  // Special case: "1 can (14 oz/400ml) sweetened condensed milk"
  if (
    unit === undefined &&
    /^cans?\s*\([^)]+\)\s*(?:sweetened\s+)?condensed\s+milk\b/iu.test(trimmedAfterQty)
  ) {
    const canMatch = /^(cans?\s*\([^)]+\)\s*(?:sweetened\s+)?condensed\s+milk)/iu.exec(
      trimmedAfterQty,
    );
    if (canMatch !== null && canMatch[1] !== undefined) {
      unit = "can_condensed_milk";
      rawUnitText = canMatch[1];
    }
  }

  const matchedLen =
    unit !== undefined && rawUnitText !== undefined
      ? qtyMatch[0].length + leadingSpaceLen + rawUnitText.length
      : qtyMatch[0].length;
  const rawMatchedText = working.slice(0, matchedLen);
  const rawRemainder = working.slice(matchedLen);

  // Detect optional unit-only parenthetical either immediately after unit or at end of line
  let parentheticalAlt: string | undefined;
  const leadingParen = /^\s*(\([^)]+\))/.exec(rawRemainder);
  if (leadingParen !== null && leadingParen[1] !== undefined) {
    if (isUnitOnlyParenthetical(leadingParen[1])) {
      parentheticalAlt = leadingParen[1];
    }
  } else {
    const trailingParen = /(\([^)]+\))\s*$/.exec(rawRemainder);
    if (trailingParen !== null && trailingParen[1] !== undefined) {
      if (isUnitOnlyParenthetical(trailingParen[1])) {
        parentheticalAlt = trailingParen[1];
      }
    }
  }

  const cleanedRemainder =
    parentheticalAlt !== undefined ? rawRemainder.replace(parentheticalAlt, "") : rawRemainder;
  const itemText = cleanedRemainder.trim().replace(/^of\s+/i, "");
  // Reject bare numbers with no item description (e.g. a lone list number)
  if (itemText === "" && unit === undefined) {
    return undefined;
  }

  return {
    minQty,
    ...(maxQty !== undefined ? { maxQty } : {}),
    ...(unit !== undefined ? { unit } : {}),
    ...(rawUnitText !== undefined ? { rawUnitText } : {}),
    itemText,
    ...(parentheticalAlt !== undefined ? { parentheticalAlt } : {}),
    rawPrefix,
    rawMatchedText,
    rawRemainder,
  };
}

export function isNonIngredientHeading(headingText: string): boolean {
  const normalized = headingText.trim().toLowerCase();
  return (
    normalized.startsWith("equipment") ||
    normalized.startsWith("gerät") ||
    normalized.startsWith("utensílio") ||
    normalized.startsWith("equipamento") ||
    normalized.startsWith("note") ||
    normalized.startsWith("hinweis") ||
    normalized.startsWith("anmerkung") ||
    normalized.startsWith("observaç") ||
    normalized.startsWith("nota") ||
    normalized.startsWith("substitution") ||
    normalized.startsWith("picture") ||
    normalized.startsWith("image") ||
    normalized.startsWith("bilder") ||
    normalized.startsWith("fotos") ||
    normalized.startsWith("bonus")
  );
}

/**
 * Wraps oven temperatures inside already-escaped HTML text segments (outside `<...>` tags).
 * Handles dual temps ("150°C/300°F"), explicit temps ("375°F", "400 F", "325 degrees F", "180°C"),
 * and bare US preheat phrases ("Preheat oven to 325").
 */
export function annotateTemperaturesInHtml(html: string): string {
  // Split by HTML tags so we never mutate tag attributes
  const parts = html.split(/(<[^>]+>)/g);
  const dualTempRe = /\b(\d{2,3})\s*°?\s*([CF])\s*\/\s*(\d{2,3})\s*°?\s*([CF])\b/g;
  const explicitTempRe =
    /\b(\d{2,3})\s*(?:°\s*([CF])|degrees?\s+([CF])|\s+([CF]))(?=\b|[^a-zA-Z])/g;
  const barePreheatRe =
    /\b(Preheat(?:\s+the)?\s+oven\s+to\s+)(2[5-9]\d|3\d\d|4\d\d|500)\b(?![\s°]*(?:[CF]|degrees))/gi;

  return parts
    .map((part) => {
      if (part.startsWith("<")) {
        return part;
      }

      // Use placeholders so explicitTempRe doesn't re-match inside dualTemp spans
      const placeholders: string[] = [];
      let text = part.replace(dualTempRe, (full, v1: string, u1: string) => {
        const idx = placeholders.length;
        placeholders.push(
          `<span class="temp-val" data-temp-val="${v1}" data-temp-unit="${u1.toUpperCase()}" data-orig="${escapeHtml(full)}">${full}</span>`,
        );
        return `@@TEMP_TOKEN_${idx}@@`;
      });

      text = text.replace(
        explicitTempRe,
        (full, valStr: string, u1?: string, u2?: string, u3?: string) => {
          const unitRaw = (u1 ?? u2 ?? u3 ?? "").toUpperCase();
          const num = Number.parseInt(valStr, 10);
          if ((unitRaw !== "F" && unitRaw !== "C") || Number.isNaN(num)) {
            return full;
          }
          // Sanity bounds for cooking/oven temperatures (avoid matching "1 C" = 1 cup)
          if (unitRaw === "C" && (num < 50 || num > 320)) {
            return full;
          }
          if (unitRaw === "F" && (num < 120 || num > 600)) {
            return full;
          }
          const idx = placeholders.length;
          placeholders.push(
            `<span class="temp-val" data-temp-val="${num}" data-temp-unit="${unitRaw}" data-orig="${escapeHtml(full)}">${full}</span>`,
          );
          return `@@TEMP_TOKEN_${idx}@@`;
        },
      );

      text = text.replace(barePreheatRe, (_full, prefix: string, valStr: string) => {
        const idx = placeholders.length;
        placeholders.push(
          `${prefix}<span class="temp-val" data-temp-val="${valStr}" data-temp-unit="F" data-orig="${valStr}">${valStr}</span>`,
        );
        return `@@TEMP_TOKEN_${idx}@@`;
      });

      return text.replace(/@@TEMP_TOKEN_(\d+)@@/g, (_m, idxStr: string) => {
        const idx = Number.parseInt(idxStr, 10);
        return placeholders[idx] ?? "";
      });
    })
    .join("");
}

/**
 * Enhances the inner HTML of an ingredient `<li>` element while preserving inline links/emphasis
 * in the remainder text and keeping `1x + Original` byte-for-byte identical to the original text.
 */
export function annotateIngredientListItemHtml(innerHtml: string): {
  readonly annotatedHtml: string;
  readonly parsed?: IngredientToken;
} {
  const plain = stripHtmlTags(innerHtml);
  const parsed = parseIngredientLine(plain);
  if (parsed === undefined) {
    return { annotatedHtml: innerHtml };
  }

  // Locate rawPrefix + rawMatchedText at the start of innerHtml (when plain prefix matches)
  const expectedStart = `${parsed.rawPrefix}${parsed.rawMatchedText}`;
  const trimmedHtml = innerHtml.trimStart();
  if (
    !trimmedHtml.startsWith(escapeHtml(expectedStart)) &&
    !trimmedHtml.startsWith(expectedStart)
  ) {
    return { annotatedHtml: innerHtml };
  }

  const matchedHtmlPrefix = trimmedHtml.startsWith(escapeHtml(expectedStart))
    ? escapeHtml(expectedStart)
    : expectedStart;

  const prefixHtml = escapeHtml(parsed.rawPrefix);
  const qtyHtml = escapeHtml(parsed.rawMatchedText);
  let remainderHtml = trimmedHtml.slice(matchedHtmlPrefix.length);

  if (parsed.parentheticalAlt !== undefined) {
    const escapedParen = escapeHtml(parsed.parentheticalAlt);
    const parenIdx = remainderHtml.indexOf(escapedParen);
    if (parenIdx !== -1) {
      const before = remainderHtml.slice(0, parenIdx);
      const after = remainderHtml.slice(parenIdx + escapedParen.length);
      // Include a single preceding space inside .ing-alt so hiding it leaves no double-space
      if (before.endsWith(" ")) {
        remainderHtml = `${before.slice(0, -1)}<span class="ing-alt"> ${escapedParen}</span>${after}`;
      } else {
        remainderHtml = `${before}<span class="ing-alt">${escapedParen}</span>${after}`;
      }
    }
  }

  const attrs: string[] = [
    `class="ing-qty"`,
    `data-min="${parsed.minQty}"`,
    `data-orig="${escapeHtml(parsed.rawMatchedText)}"`,
    `data-item="${escapeHtml(parsed.itemText)}"`,
  ];
  if (parsed.maxQty !== undefined) {
    attrs.push(`data-max="${parsed.maxQty}"`);
  }
  if (parsed.unit !== undefined) {
    attrs.push(`data-unit="${parsed.unit}"`);
  }
  if (parsed.rawUnitText !== undefined) {
    attrs.push(`data-raw-unit="${escapeHtml(parsed.rawUnitText)}"`);
  }

  return {
    annotatedHtml: `${prefixHtml}<span ${attrs.join(" ")}>${qtyHtml}</span>${remainderHtml}`,
    parsed,
  };
}
