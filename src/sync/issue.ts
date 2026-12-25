import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recipeUrl } from "../shared/i18n.ts";
import type { Locale } from "../shared/types.ts";
import {
  type FetchLike,
  type LookupLike,
  MAX_IMAGES_PER_RECIPE,
  convertImageToWebp,
  downloadValidatedImage,
} from "./media.ts";
import {
  type FrontmatterRecord,
  MAX_RECIPE_SLUG_LENGTH,
  parseLocaleInput,
  serializeRecipeMarkdown,
  slugifyRecipeTitle,
} from "./yaml.ts";

export interface IngestIssueOptions {
  readonly recipesRoot: string;
  readonly issueBody?: string | undefined;
  readonly issueTitle?: string | undefined;
  readonly issueAuthor?: string | undefined;
  readonly date?: string | undefined;
  readonly siteOrigin?: string | undefined;
  readonly githubOutputPath?: string | undefined;
  readonly fetchImpl?: FetchLike | undefined;
  readonly lookupImpl?: LookupLike | undefined;
  readonly maxImages?: number | undefined;
  readonly maxImageBytes?: number | undefined;
}

export interface IngestIssueResult {
  readonly slug: string;
  readonly locale: Locale;
  readonly title: string;
  readonly filePath: string;
  readonly liveUrl: string;
  readonly images: readonly string[];
}

const DEFAULT_SITE_ORIGIN = "https://mowery.dev";

const UNICODE_FRACTIONS: Readonly<Record<string, number>> = {
  "¼": 0.25,
  "½": 0.5,
  "¾": 0.75,
  "⅐": 1 / 7,
  "⅑": 1 / 9,
  "⅒": 0.1,
  "⅓": 1 / 3,
  "⅔": 2 / 3,
  "⅕": 0.2,
  "⅖": 0.4,
  "⅗": 0.6,
  "⅘": 0.8,
  "⅙": 1 / 6,
  "⅚": 5 / 6,
  "⅛": 0.125,
  "⅜": 0.375,
  "⅝": 0.625,
  "⅞": 0.875,
};

const DANGEROUS_SCHEME_RE = /^(?:javascript|vbscript|data|file|blob):/i;
const GITHUB_ATTACHMENT_URL_RE = /https?:\/\/github\.com\/user-attachments\/assets\/[^\s)"'>]+/i;

function cleanIssueFieldValue(raw: string | undefined): string {
  if (raw === undefined) {
    return "";
  }
  const trimmed = raw.trim();
  if (/^_?no response_?$/i.test(trimmed)) {
    return "";
  }
  return trimmed;
}

export function neutralizeHugoShortcodeTokens(text: string): string {
  return text.replaceAll("{{<", "{ {<").replaceAll("{{%", "{ {%");
}

export function sanitizeMarkdownImageAlt(rawAlt: string, fallbackTitle: string): string {
  const normalizeText = (val: string): string =>
    val
      .replace(/<[^>]+>/g, "")
      .replace(/[\r\n]+/g, " ")
      .replace(/\[/g, "(")
      .replace(/\]/g, ")")
      .replace(/\s+/g, " ")
      .trim();

  const cleaned = normalizeText(rawAlt);
  if (cleaned.length > 0 && !/^(?:image|photo|picture)$/i.test(cleaned)) {
    return cleaned;
  }
  const fallback = normalizeText(fallbackTitle);
  return fallback.length > 0 ? fallback : "Recipe photo";
}

function stripAsciiControlChars(input: string, replacement: string, includeSpace: boolean): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    const isCtrl = code <= (includeSpace ? 0x20 : 0x1f) || code === 0x7f;
    out += isCtrl ? replacement : (input[i] ?? "");
  }
  return out;
}

export function sanitizeSingleLineText(raw: string): string {
  return stripAsciiControlChars(stripDangerousHtmlBlocks(raw).replace(/<[^>]+>/g, ""), " ", false)
    .replace(/\s+/g, " ")
    .trim();
}

function stripDangerousHtmlBlocks(input: string): string {
  let out = input;
  // Drop HTML comments
  out = out.replace(/<!--[\s\S]*?-->/g, "");
  // Drop dangerous container elements along with their inner content
  out = out.replace(
    /<(script|style|iframe|object|embed|svg|math|noscript|template|textarea|select|form)\b[\s\S]*?<\/\1\s*>/gi,
    "",
  );
  // Drop unclosed / self-closing dangerous elements
  out = out.replace(
    /<\/?(script|style|iframe|object|embed|svg|math|noscript|template|meta|link|base|input|button|textarea|select|form)\b[^>]*>/gi,
    "",
  );
  return out;
}

