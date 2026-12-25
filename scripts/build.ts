import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { loadAllRecipes } from "../src/build/content-loader.ts";
import { generateSocialPreviewImage } from "../src/build/social-cards.ts";
import {
  type AssetManifestPaths,
  PWA_SCREENSHOT_DIR_BY_LOCALE,
  type TagCountItem,
  renderCatalogPage,
  renderNotFoundPage,
  renderOfflineShellPage,
  renderPrivacyPage,
  renderRecipeDetailPage,
  renderRobotsTxt,
  renderRssFeedXml,
  renderSitemapXml,
  renderWebManifest,
  splitRecipeHtmlColumns,
} from "../src/build/templates.ts";
import {
  homeUrl,
  localePrefix,
  manifestUrl,
  privacyUrl,
  slugifyTag,
  tagUrl,
} from "../src/shared/i18n.ts";
import {
  LOCALES,
  type Locale,
  type OfflineRecipeBundle,
  type OfflineRecipeEntry,
} from "../src/shared/types.ts";

export interface BuildStats {
  readonly recipeCount: number;
  readonly htmlPagesWritten: number;
  readonly buildHash: string;
  readonly elapsedMs: number;
}

export const SW_WARM_URLS: readonly string[] = [
  "/recipes-offline.en.json",
  "/recipes-offline.de.json",
  "/recipes-offline.pt-br.json",
];

export function computePrecacheUrls(assets: AssetManifestPaths): readonly string[] {
  return [
    "/",
    "/de/",
    "/pt-br/",
    "/privacy/",
    "/de/privacy/",
    "/pt-br/privacy/",
    "/offline-shell.html",
    "/404.html",
    assets.cssPath,
    assets.jsPath,
    "/manifest.webmanifest",
    "/de/manifest.webmanifest",
    "/pt-br/manifest.webmanifest",
    "/favicon.ico",
    "/favicon.svg",
    "/apple-touch-icon.png",
    "/icon_192.png",
    "/maskable_icon_192.png",
  ];
}

function writePageFile(distDir: string, urlPath: string, html: string): void {
  const cleanRel = urlPath.replace(/^\/+/, "");
  const outFile =
    cleanRel === "" || cleanRel.endsWith("/")
      ? join(distDir, cleanRel, "index.html")
      : join(distDir, cleanRel);
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, html, "utf8");
}

function computeFileHash(filePath: string): string {
  const stat = statSync(filePath);
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(`${filePath}:${stat.size}:${Math.floor(stat.mtimeMs)}`);
  return hasher.digest("hex").slice(0, 12);
}

function generateHomeOgImage(projectRoot: string, cacheDir: string, distDir: string): void {
  const heroSrc = join(projectRoot, "static", "images", "hero-recipes.webp");
  if (!existsSync(heroSrc)) {
    return;
  }
  const outOg = join(distDir, "og", "home.jpg");
  const heroHash = computeFileHash(heroSrc);
  const cachedHome = join(cacheDir, `home-hero-1200x630-${heroHash}.jpg`);
  mkdirSync(dirname(outOg), { recursive: true });
  mkdirSync(cacheDir, { recursive: true });

  if (!existsSync(cachedHome) || statSync(cachedHome).size === 0) {
    const proc = Bun.spawnSync([
      "ffmpeg",
      "-y",
      "-loglevel",
      "error",
      "-i",
      heroSrc,
      "-vf",
      "scale=1200:630:force_original_aspect_ratio=increase,crop=1200:630",
      "-frames:v",
      "1",
      "-q:v",
      "6",
      cachedHome,
    ]);
    if (proc.exitCode !== 0 || !existsSync(cachedHome) || statSync(cachedHome).size === 0) {
      if (existsSync(cachedHome)) {
        rmSync(cachedHome, { force: true });
      }
      return;
    }
  }
  copyFileSync(cachedHome, outOg);
}

const PLAY_METADATA_LOCALE_MAP: Readonly<Record<Locale, string>> = {
  en: "en-US",
  de: "de-DE",
  "pt-BR": "pt-BR",
};

const PWA_SCREENSHOT_SPECS = [
  { srcRel: "phoneScreenshots/01-catalog.png", outFile: "phone-catalog.webp" },
  { srcRel: "phoneScreenshots/02-recipe-scaling.png", outFile: "phone-scaling.webp" },
  { srcRel: "tenInchScreenshots/01-tablet-catalog.png", outFile: "wide-catalog.webp" },
  { srcRel: "tenInchScreenshots/02-tablet-recipe.png", outFile: "wide-recipe.webp" },
] as const;

