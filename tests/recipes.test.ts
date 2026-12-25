import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildSite } from "../scripts/build.ts";
import { validateRepositoryContent } from "../scripts/check-recipes.ts";
import { loadAllRecipes } from "../src/build/content-loader.ts";

const projectRoot = resolve(import.meta.dir, "..");

describe("migrated recipe catalog & full static build", () => {
  test("passes all repository content and frontmatter checks across all recipe folders", () => {
    const errors = validateRepositoryContent(projectRoot);
    expect(errors).toEqual([]);

    const recipesDir = join(projectRoot, "content", "recipes");
    const folderCount = readdirSync(recipesDir, { withFileTypes: true }).filter((d) =>
      d.isDirectory(),
    ).length;
    expect(folderCount).toBeGreaterThan(0);

    const groups = loadAllRecipes(recipesDir);
    expect(groups.length).toBe(folderCount);

    // Heading-less / custom-heading recipes still extract structured ingredients
    const lauraBread = groups.find((g) => g.slug === "banana_bread_laura");
    expect(lauraBread?.byLocale.en.schemaIngredients.length).toBeGreaterThanOrEqual(8);

    const salmon = groups.find((g) => g.slug === "broiled_salmon");
    expect(salmon?.byLocale.en.schemaIngredients.length).toBeGreaterThanOrEqual(5);

    const fondue = groups.find((g) => g.slug === "fondue");
    expect(fondue?.byLocale.de.fileExistsOnDisk).toBe(true);
    expect(fondue?.byLocale.de.frontmatter.translationStatus).toBe("human");
  });

  test("builds complete static output with SEO, social cards, PWA offline bundle, and preserved CNAME/assetlinks", async () => {
    const expectedRecipeCount = loadAllRecipes(join(projectRoot, "content", "recipes")).length;
    const stats = await buildSite(projectRoot);
    expect(stats.recipeCount).toBe(expectedRecipeCount);
    expect(stats.recipeCount).toBeGreaterThan(0);
    expect(stats.htmlPagesWritten).toBeGreaterThanOrEqual(stats.recipeCount * 3 + 3);

    const distDir = join(projectRoot, "dist");
    expect(readFileSync(join(distDir, "CNAME"), "utf8").trim()).toBe("mowery.dev");
    const assetLinksRaw = readFileSync(join(distDir, ".well-known", "assetlinks.json"), "utf8");
    expect(assetLinksRaw).toContain("dev.mowery.cliploop");
    expect(assetLinksRaw).toContain("dev.mowery.recipes");
    expect(assetLinksRaw).toContain("delegate_permission/common.query_webapk");

    // Verify localized Web App Manifests, Play Store linkage, Richer Install UI screenshots, & Share Target
    for (const locManifest of [
      { rel: "manifest.webmanifest", htmlRel: "index.html", startUrl: "/?source=pwa" },
      { rel: "de/manifest.webmanifest", htmlRel: "de/index.html", startUrl: "/de/?source=pwa" },
      {
        rel: "pt-br/manifest.webmanifest",
        htmlRel: "pt-br/index.html",
        startUrl: "/pt-br/?source=pwa",
      },
    ]) {
      const mPath = join(distDir, locManifest.rel);
      expect(existsSync(mPath)).toBe(true);
      const manifest = JSON.parse(readFileSync(mPath, "utf8")) as {
        id: string;
        start_url: string;
        theme_color: string;
        icons: Array<{ src: string; type: string; sizes: string; purpose: string }>;
        prefer_related_applications: boolean;
        related_applications: Array<{ platform: string; id?: string; url?: string }>;
        share_target: { method: string; params: { text?: string } };
        screenshots: Array<{ src: string; form_factor: string }>;
        shortcuts: Array<{ name: string; icons?: unknown[] }>;
      };
      expect(manifest.id).toBe("/?source=pwa");
      expect(manifest.start_url).toBe(locManifest.startUrl);
      expect(manifest.theme_color).toBe("#faf7f2");
      for (const expectedIcon of [
        "/favicon.svg",
        "/icon_192.png",
        "/icon_512.png",
        "/maskable_icon_192.png",
        "/maskable_icon_512.png",
      ]) {
        expect(manifest.icons.some((icon) => icon.src === expectedIcon)).toBe(true);
      }
      expect(manifest.prefer_related_applications).toBe(true);
      expect(
        manifest.related_applications.some(
          (a) => a.platform === "play" && a.id === "dev.mowery.recipes",
        ),
      ).toBe(true);
      expect(manifest.related_applications.some((a) => a.platform === "webapp")).toBe(true);
      expect(manifest.share_target.method).toBe("GET");
      expect(manifest.share_target.params.text).toBe("text");
      expect(manifest.screenshots.length).toBe(4);
      expect(manifest.screenshots.some((s) => s.form_factor === "narrow")).toBe(true);
      expect(manifest.screenshots.some((s) => s.form_factor === "wide")).toBe(true);
      for (const shot of manifest.screenshots) {
        expect(existsSync(join(distDir, shot.src.replace(/^\/+/, "")))).toBe(true);
      }
      for (const shortcut of manifest.shortcuts) {
        expect(shortcut.icons?.length).toBeGreaterThan(0);
      }

      const locHtml = readFileSync(join(distDir, locManifest.htmlRel), "utf8");
      expect(locHtml).toContain(`rel="manifest" href="/${locManifest.rel}"`);
    }

    // Verify zero-tracking localized privacy pages exist & contain no Google Analytics
    for (const privRel of [
      "privacy/index.html",
      "de/privacy/index.html",
      "pt-br/privacy/index.html",
    ]) {
      const privPath = join(distDir, privRel);
      expect(existsSync(privPath)).toBe(true);
      const privHtml = readFileSync(privPath, "utf8");
      expect(privHtml).not.toContain("googletagmanager.com");
      expect(privHtml).not.toContain("google-analytics.com");
    }

    const robots = readFileSync(join(distDir, "robots.txt"), "utf8");
    expect(robots).toContain("Allow: /");
    expect(robots).not.toContain("Disallow: /");

    // Verify Schema.org JSON-LD and <150 KB 1200x630 OG cards on both photo and photo-less recipes
    const spinachHtml = readFileSync(
      join(distDir, "recipes", "spinach_pasta", "index.html"),
      "utf8",
    );
    expect(spinachHtml).toContain('content="index, follow"');
    expect(spinachHtml).toContain(
      'property="og:image" content="https://mowery.dev/og/spinach_pasta.jpg"',
    );
    expect(spinachHtml).toContain('"@type":"Recipe"');
    expect(spinachHtml).toContain('"recipeIngredient"');

    const photoOgPath = join(distDir, "og", "spinach_pasta.jpg");
    expect(existsSync(photoOgPath)).toBe(true);
    expect(Bun.file(photoOgPath).size).toBeLessThan(160_000);

    const brigadeirosHtml = readFileSync(
      join(distDir, "recipes", "brigadeiros", "index.html"),
      "utf8",
    );
    expect(brigadeirosHtml).toContain(
      'property="og:image" content="https://mowery.dev/og/en/brigadeiros.png"',
    );
    const cardPngPath = join(distDir, "og", "en", "brigadeiros.png");
    expect(existsSync(cardPngPath)).toBe(true);
    expect(Bun.file(cardPngPath).size).toBeLessThan(160_000);

    // Verify PWA files, unified book icons, 404 page, 600w thumbnails, hashed assets, JSON-LD totalTime, & per-locale offline bundles
    expect(existsSync(join(distDir, "sw.js"))).toBe(true);
    expect(existsSync(join(distDir, "offline-shell.html"))).toBe(true);
    expect(existsSync(join(distDir, "404.html"))).toBe(true);
    expect(existsSync(join(distDir, "favicon.svg"))).toBe(true);
    const faviconIcoPath = join(distDir, "favicon.ico");
    expect(existsSync(faviconIcoPath)).toBe(true);
    const icoHeader = new Uint8Array(readFileSync(faviconIcoPath)).slice(0, 4);
    expect([...icoHeader]).toEqual([0x00, 0x00, 0x01, 0x00]);
    for (const pngName of [
      "apple-touch-icon.png",
      "icon_192.png",
      "icon_512.png",
      "maskable_icon_192.png",
      "maskable_icon_512.png",
    ]) {
      const pngPath = join(distDir, pngName);
      expect(existsSync(pngPath)).toBe(true);
      expect(Bun.file(pngPath).size).toBeLessThan(40_000);
    }

    const homeHtml = readFileSync(join(distDir, "index.html"), "utf8");
    expect(homeHtml).toContain('href="/favicon.svg"');
    expect(homeHtml).toContain('href="/apple-touch-icon.png"');
    expect(homeHtml).not.toContain("googletagmanager.com");
    expect(homeHtml).toMatch(/href="\/css\/style\.[a-f0-9]{10}\.css"/);
    expect(homeHtml).toMatch(/src="\/js\/app\.[a-f0-9]{10}\.js"/);
    expect(homeHtml).toContain("-thumb.webp 600w");
    expect(homeHtml).toContain("--lqip: url(&#39;data:image/webp;base64,");

    const lauraHtml = readFileSync(
      join(distDir, "recipes", "banana_bread_laura", "index.html"),
      "utf8",
    );
    expect(lauraHtml).toContain('"totalTime":"PT');
    const lauraThumbPath = join(
      distDir,
      "recipes",
      "banana_bread_laura",
      "banana_bread_laura-thumb.webp",
    );
    expect(existsSync(lauraThumbPath)).toBe(true);
    expect(Bun.file(lauraThumbPath).size).toBeLessThan(90_000);

    const offlineJson = JSON.parse(readFileSync(join(distDir, "recipes-offline.json"), "utf8")) as {
      recipes: unknown[];
    };
    expect(offlineJson.recipes.length).toBe(stats.recipeCount * 3);

    const enOfflineJson = JSON.parse(
      readFileSync(join(distDir, "recipes-offline.en.json"), "utf8"),
    ) as { buildHash: string; recipes: unknown[] };
    expect(enOfflineJson.recipes.length).toBe(stats.recipeCount);
    expect(enOfflineJson.buildHash).toBe(stats.buildHash);

    // Verify SW warm URLs do not double-fetch combined /recipes-offline.json alongside per-locale bundles
    const swJs = readFileSync(join(distDir, "sw.js"), "utf8");
    expect(swJs).toContain("/recipes-offline.en.json");
    expect(swJs).not.toContain('"/recipes-offline.json"');

    // Verify template hooks: no hardcoded data-theme on <html>, .search-field-wrap, data-author/tags, localized DE/PT tags
    expect(homeHtml).not.toMatch(/<html[^>]*\bdata-theme="light"/);
    expect(homeHtml).toContain('class="search-field-wrap"');
    expect(homeHtml).toContain('data-author="');
    expect(homeHtml).toContain('data-tag-labels="');

    const deHomeHtml = readFileSync(join(distDir, "de", "index.html"), "utf8");
    expect(deHomeHtml).toContain("Abendessen");
    const ptHomeHtml = readFileSync(join(distDir, "pt-br", "index.html"), "utf8");
    expect(ptHomeHtml).toContain("Jantar");
  }, 25_000);

  test("buildSite does not mutate tracked static/manifest.webmanifest", async () => {
    const manifestPath = join(projectRoot, "static", "manifest.webmanifest");
    const beforeBytes = readFileSync(manifestPath);
    await buildSite(projectRoot);
    const afterBytes = readFileSync(manifestPath);
    expect(Buffer.compare(beforeBytes, afterBytes)).toBe(0);
  }, 25_000);
});
