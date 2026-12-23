import {
  annotateIngredientListItemHtml,
  annotateTemperaturesInHtml,
  escapeHtml,
  isNonIngredientHeading,
  stripHtmlTags,
} from "../shared/recipe-parser.ts";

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

export function renderRecipeMarkdown(slug: string, markdownBody: string): RenderedRecipeMarkdown {
  let currentHeading = "";
  let skipIngredientsInSection = false;
  let inExplicitIngredientsSection = false;
  let firstParagraphText: string | undefined;
  let firstHeadingTitle: string | undefined;
  const inlineImages: string[] = [];
  const schemaIngredients: string[] = [];
  const schemaInstructions: string[] = [];
  const proseParagraphs: string[] = [];

  const rawHtml = Bun.markdown.render(markdownBody, {
    heading: (children: string, meta?: { level?: number }) => {
      const level = meta?.level ?? 2;
      const plain = stripHtmlTags(children);
      if (firstHeadingTitle === undefined && level === 1) {
        firstHeadingTitle = plain;
      }
      currentHeading = plain;
      skipIngredientsInSection = isNonIngredientHeading(plain);
      if (level <= 2) {
        inExplicitIngredientsSection =
          !skipIngredientsInSection && isExplicitIngredientsHeading(plain);
      } else if (!skipIngredientsInSection && isExplicitIngredientsHeading(plain)) {
        inExplicitIngredientsSection = true;
      }
      // Normalize top-level recipe section headings to h2/h3/h4 so page h1 stays unique
      const safeLevel = Math.min(Math.max(level === 1 ? 2 : level, 2), 4);
      const id = slugifyHeadingId(plain);
      return `<h${safeLevel}${id !== "" ? ` id="${escapeHtml(id)}"` : ""}>${children}</h${safeLevel}>\n`;
    },
    paragraph: (children: string) => {
      const plain = stripHtmlTags(children);
      if (plain !== "") {
        if (firstParagraphText === undefined && !children.trim().startsWith("<img")) {
          firstParagraphText = plain;
        }
        if (!isNonIngredientHeading(currentHeading) && !children.trim().startsWith("<img")) {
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
    image: (altText: string, meta?: { src?: string; title?: string }) => {
      const rawSrc = meta?.src ?? "";
      const resolvedSrc = resolveRecipeImageSrc(slug, rawSrc);
      if (resolvedSrc !== "") {
        inlineImages.push(resolvedSrc);
      }
      const safeAlt = altText.trim() !== "" ? altText.trim() : slug.replace(/[-_]+/g, " ");
      const titleAttr = meta?.title !== undefined ? ` title="${escapeHtml(meta.title)}"` : "";
      return `<figure class="recipe-figure"><img src="${escapeHtml(resolvedSrc)}" alt="${escapeHtml(safeAlt)}" loading="lazy" decoding="async"${titleAttr} /></figure>`;
    },
    link: (children: string, meta?: { href?: string; title?: string }) => {
      const rawHref = meta?.href ?? "#";
      const resolvedHref =
        /\.(?:webp|png|jpe?g)$/i.test(rawHref) && !/^https?:\/\//i.test(rawHref)
          ? resolveRecipeImageSrc(slug, rawHref)
          : rawHref;
      const isExternal = /^https?:\/\//i.test(resolvedHref);
      const extAttrs = isExternal ? ' target="_blank" rel="noopener noreferrer"' : "";
      const titleAttr = meta?.title !== undefined ? ` title="${escapeHtml(meta.title)}"` : "";
      return `<a href="${escapeHtml(resolvedHref)}"${titleAttr}${extAttrs}>${children}</a>`;
    },
  });

  // Fallback for prose-only recipes without <ol> steps (e.g. fondue/de.md or broiled_salmon)
  const finalInstructions =
    schemaInstructions.length > 0 ? schemaInstructions : proseParagraphs.slice(0, 12);

  const plainText = stripHtmlTags(rawHtml).replace(/\s+/g, " ").trim();

  return {
    html: rawHtml,
    plainText,
    ...(firstParagraphText !== undefined ? { firstParagraphText } : {}),
    ...(firstHeadingTitle !== undefined ? { firstHeadingTitle } : {}),
    inlineImages,
    schemaIngredients,
    schemaInstructions: finalInstructions,
  };
}
