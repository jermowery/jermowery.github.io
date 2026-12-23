import { join } from "node:path";
import {
  annotateIngredientListItemHtml,
  annotateTemperaturesInHtml,
  escapeHtml,
  isNonIngredientHeading,
  stripHtmlTags,
} from "../shared/recipe-parser.ts";
import { getOrCreateImageVariant } from "./image-dimensions.ts";

export interface RenderedRecipeMarkdown {
  readonly html: string;
  readonly plainText: string;
  readonly firstParagraphText?: string;
  readonly firstHeadingTitle?: string;
  readonly inlineImages: readonly string[];
  readonly schemaIngredients: readonly string[];
  readonly schemaInstructions: readonly string[];
}

export function resolveRecipeImageSrc(slug: string, rawSrc: string): string {
  const trimmed = rawSrc.trim();
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith("/")) {
    return trimmed;
  }
  const cleanName = trimmed.replace(/^\.\//, "").replace(/^\.\.\/images\//, "");
  return `/recipes/${slug}/${cleanName}`;
}

function slugifyHeadingId(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function isExplicitIngredientsHeading(headingText: string): boolean {
  const lower = headingText.trim().toLowerCase();
  return (
    lower.includes("ingredient") ||
    lower.includes("zutat") ||
    lower.includes("ingrediente") ||
    lower.includes("marinade") ||
    lower.includes("frosting") ||
    lower.includes("crust") ||
    lower.includes("filling") ||
    lower.includes("dough") ||
    lower.includes("topping") ||
    lower.includes("bowl mix")
  );
}

function normalizeRenderedRecipeBodyHtml(html: string, fallbackAlt: string): string {
  // 1. Clamp ALL heading tags (including raw inline HTML <h1>..<h6>) to sequential <h2>..<h4> levels
  let prevHeadingLevel = 1; // Page title <h1> is level 1
  const normalizedHeadings = html.replace(
    /<h([1-6])(\b[^>]*)>([\s\S]*?)<\/h\1>/gi,
    (_full, rawLvl: string, attrs: string, inner: string) => {
      const requested = Number.parseInt(rawLvl, 10);
      const clampedRequested = requested <= 1 ? 2 : Math.min(Math.max(requested, 2), 4);
      const safeLevel = Math.min(clampedRequested, prevHeadingLevel + 1);
      prevHeadingLevel = safeLevel;
      return `<h${safeLevel}${attrs}>${inner}</h${safeLevel}>`;
    },
  );

  // 2. Guarantee every <img> tag (including raw HTML <img>) carries a double-quoted alt="..." attribute
  const safeFallback = escapeHtml(fallbackAlt.trim() || "recipe photo");
  return normalizedHeadings.replace(/<img\b[^>]*>/gi, (imgTag) => {
    if (/\balt="[^"]*"/i.test(imgTag)) {
      return imgTag;
    }
    const singleQuoted = /\balt='([^']*)'/i.exec(imgTag);
    if (singleQuoted !== null && singleQuoted[1] !== undefined) {
      const val = singleQuoted[1].trim();
      const normalizedAlt =
        val !== "" && val.toLowerCase() !== "image" ? escapeHtml(val) : safeFallback;
      return imgTag.replace(/\balt='[^']*'/i, `alt="${normalizedAlt}"`);
    }
    const closingSlash = /\/>\s*$/.test(imgTag);
    if (closingSlash) {
      return imgTag.replace(/\s*\/>\s*$/, ` alt="${safeFallback}" />`);
    }
    return imgTag.replace(/>\s*$/, ` alt="${safeFallback}">`);
  });
}

