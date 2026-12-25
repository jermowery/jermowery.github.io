import { LOCALES, type Locale, type TranslationStatus } from "../shared/types.ts";

export type FrontmatterRecord = Record<string, unknown>;

export interface ParsedRecipeMarkdown {
  readonly frontmatter: FrontmatterRecord;
  readonly body: string;
  readonly healed: boolean;
  readonly lossy: boolean;
}

export const MAX_RECIPE_SLUG_LENGTH = 64;

const SIMPLE_TAG_RE = /^[a-z0-9][a-z0-9_-]*$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LEGACY_SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const V2_HASH_PREFIX = "v2:";

const KNOWN_TOP_LEVEL_KEYS = new Set<string>([
  "title",
  "author",
  "date",
  "description",
  "servings",
  "tags",
  "images",
  "featured_image",
  "featuredImage",
  "translation_status",
  "translated_from",
  "source_body_hash",
  "ai_body_hash",
  "slug",
  "source",
  "prep_time",
  "cook_time",
  "total_time",
  "yield",
  "notes",
  "draft",
]);

export function sha256Hex(value: string): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(value);
  return hasher.digest("hex");
}

/**
 * Legacy body-only SHA-256 hash retained for backward compatibility with
 * existing recipe files authored before v2 frontmatter-aware hashing.
 */
export function hashMarkdownBody(body: string): string {
  return sha256Hex(body.trim());
}

/**
 * Frontmatter-aware content hash (`v2:<sha256>`) covering title, description,
 * and trimmed markdown body. The `v2:` prefix prevents collisions with legacy
 * raw 64-character hex body-only hashes.
 */
export function hashRecipeContent(title: string, description: string, body: string): string {
  const canonical = JSON.stringify({
    v: 2,
    title: title.trim(),
    description: description.trim(),
    body: body.trim(),
  });
  return `${V2_HASH_PREFIX}${sha256Hex(canonical)}`;
}

export function isV2ContentHash(hash: string): boolean {
  return hash.startsWith(V2_HASH_PREFIX);
}

/**
 * Verifies a stored hash against current recipe content:
 * - `v2:...` hashes require exact match on title + description + body.
 * - Legacy 64-char hex hashes fall back to body-only matching so unchanged
 *   existing translations are not spuriously promoted or re-translated.
 */
export function matchesRecipeContentHash(
  storedHash: string,
  title: string,
  description: string,
  body: string,
): boolean {
  const trimmed = storedHash.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (isV2ContentHash(trimmed)) {
    return trimmed === hashRecipeContent(title, description, body);
  }
  if (LEGACY_SHA256_HEX_RE.test(trimmed)) {
    return trimmed.toLowerCase() === hashMarkdownBody(body);
  }
  return false;
}

export function extractFrontmatterString(frontmatter: FrontmatterRecord, key: string): string {
  const val = frontmatter[key];
  return typeof val === "string" ? val.trim() : "";
}

export function titleCaseFromSlug(slug: string): string {
  const words = slug
    .split(/[_-]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (words.length === 0) {
    return "Untitled Recipe";
  }
  return words.map((word) => `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`).join(" ");
}

export function slugifyRecipeTitle(
  title: string,
  maxLength: number = MAX_RECIPE_SLUG_LENGTH,
): string {
  const safeMax =
    Number.isInteger(maxLength) && maxLength >= 8 ? maxLength : MAX_RECIPE_SLUG_LENGTH;
  let cleaned = title
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (cleaned.length > safeMax) {
    cleaned = cleaned.slice(0, safeMax).replace(/[_-]+$/g, "");
    // Prefer breaking at a word boundary when doing so keeps most of the slug
    const lastSep = cleaned.lastIndexOf("_");
    if (lastSep >= Math.floor(safeMax * 0.6)) {
      cleaned = cleaned.slice(0, lastSep).replace(/[_-]+$/g, "");
    }
  }
  return cleaned.length > 0 ? cleaned : "recipe";
}

export function normalizeExistingSlug(rawName: string): string {
  let cleaned = rawName
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/_{2,}/g, "_")
    .replace(/^[_-]+|[_-]+$/g, "");
  if (cleaned.length > MAX_RECIPE_SLUG_LENGTH) {
    cleaned = cleaned.slice(0, MAX_RECIPE_SLUG_LENGTH).replace(/[_-]+$/g, "");
  }
  return cleaned.length > 0 ? cleaned : "recipe";
}