export function isSafeMarkdownUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return false;
  }
  // Strip embedded ASCII control chars/whitespace used in scheme-obfuscation attacks
  const collapsed = stripAsciiControlChars(trimmed, "", true);
  if (DANGEROUS_SCHEME_RE.test(collapsed)) {
    return false;
  }
  // Block protocol-relative URLs (//evil.example)
  if (collapsed.startsWith("//")) {
    return false;
  }
  // Allow relative paths (./..., /..., ../ blocked), anchors (#...), https:, and http:
  if (collapsed.startsWith("./") || collapsed.startsWith("#")) {
    return !collapsed.includes("..");
  }
  if (collapsed.startsWith("/")) {
    return !collapsed.includes("..");
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(collapsed)) {
    return /^https?:\/\//i.test(collapsed);
  }
  return !collapsed.includes("..");
}

/**
 * Sanitizes raw HTML tags and dangerous URLs (`javascript:`, `vbscript:`, `data:`,
 * protocol-relative `//`, traversal `../`) in Markdown submissions and AI translations.
 */
export function sanitizeMarkdownHtmlAndUrls(rawText: string, fallbackTitle = ""): string {
  if (rawText.length === 0) {
    return "";
  }

  let cleaned = neutralizeHugoShortcodeTokens(rawText);

  // 1. Remove dangerous HTML blocks and comments
  cleaned = stripDangerousHtmlBlocks(cleaned);

  // 2. Convert pasted raw HTML headings <h1>..<h6> to ### Markdown subheadings
  cleaned = cleaned.replace(
    /<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/gi,
    (_full, inner: string) =>
      `\n### ${inner
        .replace(/<[^>]+>/g, "")
        .replace(/\s+/g, " ")
        .trim()}\n`,
  );

  // 3. Convert safe raw HTML <img src="..."> tags to Markdown images; drop unsafe/broken ones
  cleaned = cleaned.replace(/<img\b[^>]*\/?>/gi, (imgTag) => {
    const srcMatch = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(imgTag);
    const src = (srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3] ?? "").trim();
    if (
      !/^https:\/\//i.test(src) ||
      GITHUB_ATTACHMENT_URL_RE.test(src) ||
      !isSafeMarkdownUrl(src)
    ) {
      return "";
    }
    const altMatch = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(imgTag);
    const safeAlt = sanitizeMarkdownImageAlt(altMatch?.[1] ?? altMatch?.[2] ?? "", fallbackTitle);
    return `![${safeAlt}](${src})`;
  });

  // 4. Convert <br> to newline, then strip any remaining raw HTML tags while keeping
  //    explicit http(s) Markdown autolinks (<https://...>).
  cleaned = cleaned.replace(/<br\s*\/?>/gi, "\n");
  cleaned = cleaned.replace(/<(?!https?:\/\/[^>]+>)[^>]+>/gi, (tag) => {
    // Drop angle-bracket dangerous autolinks like <javascript:alert(1)>
    if (/^<(?:javascript|vbscript|data):/i.test(tag)) {
      return "";
    }
    return "";
  });

  // 5. Sanitize Markdown image URLs ![alt](url) — drop dangerous/broken URLs
  cleaned = cleaned.replace(
    /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
    (_full, rawAlt: string, rawUrl: string) => {
      if (!isSafeMarkdownUrl(rawUrl)) {
        return "";
      }
      const safeAlt = sanitizeMarkdownImageAlt(rawAlt, fallbackTitle);
      return `![${safeAlt}](${rawUrl.trim()})`;
    },
  );

  // 6. Sanitize Markdown link URLs [label](url) — unwrap dangerous URLs to plain label
  cleaned = cleaned.replace(
    /(?<!!)\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
    (_full, rawLabel: string, rawUrl: string) => {
      if (!isSafeMarkdownUrl(rawUrl)) {
        return rawLabel;
      }
      return `[${rawLabel}](${rawUrl.trim()})`;
    },
  );

  return cleaned.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Parses integer, decimal (dot or comma), fractional (`1/2`), mixed (`1 1/2`),
 * and unicode-fraction (`½`, `2½`) servings strings.
 */
