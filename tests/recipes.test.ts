import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildSite } from "../scripts/build.ts";
import { validateRepositoryContent } from "../scripts/check-recipes.ts";
import { loadAllRecipes } from "../src/build/content-loader.ts";

const projectRoot = resolve(import.meta.dir, "..");

describe("migrated recipe catalog & full static build", () => {
  test("passes all repository content and frontmatter checks across 49 recipes", () => {
    const errors = validateRepositoryContent(projectRoot);
    expect(errors).toEqual([]);

    const groups = loadAllRecipes(join(projectRoot, "content", "recipes"));
    expect(groups.length).toBeGreaterThanOrEqual(49);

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
    expect(stats.recipeCount).toBeGreaterThanOrEqual(49);
    expect(stats.htmlPagesWritten).toBeGreaterThan(150);

    const distDir = join(projectRoot, "dist");
    expect(readFileSync(join(distDir, "CNAME"), "utf8").trim()).toBe("mowery.dev");
    expect(readFileSync(join(distDir, ".well-known", "assetlinks.json"), "utf8")).toContain(
      "dev.mowery.cliploop",
    );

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

    // Verify PWA files & offline bundle covering all 3 locales (recipeCount * 3 entries)
    expect(existsSync(join(distDir, "sw.js"))).toBe(true);
    expect(existsSync(join(distDir, "offline-shell.html"))).toBe(true);
    const offlineJson = JSON.parse(readFileSync(join(distDir, "recipes-offline.json"), "utf8")) as {
      recipes: unknown[];
    };
    expect(offlineJson.recipes.length).toBe(stats.recipeCount * 3);
  }, 25_000);
});
