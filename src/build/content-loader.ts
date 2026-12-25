import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { UI_STRINGS, normalizeSearchText, recipeUrl } from "../shared/i18n.ts";
import {
  LOCALES,
  type Locale,
  type RecipeFrontmatter,
  type TranslationStatus,
} from "../shared/types.ts";
import { type PreparedImageVariant, getOrCreateImageVariant } from "./image-dimensions.ts";
import {
  type RenderedRecipeMarkdown,
  renderRecipeMarkdown,
  resolveRecipeImageSrc,
} from "./markdown.ts";

export interface LoadedLocaleRecipe {
  readonly slug: string;
  readonly locale: Locale;
  readonly sourceLocale: Locale;
  readonly fileExistsOnDisk: boolean;
  readonly diskFileName: string;
  readonly frontmatter: RecipeFrontmatter;
  readonly markdownBody: string;
  readonly htmlBody: string;
  readonly plainText: string;
  readonly description: string;
  readonly heroImage?: string;
  readonly localHeroImagePath?: string;
  readonly heroImageVariant?: PreparedImageVariant;
  readonly schemaIngredients: readonly string[];
  readonly schemaInstructions: readonly string[];
  readonly searchText: string;
  readonly url: string;
  readonly editUrl: string;
}

export interface LoadedRecipeGroup {
  readonly slug: string;
  readonly folderPath: string;
  readonly colocatedImages: readonly string[];
  readonly imageVariants: readonly PreparedImageVariant[];
  readonly byLocale: Readonly<Record<Locale, LoadedLocaleRecipe>>;
}

const GITHUB_REPO = "jermowery/jermowery.github.io";

function humanizeSlug(slug: string): string {
  return slug.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function normalizeFrontmatterBlock(rawYaml: string): string {
  const lines = rawYaml
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\+\s?/, ""));

  // Detect if all non-empty lines share unnecessary leading spaces
  const nonEmpty = lines.filter((l) => l.trim() !== "");
  if (nonEmpty.length === 0) {
    return "";
  }

  // If the first key is indented (e.g. 4 spaces) while another root key is indented 2 spaces,
  // normalize root "key:" lines that aren't list items ("- ") to column 0.
  const firstLineIndent = /^(\s*)/.exec(nonEmpty[0] ?? "")?.[1]?.length ?? 0;
  if (firstLineIndent > 0) {
    return lines
      .map((line) => {
        const trimmed = line.trimStart();
        if (trimmed === "" || trimmed.startsWith("#")) {
          return "";
        }
        if (trimmed.startsWith("-")) {
          return `  ${trimmed}`;
        }
        if (/^[A-Za-z_][A-Za-z0-9_-]*\s*:/.test(trimmed)) {
          return trimmed;
        }
        return line.slice(Math.min(firstLineIndent, line.length - trimmed.length));
      })
      .join("\n");
  }

  return lines.join("\n");
}

export function splitMarkdownFrontmatter(rawContent: string): {
  readonly rawYaml: string;
  readonly body: string;
} {
  const cleaned = rawContent.replace(/^\uFEFF/, "");
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(cleaned);
  if (match === null) {
    return { rawYaml: "", body: cleaned.trim() };
  }
  return {
    rawYaml: match[1] ?? "",
    body: (match[2] ?? "").trim(),
  };
}

function asString(val: unknown): string | undefined {
  if (typeof val === "string" && val.trim() !== "") {
    return val.trim();
  }
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return val.toISOString().slice(0, 10);
  }
  if (typeof val === "number" && Number.isFinite(val)) {
    return String(val);
  }
  return undefined;
}