export function parseServingsInput(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  // 1. Mixed integer + ASCII fraction: "1 1/2"
  const mixedAscii = /(\d+)\s+(\d+)\s*\/\s*(\d+)/.exec(trimmed);
  if (mixedAscii?.[1] !== undefined && mixedAscii[2] !== undefined && mixedAscii[3] !== undefined) {
    const whole = Number.parseInt(mixedAscii[1], 10);
    const num = Number.parseInt(mixedAscii[2], 10);
    const den = Number.parseInt(mixedAscii[3], 10);
    if (den > 0) {
      const value = Number((whole + num / den).toFixed(3));
      if (value > 0 && value <= 1000) {
        return value;
      }
    }
    return undefined;
  }

  // 2. Mixed integer + Unicode fraction: "2½" or "2 ½"
  const unicodeClass = Object.keys(UNICODE_FRACTIONS).join("");
  const mixedUnicode = new RegExp(`(\\d+)\\s*([${unicodeClass}])`).exec(trimmed);
  if (mixedUnicode?.[1] !== undefined && mixedUnicode[2] !== undefined) {
    const whole = Number.parseInt(mixedUnicode[1], 10);
    const frac = UNICODE_FRACTIONS[mixedUnicode[2]];
    if (frac !== undefined) {
      const value = Number((whole + frac).toFixed(3));
      if (value > 0 && value <= 1000) {
        return value;
      }
    }
    return undefined;
  }

  // 3. Standalone ASCII fraction: "1/2"
  const simpleFrac = /(\d+)\s*\/\s*(\d+)/.exec(trimmed);
  if (simpleFrac?.[1] !== undefined && simpleFrac[2] !== undefined) {
    const num = Number.parseInt(simpleFrac[1], 10);
    const den = Number.parseInt(simpleFrac[2], 10);
    if (den > 0) {
      const value = Number((num / den).toFixed(3));
      if (value > 0 && value <= 1000) {
        return value;
      }
    }
    return undefined;
  }

  // 4. Standalone Unicode fraction: "½"
  const singleUnicode = new RegExp(`([${unicodeClass}])`).exec(trimmed);
  if (singleUnicode?.[1] !== undefined) {
    const frac = UNICODE_FRACTIONS[singleUnicode[1]];
    if (frac !== undefined) {
      const value = Number(frac.toFixed(3));
      if (value > 0 && value <= 1000) {
        return value;
      }
    }
  }

  // 5. Decimal or integer: "4", "4.5", "4,5"
  const numMatch = /(\d+(?:[.,]\d+)?)/.exec(trimmed);
  if (numMatch?.[1] !== undefined) {
    const parsed = Number.parseFloat(numMatch[1].replace(",", "."));
    if (Number.isFinite(parsed) && parsed > 0 && parsed <= 1000) {
      return parsed;
    }
  }

  return undefined;
}

const ISSUE_SECTION_CANONICAL_GROUPS: Readonly<Record<string, string>> = {
  "recipe title": "title",
  title: "title",
  "name of recipe": "title",
  "your name": "author",
  author: "author",
  "submitted by": "author",
  chef: "author",
  language: "language",
  "recipe language": "language",
  locale: "language",
  servings: "servings",
  yield: "servings",
  portions: "servings",
  tags: "tags",
  categories: "tags",
  "meal type": "tags",
  "extra tags": "extra_tags",
  "additional tags": "extra_tags",
  description: "description",
  "short description": "description",
  summary: "description",
  ingredients: "ingredients",
  instructions: "instructions",
  steps: "instructions",
  directions: "instructions",
  method: "instructions",
  "notes & photos": "notes_photos",
  "photos & notes": "notes_photos",
  "notes and photos": "notes_photos",
  "photos and notes": "notes_photos",
  notes: "notes_photos",
  photos: "notes_photos",
};

export function parseIssueFormSections(issueBody: string): ReadonlyMap<string, string> {
  const normalized = issueBody.replace(/\r\n/g, "\n");
  const sections = new Map<string, string>();
  const seenCanonicalGroups = new Set<string>();
  const lines = normalized.split("\n");

  let currentHeading: string | undefined;
  let currentGroup: string | undefined;
  let buffer: string[] = [];

  const flush = (): void => {
    if (currentHeading !== undefined) {
      sections.set(currentHeading, cleanIssueFieldValue(buffer.join("\n")));
      if (currentGroup !== undefined) {
        seenCanonicalGroups.add(currentGroup);
      }
    }
  };

  for (const line of lines) {
    const headingMatch = /^###[ \t]+(.+?)[ \t]*$/.exec(line);
    const candidateHeading = headingMatch?.[1]?.trim().toLowerCase();
    const candidateGroup =
      candidateHeading !== undefined ? ISSUE_SECTION_CANONICAL_GROUPS[candidateHeading] : undefined;

    if (
      candidateHeading !== undefined &&
      candidateGroup !== undefined &&
      candidateGroup !== currentGroup &&
      !seenCanonicalGroups.has(candidateGroup)
    ) {
      flush();
      currentHeading = candidateHeading;
      currentGroup = candidateGroup;
      buffer = [];
    } else if (currentHeading !== undefined) {
      buffer.push(line);
    }
  }
  flush();

  return sections;
}

