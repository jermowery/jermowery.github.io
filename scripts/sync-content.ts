import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { recipeUrl } from "../src/shared/i18n.ts";
import { LOCALES, type Locale, type TranslationStatus } from "../src/shared/types.ts";

export type FrontmatterRecord = Record<string, unknown>;

export interface ParsedRecipeMarkdown {
  readonly frontmatter: FrontmatterRecord;
  readonly body: string;
  readonly healed: boolean;
}

export interface HealSummary {
  readonly foldedFlatFiles: readonly string[];
  readonly normalizedLocaleFiles: readonly string[];
  readonly convertedImages: readonly string[];
  readonly healedMarkdownFiles: readonly string[];
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface IngestIssueOptions {
  readonly recipesRoot: string;
  readonly issueBody?: string | undefined;
  readonly issueTitle?: string | undefined;
  readonly issueAuthor?: string | undefined;
  readonly date?: string | undefined;
  readonly siteOrigin?: string | undefined;
  readonly githubOutputPath?: string | undefined;
  readonly fetchImpl?: FetchLike | undefined;
}

export interface IngestIssueResult {
  readonly slug: string;
  readonly locale: Locale;
  readonly title: string;
  readonly filePath: string;
  readonly liveUrl: string;
  readonly images: readonly string[];
}

export interface TranslationRequest {
  readonly slug: string;
  readonly sourceLocale: Locale;
  readonly targetLocale: Locale;
  readonly title: string;
  readonly description: string;
  readonly markdownBody: string;
}

export interface TranslationPayload {
  readonly title: string;
  readonly description?: string | undefined;
  readonly markdownBody: string;
}

export type RecipeTranslatorFn = (req: TranslationRequest) => Promise<TranslationPayload>;

export interface TranslateRecipesOptions {
  readonly apiKey?: string | undefined;
  readonly model?: string | undefined;
  readonly noTranslate?: boolean | undefined;
  readonly fetchImpl?: FetchLike | undefined;
  readonly translator?: RecipeTranslatorFn | undefined;
}

export interface TranslateSummary {
  readonly promotedToHuman: readonly string[];
  readonly translatedFiles: readonly string[];
  readonly warnings: readonly string[];
}

const DEFAULT_SITE_ORIGIN = "https://mowery.dev";
const DEFAULT_GEMINI_MODEL = "gemini-helium";

const LOCALE_LANGUAGE_LABELS: Readonly<Record<Locale, string>> = {
  en: "English",
  de: "German (Deutsch)",
  "pt-BR": "Brazilian Portuguese (Português do Brasil)",
};

const SIMPLE_TAG_RE = /^[a-z0-9][a-z0-9_-]*$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const RAW_IMAGE_EXT_RE = /\.(?:png|jpe?g)$/i;
const ANY_IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|avif)$/i;

export function sha256Hex(value: string): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(value);
  return hasher.digest("hex");
}

export function hashMarkdownBody(body: string): string {
  return sha256Hex(body.trim());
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

export function slugifyRecipeTitle(title: string): string {
  const cleaned = title
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned.length > 0 ? cleaned : "recipe";
}

function normalizeExistingSlug(rawName: string): string {
  const cleaned = rawName
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/_{2,}/g, "_")
    .replace(/^[_-]+|[_-]+$/g, "");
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

function isLocale(value: unknown): value is Locale {
  return value === "en" || value === "de" || value === "pt-BR";
}

function isTranslationStatus(value: unknown): value is TranslationStatus {
  return value === "human" || value === "auto" || value === "fallback";
}

function isPlainRecord(value: unknown): value is FrontmatterRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function countFlowBracketDelta(line: string): number {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let delta = 0;

  for (const ch of line) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && inDouble) {
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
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

function hasOddDoubleQuotes(line: string): boolean {
  let count = 0;
  let escaped = false;
  for (const ch of line) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      count += 1;
    }
  }
  return count % 2 === 1;
}

