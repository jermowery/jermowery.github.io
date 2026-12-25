import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import { UI_STRINGS, localizeTagLabel } from "../shared/i18n.ts";
import { escapeHtml } from "../shared/recipe-parser.ts";
import type { LoadedLocaleRecipe } from "./content-loader.ts";

let wasmInitialized = false;

const SERIF_FONT_CANDIDATES: readonly string[] = [
  // Linux
  "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf",
  "/usr/share/fonts/truetype/noto/NotoSerif-Bold.ttf",
  // macOS
  "/System/Library/Fonts/Supplemental/Georgia Bold.ttf",
  "/Library/Fonts/Georgia Bold.ttf",
  // Windows
  "C:\\Windows\\Fonts\\georgiab.ttf",
  "C:\\Windows\\Fonts\\timesbd.ttf",
];

const SANS_FONT_CANDIDATES: readonly string[] = [
  // Linux
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
  "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
  // macOS
  "/System/Library/Fonts/Supplemental/Arial.ttf",
  "/System/Library/Fonts/Helvetica.ttc",
  "/Library/Fonts/Arial.ttf",
  // Windows
  "C:\\Windows\\Fonts\\arial.ttf",
  "C:\\Windows\\Fonts\\segoeui.ttf",
];

let cachedFontBuffers: Uint8Array[] | undefined;

function getSystemFontBuffers(): Uint8Array[] {
  if (cachedFontBuffers !== undefined) {
    return cachedFontBuffers;
  }
  const buffers: Uint8Array[] = [];
  for (const fontPath of [...SERIF_FONT_CANDIDATES, ...SANS_FONT_CANDIDATES]) {
    if (existsSync(fontPath)) {
      buffers.push(new Uint8Array(readFileSync(fontPath)));
    }
  }
  cachedFontBuffers = buffers;
  return buffers;
}

export async function ensureResvgInitialized(projectRoot: string): Promise<void> {
  if (wasmInitialized) {
    return;
  }
  const wasmPath = join(projectRoot, "node_modules", "@resvg", "resvg-wasm", "index_bg.wasm");
  const wasmBytes = readFileSync(wasmPath);
  await initWasm(wasmBytes);
  wasmInitialized = true;
}

function wrapTitleLines(
  title: string,
  maxCharsPerLine: number,
  maxLines: number,
): readonly string[] {
  const words = title.trim().split(/\s+/);
  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    const next = current === "" ? word : `${current} ${word}`;
    if (next.length <= maxCharsPerLine || current === "") {
      current = next;
    } else {
      lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) {
        break;
      }
    }
  }

  const consumedWords = lines.join(" ").split(/\s+/).filter(Boolean).length;
  const remaining = words.slice(consumedWords).join(" ");
  if (remaining !== "") {
    lines.push(
      remaining.length > maxCharsPerLine + 4
        ? `${remaining.slice(0, maxCharsPerLine + 1).trimEnd()}...`
        : remaining,
    );
  } else if (current !== "" && lines.length < maxLines) {
    lines.push(current);
  }

  return lines.slice(0, maxLines);
}

const MAX_TAG_LABEL_CHARS = 22;
const CARD_CONTENT_RIGHT_X = 1112;

function clampTagLabel(rawLabel: string): string {
  const upper = rawLabel.trim().toUpperCase();
  if (upper.length <= MAX_TAG_LABEL_CHARS) {
    return upper;
  }
  return `${upper.slice(0, MAX_TAG_LABEL_CHARS - 1).trimEnd()}…`;
}