export function parseLocaleInput(raw: string | undefined): Locale {
  if (raw === undefined) {
    return "en";
  }
  const normalized = raw
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "");
  if (
    normalized === "de" ||
    normalized.includes("(de)") ||
    normalized.startsWith("deutsch") ||
    normalized.startsWith("german")
  ) {
    return "de";
  }
  if (
    normalized === "pt-br" ||
    normalized === "pt_br" ||
    normalized === "pt" ||
    normalized.includes("(pt-br)") ||
    normalized.startsWith("portugues")
  ) {
    return "pt-BR";
  }
  return "en";
}

export function isLocale(value: unknown): value is Locale {
  return value === "en" || value === "de" || value === "pt-BR";
}

export function isTranslationStatus(value: unknown): value is TranslationStatus {
  return value === "human" || value === "auto" || value === "fallback";
}

export function isPlainRecord(value: unknown): value is FrontmatterRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function getSupportedLocales(): readonly Locale[] {
  return LOCALES;
}

function getLineIndent(line: string): number {
  const leadingMatch = /^[ \t]*/.exec(line);
  return (leadingMatch?.[0] ?? "").replaceAll("\t", "  ").length;
}

function countFlowBracketDelta(line: string): number {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let delta = 0;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === undefined) {
      continue;
    }
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && inDouble) {
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      if (inSingle && line[i + 1] === "'") {
        // YAML escaped single quote '' inside single-quoted scalar
        i += 1;
        continue;
      }
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === "#") {
        break;
      }
      if (ch === "[") {
        delta += 1;
      } else if (ch === "]") {
        delta -= 1;
      }
    }
  }
  return delta;
}

/**
 * Checks whether a YAML line has an unbalanced double quote outside of
 * single-quoted scalars (so values like `'He said "hi"'` are NOT corrupted)
 * and outside trailing comments.
 */
function hasOddDoubleQuotes(line: string): boolean {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === undefined) {
      continue;
    }
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inDouble && ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      if (inSingle && line[i + 1] === "'") {
        i += 1;
        continue;
      }
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && ch === "#") {
      const prev = i > 0 ? line[i - 1] : undefined;
      if (prev === undefined || prev === " " || prev === "\t") {
        break;
      }
    }
  }

  return inDouble;
}

/**
 * Strips leading unified-diff `+` markers ONLY when they appear on YAML key
 * or sequence-item lines outside block scalars and flow collections. Never
 * strips leading `+` from scalar values, block scalar text, or numbers.
 */