function healRawFrontmatterYaml(rawYaml: string): {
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

    // 1. Strip leading diff '+' markers on frontmatter lines (`+images:`, `+ images:`, `+  - item`)
    if (/^[ \t]*\+/.test(working)) {
      working = working.replace(/^[ \t]*\+[ \t]?/, "");
      changed = true;
    }

    const trimmed = working.trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      out.push(working);
      continue;
    }

    const leadingMatch = /^[ \t]*/.exec(working);
    const currentIndent = (leadingMatch?.[0] ?? "").replaceAll("\t", "  ").length;

    if (blockScalarBaseIndent !== undefined) {
      if (currentIndent > blockScalarBaseIndent) {
        out.push(working);
        continue;
      }
      blockScalarBaseIndent = undefined;
    }

    if (flowDepth === 0) {
      const keyMatch = /^([ \t]+)([A-Za-z_][A-Za-z0-9_-]*[ \t]*:(?:[ \t].*)?)$/.exec(working);
      if (keyMatch !== null && keyMatch[2] !== undefined) {
        working = keyMatch[2];
        changed = true;
      } else if (/^[A-Za-z_][A-Za-z0-9_-]*[ \t]*:(?:[ \t].*)?$/.test(working)) {
        // Already column 0 top-level key
      } else {
        const seqMatch = /^([ \t]*)-(?:[ \t]+(.*))?$/.exec(working);
        if (seqMatch !== null) {
          const itemValue = seqMatch[2] ?? "";
          const normalizedItem = itemValue.length > 0 ? `  - ${itemValue}` : "  -";
          if (changed && working !== normalizedItem) {
            working = normalizedItem;
          } else if ((seqMatch[1] ?? "").length === 0 && working !== normalizedItem) {
            working = normalizedItem;
            changed = true;
          }
        }
      }

      if (/^[A-Za-z_][A-Za-z0-9_-]*[ \t]*:[ \t]*[|>][-+]?[ \t]*(?:#.*)?$/.test(working)) {
        blockScalarBaseIndent = 0;
      }
    } else if (trimmed === "]") {
      if (changed && working !== "]") {
        working = "]";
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
  return rawYaml
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      let updated = line;
      if (flowDepth === 0 && !trimmed.startsWith("#")) {
        const seqMatch = /^[ \t]*-(?:[ \t]+(.*))?$/.exec(line);
        if (seqMatch !== null) {
          const val = seqMatch[1] ?? "";
          updated = val.length > 0 ? `  - ${val}` : "  -";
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

function parseYamlRecordForgiving(rawYaml: string): {
  readonly data: FrontmatterRecord;
  readonly healed: boolean;
} {
  const firstPass = healRawFrontmatterYaml(rawYaml);
  const candidates: Array<{ readonly yaml: string; readonly forcedHealed: boolean }> = [
    { yaml: firstPass.yaml, forcedHealed: firstPass.changed },
    { yaml: normalizeSequenceIndentYaml(firstPass.yaml), forcedHealed: true },
    {
      yaml: closeUnbalancedQuotesYaml(normalizeSequenceIndentYaml(firstPass.yaml)),
      forcedHealed: true,
    },
  ];

  for (const candidate of candidates) {
    try {
      const parsed: unknown = Bun.YAML.parse(candidate.yaml);
      if (parsed === null || parsed === undefined) {
        return { data: {}, healed: candidate.forcedHealed };
      }
      if (isPlainRecord(parsed)) {
        return { data: { ...parsed }, healed: candidate.forcedHealed };
      }
    } catch {
      // Try next candidate healing pass
    }
  }

  // Last-resort line-by-line key/value salvage so contributor typos never crash builds
  const fallback: FrontmatterRecord = {};
  let currentArrayKey: string | undefined;
  for (const rawLine of firstPass.yaml.split("\n")) {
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
  return { data: fallback, healed: true };
}

function extractFirstH1(markdownBody: string): string | undefined {
  const match = /^#[ \t]+(.+?)[ \t]*$/m.exec(markdownBody);
  const heading = match?.[1]?.trim();
  return heading !== undefined && heading.length > 0 ? heading : undefined;
}

export function parseAndHealRecipeMarkdown(rawText: string, slug: string): ParsedRecipeMarkdown {
  const normalizedLf = rawText.replace(/\r\n/g, "\n");
  let healed = normalizedLf !== rawText;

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

function convertImageToWebp(
  srcPath: string,
  webpPath: string,
  maxWidth: number,
  quality: number,
): boolean {
  try {
    const primary = Bun.spawnSync([
      "cwebp",
      "-resize",
      String(maxWidth),
      "0",
      "-q",
      String(quality),
      srcPath,
      "-o",
      webpPath,
    ]);
    if (primary.exitCode === 0 && existsSync(webpPath)) {
      return true;
    }

    const fallback = Bun.spawnSync(["cwebp", "-q", String(quality), srcPath, "-o", webpPath]);
    if (fallback.exitCode === 0 && existsSync(webpPath)) {
      return true;
    }

    // Fallback to ffmpeg for formats cwebp may reject (such as GIF, AVIF, or BMP)
    const ffmpegProc = Bun.spawnSync([
      "ffmpeg",
      "-y",
      "-loglevel",
      "error",
      "-i",
      srcPath,
      "-vf",
      `scale='min(${maxWidth},iw)':-2`,
      "-frames:v",
      "1",
      "-quality",
      String(quality),
      webpPath,
    ]);
    return ffmpegProc.exitCode === 0 && existsSync(webpPath);
  } catch {
    return false;
  }
}

function parseFlatRecipeFilename(
  fileName: string,
): { readonly slug: string; readonly locale: Locale } | undefined {
  const lower = fileName.toLowerCase();
  if (!lower.endsWith(".md") || lower === "readme.md" || lower === "_index.md") {
    return undefined;
  }
  const match = /^(.+?)(?:\.(en|de|pt-br|pt_br))?\.md$/i.exec(fileName);
  const basePart = match?.[1];
  if (basePart === undefined) {
    return undefined;
  }
  const slug = normalizeExistingSlug(basePart);
  const locale = parseLocaleInput(match?.[2] ?? "en");
  return { slug, locale };
}

function canonicalLocaleFilenameInFolder(fileName: string, slug: string): string | undefined {
  if (!fileName.toLowerCase().endsWith(".md")) {
    return undefined;
  }
  if (fileName === "en.md" || fileName === "de.md" || fileName === "pt-BR.md") {
    return fileName;
  }

  const lower = fileName.toLowerCase();
  const lowerSlug = slug.toLowerCase();

  if (
    lower === "en.md" ||
    lower === "index.md" ||
    lower === "index.en.md" ||
    lower === `${lowerSlug}.md` ||
    lower === `${lowerSlug}.en.md`
  ) {
    return "en.md";
  }
  if (lower === "de.md" || lower === "index.de.md" || lower === `${lowerSlug}.de.md`) {
    return "de.md";
  }
  if (
    lower === "pt-br.md" ||
    lower === "pt_br.md" ||
    lower === "index.pt-br.md" ||
    lower === "index.pt_br.md" ||
    lower === `${lowerSlug}.pt-br.md` ||
    lower === `${lowerSlug}.pt_br.md`
  ) {
    return "pt-BR.md";
  }
  return undefined;
}

function collectLocalImageRefs(frontmatter: FrontmatterRecord, body: string): readonly string[] {
  const refs = new Set<string>();

  const addCandidate = (raw: string): void => {
    const trimmed = raw.trim();
    if (
      trimmed.length === 0 ||
      /^https?:\/\//i.test(trimmed) ||
      trimmed.startsWith("data:") ||
      !ANY_IMAGE_EXT_RE.test(trimmed)
    ) {
      return;
    }
    refs.add(trimmed);
  };

  const imagesVal = frontmatter["images"];
  if (Array.isArray(imagesVal)) {
    for (const item of imagesVal) {
      if (typeof item === "string") {
        addCandidate(item);
      }
    }
  }
  for (const key of ["featured_image", "featuredImage"] as const) {
    const val = frontmatter[key];
    if (typeof val === "string") {
      addCandidate(val);
    }
  }

  const mdLinkRe = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  for (const match of body.matchAll(mdLinkRe)) {
    if (match[1] !== undefined) {
      addCandidate(match[1]);
    }
  }

  return [...refs];
}

function resolveFlatImageSourcePath(recipesRoot: string, rawRef: string): string | undefined {
  const normalizedRoot = resolve(recipesRoot);
  const candidates: string[] = [];

  if (rawRef.startsWith("/recipes/")) {
    candidates.push(resolve(normalizedRoot, rawRef.slice("/recipes/".length)));
    candidates.push(resolve(normalizedRoot, "images", basename(rawRef)));
    candidates.push(resolve(normalizedRoot, basename(rawRef)));
  } else if (rawRef.startsWith("/")) {
    candidates.push(resolve(normalizedRoot, basename(rawRef)));
  } else {
    candidates.push(resolve(normalizedRoot, rawRef));
    candidates.push(resolve(normalizedRoot, basename(rawRef)));
  }

  for (const candidate of candidates) {
    if (
      (candidate.startsWith(`${normalizedRoot}/`) || candidate === normalizedRoot) &&
      existsSync(candidate)
    ) {
      return candidate;
    }
  }
  return undefined;
}

function replaceImageReferenceStrings(
  frontmatter: FrontmatterRecord,
  body: string,
  replacements: ReadonlyMap<string, string>,
): { readonly body: string; readonly changed: boolean } {
  if (replacements.size === 0) {
    return { body, changed: false };
  }

  let changed = false;

  const mapSinglePath = (val: string): string => {
    const direct = replacements.get(val);
    if (direct !== undefined && direct !== val) {
      changed = true;
      return direct;
    }
    const baseReplacement = replacements.get(basename(val));
    if (baseReplacement !== undefined && !/^https?:\/\//i.test(val) && val !== baseReplacement) {
      changed = true;
      return baseReplacement;
    }
    return val;
  };

  const imagesVal = frontmatter["images"];
  if (Array.isArray(imagesVal)) {
    frontmatter["images"] = imagesVal.map((item) =>
      typeof item === "string" ? mapSinglePath(item) : item,
    );
  }
  for (const key of ["featured_image", "featuredImage"] as const) {
    const val = frontmatter[key];
    if (typeof val === "string") {
      frontmatter[key] = mapSinglePath(val);
    }
  }

  let updatedBody = body;
  for (const [oldRef, newRef] of replacements) {
    if (oldRef === newRef) {
      continue;
    }
    for (const token of [oldRef, `./${oldRef}`, `/recipes/images/${oldRef}`]) {
      const parenFrom = `(${token})`;
      const parenTo = `(${newRef})`;
      if (updatedBody.includes(parenFrom)) {
        updatedBody = updatedBody.replaceAll(parenFrom, parenTo);
        changed = true;
      }
    }
  }

  return { body: updatedBody, changed };
}

function safeRenameFile(srcPath: string, destPath: string): void {
  if (srcPath === destPath) {
    return;
  }
  if (srcPath.toLowerCase() === destPath.toLowerCase()) {
    const tempPath = `${destPath}.tmp-rename-${Date.now()}`;
    renameSync(srcPath, tempPath);
    renameSync(tempPath, destPath);
    return;
  }
  renameSync(srcPath, destPath);
}

export async function healRecipesDirectory(recipesRoot: string): Promise<HealSummary> {
  const foldedFlatFiles: string[] = [];
  const normalizedLocaleFiles: string[] = [];
  const convertedImages: string[] = [];
  const healedMarkdownFiles: string[] = [];

  if (!existsSync(recipesRoot)) {
    return {
      foldedFlatFiles,
      normalizedLocaleFiles,
      convertedImages,
      healedMarkdownFiles,
    };
  }

  // 1. Fold any stray flat `content/recipes/<name>.md` or `<name>.<lang>.md` into `<slug>/<locale>.md`
  const topEntries = readdirSync(recipesRoot, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );

  for (const entry of topEntries) {
    if (!entry.isFile()) {
      continue;
    }
    const parsedName = parseFlatRecipeFilename(entry.name);
    if (parsedName === undefined) {
      continue;
    }

    const flatPath = join(recipesRoot, entry.name);
    const targetDir = join(recipesRoot, parsedName.slug);
    mkdirSync(targetDir, { recursive: true });

    const rawText = readFileSync(flatPath, "utf8");
    const parsedDoc = parseAndHealRecipeMarkdown(rawText, parsedName.slug);
    const localRefs = collectLocalImageRefs(parsedDoc.frontmatter, parsedDoc.body);
    const movedRefMap = new Map<string, string>();

    for (const ref of localRefs) {
      const imgFileName = basename(ref);
      const destImgPath = join(targetDir, imgFileName);
      const srcImgPath = resolveFlatImageSourcePath(recipesRoot, ref);
      if (srcImgPath !== undefined && srcImgPath !== destImgPath) {
        if (!existsSync(destImgPath)) {
          renameSync(srcImgPath, destImgPath);
        }
      }
      if (existsSync(destImgPath)) {
        movedRefMap.set(ref, `./${imgFileName}`);
        movedRefMap.set(imgFileName, `./${imgFileName}`);
      }
    }

    const targetMdPath = join(targetDir, `${parsedName.locale}.md`);
    if (!existsSync(targetMdPath)) {
      const rewritten = replaceImageReferenceStrings(
        parsedDoc.frontmatter,
        parsedDoc.body,
        movedRefMap,
      );
      if (parsedDoc.healed || rewritten.changed) {
        writeFileSync(
          targetMdPath,
          serializeRecipeMarkdown(parsedDoc.frontmatter, rewritten.body),
          "utf8",
        );
      } else {
        writeFileSync(targetMdPath, rawText, "utf8");
      }
      unlinkSync(flatPath);
      foldedFlatFiles.push(targetMdPath);
    }
  }

  // 2. Normalize locale filenames, convert raw `.png`/`.jpg`/`.jpeg` -> `.webp`, and heal frontmatter
  const recipeDirs = readdirSync(recipesRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const dirEntry of recipeDirs) {
    const slug = dirEntry.name;
    const recipeDir = join(recipesRoot, slug);
    const initialFiles = readdirSync(recipeDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );

    // Skip a legacy shared `images/` directory if it holds no recipe markdown files
    if (
      slug === "images" &&
      !initialFiles.some((f) => f.isFile() && f.name.toLowerCase().endsWith(".md"))
    ) {
      continue;
    }

    // 2a. Normalize locale filenames (`index.md` -> `en.md`, `pt-br.md` -> `pt-BR.md`, etc.)
    for (const fileEntry of initialFiles) {
      if (!fileEntry.isFile()) {
        continue;
      }
      const canonical = canonicalLocaleFilenameInFolder(fileEntry.name, slug);
      if (canonical === undefined || canonical === fileEntry.name) {
        continue;
      }
      const srcMd = join(recipeDir, fileEntry.name);
      const destMd = join(recipeDir, canonical);
      const isCaseOnly = fileEntry.name.toLowerCase() === canonical.toLowerCase();
      if (isCaseOnly || !existsSync(destMd)) {
        safeRenameFile(srcMd, destMd);
        normalizedLocaleFiles.push(destMd);
      }
    }

    // 2b. Convert raw `.png`, `.jpg`, `.jpeg` files inside `content/recipes/<slug>/` to `.webp`
    const imageReplacementMap = new Map<string, string>();
    const afterRenameFiles = readdirSync(recipeDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );

    for (const fileEntry of afterRenameFiles) {
      if (!fileEntry.isFile() || !RAW_IMAGE_EXT_RE.test(fileEntry.name)) {
        continue;
      }
      const srcImgPath = join(recipeDir, fileEntry.name);
      const stem = fileEntry.name.replace(RAW_IMAGE_EXT_RE, "");
      const webpName = `${stem}.webp`;
      const webpPath = join(recipeDir, webpName);

      if (convertImageToWebp(srcImgPath, webpPath, 1400, 82)) {
        unlinkSync(srcImgPath);
        imageReplacementMap.set(fileEntry.name, `./${webpName}`);
        imageReplacementMap.set(`./${fileEntry.name}`, `./${webpName}`);
        convertedImages.push(webpPath);
      }
    }

    // 2c. Heal frontmatter & update `.webp` references in `.md` files ONLY when changes occurred
    const mdFiles = readdirSync(recipeDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const mdEntry of mdFiles) {
      const mdPath = join(recipeDir, mdEntry.name);
      const rawContent = readFileSync(mdPath, "utf8");
      const parsed = parseAndHealRecipeMarkdown(rawContent, slug);
      const preRewriteHash = hashMarkdownBody(parsed.body);

      const rewritten = replaceImageReferenceStrings(
        parsed.frontmatter,
        parsed.body,
        imageReplacementMap,
      );

      if (
        rewritten.changed &&
        parsed.frontmatter["translation_status"] === "auto" &&
        typeof parsed.frontmatter["ai_body_hash"] === "string" &&
        parsed.frontmatter["ai_body_hash"] === preRewriteHash
      ) {
        parsed.frontmatter["ai_body_hash"] = hashMarkdownBody(rewritten.body);
      }

      if (parsed.healed || rewritten.changed) {
        const serialized = serializeRecipeMarkdown(parsed.frontmatter, rewritten.body);
        if (serialized !== rawContent) {
          writeFileSync(mdPath, serialized, "utf8");
          healedMarkdownFiles.push(mdPath);
        }
      }
    }
  }

  return {
    foldedFlatFiles,
    normalizedLocaleFiles,
    convertedImages,
    healedMarkdownFiles,
  };
}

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
    const cleaned = candidate
      .trim()
      .toLowerCase()
      .replace(/^['"#]+|['"]+$/g, "")
      .trim();
    if (cleaned.length > 0 && !seen.has(cleaned)) {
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
        // Strip optional parenthetical descriptions like "breakfast (morning meals)"
        const primaryTag = label.replace(/\s*\([^)]*\)\s*$/, "");
        addTag(primaryTag);
      }
      continue;
    }

    const strippedBullet = line.replace(/^[-*+]\s+/, "");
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

function sanitizeMarkdownImageAlt(rawAlt: string, fallbackTitle: string): string {
  const normalizeText = (val: string): string =>
    val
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

function neutralizeHugoShortcodeTokens(text: string): string {
  return text.replaceAll("{{<", "{ {<").replaceAll("{{%", "{ {%");
}

function isPastedTimerChipLine(trimmed: string): boolean {
  if (/^⏱\uFE0F?$/u.test(trimmed)) {
    return true;
  }
  return /^(?:⏱\uFE0F?\s*)?(?:Start\s+\d[\d\sA-Za-z.,]*\s+timer|Timer\s+für\s+\d[\d\sA-Za-z.,]*\s+starten|Iniciar\s+timer\s+de\s+\d[\d\sA-Za-z.,]*)$/iu.test(
    trimmed,
  );
}

function sanitizeIssueSubsectionText(
  rawText: string,
  redundantLabels: readonly string[],
  fallbackTitle: string,
): string {
  if (rawText.trim().length === 0) {
    return "";
  }

  // 1. Neutralize Hugo shortcode openers so pasted text never fails check-recipes.ts
  let cleaned = neutralizeHugoShortcodeTokens(rawText);

  // 2. Convert any pasted raw HTML <h1>..<h6> headings into ### Markdown subheadings
  cleaned = cleaned.replace(
    /<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/gi,
    (_full, inner: string) =>
      `\n### ${inner
        .replace(/<[^>]+>/g, "")
        .replace(/\s+/g, " ")
        .trim()}\n`,
  );

  // 3. Normalize any remaining raw HTML <img> tags (drop failed private GitHub attachment tokens; convert external URLs to Markdown ![alt](url))
  cleaned = cleaned.replace(/<img\b[^>]*\/?>/gi, (imgTag) => {
    const srcMatch = /\bsrc=["']([^"']+)["']/i.exec(imgTag);
    const src = srcMatch?.[1]?.trim() ?? "";
    if (!/^https?:\/\//i.test(src) || /github\.com\/user-attachments\/assets\//i.test(src)) {
      return "";
    }
    const altMatch = /\balt=["']([^"']*)["']/i.exec(imgTag);
    const safeAlt = sanitizeMarkdownImageAlt(altMatch?.[1] ?? "", fallbackTitle);
    return `![${safeAlt}](${src})`;
  });

  // 4. Normalize Markdown heading levels inside subsections (### or #### under ## section headings) and strip a redundant leading section header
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

function formatIngredientsMarkdown(rawIngredients: string): string {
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
    if (
      trimmed.startsWith("#") ||
      trimmed.startsWith(">") ||
      trimmed.startsWith("![") ||
      trimmed.endsWith(":")
    ) {
      out.push(trimmed.endsWith(":") && !trimmed.startsWith("#") ? `### ${trimmed}` : trimmed);
      continue;
    }
    const bulletMatch = /^[-*+•]\s+(.+)$/.exec(trimmed);
    if (bulletMatch !== null && bulletMatch[1] !== undefined) {
      out.push(`- ${bulletMatch[1]}`);
    } else {
      out.push(`- ${trimmed}`);
    }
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
  if (nextTrimmed.startsWith("#") || /^[-*+]\s+/.test(nextTrimmed)) {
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

function formatInstructionsMarkdown(rawInstructions: string): string {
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
      trimmed.endsWith(":") ||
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
    const numberedMatch = /^\d+[.)]\s+(.+)$/.exec(trimmed);
    if (numberedMatch !== null && numberedMatch[1] !== undefined) {
      out.push(`${stepNumber}. ${numberedMatch[1]}`);
      stepNumber += 1;
    } else {
      out.push(`${stepNumber}. ${trimmed}`);
      stepNumber += 1;
    }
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
    candidate = `${baseSlug}_${suffix}`;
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
  const fallbackTitle = (options.issueTitle ?? process.env["ISSUE_TITLE"] ?? "")
    .replace(/^\[recipe\]:\s*/i, "")
    .trim();

  const title =
    lookupIssueSection(sections, ["recipe title", "title", "name of recipe"]) ||
    fallbackTitle ||
    "Untitled Recipe";

  const author =
    lookupIssueSection(sections, ["your name", "author", "submitted by", "chef"]) ||
    (options.issueAuthor ?? process.env["ISSUE_USER"] ?? "").trim();

  const rawLanguage = lookupIssueSection(sections, ["language", "recipe language", "locale"]);
  const locale = parseLocaleInput(rawLanguage);

  const rawServings = lookupIssueSection(sections, ["servings", "yield", "portions"]);
  const parsedServingsMatch = /(\d+)/.exec(rawServings);
  const servingsNum =
    parsedServingsMatch?.[1] !== undefined
      ? Number.parseInt(parsedServingsMatch[1], 10)
      : undefined;
  const servings =
    servingsNum !== undefined && Number.isFinite(servingsNum) && servingsNum > 0
      ? servingsNum
      : undefined;

  const rawTags = [
    lookupIssueSection(sections, ["tags", "categories", "meal type"]),
    lookupIssueSection(sections, ["extra tags", "additional tags"]),
  ]
    .filter((part) => part.length > 0)
    .join("\n");
  const tags = parseIssueTags(rawTags);

  const description = lookupIssueSection(sections, ["description", "short description", "summary"]);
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

  const fetchFn: FetchLike = options.fetchImpl ?? fetch;
  const extractedImages = extractIssueImages(issueBody);
  const urlToLocal = new Map<string, { readonly localPath: string; readonly alt: string }>();
  const savedImageRelPaths: string[] = [];

  if (extractedImages.length > 0) {
    const tempDir = mkdtempSync(join(tmpdir(), "mowery-recipe-issue-"));
    try {
      let photoIndex = 1;
      for (const img of extractedImages) {
        try {
          // CRITICAL: Never attach Authorization headers when fetching GitHub user-attachments;
          // GitHub redirects to pre-signed S3 URLs that return HTTP 403 if Authorization is sent.
          const response = await fetchFn(img.url, { redirect: "follow" });
          if (!response.ok) {
            console.warn(
              `[sync-content] Warning: failed to download image ${img.url} (HTTP ${response.status})`,
            );
            continue;
          }
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (bytes.byteLength === 0) {
            continue;
          }

          let urlExt = ".img";
          try {
            const parsedUrl = new URL(img.url);
            const candidateExt = extname(parsedUrl.pathname);
            if (candidateExt.length > 0 && candidateExt.length <= 6) {
              urlExt = candidateExt;
            }
          } catch {
            // Keep default extension
          }

          const tmpInputPath = join(tempDir, `upload-${photoIndex}${urlExt}`);
          writeFileSync(tmpInputPath, bytes);

          const webpFilename = `photo-${photoIndex}.webp`;
          const webpDestPath = join(recipeDir, webpFilename);
          if (convertImageToWebp(tmpInputPath, webpDestPath, 1200, 80)) {
            const localRelPath = `./${webpFilename}`;
            const cleanAlt = sanitizeMarkdownImageAlt(img.alt, title);
            urlToLocal.set(img.url, { localPath: localRelPath, alt: cleanAlt });
            savedImageRelPaths.push(localRelPath);
            photoIndex += 1;
          } else {
            console.warn(`[sync-content] Warning: cwebp could not convert image from ${img.url}`);
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`[sync-content] Warning: error downloading image ${img.url}: ${msg}`);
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

function stripJsonCodeFence(rawText: string): string {
  const trimmed = rawText.trim();
  const match = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed);
  return match?.[1] !== undefined ? match[1].trim() : trimmed;
}

async function callGeminiRecipeTranslation(
  req: TranslationRequest,
  apiKey: string,
  model: string,
  fetchFn: FetchLike,
): Promise<TranslationPayload> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const sourceLabel = LOCALE_LANGUAGE_LABELS[req.sourceLocale];
  const targetLabel = LOCALE_LANGUAGE_LABELS[req.targetLocale];

  const systemPrompt = [
    `You are an expert multilingual culinary translator translating family cookbook recipes from ${sourceLabel} into natural, idiomatic ${targetLabel}.`,
    "Rules:",
    "1. Preserve every Markdown heading (#, ##, ###), bullet list (- ), numbered step (1. ), blockquote (>), and link.",
    "2. Preserve every relative image path and URL character-for-character (for example ./photo-1.webp, ./banana_bread_laura.webp, /recipes/banana_bread_matt/). Never rename image filenames.",
    "3. Keep exact ingredient quantities, fractions (1/2, ½, 1 ¾), ranges (30-40), and temperature numbers unchanged. Translate unit words and ingredient names naturally. If the source has a bare Fahrenheit preheat like 'Preheat oven to 325', include explicit '325°F' in the translation.",
    "4. If the source description is empty, return an empty string for description.",
  ].join("\n");

  const userPayload = JSON.stringify(
    {
      sourceLocale: req.sourceLocale,
      targetLocale: req.targetLocale,
      title: req.title,
      description: req.description,
      markdownBody: req.markdownBody,
    },
    null,
    2,
  );

  const response = await fetchFn(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: systemPrompt }],
      },
      contents: [
        {
          role: "user",
          parts: [{ text: userPayload }],
        },
      ],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: "application/json",
        responseSchema: {
          type: "OBJECT",
          properties: {
            title: { type: "STRING" },
            description: { type: "STRING" },
            markdownBody: { type: "STRING" },
          },
          required: ["title", "description", "markdownBody"],
        },
      },
    }),
  });

  if (!response.ok) {
    const errorSnippet = (await response.text()).slice(0, 300);
    throw new Error(`Gemini API HTTP ${response.status}: ${errorSnippet}`);
  }

  const json: unknown = await response.json();
  if (!isPlainRecord(json)) {
    throw new Error("Gemini API returned a non-object JSON payload.");
  }

  const candidates = json["candidates"];
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw new Error("Gemini API returned zero candidates.");
  }

  const firstCandidate = candidates[0];
  if (!isPlainRecord(firstCandidate) || !isPlainRecord(firstCandidate["content"])) {
    throw new Error("Gemini API candidate missing content.");
  }

  const parts = firstCandidate["content"]["parts"];
  if (!Array.isArray(parts)) {
    throw new Error("Gemini API candidate content missing parts.");
  }

  let jsonText: string | undefined;
  for (const part of parts) {
    if (isPlainRecord(part) && part["thought"] !== true && typeof part["text"] === "string") {
      jsonText = part["text"];
      break;
    }
  }

  if (jsonText === undefined) {
    throw new Error("Gemini API response contained no text output part.");
  }

  const parsedOutput: unknown = JSON.parse(stripJsonCodeFence(jsonText));
  if (
    !isPlainRecord(parsedOutput) ||
    typeof parsedOutput["title"] !== "string" ||
    typeof parsedOutput["markdownBody"] !== "string"
  ) {
    throw new Error("Gemini API JSON output did not match expected translation schema.");
  }

  const descriptionOut =
    typeof parsedOutput["description"] === "string" ? parsedOutput["description"] : "";

  return {
    title: parsedOutput["title"],
    description: descriptionOut,
    markdownBody: parsedOutput["markdownBody"],
  };
}

interface ExistingLocaleDoc {
  readonly locale: Locale;
  readonly filePath: string;
  readonly frontmatter: FrontmatterRecord;
  readonly body: string;
  readonly bodyHash: string;
  readonly isHuman: boolean;
}

export async function translateRecipes(
  recipesRoot: string,
  options?: TranslateRecipesOptions,
): Promise<TranslateSummary> {
  const promotedToHuman: string[] = [];
  const translatedFiles: string[] = [];
  const warnings: string[] = [];

  if (!existsSync(recipesRoot)) {
    return { promotedToHuman, translatedFiles, warnings };
  }

  const noTranslate = options?.noTranslate === true;
  const apiKey = (options?.apiKey ?? process.env["GEMINI_API_KEY"] ?? "").trim();
  const model =
    (options?.model ?? process.env["GEMINI_MODEL"] ?? "").trim() || DEFAULT_GEMINI_MODEL;
  const fetchFn: FetchLike = options?.fetchImpl ?? fetch;

  const customTranslator = options?.translator;
  const canTranslate = !noTranslate && (customTranslator !== undefined || apiKey.length > 0);

  const translatorFn: RecipeTranslatorFn | undefined = canTranslate
    ? (customTranslator ??
      ((req: TranslationRequest) => callGeminiRecipeTranslation(req, apiKey, model, fetchFn)))
    : undefined;

  const recipeDirs = readdirSync(recipesRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const dirEntry of recipeDirs) {
    const slug = dirEntry.name;
    const recipeDir = join(recipesRoot, slug);
    const docsByLocale = new Map<Locale, ExistingLocaleDoc>();

    // 1. Inspect every existing `<locale>.md` and enforce the Human-Override Invariant first
    for (const locale of LOCALES) {
      const filePath = join(recipeDir, `${locale}.md`);
      if (!existsSync(filePath)) {
        continue;
      }

      const rawText = readFileSync(filePath, "utf8");
      const parsed = parseAndHealRecipeMarkdown(rawText, slug);
      const currentHash = hashMarkdownBody(parsed.body);

      const rawStatus = parsed.frontmatter["translation_status"];
      const status: TranslationStatus | undefined = isTranslationStatus(rawStatus)
        ? rawStatus
        : undefined;
      const aiBodyHash =
        typeof parsed.frontmatter["ai_body_hash"] === "string"
          ? parsed.frontmatter["ai_body_hash"].trim()
          : undefined;

      if (status === "human" || status === undefined) {
        docsByLocale.set(locale, {
          locale,
          filePath,
          frontmatter: parsed.frontmatter,
          body: parsed.body,
          bodyHash: currentHash,
          isHuman: true,
        });
        continue;
      }

      // Status is "auto" or "fallback": check if ai_body_hash is missing or body was modified by a human
      if (aiBodyHash === undefined || aiBodyHash.length === 0 || currentHash !== aiBodyHash) {
        const promotedFm: FrontmatterRecord = {};
        for (const [key, val] of Object.entries(parsed.frontmatter)) {
          if (key !== "ai_body_hash" && key !== "source_body_hash" && key !== "translated_from") {
            promotedFm[key] = val;
          }
        }
        promotedFm["translation_status"] = "human";

        writeFileSync(filePath, serializeRecipeMarkdown(promotedFm, parsed.body), "utf8");
        promotedToHuman.push(filePath);

        docsByLocale.set(locale, {
          locale,
          filePath,
          frontmatter: promotedFm,
          body: parsed.body,
          bodyHash: currentHash,
          isHuman: true,
        });
        continue;
      }

      docsByLocale.set(locale, {
        locale,
        filePath,
        frontmatter: parsed.frontmatter,
        body: parsed.body,
        bodyHash: currentHash,
        isHuman: false,
      });
    }

    // 2. Pick best human source file in priority order: en -> de -> pt-BR
    let sourceDoc: ExistingLocaleDoc | undefined;
    for (const candidateLocale of LOCALES) {
      const doc = docsByLocale.get(candidateLocale);
      if (doc?.isHuman) {
        sourceDoc = doc;
        break;
      }
    }

    if (sourceDoc === undefined || translatorFn === undefined) {
      continue;
    }

    const currentSourceHash = sourceDoc.bodyHash;
    const sourceTitle =
      typeof sourceDoc.frontmatter["title"] === "string" &&
      sourceDoc.frontmatter["title"].trim().length > 0
        ? sourceDoc.frontmatter["title"].trim()
        : titleCaseFromSlug(slug);
    const sourceDescription =
      typeof sourceDoc.frontmatter["description"] === "string"
        ? sourceDoc.frontmatter["description"].trim()
        : "";

    // 3. Translate missing or stale untouched "auto" target locales
    for (const targetLocale of LOCALES) {
      if (targetLocale === sourceDoc.locale) {
        continue;
      }

      const existingTarget = docsByLocale.get(targetLocale);
      if (existingTarget !== undefined) {
        if (existingTarget.isHuman) {
          continue;
        }
        const existingStatus = existingTarget.frontmatter["translation_status"];
        const existingSourceHash = existingTarget.frontmatter["source_body_hash"];
        const existingFrom = existingTarget.frontmatter["translated_from"];
        if (
          existingStatus === "auto" &&
          existingSourceHash === currentSourceHash &&
          (!isLocale(existingFrom) || existingFrom === sourceDoc.locale)
        ) {
          continue;
        }
      }

      try {
        const translated = await translatorFn({
          slug,
          sourceLocale: sourceDoc.locale,
          targetLocale,
          title: sourceTitle,
          description: sourceDescription,
          markdownBody: sourceDoc.body.trim(),
        });

        const rawTranslatedBody = translated.markdownBody.replace(/\r\n/g, "\n").trim();
        if (rawTranslatedBody.length === 0) {
          throw new Error("Translated markdownBody was empty.");
        }

        // Repair any hallucinated/translated local image paths & neutralize Hugo shortcode tokens
        const sourceLocalRefs: string[] = [];
        for (const m of sourceDoc.body.matchAll(/!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
          const ref = m[1];
          if (ref !== undefined && !/^https?:\/\//i.test(ref) && !ref.startsWith("/")) {
            sourceLocalRefs.push(ref);
          }
        }
        let localImgIdx = 0;
        const cleanTranslatedBody = neutralizeHugoShortcodeTokens(rawTranslatedBody)
          .replace(
            /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
            (_full, rawAlt: string, rawRef: string) => {
              const safeAlt = sanitizeMarkdownImageAlt(rawAlt, translated.title || sourceTitle);
              if (/^https?:\/\//i.test(rawRef) || rawRef.startsWith("/")) {
                return `![${safeAlt}](${rawRef})`;
              }
              const idx = localImgIdx;
              localImgIdx += 1;
              const cleanDiskName = rawRef.replace(/^\.\//, "");
              if (sourceLocalRefs.includes(rawRef) || existsSync(join(recipeDir, cleanDiskName))) {
                return `![${safeAlt}](${rawRef})`;
              }
              const fallbackRef = sourceLocalRefs[idx] ?? sourceLocalRefs[0];
              return fallbackRef !== undefined ? `![${safeAlt}](${fallbackRef})` : "";
            },
          )
          .trim();

        const translatedTitle = translated.title.trim() || sourceTitle;
        const translatedDesc = (translated.description ?? "").trim();

        const targetFm: FrontmatterRecord = {
          title: translatedTitle,
          ...(sourceDoc.frontmatter["author"] !== undefined
            ? { author: sourceDoc.frontmatter["author"] }
            : {}),
          ...(sourceDoc.frontmatter["date"] !== undefined
            ? { date: sourceDoc.frontmatter["date"] }
            : {}),
          ...(translatedDesc.length > 0 ? { description: translatedDesc } : {}),
          ...(sourceDoc.frontmatter["servings"] !== undefined
            ? { servings: sourceDoc.frontmatter["servings"] }
            : {}),
          ...(sourceDoc.frontmatter["tags"] !== undefined
            ? { tags: sourceDoc.frontmatter["tags"] }
            : {}),
          ...(sourceDoc.frontmatter["images"] !== undefined
            ? { images: sourceDoc.frontmatter["images"] }
            : {}),
          ...(sourceDoc.frontmatter["featured_image"] !== undefined
            ? { featured_image: sourceDoc.frontmatter["featured_image"] }
            : {}),
          translation_status: "auto",
          translated_from: sourceDoc.locale,
          source_body_hash: currentSourceHash,
          ai_body_hash: hashMarkdownBody(cleanTranslatedBody),
        };

        const targetPath = join(recipeDir, `${targetLocale}.md`);
        writeFileSync(targetPath, serializeRecipeMarkdown(targetFm, cleanTranslatedBody), "utf8");
        translatedFiles.push(targetPath);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        const warning = `[sync-content] Warning: translation skipped for ${slug}/${targetLocale}.md (${message})`;
        console.warn(warning);
        warnings.push(warning);
      }
    }
  }

  return {
    promotedToHuman,
    translatedFiles,
    warnings,
  };
}

interface CliArgs {
  readonly recipesRoot: string;
  readonly noTranslate: boolean;
}

function parseCliArgs(argv: readonly string[]): CliArgs {
  let recipesRoot = join(process.cwd(), "content", "recipes");
  let noTranslate = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) {
      continue;
    }
    if (arg === "--no-translate") {
      noTranslate = true;
    } else if (arg === "--recipes-dir") {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        recipesRoot = resolve(next);
        i += 1;
      }
    } else if (arg.startsWith("--recipes-dir=")) {
      recipesRoot = resolve(arg.slice("--recipes-dir=".length));
    }
  }

  return { recipesRoot, noTranslate };
}

async function runCli(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));

  const healResult = await healRecipesDirectory(args.recipesRoot);
  if (
    healResult.foldedFlatFiles.length > 0 ||
    healResult.normalizedLocaleFiles.length > 0 ||
    healResult.convertedImages.length > 0 ||
    healResult.healedMarkdownFiles.length > 0
  ) {
    console.log(
      `[sync-content] Healed recipes: folded=${healResult.foldedFlatFiles.length}, renamed=${healResult.normalizedLocaleFiles.length}, webp=${healResult.convertedImages.length}, frontmatter=${healResult.healedMarkdownFiles.length}`,
    );
  }

  const issueBody = process.env["ISSUE_BODY"] ?? "";
  if (issueBody.trim().length > 0) {
    const ghOutput = process.env["GITHUB_OUTPUT"];
    const ingested = await ingestRecipeIssue({
      recipesRoot: args.recipesRoot,
      ...(ghOutput !== undefined ? { githubOutputPath: ghOutput } : {}),
    });
    console.log(
      `[sync-content] Ingested recipe issue -> ${ingested.slug}/${ingested.locale}.md (${ingested.liveUrl})`,
    );
  }

  const translateResult = await translateRecipes(args.recipesRoot, {
    noTranslate: args.noTranslate,
  });
  if (
    translateResult.promotedToHuman.length > 0 ||
    translateResult.translatedFiles.length > 0 ||
    translateResult.warnings.length > 0
  ) {
    console.log(
      `[sync-content] Translations: promotedToHuman=${translateResult.promotedToHuman.length}, translated=${translateResult.translatedFiles.length}, warnings=${translateResult.warnings.length}`,
    );
  }
}

if (import.meta.main) {
  await runCli();
}