function lookupIssueSection(
  sections: ReadonlyMap<string, string>,
  aliases: readonly string[],
): string {
  for (const alias of aliases) {
    const val = sections.get(alias.toLowerCase());
    if (val !== undefined && val.length > 0) {
      return val;
    }
  }
  return "";
}

function parseIssueTags(rawTags: string): readonly string[] {
  if (rawTags.trim().length === 0) {
    return [];
  }
  const tags: string[] = [];
  const seen = new Set<string>();

  const addTag = (candidate: string): void => {
    const cleaned = sanitizeSingleLineText(candidate)
      .toLowerCase()
      .replace(/^['"#]+|['"]+$/g, "")
      .trim();
    if (cleaned.length > 0 && cleaned.length <= 40 && !seen.has(cleaned)) {
      seen.add(cleaned);
      tags.push(cleaned);
    }
  };

  for (const rawLine of rawTags.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }
    const checkboxMatch = /^[-*]\s*\[([xX ])\]\s*(.+)$/.exec(line);
    if (checkboxMatch !== null) {
      const checkMark = checkboxMatch[1];
      const label = checkboxMatch[2];
      if ((checkMark === "x" || checkMark === "X") && label !== undefined) {
        const primaryTag = label.replace(/\s*\([^)]*\)\s*$/, "");
        addTag(primaryTag);
      }
      continue;
    }

    const strippedBullet = line.replace(/^[-*+:]\s+/, "");
    for (const part of strippedBullet.split(",")) {
      addTag(part);
    }
  }

  return tags;
}

interface ExtractedIssueImage {
  readonly url: string;
  readonly alt: string;
}

function extractIssueImages(text: string): readonly ExtractedIssueImage[] {
  const found: ExtractedIssueImage[] = [];
  const seenUrls = new Set<string>();

  const combinedRe =
    /!\[([^\]]*)\]\((https?:\/\/[^\s)]+)(?:\s+"[^"]*")?\)|<img\b[^>]*?\bsrc=["'](https?:\/\/[^"']+)["'][^>]*?\/?>/gi;

  for (const match of text.matchAll(combinedRe)) {
    const mdAlt = match[1];
    const mdUrl = match[2];
    const htmlUrl = match[3];
    const url = mdUrl ?? htmlUrl;
    if (url === undefined || seenUrls.has(url)) {
      continue;
    }
    seenUrls.add(url);

    let alt = (mdAlt ?? "").trim();
    if (htmlUrl !== undefined) {
      const altAttr = /\balt=["']([^"']*)["']/i.exec(match[0]);
      if (altAttr?.[1] !== undefined) {
        alt = altAttr[1].trim();
      }
    }
    found.push({ url, alt });
  }

  return found;
}

function isPastedTimerChipLine(trimmed: string): boolean {
  if (/^⏱\uFE0F?$/u.test(trimmed)) {
    return true;
  }
  return /^(?:⏱\uFE0F?\s*)?(?:Start\s+\d[\d\sA-Za-z.,]*\s+timer|Timer\s+für\s+\d[\d\sA-Za-z.,]*\s+starten|Iniciar\s+timer\s+de\s+\d[\d\sA-Za-z.,]*)$/iu.test(
    trimmed,
  );
}

function stripBrokenAttachmentReferences(text: string, failedUrls: ReadonlySet<string>): string {
  const shouldDrop = (url: string): boolean =>
    failedUrls.has(url) || GITHUB_ATTACHMENT_URL_RE.test(url);

  let cleaned = text.replace(
    /!\[[^\]]*\]\((https?:\/\/[^\s)]+)(?:\s+"[^"]*")?\)/g,
    (full, url: string) => (shouldDrop(url) ? "" : full),
  );
  cleaned = cleaned.replace(
    /<img\b[^>]*?\bsrc=["'](https?:\/\/[^"']+)["'][^>]*?\/?>/gi,
    (full, url: string) => (shouldDrop(url) ? "" : full),
  );
  return cleaned;
}

