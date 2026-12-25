import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, extname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import { chromium } from "playwright";
import { buildSite } from "./build.ts";

interface LocaleAssetSpec {
  readonly playLocale: "en-US" | "de-DE" | "pt-BR";
  readonly urlPrefix: string;
  readonly featureTagline: string;
  readonly featureChips: readonly string[];
  readonly multilingualRoute: string;
}

const LOCALE_SPECS: readonly LocaleAssetSpec[] = [
  {
    playLocale: "en-US",
    urlPrefix: "",
    featureTagline: "Offline family cookbook · Scale · Convert · Timers",
    featureChips: ["Offline Ready", "½× to 3× Scaling", "US / Metric / °C", "EN · DE · PT-BR"],
    multilingualRoute: "/de/recipes/fondue/",
  },
  {
    playLocale: "de-DE",
    urlPrefix: "/de",
    featureTagline: "Offline-Kochbuch · Skalieren · Umrechnen · Timer",
    featureChips: ["Offline nutzbar", "½× bis 3×", "US / Metrisch / °C", "DE · EN · PT-BR"],
    multilingualRoute: "/de/recipes/fondue/",
  },
  {
    playLocale: "pt-BR",
    urlPrefix: "/pt-br",
    featureTagline: "Livro de receitas offline · Escala · Medidas · Timers",
    featureChips: ["Funciona offline", "½× a 3×", "EUA / Métrico / °C", "PT-BR · EN · DE"],
    multilingualRoute: "/pt-br/recipes/brigadeiros/",
  },
];

const BOOK_SVG_PATHS = `
  <path fill="#FAF7F2" d="M23,34C23,30.1 26.1,27 30,27L47,27C50.9,27 54,30.1 54,34L54,79C51.4,76.5 47.9,75 44.2,75L27,75C24.8,75 23,73.2 23,71Z"/>
  <path fill="#EDE5FA" d="M85,34C85,30.1 81.9,27 78,27L61,27C57.1,27 54,30.1 54,34L54,79C56.6,76.5 60.1,75 63.8,75L81,75C83.2,75 85,73.2 85,71Z"/>
  <path fill="none" stroke="#5E2CA5" stroke-width="3.2" stroke-linecap="round" d="M30,41L46,41M30,50L46,50M30,59L42,59M62,41L78,41M62,50L78,50M62,59L73,59"/>
  <path fill="#F59E0B" d="M68,27L77,27L77,48L72.5,43.8L68,48Z"/>
`;

const BG_SVG_PATHS = `
  <path fill="#4A1D8E" d="M0,0h108v108h-108z"/>
  <path fill="#5E2CA5" d="M0,0L108,0L108,58C78,43 36,69 0,53Z"/>
`;

function buildRoundedBadgeSvg(size?: number): string {
  const dims = size !== undefined ? ` width="${size}" height="${size}"` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg"${dims} viewBox="0 0 108 108">
  <defs><clipPath id="pwa-badge"><rect x="0" y="0" width="108" height="108" rx="22" ry="22" /></clipPath></defs>
  <g clip-path="url(#pwa-badge)">
    ${BG_SVG_PATHS}
    <g transform="translate(54,54) scale(1.18) translate(-54,-53)">${BOOK_SVG_PATHS}</g>
  </g>
</svg>
`;
}

export function buildMaskableIconPng(size: number): Uint8Array {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 108 108">
    ${BG_SVG_PATHS}
    <g transform="translate(54,54) scale(1.04) translate(-54,-53)">${BOOK_SVG_PATHS}</g>
  </svg>`;
  return new Resvg(svg, { fitTo: { mode: "width", value: size } }).render().asPng();
}