function stripDiffPlusMarkersYaml(rawYaml: string): {
  readonly yaml: string;
  readonly changed: boolean;
} {
  const lines = rawYaml.split("\n");
  const out: string[] = [];
  let changed = false;
  let flowDepth = 0;
  let blockScalarBaseIndent: number | undefined;

  for (const originalLine of lines) {
    let working = originalLine;
    const trimmed = working.trim();

    if (trimmed === "" || trimmed.startsWith("#")) {
      out.push(working);
      continue;
    }

    const currentIndent = getLineIndent(working);
    if (blockScalarBaseIndent !== undefined) {
      if (currentIndent > blockScalarBaseIndent) {
        out.push(working);
        continue;
      }
      blockScalarBaseIndent = undefined;
    }

    if (flowDepth === 0 && /^\+[ \t]*(?:[A-Za-z_][A-Za-z0-9_-]*[ \t]*:|-[ \t])/.test(working)) {
      working = working.replace(/^\+[ \t]?/, "");
      changed = true;
    }

    if (
      flowDepth === 0 &&
      /^[ \t]*[A-Za-z_][A-Za-z0-9_-]*[ \t]*:[ \t]*[|>][-+]?[ \t]*(?:#.*)?$/.test(working)
    ) {
      blockScalarBaseIndent = getLineIndent(working);
    }

    flowDepth = Math.max(0, flowDepth + countFlowBracketDelta(working));
    out.push(working);
  }

  return { yaml: out.join("\n"), changed };
}

/**
 * Heals broken top-level key indentation without de-indenting genuine nested
 * maps (e.g., `nutrition:\n  calories: 200`).
 */
function healRawFrontmatterYaml(rawYaml: string): {
  readonly yaml: string;
  readonly changed: boolean;
} {
  const lines = rawYaml.split("\n");
  const out: string[] = [];
  let changed = false;
  let flowDepth = 0;
  let blockScalarBaseIndent: number | undefined;
  let nestedMapParentIndent: number | undefined;
  let nestedMapChildIndent: number | undefined;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const originalLine = lines[idx] ?? "";
    let working = originalLine;
    const trimmed = working.trim();

    if (trimmed === "" || trimmed.startsWith("#")) {
      out.push(working);
      continue;
    }

    const currentIndent = getLineIndent(working);

    if (blockScalarBaseIndent !== undefined) {
      if (currentIndent > blockScalarBaseIndent) {
        out.push(working);
        continue;
      }
      blockScalarBaseIndent = undefined;
    }

    if (flowDepth === 0) {
      const keyMatch = /^([ \t]*)([A-Za-z_][A-Za-z0-9_-]*)[ \t]*:([ \t]*(.*))?$/.exec(working);
      if (keyMatch !== null && keyMatch[2] !== undefined) {
        const leading = keyMatch[1] ?? "";
        const keyName = keyMatch[2];
        const valuePart = (keyMatch[4] ?? "").trim();

        const isNestedUnderParent =
          nestedMapParentIndent !== undefined &&
          currentIndent > nestedMapParentIndent &&
          !KNOWN_TOP_LEVEL_KEYS.has(keyName);

        const isSameNestedSibling =
          nestedMapChildIndent !== undefined &&
          currentIndent === nestedMapChildIndent &&
          !KNOWN_TOP_LEVEL_KEYS.has(keyName);

        if (isNestedUnderParent || isSameNestedSibling) {
          if (nestedMapChildIndent === undefined) {
            nestedMapChildIndent = currentIndent;
          }
          // Preserve nested map indentation!
        } else {
          nestedMapParentIndent = undefined;
          nestedMapChildIndent = undefined;
          if (leading.length > 0) {
            working = working.slice(leading.length);
            changed = true;
          }
          if (valuePart === "") {
            // Peek ahead: if next non-empty line is an indented non-sequence mapping key, treat as nested map
            for (let j = idx + 1; j < lines.length; j += 1) {
              const nextTrim = (lines[j] ?? "").trim();
              if (nextTrim === "" || nextTrim.startsWith("#")) {
                continue;
              }
              const nextIndent = getLineIndent(lines[j] ?? "");
              const nextKeyMatch = /^([A-Za-z_][A-Za-z0-9_-]*)[ \t]*:/.exec(nextTrim);
              if (
                nextIndent > currentIndent &&
                nextKeyMatch?.[1] !== undefined &&
                !KNOWN_TOP_LEVEL_KEYS.has(nextKeyMatch[1])
              ) {
                nestedMapParentIndent = 0;
                nestedMapChildIndent = undefined;
              }
              break;
            }
          } else if (/^[|>][-+]?[ \t]*(?:#.*)?$/.test(valuePart)) {
            blockScalarBaseIndent = 0;
          }
        }
      } else {
        const seqMatch = /^([ \t]*)-(?:[ \t]+(.*))?$/.exec(working);
        if (seqMatch !== null) {
          const itemValue = seqMatch[2] ?? "";
          const normalizedItem = itemValue.length > 0 ? `  - ${itemValue}` : "  -";
          if (nestedMapParentIndent === undefined) {
            if ((seqMatch[1] ?? "").length === 0 && working !== normalizedItem) {
              working = normalizedItem;
              changed = true;
            } else if (changed && working !== normalizedItem) {
              working = normalizedItem;
            }
          }
        } else if (nestedMapParentIndent !== undefined && currentIndent <= nestedMapParentIndent) {
          nestedMapParentIndent = undefined;
          nestedMapChildIndent = undefined;
        }
      }
    }

    flowDepth = Math.max(0, flowDepth + countFlowBracketDelta(working));
    out.push(working);
  }

  return {
    yaml: out.join("\n"),
    changed,
  };
}

function normalizeSequenceIndentYaml(rawYaml: string): string {
  let flowDepth = 0;
  let blockScalarBaseIndent: number | undefined;
  return rawYaml
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (trimmed === "" || trimmed.startsWith("#")) {
        return line;
      }
      const indent = getLineIndent(line);
      if (blockScalarBaseIndent !== undefined) {
        if (indent > blockScalarBaseIndent) {
          return line;
        }
        blockScalarBaseIndent = undefined;
      }
      let updated = line;
      if (flowDepth === 0) {
        const seqMatch = /^[ \t]*-(?:[ \t]+(.*))?$/.exec(line);
        if (seqMatch !== null) {
          const val = seqMatch[1] ?? "";
          updated = val.length > 0 ? `  - ${val}` : "  -";
        } else if (
          /^[ \t]*[A-Za-z_][A-Za-z0-9_-]*[ \t]*:[ \t]*[|>][-+]?[ \t]*(?:#.*)?$/.test(line)
        ) {
          blockScalarBaseIndent = indent;
        }
      }
      flowDepth = Math.max(0, flowDepth + countFlowBracketDelta(updated));
      return updated;
    })
    .join("\n");
}

