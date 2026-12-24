import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, normalize, resolve } from "node:path";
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

function buildPlayIconPng(projectRoot: string): Uint8Array {
  const bookPaths = `
    <path fill="#5E2CA5" d="M28,36C28,32.7 30.7,30 34,30L48,30C51.3,30 54,32.7 54,36L54,74C51.8,71.9 48.9,70.6 45.8,70.6L31,70.6C29.3,70.6 28,69.3 28,67.6Z"/>
    <path fill="#7B46C8" d="M80,36C80,32.7 77.3,30 74,30L60,30C56.7,30 54,32.7 54,36L54,74C56.2,71.9 59.1,70.6 62.2,70.6L77,70.6C78.7,70.6 80,69.3 80,67.6Z"/>
    <path fill="none" stroke="#FAF7F2" stroke-width="2.6" stroke-linecap="round" d="M34,42L47,42M34,49L47,49M34,56L44,56M61,42L74,42M61,49L74,49M61,56L70,56"/>
    <path fill="#D97706" d="M66,30L73,30L73,47L69.5,43.5L66,47Z"/>
  `;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 108 108">
    <rect width="108" height="108" fill="#FAF7F2"/>
    <circle cx="54" cy="54" r="46" fill="#EFE7FA"/>
    <g transform="translate(54,54) scale(1.22) translate(-54,-52)">${bookPaths}</g>
  </svg>`;
  const _rootCheck = projectRoot.length > 0;
  if (!_rootCheck) {
    throw new Error("Invalid projectRoot");
  }
  const resvg = new Resvg(svg, { fitTo: { mode: "width", value: 512 } });
  return resvg.render().asPng();
}

function buildFeatureGraphicHtml(spec: LocaleAssetSpec, baseUrl: string): string {
  const chips = spec.featureChips
    .map(
      (label) =>
        `<span style="display:inline-flex;align-items:center;padding:8px 16px;border-radius:999px;background:#ffffff;border:1.5px solid #dfd3f2;color:#3d1a78;font-size:16px;font-weight:700;">${label}</span>`,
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
    <p>${spec.featureTagline}</p>
    <div class="chips">${chips}</div>
  </div>
  <div class="art">
    <div class="tile tall"><img src="${baseUrl}/recipes/banana_bread_laura/banana_bread_laura.webp" alt="" /></div>
    <div class="tile"><img src="${baseUrl}/recipes/spinach_pasta/spinach_pasta.webp" alt="" /></div>
    <div class="tile"><img src="${baseUrl}/recipes/sues_focaccia/sues_focaccia.webp" alt="" /></div>
  </div>
</body>
</html>`;
}

export async function generatePlayAssets(projectRoot: string): Promise<void> {
  await buildSite(projectRoot);
  try {
    await initWasm(readFileSync(join(projectRoot, "node_modules/@resvg/resvg-wasm/index_bg.wasm")));
  } catch (err: unknown) {
    if (!(err instanceof Error && err.message.includes("Already initialized"))) {
      throw err;
    }
  }
  const distDir = join(projectRoot, "dist");

  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      const decoded = decodeURIComponent(url.pathname);
      const safeRel = normalize(decoded).replace(/^(\.\.(\/|\\|$))+/, "");
      let candidate = join(distDir, safeRel);
      if (!candidate.startsWith(distDir)) {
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
      return new Response(Bun.file(candidate));
    },
  });

  const baseUrl = `http://127.0.0.1:${server.port}`;
  const iconPng = buildPlayIconPng(projectRoot);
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

      writeFileSync(join(imagesDir, "icon.png"), iconPng);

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
  await generatePlayAssets(resolve(import.meta.dir, ".."));
}