function sanitizeIssueSubsectionText(
  rawText: string,
  redundantLabels: readonly string[],
  fallbackTitle: string,
  failedImageUrls: ReadonlySet<string>,
): string {
  if (rawText.trim().length === 0) {
    return "";
  }

  // 1. Strip broken/failed GitHub attachment Markdown & HTML references before sanitizing
  const withoutBroken = stripBrokenAttachmentReferences(rawText, failedImageUrls);

  // 2. Sanitize raw HTML, Hugo shortcodes, and dangerous URLs
  const cleaned = sanitizeMarkdownHtmlAndUrls(withoutBroken, fallbackTitle);

  // 3. Normalize Markdown heading levels inside subsections (### or #### under ## section headings)
  //    and strip a redundant leading section header
  const redundantSet = new Set(redundantLabels.map((l) => l.toLowerCase()));
  const rawLines = cleaned.split("\n");
  const normalizedLines: string[] = [];
  let sawContent = false;

  for (const line of rawLines) {
    const trimmed = line.trim();
    if (isPastedTimerChipLine(trimmed)) {
      continue;
    }
    if (!sawContent && trimmed.length === 0) {
      continue;
    }
    if (!sawContent) {
      const bareHeading = trimmed
        .replace(/^#{1,6}\s+/, "")
        .replace(/:+\s*$/, "")
        .trim()
        .toLowerCase();
      if (redundantSet.has(bareHeading)) {
        sawContent = true;
        continue;
      }
      sawContent = true;
    }

    const mdHeadingMatch = /^(#{1,6})[ \t]+(.+?)[ \t]*$/.exec(trimmed);
    if (
      mdHeadingMatch !== null &&
      mdHeadingMatch[1] !== undefined &&
      mdHeadingMatch[2] !== undefined
    ) {
      const hashes = mdHeadingMatch[1].length;
      const clampedHashes = hashes <= 3 ? 3 : 4;
      normalizedLines.push(`${"#".repeat(clampedHashes)} ${mdHeadingMatch[2]}`);
      continue;
    }

    normalizedLines.push(line);
  }

  return normalizedLines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function rewriteInlineIssueImages(
  text: string,
  urlToLocal: ReadonlyMap<string, { readonly localPath: string; readonly alt: string }>,
): string {
  if (urlToLocal.size === 0 || text.length === 0) {
    return text;
  }

  let updated = text.replace(
    /!\[([^\]]*)\]\((https?:\/\/[^\s)]+)(?:\s+"[^"]*")?\)/g,
    (full, rawAlt: string, url: string) => {
      const mapped = urlToLocal.get(url);
      if (mapped === undefined) {
        return full;
      }
      const finalAlt = sanitizeMarkdownImageAlt(rawAlt, mapped.alt);
      return `![${finalAlt}](${mapped.localPath})`;
    },
  );

  updated = updated.replace(
    /<img\b[^>]*?\bsrc=["'](https?:\/\/[^"']+)["'][^>]*?\/?>/gi,
    (full, url: string) => {
      const mapped = urlToLocal.get(url);
      if (mapped === undefined) {
        return full;
      }
      const altAttr = /\balt=["']([^"']*)["']/i.exec(full);
      const finalAlt = sanitizeMarkdownImageAlt(altAttr?.[1] ?? "", mapped.alt);
      return `![${finalAlt}](${mapped.localPath})`;
    },
  );

  return updated;
}

function stripUploadedImageTokensFromNotes(
  notesText: string,
  urlToLocal: ReadonlyMap<string, { readonly localPath: string; readonly alt: string }>,
): string {
  if (urlToLocal.size === 0 || notesText.length === 0) {
    return notesText.trim();
  }

  let cleaned = notesText.replace(
    /!\[[^\]]*\]\((https?:\/\/[^\s)]+)(?:\s+"[^"]*")?\)/g,
    (full, url: string) => (urlToLocal.has(url) ? "" : full),
  );
  cleaned = cleaned.replace(
    /<img\b[^>]*?\bsrc=["'](https?:\/\/[^"']+)["'][^>]*?\/?>/gi,
    (full, url: string) => (urlToLocal.has(url) ? "" : full),
  );

  return cleaned
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function formatIngredientsMarkdown(rawIngredients: string): string {
  const lines = rawIngredients.split("\n");
  const out: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      if (out.length > 0 && out[out.length - 1] !== "") {
        out.push("");
      }
      continue;
    }
    if (trimmed.startsWith("#") || trimmed.startsWith(">") || trimmed.startsWith("![")) {
      out.push(trimmed);
      continue;
    }
    // Support `-`, `*`, `+`, `•`, and `:` bullets
    const bulletMatch = /^[-*+•:]\s+(.+)$/.exec(trimmed);
    if (bulletMatch !== null && bulletMatch[1] !== undefined) {
      out.push(`- ${bulletMatch[1]}`);
      continue;
    }
    if (trimmed.endsWith(":") && !/^\d/.test(trimmed)) {
      out.push(`### ${trimmed}`);
      continue;
    }
    out.push(`- ${trimmed}`);
  }

  return out.join("\n").trim();
}

