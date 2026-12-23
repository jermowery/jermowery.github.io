import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import { UI_STRINGS } from "../shared/i18n.ts";
import { escapeHtml } from "../shared/recipe-parser.ts";
import type { LoadedLocaleRecipe } from "./content-loader.ts";

let wasmInitialized = false;

const SYSTEM_FONT_CANDIDATES: readonly string[] = [
  "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
];

let cachedFontBuffers: Uint8Array[] | undefined;

function getSystemFontBuffers(): Uint8Array[] {
  if (cachedFontBuffers !== undefined) {
    return cachedFontBuffers;
  }
  const buffers: Uint8Array[] = [];
  for (const fontPath of SYSTEM_FONT_CANDIDATES) {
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
        `<text x="88" y="${startY + idx * lineSpacing}" font-family="DejaVu Serif, Liberation Serif, Georgia, serif" font-size="${fontSize}" font-weight="700" fill="#1f1c18">${escapeHtml(line)}</text>`,
    )
    .join("\n    ");

  let tagX = 88;
  const tagPillsSvg = tags
    .map((tag) => {
      const label = tag.toUpperCase();
      const width = Math.max(96, label.length * 14 + 36);
      const x = tagX;
      tagX += width + 14;
      return `
      <g>
        <rect x="${x}" y="500" width="${width}" height="42" rx="21" fill="#efe8fa" stroke="#d5c2f0" stroke-width="1.5" />
        <text x="${x + width / 2}" y="527" text-anchor="middle" font-family="DejaVu Sans, Liberation Sans, sans-serif" font-size="18" font-weight="600" fill="#5e2ca5">${escapeHtml(label)}</text>
      </g>`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#faf7f2" />
  <rect x="32" y="32" width="1136" height="566" rx="24" fill="#ffffff" stroke="#e4ddd0" stroke-width="3" />
  <rect x="32" y="32" width="1136" height="14" rx="7" fill="#5e2ca5" />
  <text x="88" y="118" font-family="DejaVu Sans, Liberation Sans, sans-serif" font-size="24" font-weight="700" fill="#5e2ca5" letter-spacing="1.5">MOWERY.DEV · ${escapeHtml(recipe.locale.toUpperCase())}</text>
  ${titleSvg}
  ${
    authorLine !== ""
      ? `<text x="88" y="458" font-family="DejaVu Sans, Liberation Sans, sans-serif" font-size="28" fill="#5c554c">${escapeHtml(authorLine)}</text>`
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
    const statKey = `${recipe.localHeroImagePath}:${Bun.file(recipe.localHeroImagePath).size}`;
    const cacheKey = computeHash(statKey);
    const cachedJpg = join(cacheDir, `${recipe.slug}-${cacheKey}.jpg`);
    const relOut = `/og/${recipe.slug}.jpg`;
    const distOut = join(distDir, "og", `${recipe.slug}.jpg`);

    mkdirSync(dirname(cachedJpg), { recursive: true });
    mkdirSync(dirname(distOut), { recursive: true });

    if (!existsSync(cachedJpg)) {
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

      if (proc.exitCode === 0 && existsSync(cachedJpg)) {
        copyFileSync(cachedJpg, distOut);
        return relOut;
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

  if (!existsSync(cachedPng)) {
    const fontBuffers = getSystemFontBuffers();
    const resvg = new Resvg(svg, {
      fitTo: { mode: "width", value: 1200 },
      font: {
        fontBuffers,
        loadSystemFonts: false,
        defaultFontFamily: "DejaVu Sans",
      },
    });
    const pngBytes = resvg.render().asPng();
    writeFileSync(cachedPng, pngBytes);
  }

  copyFileSync(cachedPng, distOut);
  return relOut;
}