function encodePngIco(
  frames: ReadonlyArray<{ readonly size: number; readonly png: Uint8Array }>,
): Uint8Array {
  const headerSize = 6 + 16 * frames.length;
  const totalBytes = headerSize + frames.reduce((sum, frame) => sum + frame.png.byteLength, 0);
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);
  view.setUint16(0, 0, true);
  view.setUint16(2, 1, true);
  view.setUint16(4, frames.length, true);

  let dataOffset = headerSize;
  for (let i = 0; i < frames.length; i += 1) {
    const frame = frames[i];
    if (frame === undefined) {
      continue;
    }
    const entryOff = 6 + i * 16;
    const dimByte = frame.size === 256 ? 0 : frame.size;
    out[entryOff] = dimByte;
    out[entryOff + 1] = dimByte;
    out[entryOff + 2] = 0;
    out[entryOff + 3] = 0;
    view.setUint16(entryOff + 4, 1, true);
    view.setUint16(entryOff + 6, 32, true);
    view.setUint32(entryOff + 8, frame.png.byteLength, true);
    view.setUint32(entryOff + 12, dataOffset, true);
    out.set(frame.png, dataOffset);
    dataOffset += frame.png.byteLength;
  }

  return out;
}

export function buildPlayIconPng(size = 512): Uint8Array {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 108 108">
    ${BG_SVG_PATHS}
    <g transform="translate(54,54) scale(1.18) translate(-54,-53)">${BOOK_SVG_PATHS}</g>
  </svg>`;
  const resvg = new Resvg(svg, { fitTo: { mode: "width", value: size } });
  return resvg.render().asPng();
}

function buildLegacyLauncherSvg(size: number, shape: "squircle" | "circle"): string {
  const clip =
    shape === "circle"
      ? `<circle cx="54" cy="54" r="50" />`
      : `<rect x="4" y="4" width="100" height="100" rx="22" ry="22" />`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 108 108">
    <defs><clipPath id="badge">${clip}</clipPath></defs>
    <g clip-path="url(#badge)">
      ${BG_SVG_PATHS}
      <g transform="translate(54,54) scale(1.14) translate(-54,-53)">${BOOK_SVG_PATHS}</g>
    </g>
  </svg>`;
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".webp": "image/webp",
  ".xml": "application/xml; charset=utf-8",
};

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function writeFileAtomic(targetPath: string, data: string | Uint8Array): void {
  const dir = dirname(targetPath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(
    dir,
    `.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  try {
    if (typeof data === "string") {
      writeFileSync(tmpPath, data, "utf8");
    } else {
      writeFileSync(tmpPath, data);
    }
    renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure when preserving original error.
    }
    throw err;
  }
}

function resolveSafeDistPath(distDir: string, pathname: string): string | null {
  if (pathname.includes("\0")) {
    return null;
  }
  const normalizedRoot = resolve(distDir);
  const safeRel = normalize(pathname)
    .replace(/^[/\\]+/, "")
    .replace(/^(\.\.(\/|\\|$))+/, "");
  const candidate = resolve(normalizedRoot, safeRel);
  const rel = relative(normalizedRoot, candidate);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    return null;
  }
  return candidate;
}

export async function generateAndroidMipmapPngs(projectRoot: string): Promise<void> {
  const wasmPath = join(projectRoot, "node_modules/@resvg/resvg-wasm/index_bg.wasm");
  if (!existsSync(wasmPath)) {
    throw new Error(`Missing resvg WASM binary: ${wasmPath}`);
  }
  try {
    await initWasm(readFileSync(wasmPath));
  } catch (err: unknown) {
    if (!(err instanceof Error && err.message.includes("Already initialized"))) {
      throw err;
    }
  }

  const densities: ReadonlyArray<{ readonly dir: string; readonly px: number }> = [
    { dir: "mipmap-mdpi", px: 48 },
    { dir: "mipmap-hdpi", px: 72 },
    { dir: "mipmap-xhdpi", px: 96 },
    { dir: "mipmap-xxhdpi", px: 144 },
    { dir: "mipmap-xxxhdpi", px: 192 },
  ];

  const resRoot = join(projectRoot, "android", "app", "src", "main", "res");
  for (const { dir, px } of densities) {
    const outDir = join(resRoot, dir);
    mkdirSync(outDir, { recursive: true });
    const square = new Resvg(buildLegacyLauncherSvg(px, "squircle"), {
      fitTo: { mode: "width", value: px },
    })
      .render()
      .asPng();
    const round = new Resvg(buildLegacyLauncherSvg(px, "circle"), {
      fitTo: { mode: "width", value: px },
    })
      .render()
      .asPng();
    writeFileAtomic(join(outDir, "ic_launcher.png"), square);
    writeFileAtomic(join(outDir, "ic_launcher_round.png"), round);
  }

  const playIcon = buildPlayIconPng(512);
  for (const spec of LOCALE_SPECS) {
    const imagesDir = join(
      projectRoot,
      "android",
      "fastlane",
      "metadata",
      "android",
      spec.playLocale,
      "images",
    );
    mkdirSync(imagesDir, { recursive: true });
    writeFileAtomic(join(imagesDir, "icon.png"), playIcon);
  }

  const staticDir = join(projectRoot, "static");
  mkdirSync(staticDir, { recursive: true });
  writeFileAtomic(join(staticDir, "favicon.svg"), buildRoundedBadgeSvg());
  const ico16 = new Resvg(buildRoundedBadgeSvg(16), {
    fitTo: { mode: "width", value: 16 },
  })
    .render()
    .asPng();
  const ico32 = new Resvg(buildRoundedBadgeSvg(32), {
    fitTo: { mode: "width", value: 32 },
  })
    .render()
    .asPng();
  writeFileAtomic(
    join(staticDir, "favicon.ico"),
    encodePngIco([
      { size: 16, png: ico16 },
      { size: 32, png: ico32 },
    ]),
  );
  writeFileAtomic(join(staticDir, "apple-touch-icon.png"), buildPlayIconPng(180));
  writeFileAtomic(
    join(staticDir, "icon_192.png"),
    new Resvg(buildRoundedBadgeSvg(192), { fitTo: { mode: "width", value: 192 } }).render().asPng(),
  );
  writeFileAtomic(
    join(staticDir, "icon_512.png"),
    new Resvg(buildRoundedBadgeSvg(512), { fitTo: { mode: "width", value: 512 } }).render().asPng(),
  );
  writeFileAtomic(join(staticDir, "maskable_icon_192.png"), buildMaskableIconPng(192));
  writeFileAtomic(join(staticDir, "maskable_icon_512.png"), buildMaskableIconPng(512));
}

function buildFeatureGraphicHtml(spec: LocaleAssetSpec, baseUrl: string): string {
  const safeBaseUrl = escapeHtml(baseUrl);
  const chips = spec.featureChips
    .map(
      (label) =>
        `<span style="display:inline-flex;align-items:center;padding:8px 16px;border-radius:999px;background:#ffffff;border:1.5px solid #dfd3f2;color:#3d1a78;font-size:16px;font-weight:700;">${escapeHtml(label)}</span>`,
    )
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      width: 1024px;
      height: 500px;
      overflow: hidden;
      background: linear-gradient(135deg, #faf7f2 0%, #f1eafb 65%, #e8dcf8 100%);
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      color: #1f1b18;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 48px 56px;
      gap: 36px;
    }
    .copy { flex: 1 1 560px; display: flex; flex-direction: column; gap: 18px; }
    .brand { display: flex; align-items: center; gap: 14px; font-size: 20px; font-weight: 700; color: #5e2ca5; letter-spacing: 0.02em; }
    h1 { margin: 0; font-family: Georgia, "Times New Roman", serif; font-size: 68px; line-height: 1.02; color: #1f1b18; }
    p { margin: 0; font-size: 22px; line-height: 1.35; color: #4a413b; }
    .chips { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 6px; }
    .art {
      flex: 0 0 320px;
      height: 360px;
      position: relative;
      display: grid;
      grid-template-columns: 1fr 1fr;
      grid-template-rows: 1fr 1fr;
      gap: 14px;
      transform: rotate(-3deg);
    }
    .tile {
      border-radius: 18px;
      overflow: hidden;
      border: 4px solid #ffffff;
      box-shadow: 0 12px 28px rgba(45, 21, 84, 0.16);
      background: #efe7fa;
    }
    .tile img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .tile.tall { grid-row: span 2; }
  </style>
</head>
<body>
  <div class="copy">
    <div class="brand">
      <svg width="36" height="36" viewBox="0 0 108 108" aria-hidden="true">
        <path fill="#5E2CA5" d="M28,36C28,32.7 30.7,30 34,30L48,30C51.3,30 54,32.7 54,36L54,74C51.8,71.9 48.9,70.6 45.8,70.6L31,70.6C29.3,70.6 28,69.3 28,67.6Z"/>
        <path fill="#7B46C8" d="M80,36C80,32.7 77.3,30 74,30L60,30C56.7,30 54,32.7 54,36L54,74C56.2,71.9 59.1,70.6 62.2,70.6L77,70.6C78.7,70.6 80,69.3 80,67.6Z"/>
        <path fill="#D97706" d="M66,30L73,30L73,47L69.5,43.5L66,47Z"/>
      </svg>
      <span>mowery.dev</span>
    </div>
    <h1>Recipes</h1>
    <p>${escapeHtml(spec.featureTagline)}</p>
    <div class="chips">${chips}</div>
  </div>
  <div class="art">
    <div class="tile tall"><img src="${safeBaseUrl}/recipes/banana_bread_laura/banana_bread_laura.webp" alt="" /></div>
    <div class="tile"><img src="${safeBaseUrl}/recipes/spinach_pasta/spinach_pasta.webp" alt="" /></div>
    <div class="tile"><img src="${safeBaseUrl}/recipes/sues_focaccia/sues_focaccia.webp" alt="" /></div>
  </div>
</body>
</html>`;
}

export async function generatePlayAssets(projectRoot: string): Promise<void> {
  await buildSite(projectRoot);
  const wasmPath = join(projectRoot, "node_modules/@resvg/resvg-wasm/index_bg.wasm");
  if (!existsSync(wasmPath)) {
    throw new Error(`Missing resvg WASM binary: ${wasmPath}`);
  }
  try {
    await initWasm(readFileSync(wasmPath));
  } catch (err: unknown) {
    if (!(err instanceof Error && err.message.includes("Already initialized"))) {
      throw err;
    }
  }
  const distDir = join(projectRoot, "dist");
  if (!existsSync(distDir) || !statSync(distDir).isDirectory()) {
    throw new Error(`Built dist directory not found: ${distDir}`);
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      let decoded: string;
      try {
        const url = new URL(req.url);
        decoded = decodeURIComponent(url.pathname);
      } catch {
        return new Response("Bad Request", { status: 400 });
      }
      let candidate = resolveSafeDistPath(distDir, decoded);
      if (candidate === null) {
        return new Response("Forbidden", { status: 403 });
      }
      if (existsSync(candidate) && statSync(candidate).isDirectory()) {
        candidate = join(candidate, "index.html");
      } else if (!existsSync(candidate) && existsSync(join(candidate, "index.html"))) {
        candidate = join(candidate, "index.html");
      }
      if (!existsSync(candidate) || statSync(candidate).isDirectory()) {
        return new Response("Not Found", { status: 404 });
      }
      const ext = extname(candidate).toLowerCase();
      const contentType = CONTENT_TYPES[ext] ?? "application/octet-stream";
      return new Response(Bun.file(candidate), {
        headers: { "Content-Type": contentType },
      });
    },
  });

  const baseUrl = `http://127.0.0.1:${server.port}`;
  await generateAndroidMipmapPngs(projectRoot);
  const iconPng = buildPlayIconPng(512);
  const browser = await chromium.launch({ headless: true });

  try {
    for (const spec of LOCALE_SPECS) {
      const imagesDir = join(
        projectRoot,
        "android",
        "fastlane",
        "metadata",
        "android",
        spec.playLocale,
        "images",
      );
      const phoneDir = join(imagesDir, "phoneScreenshots");
      const tabletDir = join(imagesDir, "tenInchScreenshots");
      mkdirSync(phoneDir, { recursive: true });
      mkdirSync(tabletDir, { recursive: true });

      writeFileAtomic(join(imagesDir, "icon.png"), iconPng);

      // 1. 1024x500 feature graphic
      const fgContext = await browser.newContext({
        viewport: { width: 1024, height: 500 },
        deviceScaleFactor: 1,
      });
      const fgPage = await fgContext.newPage();
      await fgPage.setContent(buildFeatureGraphicHtml(spec, baseUrl), {
        waitUntil: "networkidle",
      });
      await fgPage.screenshot({ path: join(imagesDir, "featureGraphic.png") });
      await fgContext.close();

      // 2. Phone screenshots (exact 1080x1920 -> 432x768 @ 2.5x DPR with mobile overlay scrollbars)
      const phoneLight = await browser.newContext({
        viewport: { width: 432, height: 768 },
        deviceScaleFactor: 2.5,
        isMobile: true,
        hasTouch: true,
        colorScheme: "light",
      });
      const pLight = await phoneLight.newPage();

      await pLight.goto(`${baseUrl}${spec.urlPrefix}/`, { waitUntil: "networkidle" });
      await pLight.evaluate(() => window.scrollTo(0, 140));
      await pLight.screenshot({ path: join(phoneDir, "01-catalog.png") });

      await pLight.goto(`${baseUrl}${spec.urlPrefix}/recipes/waffles/`, {
        waitUntil: "networkidle",
      });
      await pLight.click('button[data-scale="2"]');
      await pLight.click('button[data-unit-system="metric"]');
      await pLight.evaluate(() => window.scrollTo(0, 180));
      await pLight.screenshot({ path: join(phoneDir, "02-recipe-scaling.png") });

      await pLight.goto(`${baseUrl}${spec.multilingualRoute}`, { waitUntil: "networkidle" });
      await pLight.screenshot({ path: join(phoneDir, "04-multilingual.png") });
      await phoneLight.close();

      const phoneDark = await browser.newContext({
        viewport: { width: 432, height: 768 },
        deviceScaleFactor: 2.5,
        isMobile: true,
        hasTouch: true,
        colorScheme: "dark",
      });
      const pDark = await phoneDark.newPage();
      await pDark.goto(`${baseUrl}${spec.urlPrefix}/recipes/rice/`, { waitUntil: "networkidle" });
      await pDark.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
      const firstTimer = pDark.locator(".step-timer-chip").first();
      if (await firstTimer.isVisible()) {
        await firstTimer.click();
      }
      await pDark.screenshot({ path: join(phoneDir, "03-dark-timers.png") });
      await phoneDark.close();

      // 3. 10-inch tablet screenshots (exact 1920x1200 -> 960x600 @ 2x DPR)
      const tabCtx = await browser.newContext({
        viewport: { width: 960, height: 600 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        colorScheme: "light",
      });
      const pTab = await tabCtx.newPage();
      await pTab.goto(`${baseUrl}${spec.urlPrefix}/`, { waitUntil: "networkidle" });
      await pTab.screenshot({ path: join(tabletDir, "01-tablet-catalog.png") });

      await pTab.goto(`${baseUrl}${spec.urlPrefix}/recipes/waffles/`, {
        waitUntil: "networkidle",
      });
      await pTab.screenshot({ path: join(tabletDir, "02-tablet-recipe.png") });
      await tabCtx.close();

      console.log(`Generated Play Store assets for ${spec.playLocale}.`);
    }
  } finally {
    await browser.close();
    server.stop(true);
  }
}

if (import.meta.main) {
  const projectRoot = resolve(import.meta.dir, "..");
  if (process.argv.includes("--icons-only")) {
    await generateAndroidMipmapPngs(projectRoot);
    console.log(
      "Regenerated Android mipmap PNGs, Play Store icons, and PWA favicons/manifest icons.",
    );
  } else {
    await generatePlayAssets(projectRoot);
  }
}