function generatePwaInstallScreenshots(projectRoot: string, distDir: string): void {
  const pwaCacheDir = join(projectRoot, ".cache", "pwa");
  mkdirSync(pwaCacheDir, { recursive: true });

  for (const locale of LOCALES) {
    const playDir = PLAY_METADATA_LOCALE_MAP[locale];
    const outDirName = PWA_SCREENSHOT_DIR_BY_LOCALE[locale];
    const srcImagesRoot = join(
      projectRoot,
      "android",
      "fastlane",
      "metadata",
      "android",
      playDir,
      "images",
    );
    const targetDir = join(distDir, "pwa", outDirName);
    const cacheLangDir = join(pwaCacheDir, outDirName);
    mkdirSync(targetDir, { recursive: true });
    mkdirSync(cacheLangDir, { recursive: true });

    for (const spec of PWA_SCREENSHOT_SPECS) {
      const srcPath = join(srcImagesRoot, spec.srcRel);
      const cachedPath = join(cacheLangDir, spec.outFile);
      const distPath = join(targetDir, spec.outFile);

      if (
        existsSync(srcPath) &&
        (!existsSync(cachedPath) ||
          statSync(cachedPath).size === 0 ||
          statSync(cachedPath).mtimeMs < statSync(srcPath).mtimeMs)
      ) {
        const proc = Bun.spawnSync([
          "ffmpeg",
          "-y",
          "-loglevel",
          "error",
          "-i",
          srcPath,
          "-c:v",
          "libwebp",
          "-quality",
          "78",
          cachedPath,
        ]);
        if (proc.exitCode !== 0 || !existsSync(cachedPath) || statSync(cachedPath).size === 0) {
          if (existsSync(cachedPath)) {
            rmSync(cachedPath, { force: true });
          }
          continue;
        }
      }
      if (existsSync(cachedPath) && statSync(cachedPath).size > 0) {
        copyFileSync(cachedPath, distPath);
      }
    }
  }
}