export function buildSocialCardSvg(recipe: LoadedLocaleRecipe): string {
  const strings = UI_STRINGS[recipe.locale];
  const titleLines = wrapTitleLines(recipe.frontmatter.title, 26, 3);
  const authorLine =
    recipe.frontmatter.author !== undefined ? strings.byAuthor(recipe.frontmatter.author) : "";
  const tags = recipe.frontmatter.tags.slice(0, 4);

  const fontSize = titleLines.length === 1 ? 66 : titleLines.length === 2 ? 58 : 50;
  const startY = titleLines.length === 1 ? 285 : titleLines.length === 2 ? 250 : 225;
  const lineSpacing = fontSize + 16;

  const titleSvg = titleLines
    .map(
      (line, idx) =>
        `<text x="88" y="${startY + idx * lineSpacing}" font-family="DejaVu Serif, Liberation Serif, Noto Serif, Georgia, serif" font-size="${fontSize}" font-weight="700" fill="#1f1c18">${escapeHtml(line)}</text>`,
    )
    .join("\n    ");

  let tagX = 88;
  const pillFragments: string[] = [];
  for (const tag of tags) {
    const localized = localizeTagLabel(tag, recipe.locale);
    let label = clampTagLabel(localized);
    let width = Math.max(96, label.length * 14 + 36);
    const available = CARD_CONTENT_RIGHT_X - tagX;
    if (available < 96) {
      break;
    }
    if (width > available) {
      const maxFitChars = Math.floor((available - 36) / 14);
      if (maxFitChars < 4) {
        break;
      }
      label = `${label.slice(0, Math.max(1, maxFitChars - 1)).trimEnd()}…`;
      width = Math.min(available, Math.max(96, label.length * 14 + 36));
    }
    const x = tagX;
    tagX += width + 14;
    pillFragments.push(`
      <g>
        <rect x="${x}" y="500" width="${width}" height="42" rx="21" fill="#efe8fa" stroke="#d5c2f0" stroke-width="1.5" />
        <text x="${x + width / 2}" y="527" text-anchor="middle" font-family="DejaVu Sans, Liberation Sans, Noto Sans, Arial, sans-serif" font-size="18" font-weight="600" fill="#5e2ca5">${escapeHtml(label)}</text>
      </g>`);
  }
  const tagPillsSvg = pillFragments.join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#faf7f2" />
  <rect x="32" y="32" width="1136" height="566" rx="24" fill="#ffffff" stroke="#e4ddd0" stroke-width="3" />
  <rect x="32" y="32" width="1136" height="14" rx="7" fill="#5e2ca5" />
  <text x="88" y="118" font-family="DejaVu Sans, Liberation Sans, Noto Sans, Arial, sans-serif" font-size="24" font-weight="700" fill="#5e2ca5" letter-spacing="1.5">MOWERY.DEV · ${escapeHtml(recipe.locale.toUpperCase())}</text>
  ${titleSvg}
  ${
    authorLine !== ""
      ? `<text x="88" y="458" font-family="DejaVu Sans, Liberation Sans, Noto Sans, Arial, sans-serif" font-size="28" fill="#5c554c">${escapeHtml(authorLine)}</text>`
      : ""
  }
  ${tagPillsSvg}
</svg>`;
}

function computeHash(input: string): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(input);
  return hasher.digest("hex").slice(0, 16);
}

/**
 * Generates or reuses a cached `1200x630` (<150 KB) social preview image for `recipe`
 * and copies it into `distDir`. Returns the site-root URL path (e.g. `/og/en/waffles.jpg`).
 */
export async function generateSocialPreviewImage(options: {
  readonly projectRoot: string;
  readonly cacheDir: string;
  readonly distDir: string;
  readonly recipe: LoadedLocaleRecipe;
}): Promise<string> {
  const { projectRoot, cacheDir, distDir, recipe } = options;

  // Case 1: Recipe has a local co-located photo -> crop & compress to 1200x630 JPEG (<120 KB) with ffmpeg
  if (recipe.localHeroImagePath !== undefined && existsSync(recipe.localHeroImagePath)) {
    const stat = statSync(recipe.localHeroImagePath);
    const statKey = `${recipe.localHeroImagePath}:${stat.size}:${Math.floor(stat.mtimeMs)}`;
    const cacheKey = computeHash(statKey);
    const cachedJpg = join(cacheDir, `${recipe.slug}-${cacheKey}.jpg`);
    const relOut = `/og/${recipe.slug}.jpg`;
    const distOut = join(distDir, "og", `${recipe.slug}.jpg`);

    mkdirSync(dirname(cachedJpg), { recursive: true });
    mkdirSync(dirname(distOut), { recursive: true });

    if (!existsSync(cachedJpg) || statSync(cachedJpg).size === 0) {
      const proc = Bun.spawnSync([
        "ffmpeg",
        "-y",
        "-loglevel",
        "error",
        "-i",
        recipe.localHeroImagePath,
        "-vf",
        "scale=1200:630:force_original_aspect_ratio=increase,crop=1200:630",
        "-frames:v",
        "1",
        "-q:v",
        "6",
        cachedJpg,
      ]);

      if (proc.exitCode === 0 && existsSync(cachedJpg) && statSync(cachedJpg).size > 0) {
        copyFileSync(cachedJpg, distOut);
        return relOut;
      }
      if (existsSync(cachedJpg)) {
        rmSync(cachedJpg, { force: true });
      }
    } else {
      copyFileSync(cachedJpg, distOut);
      return relOut;
    }
  }

  // Case 2: Photo-less (or external-only) recipe -> render branded 1200x630 PNG card via @resvg/resvg-wasm
  await ensureResvgInitialized(projectRoot);
  const svg = buildSocialCardSvg(recipe);
  const svgHash = computeHash(svg);
  const localeSlug = recipe.locale.toLowerCase();
  const cachedPng = join(cacheDir, `${localeSlug}-${recipe.slug}-${svgHash}.png`);
  const relOut = `/og/${localeSlug}/${recipe.slug}.png`;
  const distOut = join(distDir, "og", localeSlug, `${recipe.slug}.png`);

  mkdirSync(dirname(cachedPng), { recursive: true });
  mkdirSync(dirname(distOut), { recursive: true });

  if (!existsSync(cachedPng) || statSync(cachedPng).size === 0) {
    const fontBuffers = getSystemFontBuffers();
    const resvg = new Resvg(svg, {
      fitTo: { mode: "width", value: 1200 },
      font:
        fontBuffers.length > 0
          ? {
              fontBuffers,
              loadSystemFonts: false,
            }
          : {
              loadSystemFonts: true,
            },
    });
    const pngBytes = resvg.render().asPng();
    writeFileSync(cachedPng, pngBytes);
  }

  copyFileSync(cachedPng, distOut);
  return relOut;
}