export function renderRecipeMarkdown(
  slug: string,
  markdownBody: string,
  folderPath?: string,
): RenderedRecipeMarkdown {
  let currentHeading = "";
  let skipIngredientsInSection = false;
  let inExplicitIngredientsSection = false;
  let lastRenderedHeadingLevel = 1; // Page <h1> is level 1
  const usedHeadingIds = new Map<string, number>();

  let firstParagraphText: string | undefined;
  let firstHeadingTitle: string | undefined;
  const inlineImages: string[] = [];
  const schemaIngredients: string[] = [];
  const schemaInstructions: string[] = [];
  const proseParagraphs: string[] = [];

  const rawHtml = Bun.markdown.render(markdownBody, {
    heading: (children: string, meta?: { level?: number }) => {
      const requested = meta?.level ?? 2;
      const plain = stripHtmlTags(children);
      if (firstHeadingTitle === undefined && requested === 1) {
        firstHeadingTitle = plain;
      }
      currentHeading = plain;
      skipIngredientsInSection = isNonIngredientHeading(plain);
      if (requested <= 2) {
        inExplicitIngredientsSection =
          !skipIngredientsInSection && isExplicitIngredientsHeading(plain);
      } else if (!skipIngredientsInSection && isExplicitIngredientsHeading(plain)) {
        inExplicitIngredientsSection = true;
      }

      // Enforce sequential heading hierarchy (no skipped levels like h1 -> h3 or h2 -> h4)
      const normalizedRequested = requested === 1 ? 2 : Math.min(Math.max(requested, 2), 4);
      const safeLevel = Math.min(normalizedRequested, lastRenderedHeadingLevel + 1);
      lastRenderedHeadingLevel = safeLevel;

      const baseId = slugifyHeadingId(plain);
      let uniqueId = baseId;
      if (baseId !== "") {
        const prevCount = usedHeadingIds.get(baseId) ?? 0;
        usedHeadingIds.set(baseId, prevCount + 1);
        if (prevCount > 0) {
          uniqueId = `${baseId}-${prevCount + 1}`;
        }
      }
      return `<h${safeLevel}${uniqueId !== "" ? ` id="${escapeHtml(uniqueId)}"` : ""}>${children}</h${safeLevel}>\n`;
    },
    paragraph: (children: string) => {
      const plain = stripHtmlTags(children);
      const isImgOnly = /^(?:<img\b|<span class="img-placeholder\b)/.test(children.trim());
      if (plain !== "") {
        if (firstParagraphText === undefined && !isImgOnly) {
          firstParagraphText = plain;
        }
        if (!isNonIngredientHeading(currentHeading) && !isImgOnly) {
          proseParagraphs.push(plain);
        }
      }
      return `<p>${annotateTemperaturesInHtml(children)}</p>\n`;
    },
    blockquote: (children: string) => {
      const isWarning = /\bwarning\b|\bachtung\b|\batenção\b/iu.test(stripHtmlTags(children));
      const cls = isWarning ? "callout callout-warning" : "callout callout-note";
      return `<blockquote class="${cls}">${children}</blockquote>\n`;
    },
    list: (children: string, meta?: { ordered?: boolean; start?: number }) => {
      if (meta?.ordered === true) {
        const startAttr =
          meta.start !== undefined && meta.start !== 1 ? ` start="${meta.start}"` : "";
        return `<ol class="instruction-list"${startAttr}>\n${children}</ol>\n`;
      }
      const listClass = skipIngredientsInSection ? "notes-list" : "ingredient-list";
      return `<ul class="${listClass}">\n${children}</ul>\n`;
    },
    listItem: (children: string, meta?: { ordered?: boolean }) => {
      if (meta?.ordered === true) {
        const plainStep = stripHtmlTags(children);
        if (plainStep !== "") {
          schemaInstructions.push(plainStep);
        }
        return `<li>${annotateTemperaturesInHtml(children)}</li>\n`;
      }

      if (skipIngredientsInSection) {
        return `<li>${annotateTemperaturesInHtml(children)}</li>\n`;
      }

      const { annotatedHtml, parsed } = annotateIngredientListItemHtml(children);
      if (parsed !== undefined) {
        schemaIngredients.push(stripHtmlTags(children));
        return `<li class="ingredient-item">${annotateTemperaturesInHtml(annotatedHtml)}</li>\n`;
      }
      if (inExplicitIngredientsSection) {
        const plainIng = stripHtmlTags(children);
        if (plainIng !== "") {
          schemaIngredients.push(plainIng);
        }
      }
      return `<li>${annotateTemperaturesInHtml(children)}</li>\n`;
    },
    image: (altText: string, meta?: { src?: string }) => {
      const rawSrc = meta?.src ?? "";
      const resolvedSrc = resolveRecipeImageSrc(slug, rawSrc);
      const isFirstInline = inlineImages.length === 0;
      if (resolvedSrc !== "") {
        inlineImages.push(resolvedSrc);
      }
      const trimmedAlt = altText.trim().replace(/^(?:image|photo|picture)\s+of\s+/iu, "");
      const safeAlt = trimmedAlt !== "" ? trimmedAlt : slug.replace(/[-_]+/g, " ");

      const localFile =
        folderPath !== undefined && resolvedSrc.startsWith(`/recipes/${slug}/`)
          ? resolvedSrc.slice(`/recipes/${slug}/`.length)
          : undefined;
      const variant =
        folderPath !== undefined && localFile !== undefined
          ? getOrCreateImageVariant({
              srcPath: join(folderPath, localFile),
              slug,
              imgFileName: localFile,
            })
          : undefined;
      const dimAttrs =
        variant !== undefined ? ` width="${variant.width}" height="${variant.height}"` : "";
      const srcsetAttrs =
        variant?.thumbUrl !== undefined && variant.thumbWidth !== undefined
          ? ` srcset="${escapeHtml(variant.thumbUrl)} ${variant.thumbWidth}w, ${escapeHtml(resolvedSrc)} ${variant.width}w" sizes="(max-width: 54rem) 94vw, 680px"`
          : "";
      const styleParts: string[] = [];
      if (variant !== undefined) {
        styleParts.push(
          `aspect-ratio: ${variant.width} / ${variant.height}`,
          `max-inline-size: min(100%, ${variant.width}px)`,
        );
      }
      if (variant?.lqipDataUri !== undefined) {
        styleParts.push(`--lqip: url('${variant.lqipDataUri}')`);
      }
      const frameStyle =
        styleParts.length > 0 ? ` style="${escapeHtml(styleParts.join("; "))}"` : "";
      const loadAttrs = isFirstInline
        ? 'loading="eager" fetchpriority="high" decoding="async"'
        : 'loading="lazy" decoding="async"';

      // Use phrasing <span> wrapper (valid inside <p>) to reserve exact aspect-ratio + blur-up LQIP placeholder
      return `<span class="img-placeholder recipe-img-frame"${frameStyle}><img class="recipe-img" src="${escapeHtml(resolvedSrc)}" alt="${escapeHtml(safeAlt)}"${dimAttrs}${srcsetAttrs} ${loadAttrs} /></span>`;
    },
    link: (children: string, meta?: { href?: string }) => {
      const rawHref = meta?.href ?? "#";
      const resolvedHref =
        /\.(?:webp|png|jpe?g)$/i.test(rawHref) && !/^https?:\/\//i.test(rawHref)
          ? resolveRecipeImageSrc(slug, rawHref)
          : rawHref;
      const isExternal = /^https?:\/\//i.test(resolvedHref);
      const extAttrs = isExternal
        ? ' target="_blank" rel="noopener noreferrer" aria-describedby="new-tab-hint"'
        : "";
      return `<a href="${escapeHtml(resolvedHref)}"${extAttrs}>${children}</a>`;
    },
  });

  const fallbackAlt = slug.replace(/[-_]+/g, " ");
  const normalizedHtml = normalizeRenderedRecipeBodyHtml(rawHtml, fallbackAlt);

  const finalInstructions =
    schemaInstructions.length > 0 ? schemaInstructions : proseParagraphs.slice(0, 12);

  const plainText = stripHtmlTags(normalizedHtml).replace(/\s+/g, " ").trim();

  return {
    html: normalizedHtml,
    plainText,
    ...(firstParagraphText !== undefined ? { firstParagraphText } : {}),
    ...(firstHeadingTitle !== undefined ? { firstHeadingTitle } : {}),
    inlineImages,
    schemaIngredients,
    schemaInstructions: finalInstructions,
  };
}