const IMPERATIVE_STEP_STARTERS = new Set([
  "add",
  "arrange",
  "bake",
  "beat",
  "blend",
  "boil",
  "bring",
  "broil",
  "brown",
  "brush",
  "chill",
  "chop",
  "clean",
  "coat",
  "combine",
  "cook",
  "cool",
  "cover",
  "cream",
  "cut",
  "dice",
  "dissolve",
  "divide",
  "drain",
  "drizzle",
  "drop",
  "dust",
  "enjoy",
  "fill",
  "flip",
  "fold",
  "fry",
  "garnish",
  "grate",
  "grease",
  "grill",
  "heat",
  "knead",
  "layer",
  "leave",
  "let",
  "line",
  "make",
  "marinate",
  "mash",
  "melt",
  "mince",
  "mix",
  "oil",
  "peel",
  "place",
  "pour",
  "preheat",
  "prepare",
  "press",
  "put",
  "reduce",
  "refrigerate",
  "remove",
  "rest",
  "rinse",
  "roast",
  "roll",
  "rub",
  "saute",
  "sauté",
  "season",
  "serve",
  "set",
  "shape",
  "sift",
  "simmer",
  "slice",
  "soak",
  "spread",
  "sprinkle",
  "squeeze",
  "steam",
  "stir",
  "strain",
  "take",
  "taste",
  "toast",
  "top",
  "toss",
  "transfer",
  "trim",
  "turn",
  "warm",
  "wash",
  "whisk",
  "wrap",
]);

function isBareSubheadingLine(
  trimmed: string,
  prevTrimmed: string | undefined,
  nextTrimmed: string | undefined,
): boolean {
  if (prevTrimmed !== undefined && prevTrimmed.length > 0) {
    return false;
  }
  if (nextTrimmed === undefined || nextTrimmed.length < 20) {
    return false;
  }
  if (nextTrimmed.startsWith("#") || /^[-*+:]\s+/.test(nextTrimmed)) {
    return false;
  }
  if (trimmed.length > 32 || !/^\p{Lu}/u.test(trimmed) || /[.!?;,:()0-9]/.test(trimmed)) {
    return false;
  }
  const words = trimmed.split(/\s+/);
  if (words.length < 1 || words.length > 4) {
    return false;
  }
  const firstWordLower = (words[0] ?? "").toLowerCase();
  if (IMPERATIVE_STEP_STARTERS.has(firstWordLower)) {
    return false;
  }
  return true;
}

export function formatInstructionsMarkdown(rawInstructions: string): string {
  const lines = rawInstructions.split("\n");
  const out: string[] = [];
  let stepNumber = 1;

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      if (out.length > 0 && out[out.length - 1] !== "") {
        out.push("");
      }
      continue;
    }
    const prevTrimmed = i > 0 ? (lines[i - 1] ?? "").trim() : undefined;
    const nextTrimmed = i + 1 < lines.length ? (lines[i + 1] ?? "").trim() : undefined;
    if (
      trimmed.startsWith("#") ||
      (trimmed.endsWith(":") && !/^\d+[.):]\s+/.test(trimmed)) ||
      isBareSubheadingLine(trimmed, prevTrimmed, nextTrimmed)
    ) {
      stepNumber = 1;
      out.push(!trimmed.startsWith("#") ? `### ${trimmed}` : trimmed);
      out.push("");
      continue;
    }
    if (trimmed.startsWith(">") || trimmed.startsWith("![") || /^[-*+]\s+/.test(trimmed)) {
      out.push(trimmed);
      continue;
    }
    // Support `1. `, `1) `, AND `1: ` numbered steps, as well as `: ` step bullets
    const numberedMatch = /^\d+[.):]\s+(.+)$/.exec(trimmed);
    if (numberedMatch !== null && numberedMatch[1] !== undefined) {
      out.push(`${stepNumber}. ${numberedMatch[1]}`);
      stepNumber += 1;
      continue;
    }
    const colonBulletMatch = /^:\s+(.+)$/.exec(trimmed);
    if (colonBulletMatch !== null && colonBulletMatch[1] !== undefined) {
      out.push(`${stepNumber}. ${colonBulletMatch[1]}`);
      stepNumber += 1;
      continue;
    }
    out.push(`${stepNumber}. ${trimmed}`);
    stepNumber += 1;
  }

  return out.join("\n").trim();
}

const SECTION_HEADINGS_BY_LOCALE: Readonly<
  Record<
    Locale,
    {
      readonly ingredients: string;
      readonly instructions: string;
      readonly notes: string;
      readonly photos: string;
    }
  >