function closeUnbalancedQuotesYaml(rawYaml: string): string {
  return rawYaml
    .split("\n")
    .map((line) => {
      if (!hasOddDoubleQuotes(line)) {
        return line;
      }
      const trimmedEnd = line.trimEnd();
      if (trimmedEnd.endsWith(",")) {
        return `${trimmedEnd.slice(0, -1)}",`;
      }
      return `${trimmedEnd}"`;
    })
    .join("\n");
}

function tryParsePlainRecord(rawYaml: string): FrontmatterRecord | undefined {
  try {
    const parsed: unknown = Bun.YAML.parse(rawYaml);
    if (parsed === null || parsed === undefined) {
      return {};
    }
    if (isPlainRecord(parsed)) {
      return { ...parsed };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function parseYamlRecordForgiving(rawYaml: string): {
  readonly data: FrontmatterRecord;
  readonly healed: boolean;
  readonly lossy: boolean;
} {
  // Pass 0: untouched YAML (preserves nested maps, leading '+', single quotes with '"', etc.)
  const untouched = tryParsePlainRecord(rawYaml);
  if (untouched !== undefined) {
    return { data: untouched, healed: false, lossy: false };
  }

  // Pass 1: strip unified-diff '+' markers only (preserves valid nested maps)
  const diffStripped = stripDiffPlusMarkersYaml(rawYaml);
  if (diffStripped.changed) {
    const parsedDiff = tryParsePlainRecord(diffStripped.yaml);
    if (parsedDiff !== undefined) {
      return { data: parsedDiff, healed: true, lossy: false };
    }
  }

  // Pass 2-4: progressive structural healing passes
  const healedIndent = healRawFrontmatterYaml(diffStripped.yaml);
  const seqNormalized = normalizeSequenceIndentYaml(healedIndent.yaml);
  const quotesClosed = closeUnbalancedQuotesYaml(seqNormalized);

  const candidates: ReadonlyArray<string> = [healedIndent.yaml, seqNormalized, quotesClosed];
  for (const candidate of candidates) {
    const parsed = tryParsePlainRecord(candidate);
    if (parsed !== undefined) {
      return { data: parsed, healed: true, lossy: false };
    }
  }

  // Pass 5: last-resort lossy line-by-line salvage — flagged `lossy: true` so callers
  // MUST NOT overwrite the source file on disk!
  const fallback: FrontmatterRecord = {};
  let currentArrayKey: string | undefined;
  for (const rawLine of diffStripped.yaml.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }
    const listMatch = /^-\s+(.+)$/.exec(line);
    if (listMatch !== null && listMatch[1] !== undefined && currentArrayKey !== undefined) {
      const existing = fallback[currentArrayKey];
      const cleanedItem = listMatch[1].trim().replace(/^["']|["']$/g, "");
      if (Array.isArray(existing)) {
        existing.push(cleanedItem);
      } else {
        fallback[currentArrayKey] = [cleanedItem];
      }
      continue;
    }
    const kvMatch = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line);
    if (kvMatch !== null && kvMatch[1] !== undefined) {
      const key = kvMatch[1];
      const val = (kvMatch[2] ?? "").trim();
      if (val === "") {
        fallback[key] = [];
        currentArrayKey = key;
      } else {
        currentArrayKey = undefined;
        fallback[key] = val.replace(/^["']|["']$/g, "");
      }
    }
  }
  return { data: fallback, healed: true, lossy: true };
}

function extractFirstH1(markdownBody: string): string | undefined {
  const match = /^#[ \t]+(.+?)[ \t]*$/m.exec(markdownBody);
  const heading = match?.[1]?.trim();
  return heading !== undefined && heading.length > 0 ? heading : undefined;
}

export function parseAndHealRecipeMarkdown(rawText: string, slug: string): ParsedRecipeMarkdown {
  const normalizedLf = rawText.replace(/\r\n/g, "\n");
  let healed = normalizedLf !== rawText;
  let lossy = false;

  const exactFmMatch = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalizedLf);
  const looseFmMatch =
    exactFmMatch ?? /^\s*---[ \t]*\n([\s\S]*?)\n[ \t]*---[ \t]*(?:\n|$)/.exec(normalizedLf);

  let frontmatter: FrontmatterRecord = {};
  let body = normalizedLf;

  if (looseFmMatch !== null && looseFmMatch[1] !== undefined) {
    if (exactFmMatch === null) {
      healed = true;
    }
    const parsedYaml = parseYamlRecordForgiving(looseFmMatch[1]);
    frontmatter = parsedYaml.data;
    if (parsedYaml.healed) {
      healed = true;
    }
    if (parsedYaml.lossy) {
      lossy = true;
    }
    body = normalizedLf.slice(looseFmMatch[0].length);
  } else {
    healed = true;
  }

  const rawTitle = frontmatter["title"];
  if (typeof rawTitle !== "string" || rawTitle.trim().length === 0) {
    frontmatter["title"] = extractFirstH1(body) ?? titleCaseFromSlug(slug);
    healed = true;
  }

  return {
    frontmatter,
    body,
    healed,
    lossy,
  };
}

function formatYamlDate(value: unknown): string | undefined {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return undefined;
    }
    return ISO_DATE_RE.test(trimmed) ? trimmed : JSON.stringify(trimmed);
  }
  return undefined;
}

function serializeYamlValueLines(key: string, value: unknown): readonly string[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (key === "date") {
    const formattedDate = formatYamlDate(value);
    return formattedDate !== undefined ? [`date: ${formattedDate}`] : [];
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return [];
    }
    return [`${key}: ${JSON.stringify(trimmed)}`];
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? [`${key}: ${value}`] : [];
  }
  if (typeof value === "boolean") {
    return [`${key}: ${value}`];
  }
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (const entry of value) {
      if (typeof entry === "string") {
        const trimmed = entry.trim();
        if (trimmed.length === 0) {
          continue;
        }
        if (key === "tags" && SIMPLE_TAG_RE.test(trimmed)) {
          items.push(`  - ${trimmed}`);
        } else {
          items.push(`  - ${JSON.stringify(trimmed)}`);
        }
      } else if (typeof entry === "number" && Number.isFinite(entry)) {
        items.push(`  - ${entry}`);
      }
    }
    return items.length > 0 ? [`${key}:`, ...items] : [];
  }
  if (isPlainRecord(value)) {
    const nestedLines: string[] = [];
    for (const [subKey, subVal] of Object.entries(value)) {
      const subSerialized = serializeYamlValueLines(subKey, subVal);
      for (const subLine of subSerialized) {
        nestedLines.push(`  ${subLine}`);
      }
    }
    return nestedLines.length > 0 ? [`${key}:`, ...nestedLines] : [];
  }
  return [`${key}: ${JSON.stringify(value)}`];
}

const ORDERED_FRONTMATTER_KEYS: readonly string[] = [
  "title",
  "author",
  "date",
  "description",
  "servings",
  "tags",
  "images",
  "featured_image",
  "featuredImage",
  "translation_status",
  "translated_from",
  "source_body_hash",
  "ai_body_hash",
];

export function serializeRecipeMarkdown(frontmatter: FrontmatterRecord, body: string): string {
  const yamlLines: string[] = [];
  const emitted = new Set<string>();

  for (const key of ORDERED_FRONTMATTER_KEYS) {
    emitted.add(key);
    if (Object.hasOwn(frontmatter, key)) {
      yamlLines.push(...serializeYamlValueLines(key, frontmatter[key]));
    }
  }

  for (const key of Object.keys(frontmatter)) {
    if (!emitted.has(key)) {
      yamlLines.push(...serializeYamlValueLines(key, frontmatter[key]));
    }
  }

  const cleanBody = body.replace(/\r\n/g, "\n").trim();
  if (cleanBody.length === 0) {
    return `---\n${yamlLines.join("\n")}\n---\n`;
  }
  return `---\n${yamlLines.join("\n")}\n---\n\n${cleanBody}\n`;
}