function asStringArray(val: unknown): readonly string[] {
  if (Array.isArray(val)) {
    return val.map((item) => asString(item)).filter((item): item is string => item !== undefined);
  }
  if (typeof val === "string" && val.trim() !== "") {
    return val
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function asPositiveNumber(val: unknown): number | undefined {
  if (typeof val === "number" && Number.isFinite(val) && val > 0) {
    return val;
  }
  if (typeof val === "string" && val.trim() !== "") {
    const parsed = Number.parseFloat(val.trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return undefined;
}

function asLocale(val: unknown): Locale | undefined {
  if (typeof val !== "string") {
    return undefined;
  }
  const lower = val.trim().toLowerCase();
  if (lower === "en") {
    return "en";
  }
  if (lower === "de") {
    return "de";
  }
  if (lower === "pt-br" || lower === "pt") {
    return "pt-BR";
  }
  return undefined;
}

function asTranslationStatus(val: unknown): TranslationStatus {
  if (val === "auto" || val === "fallback" || val === "human") {
    return val;
  }
  return "human";
}

export function parseRecipeFrontmatter(
  slug: string,
  rawYaml: string,
  fallbackTitle?: string,
): RecipeFrontmatter {
  let parsedObj: Record<string, unknown> = {};
  const normalizedYaml = normalizeFrontmatterBlock(rawYaml);
  if (normalizedYaml.trim() !== "") {
    try {
      const raw = Bun.YAML.parse(normalizedYaml);
      if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
        parsedObj = raw as Record<string, unknown>;
      }
    } catch {
      // Forgiving fallback if YAML has syntax mistakes
      parsedObj = {};
    }
  }

  const title = asString(parsedObj["title"]) ?? fallbackTitle ?? humanizeSlug(slug);
  const author = asString(parsedObj["author"]);
  const date = asString(parsedObj["date"]);
  const description = asString(parsedObj["description"]);
  const servings = asPositiveNumber(parsedObj["servings"]);
  const tags = asStringArray(parsedObj["tags"]).map((t) => t.toLowerCase());
  const images = asStringArray(parsedObj["images"]);
  const featuredImage = asString(parsedObj["featured_image"]);
  const translationStatus = asTranslationStatus(parsedObj["translation_status"]);
  const translatedFrom = asLocale(parsedObj["translated_from"]);
  const sourceBodyHash = asString(parsedObj["source_body_hash"]);
  const aiBodyHash = asString(parsedObj["ai_body_hash"]);

  return {
    title,
    ...(author !== undefined ? { author } : {}),
    ...(date !== undefined ? { date } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(servings !== undefined ? { servings } : {}),
    tags,
    images,
    ...(featuredImage !== undefined ? { featuredImage } : {}),
    translationStatus,
    ...(translatedFrom !== undefined ? { translatedFrom } : {}),
    ...(sourceBodyHash !== undefined ? { sourceBodyHash } : {}),
    ...(aiBodyHash !== undefined ? { aiBodyHash } : {}),
  };
}

function matchLocaleFromFilename(fileName: string): Locale | undefined {
  const lower = fileName.toLowerCase();
  if (lower === "en.md" || lower === "index.md" || lower === "index.en.md") {
    return "en";
  }
  if (lower === "de.md" || lower === "index.de.md") {
    return "de";
  }
  if (lower === "pt-br.md" || lower === "index.pt-br.md" || lower === "pt.md") {
    return "pt-BR";
  }
  return undefined;
}

function buildSynthesizedDescription(
  locale: Locale,
  frontmatter: RecipeFrontmatter,
  firstParagraphText: string | undefined,
  ingredientCount: number,
): string {
  if (frontmatter.description !== undefined && frontmatter.description !== "") {
    return frontmatter.description;
  }
  if (firstParagraphText !== undefined && firstParagraphText.length >= 12) {
    return firstParagraphText.length > 155
      ? `${firstParagraphText.slice(0, 152).trimEnd()}...`
      : firstParagraphText;
  }

  const strings = UI_STRINGS[locale];
  const parts: string[] = [];
  if (frontmatter.tags.length > 0) {
    const capitalizedTags = frontmatter.tags
      .slice(0, 2)
      .map((t) => `${t.charAt(0).toUpperCase()}${t.slice(1)}`);
    parts.push(capitalizedTags.join(", "));
  }
  if (ingredientCount > 0) {
    const ingWord =
      locale === "de"
        ? ingredientCount === 1
          ? "Zutat"
          : "Zutaten"
        : locale === "pt-BR"
          ? ingredientCount === 1
            ? "ingrediente"
            : "ingredientes"
          : ingredientCount === 1
            ? "ingredient"
            : "ingredients";
    parts.push(`${ingredientCount} ${ingWord}`);
  }
  return parts.length > 0 ? parts.join(" · ") : strings.siteTagline;
}

export function loadAllRecipes(
  recipesRoot: string,
  imageCacheDir?: string,
): readonly LoadedRecipeGroup[] {
  const entries = readdirSync(recipesRoot).sort((a, b) => a.localeCompare(b));
  const groups: LoadedRecipeGroup[] = [];

  for (const slug of entries) {
    if (slug.startsWith(".") || slug.startsWith("_")) {
      continue;
    }
    const folderPath = join(recipesRoot, slug);
    if (!statSync(folderPath).isDirectory()) {
      continue;
    }

    const files = readdirSync(folderPath).sort((a, b) => a.localeCompare(b));
    const colocatedImages = files.filter((f) => /\.(?:webp|png|jpe?g)$/i.test(f));
    const variantsByFile = new Map<string, PreparedImageVariant>();
    for (const imgFile of colocatedImages) {
      const v = getOrCreateImageVariant({
        srcPath: join(folderPath, imgFile),
        slug,
        imgFileName: imgFile,
        ...(imageCacheDir !== undefined ? { cacheDir: imageCacheDir } : {}),
      });
      if (v !== undefined) {
        variantsByFile.set(imgFile, v);
      }
    }

    const localeFileMap = new Map<Locale, string>();
    for (const file of files) {
      if (!file.endsWith(".md")) {
        continue;
      }
      const loc = matchLocaleFromFilename(file);
      if (loc !== undefined) {
        localeFileMap.set(loc, file);
      }
    }

    const primarySourceLocale: Locale | undefined =
      (localeFileMap.has("en") ? "en" : undefined) ??
      (localeFileMap.has("de") ? "de" : undefined) ??
      (localeFileMap.has("pt-BR") ? "pt-BR" : undefined);

    if (primarySourceLocale === undefined) {
      continue;
    }

    const parsedRawByLocale = new Map<
      Locale,
      {
        readonly diskFileName: string;
        readonly frontmatter: RecipeFrontmatter;
        readonly markdownBody: string;
        readonly rendered: RenderedRecipeMarkdown;
      }
    >();

    for (const [loc, diskFile] of localeFileMap.entries()) {
      const rawText = readFileSync(join(folderPath, diskFile), "utf8");
      const { rawYaml, body } = splitMarkdownFrontmatter(rawText);
      const rendered = renderRecipeMarkdown(slug, body, folderPath);
      const fm = parseRecipeFrontmatter(slug, rawYaml, rendered.firstHeadingTitle);
      parsedRawByLocale.set(loc, {
        diskFileName: diskFile,
        frontmatter: fm,
        markdownBody: body,
        rendered,
      });
    }

    const primaryData = parsedRawByLocale.get(primarySourceLocale);
    if (primaryData === undefined) {
      continue;
    }

    const resolvedLocales: Partial<Record<Locale, LoadedLocaleRecipe>> = {};

    for (const targetLocale of LOCALES) {
      const existing = parsedRawByLocale.get(targetLocale);
      const fileExistsOnDisk = existing !== undefined;
      const activeSource = existing ?? primaryData;
      const sourceLocale = existing !== undefined ? targetLocale : primarySourceLocale;

      // Reuse already-rendered Markdown (no redundant double render per locale)
      const rendered = activeSource.rendered;

      const frontmatter: RecipeFrontmatter =
        existing !== undefined
          ? existing.frontmatter
          : {
              ...primaryData.frontmatter,
              translationStatus: "fallback",
              translatedFrom: primarySourceLocale,
            };

      // Hero image priority: featuredImage -> frontmatter.images[0] -> rendered.inlineImages[0] -> first colocated image
      const rawHero =
        frontmatter.featuredImage ??
        frontmatter.images[0] ??
        rendered.inlineImages[0] ??
        (colocatedImages[0] !== undefined ? `./${colocatedImages[0]}` : undefined);

      const heroImageRaw = rawHero !== undefined ? resolveRecipeImageSrc(slug, rawHero) : "";
      const heroImage = heroImageRaw !== "" ? heroImageRaw : undefined;

      let localHeroImagePath: string | undefined;
      let heroImageVariant: PreparedImageVariant | undefined;
      if (heroImage?.startsWith(`/recipes/${slug}/`)) {
        const imgFile = heroImage.slice(`/recipes/${slug}/`.length);
        if (colocatedImages.includes(imgFile)) {
          localHeroImagePath = join(folderPath, imgFile);
          heroImageVariant = variantsByFile.get(imgFile);
        }
      }

      const description = buildSynthesizedDescription(
        targetLocale,
        frontmatter,
        rendered.firstParagraphText,
        rendered.schemaIngredients.length,
      );

      const canonicalFileName = `${targetLocale}.md`;
      const editUrl = fileExistsOnDisk
        ? `https://github.com/${GITHUB_REPO}/edit/main/content/recipes/${slug}/${existing.diskFileName}`
        : `https://github.com/${GITHUB_REPO}/new/main/content/recipes/${slug}?filename=${encodeURIComponent(canonicalFileName)}`;

      const searchText = normalizeSearchText(
        [
          frontmatter.title,
          frontmatter.author ?? "",
          description,
          frontmatter.tags.join(" "),
          rendered.plainText,
        ].join(" "),
      );

      resolvedLocales[targetLocale] = {
        slug,
        locale: targetLocale,
        sourceLocale,
        fileExistsOnDisk,
        diskFileName: existing?.diskFileName ?? canonicalFileName,
        frontmatter,
        markdownBody: activeSource.markdownBody,
        htmlBody: rendered.html,
        plainText: rendered.plainText,
        description,
        ...(heroImage !== undefined ? { heroImage } : {}),
        ...(localHeroImagePath !== undefined ? { localHeroImagePath } : {}),
        ...(heroImageVariant !== undefined ? { heroImageVariant } : {}),
        schemaIngredients: rendered.schemaIngredients,
        schemaInstructions: rendered.schemaInstructions,
        searchText,
        url: recipeUrl(slug, targetLocale),
        editUrl,
      };
    }

    const enEntry = resolvedLocales.en;
    const deEntry = resolvedLocales.de;
    const ptEntry = resolvedLocales["pt-BR"];
    if (enEntry !== undefined && deEntry !== undefined && ptEntry !== undefined) {
      groups.push({
        slug,
        folderPath,
        colocatedImages,
        imageVariants: [...variantsByFile.values()],
        byLocale: {
          en: enEntry,
          de: deEntry,
          "pt-BR": ptEntry,
        },
      });
    }
  }

  // Sort alphabetically by English title for predictable browsing
  return groups.sort((a, b) =>
    a.byLocale.en.frontmatter.title.localeCompare(b.byLocale.en.frontmatter.title),
  );
}