export async function buildSite(
  projectRoot: string = resolve(import.meta.dir, ".."),
): Promise<BuildStats> {
  const t0 = performance.now();
  const recipesRoot = join(projectRoot, "content", "recipes");
  const staticRoot = join(projectRoot, "static");
  const distDir = join(projectRoot, "dist");
  const cacheDir = join(projectRoot, ".cache", "og");
  const imageCacheDir = join(projectRoot, ".cache", "images");

  rmSync(distDir, { recursive: true, force: true });
  mkdirSync(distDir, { recursive: true });

  // 1. Copy all static root files verbatim (CNAME, .well-known/assetlinks.json, icons, css, manifest)
  cpSync(staticRoot, distDir, { recursive: true });

  // 2. Bundle browser TypeScript & emit content-hashed CSS/JS assets (keeping unhashed copies for zero-404 rollout)
  const clientBuild = await Bun.build({
    entrypoints: [join(projectRoot, "src", "client", "app.ts")],
    outdir: join(distDir, "js"),
    target: "browser",
    format: "esm",
    minify: true,
  });
  if (!clientBuild.success) {
    throw new Error(`Client bundle failed: ${JSON.stringify(clientBuild.logs)}`);
  }

  const rawCssText = await Bun.file(join(distDir, "css", "style.css")).text();
  const rawJsText = await Bun.file(join(distDir, "js", "app.js")).text();

  const cssHasher = new Bun.CryptoHasher("sha256");
  cssHasher.update(rawCssText);
  const cssHash = cssHasher.digest("hex").slice(0, 10);
  const hashedCssRel = `/css/style.${cssHash}.css`;
  writeFileSync(join(distDir, "css", `style.${cssHash}.css`), rawCssText, "utf8");

  const jsHasher = new Bun.CryptoHasher("sha256");
  jsHasher.update(rawJsText);
  const jsHash = jsHasher.digest("hex").slice(0, 10);
  const hashedJsRel = `/js/app.${jsHash}.js`;
  writeFileSync(join(distDir, "js", `app.${jsHash}.js`), rawJsText, "utf8");

  const assets: AssetManifestPaths = {
    cssPath: hashedCssRel,
    jsPath: hashedJsRel,
  };

  // 3. Load and parse all recipe groups across en, de, pt-BR (generates cached 600w thumbnails & 24px LQIPs)
  const groups = loadAllRecipes(recipesRoot, imageCacheDir);

  // 4. Copy co-located recipe images + generated 600w `-thumb.webp` variants to dist/recipes/<slug>/
  for (const group of groups) {
    if (group.colocatedImages.length === 0) {
      continue;
    }
    const targetMediaDir = join(distDir, "recipes", group.slug);
    mkdirSync(targetMediaDir, { recursive: true });
    for (const imgFile of group.colocatedImages) {
      copyFileSync(join(group.folderPath, imgFile), join(targetMediaDir, imgFile));
    }
    for (const variant of group.imageVariants) {
      if (
        variant.thumbCachedPath !== undefined &&
        variant.thumbFileName !== undefined &&
        existsSync(variant.thumbCachedPath)
      ) {
        copyFileSync(variant.thumbCachedPath, join(targetMediaDir, variant.thumbFileName));
      }
    }
  }

  // 5. Generate home OG card + per-recipe 1200x630 OG preview cards
  //    Memoize locale-independent photo OG images so we don't copy the same JPEG 3 times per recipe.
  generateHomeOgImage(projectRoot, cacheDir, distDir);
  const generatedPhotoOgBySrc = new Map<string, string>();

  let htmlPagesWritten = 0;
  const offlineEntries: OfflineRecipeEntry[] = [];

  for (const group of groups) {
    for (const locale of LOCALES) {
      const recipe = group.byLocale[locale];
      const photoKey =
        recipe.localHeroImagePath !== undefined && existsSync(recipe.localHeroImagePath)
          ? `${recipe.slug}:${recipe.localHeroImagePath}`
          : undefined;
      let ogImagePath: string;
      const memoizedOg = photoKey !== undefined ? generatedPhotoOgBySrc.get(photoKey) : undefined;
      if (memoizedOg !== undefined) {
        ogImagePath = memoizedOg;
      } else {
        ogImagePath = await generateSocialPreviewImage({
          projectRoot,
          cacheDir,
          distDir,
          recipe,
        });
        if (photoKey !== undefined && ogImagePath === `/og/${recipe.slug}.jpg`) {
          generatedPhotoOgBySrc.set(photoKey, ogImagePath);
        }
      }

      // Compute column split once and reuse for both HTML output and offline bundle
      const preSplitBodyHtml = splitRecipeHtmlColumns(recipe.htmlBody);
      const detailHtml = renderRecipeDetailPage({
        group,
        locale,
        ogImagePath,
        assets,
        preSplitBodyHtml,
      });
      writePageFile(distDir, recipe.url, detailHtml);
      htmlPagesWritten += 1;

      offlineEntries.push({
        slug: recipe.slug,
        locale,
        url: recipe.url,
        title: recipe.frontmatter.title,
        ...(recipe.frontmatter.author !== undefined ? { author: recipe.frontmatter.author } : {}),
        ...(recipe.frontmatter.date !== undefined ? { date: recipe.frontmatter.date } : {}),
        description: recipe.description,
        ...(recipe.frontmatter.servings !== undefined
          ? { servings: recipe.frontmatter.servings }
          : {}),
        tags: recipe.frontmatter.tags,
        ...(recipe.heroImage !== undefined ? { heroImage: recipe.heroImage } : {}),
        translationStatus: recipe.frontmatter.translationStatus,
        ...(recipe.frontmatter.translatedFrom !== undefined
          ? { translatedFrom: recipe.frontmatter.translatedFrom }
          : {}),
        htmlBody: preSplitBodyHtml,
        searchText: recipe.searchText,
        editUrl: recipe.editUrl,
      });
    }
  }

  // 6. Render Home, /recipes/ legacy index alias, /search/ alias, and Tag pages per locale
  for (const locale of LOCALES) {
    const localeRecipes = groups.map((g) => g.byLocale[locale]);

    const tagCounts = new Map<string, { display: string; count: number }>();
    for (const r of localeRecipes) {
      for (const rawTag of r.frontmatter.tags) {
        const tSlug = slugifyTag(rawTag);
        if (tSlug === "") {
          continue;
        }
        const prev = tagCounts.get(tSlug);
        tagCounts.set(tSlug, {
          display: prev?.display ?? rawTag,
          count: (prev?.count ?? 0) + 1,
        });
      }
    }

    const sortedTags: TagCountItem[] = [...tagCounts.entries()]
      .map(([slug, info]) => ({ tag: info.display, slug, count: info.count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));

    const homeAlternates: Record<Locale, string> = {
      en: homeUrl("en"),
      de: homeUrl("de"),
      "pt-BR": homeUrl("pt-BR"),
    };

    const homeHtml = renderCatalogPage({
      locale,
      recipes: localeRecipes,
      tags: sortedTags,
      activeTagSlug: "all",
      canonicalPath: homeUrl(locale),
      alternatePaths: homeAlternates,
      assets,
    });
    writePageFile(distDir, homeUrl(locale), homeHtml);
    htmlPagesWritten += 1;

    // Preserve `/recipes/` and `/search/` routes for backward compatibility & existing PWA bookmarks
    const prefix = localePrefix(locale);
    writePageFile(distDir, `${prefix}/recipes/`, homeHtml);
    writePageFile(distDir, `${prefix}/search/`, homeHtml);
    htmlPagesWritten += 2;

    for (const tagItem of sortedTags) {
      const tagAlternates: Record<Locale, string> = {
        en: tagUrl(tagItem.slug, "en"),
        de: tagUrl(tagItem.slug, "de"),
        "pt-BR": tagUrl(tagItem.slug, "pt-BR"),
      };
      const tagHtml = renderCatalogPage({
        locale,
        recipes: localeRecipes,
        tags: sortedTags,
        activeTagSlug: tagItem.slug,
        activeTagDisplay: tagItem.tag,
        canonicalPath: tagUrl(tagItem.slug, locale),
        alternatePaths: tagAlternates,
        assets,
      });
      writePageFile(distDir, tagUrl(tagItem.slug, locale), tagHtml);
      htmlPagesWritten += 1;
    }
  }

  // 7. Write localized /privacy/ pages, localized Web App Manifests (into distDir ONLY — never mutate tracked static/),
  //    Richer Install UI screenshots, /offline-shell.html, /404.html, /sitemap.xml, /feed.xml, /robots.txt
  generatePwaInstallScreenshots(projectRoot, distDir);
  for (const locale of LOCALES) {
    writePageFile(distDir, privacyUrl(locale), renderPrivacyPage({ locale, assets }));
    writePageFile(distDir, manifestUrl(locale), renderWebManifest(locale));
    htmlPagesWritten += 1;
  }
  writePageFile(distDir, "/offline-shell.html", renderOfflineShellPage(assets));
  writePageFile(distDir, "/404.html", renderNotFoundPage(assets));
  htmlPagesWritten += 2;

  writeFileSync(join(distDir, "sitemap.xml"), renderSitemapXml(groups), "utf8");
  writeFileSync(join(distDir, "feed.xml"), renderRssFeedXml(groups), "utf8");
  writeFileSync(join(distDir, "robots.txt"), renderRobotsTxt(), "utf8");

  // 8. Compute deterministic content-based buildHash over full recipe payloads & client assets
  const hasher = new Bun.CryptoHasher("sha256");
  for (const entry of offlineEntries) {
    hasher.update(
      JSON.stringify([
        entry.locale,
        entry.slug,
        entry.title,
        entry.author ?? "",
        entry.date ?? "",
        entry.description,
        entry.servings ?? "",
        entry.tags,
        entry.heroImage ?? "",
        entry.translationStatus,
        entry.htmlBody,
        entry.editUrl,
      ]),
    );
    hasher.update("\n");
  }
  hasher.update(rawJsText);
  hasher.update(rawCssText);
  const swSourcePath = join(projectRoot, "src", "sw", "sw.ts");
  if (existsSync(swSourcePath)) {
    hasher.update(await Bun.file(swSourcePath).text());
  }
  const buildHash = hasher.digest("hex").slice(0, 12);

  const generatedAt = new Date().toISOString();
  const offlineBundle: OfflineRecipeBundle = {
    buildHash,
    generatedAt,
    recipes: offlineEntries,
  };
  writeFileSync(join(distDir, "recipes-offline.json"), JSON.stringify(offlineBundle), "utf8");

  for (const loc of LOCALES) {
    const locBundle: OfflineRecipeBundle = {
      buildHash,
      generatedAt,
      recipes: offlineEntries.filter((e) => e.locale === loc),
    };
    writeFileSync(
      join(distDir, `recipes-offline.${loc.toLowerCase()}.json`),
      JSON.stringify(locBundle),
      "utf8",
    );
  }

  // 9. Compile strict TypeScript Service Worker (`src/sw/sw.ts` -> `dist/sw.js`)
  const precacheUrls = computePrecacheUrls(assets);
  const swBuild = await Bun.build({
    entrypoints: [join(projectRoot, "src", "sw", "sw.ts")],
    outdir: distDir,
    target: "browser",
    format: "iife",
    minify: true,
    define: {
      __SW_CACHE_NAME__: JSON.stringify(`mowery-recipes-${buildHash}`),
      __SW_PRECACHE_URLS__: JSON.stringify(precacheUrls),
      __SW_WARM_URLS__: JSON.stringify(SW_WARM_URLS),
    },
  });
  if (!swBuild.success) {
    throw new Error(`Service Worker bundle failed: ${JSON.stringify(swBuild.logs)}`);
  }

  const elapsedMs = Math.round(performance.now() - t0);
  return {
    recipeCount: groups.length,
    htmlPagesWritten,
    buildHash,
    elapsedMs,
  };
}

if (import.meta.main) {
  const stats = await buildSite();
  console.log(
    `Built ${stats.recipeCount} recipes (${stats.htmlPagesWritten} HTML pages, hash ${stats.buildHash}) in ${stats.elapsedMs} ms.`,
  );
}