> = {
  en: {
    ingredients: "Ingredients",
    instructions: "Instructions",
    notes: "Notes",
    photos: "Photos",
  },
  de: {
    ingredients: "Zutaten",
    instructions: "Zubereitung",
    notes: "Hinweise",
    photos: "Fotos",
  },
  "pt-BR": {
    ingredients: "Ingredientes",
    instructions: "Modo de Preparo",
    notes: "Notas",
    photos: "Fotos",
  },
};

function chooseAvailableRecipeSlug(recipesRoot: string, baseSlug: string, locale: Locale): string {
  let candidate = baseSlug;
  let suffix = 2;
  while (existsSync(join(recipesRoot, candidate, `${locale}.md`))) {
    const suffixText = `_${suffix}`;
    const trimmedBase = baseSlug.slice(0, Math.max(1, MAX_RECIPE_SLUG_LENGTH - suffixText.length));
    candidate = `${trimmedBase.replace(/[_-]+$/g, "")}${suffixText}`;
    suffix += 1;
  }
  return candidate;
}

export async function ingestRecipeIssue(options: IngestIssueOptions): Promise<IngestIssueResult> {
  const issueBody = options.issueBody ?? process.env["ISSUE_BODY"] ?? "";
  if (issueBody.trim().length === 0) {
    throw new Error("ingestRecipeIssue called without an issueBody or ISSUE_BODY env var.");
  }

  const sections = parseIssueFormSections(issueBody);
  const fallbackTitle = sanitizeSingleLineText(
    (options.issueTitle ?? process.env["ISSUE_TITLE"] ?? "").replace(/^\[recipe\]:\s*/i, ""),
  );

  const title =
    sanitizeSingleLineText(
      lookupIssueSection(sections, ["recipe title", "title", "name of recipe"]),
    ) ||
    fallbackTitle ||
    "Untitled Recipe";

  const author =
    sanitizeSingleLineText(
      lookupIssueSection(sections, ["your name", "author", "submitted by", "chef"]),
    ) || sanitizeSingleLineText(options.issueAuthor ?? process.env["ISSUE_USER"] ?? "");

  const rawLanguage = lookupIssueSection(sections, ["language", "recipe language", "locale"]);
  const locale = parseLocaleInput(rawLanguage);

  const rawServings = lookupIssueSection(sections, ["servings", "yield", "portions"]);
  const servings = parseServingsInput(rawServings);

  const rawTags = [
    lookupIssueSection(sections, ["tags", "categories", "meal type"]),
    lookupIssueSection(sections, ["extra tags", "additional tags"]),
  ]
    .filter((part) => part.length > 0)
    .join("\n");
  const tags = parseIssueTags(rawTags);

  const description = sanitizeSingleLineText(
    lookupIssueSection(sections, ["description", "short description", "summary"]),
  );
  const rawIngredients = lookupIssueSection(sections, ["ingredients"]);
  const rawInstructions = lookupIssueSection(sections, [
    "instructions",
    "steps",
    "directions",
    "method",
  ]);
  const rawNotesPhotos = lookupIssueSection(sections, [
    "notes & photos",
    "photos & notes",
    "notes and photos",
    "photos and notes",
    "notes",
    "photos",
  ]);

  const baseSlug = slugifyRecipeTitle(title);
  const slug = chooseAvailableRecipeSlug(options.recipesRoot, baseSlug, locale);
  const recipeDir = join(options.recipesRoot, slug);
  mkdirSync(recipeDir, { recursive: true });

  const maxImages = options.maxImages ?? MAX_IMAGES_PER_RECIPE;
  const extractedImages = extractIssueImages(issueBody);
  const urlToLocal = new Map<string, { readonly localPath: string; readonly alt: string }>();
  const failedImageUrls = new Set<string>();
  const savedImageRelPaths: string[] = [];

  if (extractedImages.length > 0) {
    const tempDir = mkdtempSync(join(tmpdir(), "mowery-recipe-issue-"));
    try {
      let photoIndex = 1;
      for (const img of extractedImages) {
        if (savedImageRelPaths.length >= maxImages) {
          console.warn(
            `[sync-content] Warning: skipping image ${img.url} (max ${maxImages} images per recipe)`,
          );
          failedImageUrls.add(img.url);
          continue;
        }
        try {
          const downloaded = await downloadValidatedImage(img.url, {
            fetchImpl: options.fetchImpl,
            lookupImpl: options.lookupImpl,
            maxBytes: options.maxImageBytes,
          });

          // Use strictly validated magic-byte extension — NEVER attacker URL extname!
          const tmpInputPath = join(tempDir, `upload-${photoIndex}${downloaded.ext}`);
          writeFileSync(tmpInputPath, downloaded.bytes);

          const webpFilename = `photo-${photoIndex}.webp`;
          const webpDestPath = join(recipeDir, webpFilename);
          if (convertImageToWebp(tmpInputPath, webpDestPath, 1200, 80)) {
            const localRelPath = `./${webpFilename}`;
            const cleanAlt = sanitizeMarkdownImageAlt(img.alt, title);
            urlToLocal.set(img.url, { localPath: localRelPath, alt: cleanAlt });
            savedImageRelPaths.push(localRelPath);
            photoIndex += 1;
          } else {
            failedImageUrls.add(img.url);
            console.warn(`[sync-content] Warning: cwebp could not convert image from ${img.url}`);
          }
        } catch (err: unknown) {
          failedImageUrls.add(img.url);
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`[sync-content] Warning: blocked/failed image ${img.url}: ${msg}`);
        }
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }

  const headings = SECTION_HEADINGS_BY_LOCALE[locale];
  const bodyBlocks: string[] = [];

  const ingredientsWithPhotos = sanitizeIssueSubsectionText(
    rewriteInlineIssueImages(rawIngredients, urlToLocal),
    ["ingredients", "zutaten", "ingredientes"],
    title,
    failedImageUrls,
  );
  if (ingredientsWithPhotos.trim().length > 0) {
    bodyBlocks.push(
      `## ${headings.ingredients}\n\n${formatIngredientsMarkdown(ingredientsWithPhotos)}`,
    );
  }

  const instructionsWithPhotos = sanitizeIssueSubsectionText(
    rewriteInlineIssueImages(rawInstructions, urlToLocal),
    ["instructions", "steps", "directions", "method", "zubereitung", "modo de preparo"],
    title,
    failedImageUrls,
  );
  if (instructionsWithPhotos.trim().length > 0) {
    bodyBlocks.push(
      `## ${headings.instructions}\n\n${formatInstructionsMarkdown(instructionsWithPhotos)}`,
    );
  }

  const cleanedNotes = sanitizeIssueSubsectionText(
    stripUploadedImageTokensFromNotes(rawNotesPhotos, urlToLocal),
    ["notes", "notes & photos", "photos & notes", "hinweise", "notas"],
    title,
    failedImageUrls,
  );
  if (cleanedNotes.length > 0) {
    bodyBlocks.push(`## ${headings.notes}\n\n${cleanedNotes}`);
  }

  const currentAssembled = bodyBlocks.join("\n\n");
  const nonInlinePhotos: Array<{ readonly localPath: string; readonly alt: string }> = [];
  for (const mapped of urlToLocal.values()) {
    if (!currentAssembled.includes(`(${mapped.localPath})`)) {
      nonInlinePhotos.push(mapped);
    }
  }

  if (nonInlinePhotos.length > 0) {
    const photoLines = nonInlinePhotos.map((p) => `![${p.alt}](${p.localPath})`).join("\n\n");
    bodyBlocks.push(`## ${headings.photos}\n\n${photoLines}`);
  }

  const dateStr = options.date ?? new Date().toISOString().slice(0, 10);
  const frontmatter: FrontmatterRecord = {
    title,
    ...(author.length > 0 ? { author } : {}),
    date: dateStr,
    ...(description.length > 0 ? { description } : {}),
    ...(servings !== undefined ? { servings } : {}),
    ...(tags.length > 0 ? { tags: [...tags] } : {}),
    ...(savedImageRelPaths.length > 0 ? { images: savedImageRelPaths } : {}),
    translation_status: "human",
  };

  const filePath = join(recipeDir, `${locale}.md`);
  const markdownContent = serializeRecipeMarkdown(frontmatter, bodyBlocks.join("\n\n"));
  writeFileSync(filePath, markdownContent, "utf8");

  const siteOrigin = (options.siteOrigin ?? DEFAULT_SITE_ORIGIN).replace(/\/+$/, "");
  const liveUrl = `${siteOrigin}${recipeUrl(slug, locale)}`;

  const githubOutput = options.githubOutputPath;
  if (githubOutput !== undefined && githubOutput.trim().length > 0) {
    const singleLineTitle = title.replace(/[\r\n]+/g, " ").trim();
    const outputLines = [
      `slug=${slug}`,
      `locale=${locale}`,
      `title=${singleLineTitle}`,
      `file_path=${filePath}`,
      `live_url=${liveUrl}`,
    ];
    appendFileSync(githubOutput, `${outputLines.join("\n")}\n`, "utf8");
  }

  return {
    slug,
    locale,
    title,
    filePath,
    liveUrl,
    images: savedImageRelPaths,
  };
}
