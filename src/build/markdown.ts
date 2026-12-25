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

const DANGEROUS_PAIRED_TAGS = [
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "applet",
  "noscript",
  "template",
  "svg",
  "math",
  "textarea",
  "select",
  "button",
  "title",
  "head",
  "frameset",
] as const;

const DANGEROUS_SINGLE_TAGS = [
  ...DANGEROUS_PAIRED_TAGS,
  "frame",
  "meta",
  "link",
  "base",
  "form",
  "input",
] as const;

const DANGEROUS_PAIRED_RE = new RegExp(
  `<(${DANGEROUS_PAIRED_TAGS.join("|")})\\b[^>]*>[\\s\\S]*?<\\/\\1\\s*>`,
  "gi",
);
const DANGEROUS_SINGLE_RE = new RegExp(
  `<\\/?(?:${DANGEROUS_SINGLE_TAGS.join("|")})\\b[^>]*>`,
  "gi",
);

function decodeHtmlEntitiesForUrlCheck(raw: string): string {
  return raw
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) =>
      String.fromCodePoint(Math.min(Number.parseInt(hex, 16) || 0, 0x10ffff)),
    )
    .replace(/&#(\d+);?/g, (_m, dec: string) =>
      String.fromCodePoint(Math.min(Number.parseInt(dec, 10) || 0, 0x10ffff)),
    )
    .replaceAll("&amp;", "&")
    .replaceAll("&colon;", ":")
    .replaceAll("&tab;", "\t")
    .replaceAll("&newline;", "\n")
    .replaceAll("&sol;", "/")
    .replaceAll("&bsol;", "\\");
}

function hasPathTraversal(value: string): boolean {
  let check = value;
  try {
    check = decodeURIComponent(value);
  } catch {
    // Malformed percent encoding: still check raw string below
  }
  const normalized = check.replaceAll("\\", "/");
  return /(?:^|\/)\.\.(?:\/|$)/.test(normalized);
}

function stripAsciiControlAndWhitespace(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code > 0x20 && code !== 0x7f) {
      out += value[i] ?? "";
    }
  }
  return out;
}

/**
 * Validates and sanitizes a URL for Markdown links or images.
 * Blocks dangerous schemes (`javascript:`, `vbscript:`, `data:`, `file:`, `blob:`),
 * protocol-relative URLs (`//...`), and path traversal (`../`).
 * Returns `""` when the URL is disallowed.
 */
export function sanitizeRecipeUrl(rawUrl: string, kind: "link" | "image"): string {
  const trimmed = rawUrl.trim();
  if (trimmed === "") {
    return "";
  }

  const decoded = decodeHtmlEntitiesForUrlCheck(trimmed).trim();
  const compact = stripAsciiControlAndWhitespace(decoded).toLowerCase();
  if (compact === "") {
    return "";
  }

  // Block protocol-relative URLs (//evil.com, \\evil.com, /\evil.com)
  if (compact.startsWith("//") || compact.startsWith("\\\\") || compact.startsWith("/\\")) {
    return "";
  }

  // Explicit scheme check
  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(compact);
  if (schemeMatch !== null && schemeMatch[1] !== undefined) {
    const scheme = schemeMatch[1].toLowerCase();
    if (kind === "link") {
      if (scheme !== "https" && scheme !== "http" && scheme !== "mailto") {
        return "";
      }
      if (scheme === "mailto") {
        return trimmed;
      }
      return hasPathTraversal(decoded) ? "" : trimmed;
    }
    if (scheme !== "https" && scheme !== "http") {
      return "";
    }
    return hasPathTraversal(decoded) ? "" : trimmed;
  }

  // Fragment-only links are safe for <a>, meaningless for <img>
  if (decoded.startsWith("#")) {
    return kind === "link" ? trimmed : "";
  }

  // Block traversal in root-relative and relative paths
  if (hasPathTraversal(decoded) || hasPathTraversal(trimmed)) {
    return "";
  }

  return trimmed;
}

