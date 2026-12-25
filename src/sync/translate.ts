import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOCALES, type Locale, type TranslationStatus } from "../shared/types.ts";
import {
  isSafeMarkdownUrl,
  sanitizeMarkdownHtmlAndUrls,
  sanitizeMarkdownImageAlt,
  sanitizeSingleLineText,
} from "./issue.ts";
import type { FetchLike } from "./media.ts";
import {
  type FrontmatterRecord,
  extractFrontmatterString,
  hashRecipeContent,
  isLocale,
  isPlainRecord,
  isTranslationStatus,
  matchesRecipeContentHash,
  parseAndHealRecipeMarkdown,
  serializeRecipeMarkdown,
  titleCaseFromSlug,
} from "./yaml.ts";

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
  readonly timeoutMs?: number | undefined;
}

export interface TranslateSummary {
  readonly promotedToHuman: readonly string[];
  readonly translatedFiles: readonly string[];
  readonly warnings: readonly string[];
}

const DEFAULT_GEMINI_MODEL = "gemini-helium";
const DEFAULT_GEMINI_TIMEOUT_MS = 30_000;

const LOCALE_LANGUAGE_LABELS: Readonly<Record<Locale, string>> = {
  en: "English",
  de: "German (Deutsch)",
  "pt-BR": "Brazilian Portuguese (Português do Brasil)",
};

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
  timeoutMs: number,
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
    "5. Output plain Markdown only — never emit raw HTML tags, scripts, iframes, or javascript:/data: URLs.",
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
    signal: AbortSignal.timeout(timeoutMs),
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
  readonly title: string;
  readonly description: string;
  readonly body: string;
  readonly contentHashV2: string;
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
  const timeoutMs = options?.timeoutMs ?? DEFAULT_GEMINI_TIMEOUT_MS;

  const customTranslator = options?.translator;
  const canTranslate = !noTranslate && (customTranslator !== undefined || apiKey.length > 0);

  const translatorFn: RecipeTranslatorFn | undefined = canTranslate
    ? (customTranslator ??
      ((req: TranslationRequest) =>
        callGeminiRecipeTranslation(req, apiKey, model, fetchFn, timeoutMs)))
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
      const docTitle = extractFrontmatterString(parsed.frontmatter, "title");
      const docDescription = extractFrontmatterString(parsed.frontmatter, "description");
      const contentHashV2 = hashRecipeContent(docTitle, docDescription, parsed.body);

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
          title: docTitle,
          description: docDescription,
          body: parsed.body,
          contentHashV2,
          isHuman: true,
        });
        continue;
      }

      // Status is "auto" or "fallback": check v2 frontmatter-aware hash OR legacy body-only hash
      if (
        aiBodyHash === undefined ||
        aiBodyHash.length === 0 ||
        !matchesRecipeContentHash(aiBodyHash, docTitle, docDescription, parsed.body)
      ) {
        if (parsed.lossy) {
          warnings.push(
            `[sync-content] Warning: refusing to overwrite ${slug}/${locale}.md during human promotion due to lossy YAML salvage.`,
          );
          docsByLocale.set(locale, {
            locale,
            filePath,
            frontmatter: parsed.frontmatter,
            title: docTitle,
            description: docDescription,
            body: parsed.body,
            contentHashV2,
            isHuman: true,
          });
          continue;
        }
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
          title: docTitle,
          description: docDescription,
          body: parsed.body,
          contentHashV2,
          isHuman: true,
        });
        continue;
      }

      docsByLocale.set(locale, {
        locale,
        filePath,
        frontmatter: parsed.frontmatter,
        title: docTitle,
        description: docDescription,
        body: parsed.body,
        contentHashV2,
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

    const sourceTitle = sourceDoc.title.length > 0 ? sourceDoc.title : titleCaseFromSlug(slug);
    const sourceDescription = sourceDoc.description;
    const currentSourceHash = hashRecipeContent(sourceTitle, sourceDescription, sourceDoc.body);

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
        const existingSourceHash =
          typeof existingTarget.frontmatter["source_body_hash"] === "string"
            ? existingTarget.frontmatter["source_body_hash"].trim()
            : "";
        const existingFrom = existingTarget.frontmatter["translated_from"];
        if (
          existingStatus === "auto" &&
          matchesRecipeContentHash(
            existingSourceHash,
            sourceTitle,
            sourceDescription,
            sourceDoc.body,
          ) &&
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

        const translatedTitle = sanitizeSingleLineText(translated.title) || sourceTitle;
        const translatedDesc = sanitizeSingleLineText(translated.description ?? "");

        const rawTranslatedBody = translated.markdownBody.replace(/\r\n/g, "\n").trim();
        if (rawTranslatedBody.length === 0) {
          throw new Error("Translated markdownBody was empty.");
        }

        // Repair any hallucinated/translated local image paths BEFORE sanitizing HTML/URLs
        const sourceLocalRefs: string[] = [];
        for (const m of sourceDoc.body.matchAll(/!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
          const ref = m[1];
          if (
            ref !== undefined &&
            !/^https?:\/\//i.test(ref) &&
            !ref.startsWith("/") &&
            !ref.includes("..") &&
            isSafeMarkdownUrl(ref)
          ) {
            sourceLocalRefs.push(ref);
          }
        }
        let localImgIdx = 0;
        const sanitizedBody = sanitizeMarkdownHtmlAndUrls(rawTranslatedBody, translatedTitle)
          .replace(
            /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
            (_full, rawAlt: string, rawRef: string) => {
              if (!isSafeMarkdownUrl(rawRef)) {
                return "";
              }
              const safeAlt = sanitizeMarkdownImageAlt(rawAlt, translatedTitle);
              if (/^https?:\/\//i.test(rawRef) || rawRef.startsWith("/")) {
                return `![${safeAlt}](${rawRef})`;
              }
              const idx = localImgIdx;
              localImgIdx += 1;
              const cleanDiskName = rawRef.replace(/^\.\//, "");
              if (
                sourceLocalRefs.includes(rawRef) ||
                (!cleanDiskName.includes("..") && existsSync(join(recipeDir, cleanDiskName)))
              ) {
                return `![${safeAlt}](${rawRef})`;
              }
              const fallbackRef = sourceLocalRefs[idx] ?? sourceLocalRefs[0];
              return fallbackRef !== undefined ? `![${safeAlt}](${fallbackRef})` : "";
            },
          )
          .trim();

        if (sanitizedBody.length === 0) {
          throw new Error("Translated markdownBody was empty after sanitization.");
        }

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
          ai_body_hash: hashRecipeContent(translatedTitle, translatedDesc, sanitizedBody),
        };

        const targetPath = join(recipeDir, `${targetLocale}.md`);
        writeFileSync(targetPath, serializeRecipeMarkdown(targetFm, sanitizedBody), "utf8");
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