export function resolveRecipeImageSrc(slug: string, rawSrc: string): string {
  const safe = sanitizeRecipeUrl(rawSrc, "image");
  if (safe === "") {
    return "";
  }
  if (/^https?:\/\//i.test(safe) || safe.startsWith("/")) {
    return safe;
  }
  const cleanName = safe.replace(/^\.\//, "");
  if (cleanName === "" || hasPathTraversal(cleanName)) {
    return "";
  }
  return `/recipes/${slug}/${cleanName}`;
}

function isSafeInlineStyle(styleValue: string): boolean {
  const decoded = decodeHtmlEntitiesForUrlCheck(styleValue).toLowerCase();
  if (decoded.includes("expression(") || decoded.includes("javascript:")) {
    return false;
  }
  for (const urlMatch of decoded.matchAll(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/g)) {
    const target = (urlMatch[2] ?? "").trim();
    if (!target.startsWith("data:image/webp;base64,")) {
      return false;
    }
  }
  return true;
}

function sanitizeTagAttributes(rawAttrs: string): string {
  const safeParts: string[] = [];
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

  for (const match of rawAttrs.matchAll(attrRe)) {
    const rawName = match[1];
    if (rawName === undefined) {
      continue;
    }
    const name = rawName.toLowerCase();
    // Drop inline event handlers and dangerous attributes
    if (
      name.startsWith("on") ||
      name === "srcdoc" ||
      name === "formaction" ||
      name === "dynsrc" ||
      name === "lowsrc"
    ) {
      continue;
    }

    const value = match[2] ?? match[3] ?? match[4];
    if (value === undefined) {
      safeParts.push(rawName);
      continue;
    }

    if (name === "href" || name === "xlink:href" || name === "action") {
      const safeHref = sanitizeRecipeUrl(value, "link");
      if (safeHref === "") {
        continue;
      }
      safeParts.push(`${name}="${escapeHtml(decodeHtmlEntitiesForUrlCheck(safeHref))}"`);
      continue;
    }

    if (name === "src" || name === "poster" || name === "background") {
      const safeSrc = sanitizeRecipeUrl(value, "image");
      if (safeSrc === "") {
        continue;
      }
      safeParts.push(`${name}="${escapeHtml(decodeHtmlEntitiesForUrlCheck(safeSrc))}"`);
      continue;
    }

    if (name === "srcset") {
      const candidates = value
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => {
          const firstToken = entry.split(/\s+/)[0] ?? "";
          return sanitizeRecipeUrl(firstToken, "image") !== "";
        });
      if (candidates.length === 0) {
        continue;
      }
      safeParts.push(`srcset="${escapeHtml(candidates.join(", "))}"`);
      continue;
    }

    if (name === "style" && !isSafeInlineStyle(value)) {
      continue;
    }

    const quote = match[2] !== undefined ? '"' : match[3] !== undefined ? "'" : '"';
    safeParts.push(`${rawName}=${quote}${value}${quote}`);
  }

  return safeParts.length > 0 ? ` ${safeParts.join(" ")}` : "";
}

/**
 * Strips dangerous HTML elements, inline event handlers, and unsafe URLs from rendered Markdown HTML.
 */
export function sanitizeRenderedHtml(html: string): string {
  // Remove HTML comments (can hide payloads or break parsers)
  let cleaned = html.replace(/<!--[\s\S]*?-->/g, "");
  // Loop briefly to handle nested dangerous paired tags like <scr<script>ipt>
  for (let i = 0; i < 3; i += 1) {
    const next = cleaned.replace(DANGEROUS_PAIRED_RE, "").replace(DANGEROUS_SINGLE_RE, "");
    if (next === cleaned) {
      break;
    }
    cleaned = next;
  }

  return cleaned.replace(
    /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^<>]*)?)\s*(\/?)>/g,
    (full, slash: string, tagName: string, rawAttrs: string, selfClose: string) => {
      if (slash === "/") {
        return full;
      }
      if (rawAttrs.trim() === "") {
        return full;
      }
      const sanitizedAttrs = sanitizeTagAttributes(rawAttrs);
      return `<${tagName}${sanitizedAttrs}${selfClose !== "" ? " /" : ""}>`;
    },
  );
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
  // 0. Sanitize raw HTML tags, event handlers, and unsafe URLs first
  const sanitized = sanitizeRenderedHtml(html);

  // 1. Clamp ALL heading tags (including raw inline HTML <h1>..<h6>) to sequential <h2>..<h4> levels
  let prevHeadingLevel = 1; // Page title <h1> is level 1
  const normalizedHeadings = sanitized.replace(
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
          meta.start !== undefined &&
          Number.isInteger(meta.start) &&
          meta.start >= 0 &&
          meta.start !== 1
            ? ` start="${meta.start}"`
            : "";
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
      if (resolvedSrc === "") {
        return "";
      }
      const isFirstInline = inlineImages.length === 0;
      inlineImages.push(resolvedSrc);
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
      const safeHref = sanitizeRecipeUrl(rawHref, "link");
      if (safeHref === "") {
        return children;
      }
      const resolvedHref =
        /\.(?:webp|png|jpe?g)$/i.test(safeHref) && !/^https?:\/\//i.test(safeHref)
          ? resolveRecipeImageSrc(slug, safeHref)
          : safeHref;
      if (resolvedHref === "") {
        return children;
      }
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
