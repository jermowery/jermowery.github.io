import { afterEach, describe, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { buildSite } from "../scripts/build.ts";
import { validateRepositoryContent } from "../scripts/check-recipes.ts";
import {
  type FetchLike,
  MAX_RECIPE_SLUG_LENGTH,
  type TranslationRequest,
  buildFfmpegArgs,
  detectImageFormatFromBytes,
  downloadValidatedImage,
  formatIngredientsMarkdown,
  formatInstructionsMarkdown,
  hashMarkdownBody,
  hashRecipeContent,
  healRecipesDirectory,
  ingestRecipeIssue,
  isPrivateOrReservedIp,
  matchesRecipeContentHash,
  parseAndHealRecipeMarkdown,
  parseServingsInput,
  sanitizeMarkdownHtmlAndUrls,
  slugifyRecipeTitle,
  translateRecipes,
  validateImageDownloadUrl,
} from "../scripts/sync-content.ts";
import { loadAllRecipes } from "../src/build/content-loader.ts";

const repoRoot = resolve(import.meta.dir, "..");
const axeSource = readFileSync(join(repoRoot, "node_modules", "axe-core", "axe.min.js"), "utf8");

// Valid 1x1 RGB PNG fixture (68 bytes) for exercising real cwebp conversions
const TINY_PNG_BYTES = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
    "base64",
  ),
);

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("healRecipesDirectory & frontmatter healing", () => {
  test("folds stray flat my_soup.md into my_soup/en.md, converts raw PNG to WebP, and heals +images and mixed YAML indentation", async () => {
    const recipesRoot = createTempDir("mowery-heal-test-");

    // Stray flat image referenced by my_soup.md
    writeFileSync(join(recipesRoot, "my_soup.png"), TINY_PNG_BYTES);

    // Stray flat markdown with mixed 2/4-space top-level indentation, diff '+' markers, and no title
    const brokenFlatMarkdown = [
      "  ---",
      '    author: "Oma Irmela"',
      "  date: 2025-02-14",
      "    servings: 6",
      "  tags:",
      "      - soup",
      "    - family",
      "+images:",
      '+  - "./my_soup.png"',
      '+ featured_image: "./my_soup.png"',
      "---",
      "",
      "## Ingredients",
      "",
      "- 4 potatoes",
      "- 1 liter broth",
      "",
      "## Photos",
      "",
      "![Bowl of soup](./my_soup.png)",
      "",
    ].join("\n");
    writeFileSync(join(recipesRoot, "my_soup.md"), brokenFlatMarkdown, "utf8");

    // Folder with non-canonical locale filenames (`index.de.md` and `pt-br.md`)
    const otherDir = join(recipesRoot, "plum_tart");
    mkdirSync(otherDir, { recursive: true });
    writeFileSync(
      join(otherDir, "index.de.md"),
      `---\ntitle: "Pflaumenkuchen"\n---\n\n- 500 g Pflaumen\n`,
      "utf8",
    );
    writeFileSync(
      join(otherDir, "pt-br.md"),
      `---\ntitle: "Torta de Ameixa"\n---\n\n- 500 g ameixas\n`,
      "utf8",
    );

    // Already clean recipe folder that must NOT be rewritten
    const cleanDir = join(recipesRoot, "clean_toast");
    mkdirSync(cleanDir, { recursive: true });
    const cleanContent = [
      "---",
      'title: "Clean Toast"',
      'author: "Jeremy"',
      "date: 2024-05-01",
      "tags:",
      "  - breakfast",
      "---",
      "",
      "## Ingredients",
      "",
      "- 2 slices bread",
      "",
    ].join("\n");
    const cleanMdPath = join(cleanDir, "en.md");
    writeFileSync(cleanMdPath, cleanContent, "utf8");

    const summary = await healRecipesDirectory(recipesRoot);

    // Flat file and raw PNG were folded and converted
    expect(existsSync(join(recipesRoot, "my_soup.md"))).toBe(false);
    expect(existsSync(join(recipesRoot, "my_soup.png"))).toBe(false);
    expect(existsSync(join(recipesRoot, "my_soup", "my_soup.png"))).toBe(false);
    expect(existsSync(join(recipesRoot, "my_soup", "my_soup.webp"))).toBe(true);

    const foldedEnPath = join(recipesRoot, "my_soup", "en.md");
    expect(existsSync(foldedEnPath)).toBe(true);

    const healedText = readFileSync(foldedEnPath, "utf8");
    expect(healedText).not.toContain("+images");
    expect(healedText).toContain('title: "My Soup"');
    expect(healedText).toContain('"./my_soup.webp"');
    expect(healedText).toContain("![Bowl of soup](./my_soup.webp)");

    const reparsed = parseAndHealRecipeMarkdown(healedText, "my_soup");
    expect(reparsed.healed).toBe(false);
    expect(reparsed.frontmatter["title"]).toBe("My Soup");
    expect(reparsed.frontmatter["author"]).toBe("Oma Irmela");
    expect(reparsed.frontmatter["servings"]).toBe(6);
    expect(reparsed.frontmatter["tags"]).toEqual(["soup", "family"]);
    expect(reparsed.frontmatter["images"]).toEqual(["./my_soup.webp"]);
    expect(reparsed.frontmatter["featured_image"]).toBe("./my_soup.webp");

    // Non-canonical locale filenames were renamed
    expect(existsSync(join(otherDir, "index.de.md"))).toBe(false);
    expect(existsSync(join(otherDir, "pt-br.md"))).toBe(false);
    expect(existsSync(join(otherDir, "de.md"))).toBe(true);
    expect(existsSync(join(otherDir, "pt-BR.md"))).toBe(true);

    // Clean file was left untouched
    expect(summary.healedMarkdownFiles).not.toContain(cleanMdPath);
    expect(readFileSync(cleanMdPath, "utf8")).toBe(cleanContent);
  });

  test("falls back to first # Heading when frontmatter lacks title", () => {
    const raw = `---\nauthor: "Aunt Maria"\n---\n\n# Golden Cornbread\n\n- 1 cup cornmeal\n`;
    const parsed = parseAndHealRecipeMarkdown(raw, "cornbread_fallback");
    expect(parsed.healed).toBe(true);
    expect(parsed.frontmatter["title"]).toBe("Golden Cornbread");
  });
});

describe("ingestRecipeIssue", () => {
  test("parses GitHub Issue Form markdown, downloads attachments without Authorization header, converts to WebP, and writes GITHUB_OUTPUT", async () => {
    const recipesRoot = createTempDir("mowery-issue-test-");
    const outputFile = join(recipesRoot, "github_output.txt");

    const seenRequests: Array<{ readonly url: string; readonly authHeader: string | null }> = [];
    const mockFetch: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);
      seenRequests.push({
        url,
        authHeader: headers.get("authorization"),
      });
      expect(init?.redirect).toBe("manual");
      return new Response(TINY_PNG_BYTES, {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    };

    const issueBody = [
      "### Recipe Title",
      "",
      "Oma's Käsespätzle",
      "",
      "### Your Name",
      "",
      "Lukas",
      "",
      "### Language",
      "",
      "Deutsch (de)",
      "",
      "### Servings",
      "",
      "4",
      "",
      "### Tags",
      "",
      "- [ ] breakfast",
      "- [X] dinner",
      "- [x] family",
      "",
      "### Short Description",
      "",
      "Swabian egg noodles baked with crispy onions and mountain cheese.",
      "",
      "### Ingredients",
      "",
      "400 g Mehl",
      "4 Eier",
      "200 g Bergkäse",
      "",
      "### Instructions",
      "",
      "Mehl, Eier und Wasser zu einem zähen Teig schlagen.",
      "Spätzle in kochendes Salzwasser schaben und mit Käse schichten.",
      "",
      "### Notes & Photos",
      "",
      "Dazu passt grüner Salat.",
      "",
      '<img width="1024" alt="Image" src="https://github.com/user-attachments/assets/11111111-2222-3333-4444-555555555555" />',
    ].join("\n");

    const result = await ingestRecipeIssue({
      recipesRoot,
      issueBody,
      date: "2026-03-15",
      githubOutputPath: outputFile,
      fetchImpl: mockFetch,
    });

    expect(result.slug).toBe("omas_kasespatzle");
    expect(result.locale).toBe("de");
    expect(result.liveUrl).toBe("https://mowery.dev/de/recipes/omas_kasespatzle/");
    expect(result.images).toEqual(["./photo-1.webp"]);

    // Verify fetch never sent an Authorization header (prevents S3 redirect 403)
    expect(seenRequests).toHaveLength(1);
    expect(seenRequests[0]?.authHeader).toBeNull();

    // Verify photo-1.webp and de.md were created
    expect(existsSync(join(recipesRoot, "omas_kasespatzle", "photo-1.webp"))).toBe(true);
    expect(existsSync(result.filePath)).toBe(true);

    const savedMd = readFileSync(result.filePath, "utf8");
    const parsed = parseAndHealRecipeMarkdown(savedMd, result.slug);
    expect(parsed.healed).toBe(false);
    expect(parsed.frontmatter["title"]).toBe("Oma's Käsespätzle");
    expect(parsed.frontmatter["author"]).toBe("Lukas");
    expect(parsed.frontmatter["servings"]).toBe(4);
    expect(parsed.frontmatter["tags"]).toEqual(["dinner", "family"]);
    expect(parsed.frontmatter["images"]).toEqual(["./photo-1.webp"]);
    expect(parsed.frontmatter["translation_status"]).toBe("human");

    // Plain lines were formatted into list items & steps, and non-inline photo placed under ## Fotos
    expect(parsed.body).toContain("## Zutaten\n\n- 400 g Mehl\n- 4 Eier\n- 200 g Bergkäse");
    expect(parsed.body).toContain("## Zubereitung\n\n1. Mehl, Eier und Wasser");
    expect(parsed.body).toContain("## Hinweise\n\nDazu passt grüner Salat.");
    expect(parsed.body).toContain("## Fotos\n\n![Oma's Käsespätzle](./photo-1.webp)");

    const ghOut = readFileSync(outputFile, "utf8");
    expect(ghOut).toContain("slug=omas_kasespatzle\n");
    expect(ghOut).toContain("locale=de\n");
    expect(ghOut).toContain("live_url=https://mowery.dev/de/recipes/omas_kasespatzle/\n");
  });

  test("strips copy-pasted timer chip UI lines and promotes bare section headings in instructions", async () => {
    const recipesRoot = createTempDir("mowery-issue-timer-strip-");
    const pastedFromRenderedSiteIssue = [
      "### Recipe Title",
      "",
      "Dinner Steak for 4 in half an hour",
      "",
      "### Your Name",
      "",
      "Regina Souza (Julia Child)",
      "",
      "### Language",
      "",
      "English (en)",
      "",
      "### Servings",
      "",
      "4",
      "",
      "### Tags",
      "",
      "- [x] dinner",
      "",
      "### Short Description",
      "",
      "Julia Child's cook book",
      "",
      "### Ingredients",
      "",
      "- 3 Tb minced onions (or scallions, or shallots)",
      "- 1 1/2 Tb soy sauce",
      "",
      "### Instructions",
      "",
      "Mix the marinade ingredients in a bowl. Leave for at least 20 minutes.",
      "",
      "⏱",
      "Start 10m timer",
      "",
      "Broiling",
      "This will take only 15-20 minutes in all. Turn after 5-10 minutes and serve immediately.",
      "",
      "⏱",
      "Start 10m timer",
      "",
      "### Notes & Photos",
      "",
      "_No response_",
    ].join("\n");

    const result = await ingestRecipeIssue({
      recipesRoot,
      issueBody: pastedFromRenderedSiteIssue,
      date: "2026-12-22",
    });

    const savedMd = readFileSync(result.filePath, "utf8");
    expect(savedMd).not.toContain("⏱");
    expect(savedMd).not.toContain("Start 10m timer");
    expect(savedMd).toContain("### Broiling");
    expect(savedMd).toContain("1. This will take only 15-20 minutes in all.");

    // Verify programmatic/test calls without githubOutputPath never touch process.env.GITHUB_OUTPUT
    const sentinelOutput = join(recipesRoot, "ci_github_output_sentinel.txt");
    writeFileSync(sentinelOutput, "title=Real Issue Recipe\n", "utf8");
    const prevGhOut = process.env["GITHUB_OUTPUT"];
    process.env["GITHUB_OUTPUT"] = sentinelOutput;
    try {
      await ingestRecipeIssue({
        recipesRoot,
        issueBody: pastedFromRenderedSiteIssue,
        date: "2026-12-22",
      });
    } finally {
      if (prevGhOut === undefined) {
        Reflect.deleteProperty(process.env, "GITHUB_OUTPUT");
      } else {
        process.env["GITHUB_OUTPUT"] = prevGhOut;
      }
    }
    expect(readFileSync(sentinelOutput, "utf8")).toBe("title=Real Issue Recipe\n");
  });
});

describe("translateRecipes & ai_body_hash human-override invariant", () => {
  test("promotes 1-word human-edited 'auto' file to 'human' without overwriting, while refreshing untouched 'auto' file when source changes", async () => {
    const recipesRoot = createTempDir("mowery-translate-test-");
    const soupDir = join(recipesRoot, "tomato_soup");
    mkdirSync(soupDir, { recursive: true });

    const enPath = join(soupDir, "en.md");
    const dePath = join(soupDir, "de.md");
    const ptPath = join(soupDir, "pt-BR.md");

    const sourceV1 = [
      "---",
      'title: "Tomato Soup"',
      'author: "Clara"',
      "date: 2025-10-01",
      'description: "Simple roasted tomato soup."',
      "servings: 4",
      "tags:",
      "  - soup",
      "---",
      "",
      "## Ingredients",
      "",
      "- 1 kg tomatoes",
      "- 2 cloves garlic",
      "",
      "## Instructions",
      "",
      "1. Roast tomatoes and blend.",
      "",
    ].join("\n");
    writeFileSync(enPath, sourceV1, "utf8");

    const callsV1: string[] = [];
    const translatorV1 = async (req: TranslationRequest) => {
      callsV1.push(`${req.sourceLocale}->${req.targetLocale}`);
      if (req.targetLocale === "de") {
        return {
          title: "Tomatensuppe",
          description: "Einfache geröstete Tomatensuppe.",
          markdownBody:
            "## Zutaten\n\n- 1 kg Tomaten\n- 2 Knoblauchzehen\n\n## Zubereitung\n\n1. Tomaten rösten und pürieren.",
        };
      }
      return {
        title: "Sopa de Tomate",
        description: "Sopa simples de tomate assado.",
        markdownBody:
          "## Ingredientes\n\n- 1 kg tomates\n- 2 dentes de alho\n\n## Modo de Preparo\n\n1. Asse os tomates e bata.",
      };
    };

    const firstRun = await translateRecipes(recipesRoot, { translator: translatorV1 });
    expect(callsV1).toEqual(["en->de", "en->pt-BR"]);
    expect(firstRun.translatedFiles).toHaveLength(2);

    // Re-running with identical source should make zero translation calls
    const cachedCalls: string[] = [];
    await translateRecipes(recipesRoot, {
      translator: async (req) => {
        cachedCalls.push(req.targetLocale);
        return translatorV1(req);
      },
    });
    expect(cachedCalls).toHaveLength(0);

    // Simulate a human editing ONE word in `de.md` ("pürieren" -> "fein pürieren") WITHOUT editing frontmatter!
    const deRawBeforeEdit = readFileSync(dePath, "utf8");
    expect(deRawBeforeEdit).toContain('translation_status: "auto"');
    const deHumanEdited = deRawBeforeEdit.replace("und pürieren.", "und fein pürieren.");
    expect(deHumanEdited).not.toBe(deRawBeforeEdit);
    writeFileSync(dePath, deHumanEdited, "utf8");

    // Now update the English source recipe so `source_body_hash` changes!
    const sourceV2 = sourceV1.replace("- 2 cloves garlic", "- 4 cloves garlic");
    writeFileSync(enPath, sourceV2, "utf8");

    const callsV2: string[] = [];
    const secondRun = await translateRecipes(recipesRoot, {
      translator: async (req) => {
        callsV2.push(`${req.sourceLocale}->${req.targetLocale}`);
        return {
          title: req.targetLocale === "de" ? "ÜBERSCHRIEBEN FEHLER" : "Sopa de Tomate (v2)",
          description: "Sopa atualizada com mais alho.",
          markdownBody:
            "## Ingredientes\n\n- 1 kg tomates\n- 4 dentes de alho\n\n## Modo de Preparo\n\n1. Asse os tomates e bata bem.",
        };
      },
    });

    // 1. `de.md` was promoted to human, provenance hashes stripped, and NEVER sent to translator or overwritten!
    expect(secondRun.promotedToHuman).toEqual([dePath]);
    expect(callsV2).toEqual(["en->pt-BR"]);

    const deAfter = parseAndHealRecipeMarkdown(readFileSync(dePath, "utf8"), "tomato_soup");
    expect(deAfter.frontmatter["translation_status"]).toBe("human");
    expect(deAfter.frontmatter["ai_body_hash"]).toBeUndefined();
    expect(deAfter.frontmatter["source_body_hash"]).toBeUndefined();
    expect(deAfter.frontmatter["translated_from"]).toBeUndefined();
    expect(deAfter.body).toContain("und fein pürieren.");
    expect(deAfter.body).not.toContain("ÜBERSCHRIEBEN");

    // 2. Untouched `pt-BR.md` WAS refreshed to v2 with updated hashes!
    const ptAfter = parseAndHealRecipeMarkdown(readFileSync(ptPath, "utf8"), "tomato_soup");
    const enAfter = parseAndHealRecipeMarkdown(readFileSync(enPath, "utf8"), "tomato_soup");
    expect(ptAfter.frontmatter["title"]).toBe("Sopa de Tomate (v2)");
    expect(ptAfter.frontmatter["translation_status"]).toBe("auto");
    expect(ptAfter.frontmatter["translated_from"]).toBe("en");
    expect(ptAfter.frontmatter["source_body_hash"]).toBe(
      hashRecipeContent("Tomato Soup", "Simple roasted tomato soup.", enAfter.body),
    );
    expect(ptAfter.frontmatter["ai_body_hash"]).toBe(
      hashRecipeContent("Sopa de Tomate (v2)", "Sopa atualizada com mais alho.", ptAfter.body),
    );
    expect(ptAfter.body).toContain("- 4 dentes de alho");
  });

  test("calls Gemini REST API with x-goog-api-key and never throws on quota or network errors", async () => {
    const recipesRoot = createTempDir("mowery-gemini-rest-test-");
    const cakeDir = join(recipesRoot, "lemon_cake");
    mkdirSync(cakeDir, { recursive: true });
    writeFileSync(
      join(cakeDir, "en.md"),
      `---\ntitle: "Lemon Cake"\ndescription: "Bright citrus cake."\n---\n\n## Ingredients\n\n- 2 lemons\n\n![Cake](./cake.webp)\n`,
      "utf8",
    );

    const requests: Array<{ readonly url: string; readonly apiKey: string | null }> = [];
    const mockGeminiFetch: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);
      requests.push({ url, apiKey: headers.get("x-goog-api-key") });

      // Simulate success for first call (de) and HTTP 429 quota exhaustion for second call (pt-BR)
      if (requests.length === 1) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    { thought: true, text: "Thinking about German culinary terms..." },
                    {
                      text: JSON.stringify({
                        title: "Zitronenkuchen",
                        description: "Frischer Zitruskuchen.",
                        markdownBody: "## Zutaten\n\n- 2 Zitronen\n\n![Kuchen](./cake.webp)",
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      return new Response("RESOURCE_EXHAUSTED", { status: 429 });
    };

    const summary = await translateRecipes(recipesRoot, {
      apiKey: "test-gemini-key",
      fetchImpl: mockGeminiFetch,
    });

    expect(requests).toHaveLength(2);
    expect(requests[0]?.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-helium:generateContent",
    );
    expect(requests[0]?.apiKey).toBe("test-gemini-key");

    // de.md succeeded; pt-BR.md failed gracefully with a warning and no stub file
    expect(summary.translatedFiles).toEqual([join(cakeDir, "de.md")]);
    expect(summary.warnings).toHaveLength(1);
    expect(existsSync(join(cakeDir, "de.md"))).toBe(true);
    expect(existsSync(join(cakeDir, "pt-BR.md"))).toBe(false);
  });
});

describe("end-to-end GitHub Issue pipeline against full build, static checks, and axe-core", () => {
  test("ingests torture-test English & German GitHub Issues on top of the existing repo, builds baseline + 2 recipes, passes check:recipes, and passes real-browser axe-core", async () => {
    const tempProject = createTempDir("mowery-e2e-issue-project-");

    // Stage a full working copy of content/recipes, static/, src/, and symlinked node_modules + .cache
    mkdirSync(join(tempProject, "content"), { recursive: true });
    cpSync(join(repoRoot, "content", "recipes"), join(tempProject, "content", "recipes"), {
      recursive: true,
    });
    cpSync(join(repoRoot, "static"), join(tempProject, "static"), { recursive: true });
    cpSync(join(repoRoot, "src"), join(tempProject, "src"), { recursive: true });
    symlinkSync(join(repoRoot, "node_modules"), join(tempProject, "node_modules"));
    if (existsSync(join(repoRoot, ".cache"))) {
      mkdirSync(join(tempProject, ".cache"), { recursive: true });
      cpSync(join(repoRoot, ".cache"), join(tempProject, ".cache"), { recursive: true });
    }

    const tempRecipesRoot = join(tempProject, "content", "recipes");
    const baselineRecipeCount = loadAllRecipes(tempRecipesRoot).length;

    // Mock attachment fetcher: first attachment succeeds with PNG bytes; second attachment returns 404
    const mockIssueFetch: FetchLike = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("good-attachment")) {
        return new Response(TINY_PNG_BYTES, {
          status: 200,
          headers: { "content-type": "image/png" },
        });
      }
      return new Response("Not Found", { status: 404 });
    };

    // Issue #1 (Trusted path): Messy real-world user input with:
    // - Brackets, quotes, ampersand, and colon in title
    // - Nested `### For the Cake` & `### For the Frosting` subheadings inside Ingredients & Instructions
    // - Redundant leading `Ingredients:` and `Instructions:` headers
    // - Raw HTML `<h1>` and `<h5>` tags, raw `<img width="800" src="...">` GitHub attachment, broken attachment, and Hugo-like `{{<` braces
    const messyEnglishIssue = [
      "### Recipe Title",
      "",
      'Grandma\'s [Famous] "Spiced Apple & Walnut" Cake: Holiday Edition',
      "",
      "### Your Name",
      "",
      'Auntie Marge & "Uncle" Bob',
      "",
      "### Language",
      "",
      "English (en)",
      "",
      "### Servings",
      "",
      "12 slices",
      "",
      "### Tags",
      "",
      "- [X] dessert",
      "- [x] family",
      "- [ ] soup",
      "",
      "### Short Description",
      "",
      "Warm spiced apple cake with cream cheese frosting & toasted walnuts.",
      "",
      "### Ingredients",
      "",
      "Ingredients:",
      "### For the Cake",
      "2 cups flour",
      "1 1/2 tsp cinnamon",
      "3 tart apples, diced",
      "",
      "### For the Frosting",
      "1 cup powdered sugar",
      "2 tbsp butter",
      "",
      "### Instructions",
      "",
      "## Instructions",
      "### Cake Batter",
      "Preheat oven to 350°F.",
      "Fold diced apples into the spiced flour mixture.",
      "<h5>Frosting Step</h5>",
      "Beat butter and powdered sugar until fluffy.",
      "",
      "### Notes & Photos",
      "",
      "<h1>Family Tip</h1>",
      "Store covered for 3 days. Avoid {{< raw shortcode >}} glitches!",
      '<img width="1170" height="878" alt="Image" src="https://github.com/user-attachments/assets/good-attachment-1111" />',
      '<img width="600" src="https://github.com/user-attachments/assets/broken-attachment-404" />',
    ].join("\n");

    const ingestedEn = await ingestRecipeIssue({
      recipesRoot: tempRecipesRoot,
      issueBody: messyEnglishIssue,
      date: "2026-12-22",
      fetchImpl: mockIssueFetch,
    });

    // Verify nested `### For the Frosting` was NOT truncated by parseIssueFormSections!
    const savedEnMd = readFileSync(ingestedEn.filePath, "utf8");
    expect(savedEnMd).toContain("### For the Cake");
    expect(savedEnMd).toContain("### For the Frosting");
    expect(savedEnMd).toContain("- 1 cup powdered sugar");
    expect(savedEnMd).not.toContain("{{<");
    expect(savedEnMd).not.toContain("broken-attachment-404");

    // Simulate translation where LLM accidentally translates `./photo-1.webp` -> `./foto-1.webp`
    await translateRecipes(tempRecipesRoot, {
      translator: async (req) => {
        if (req.slug !== ingestedEn.slug) {
          return {
            title: req.title,
            description: req.description,
            markdownBody: req.markdownBody,
          };
        }
        return {
          title:
            req.targetLocale === "de"
              ? "Omas Gewürzter Apfel-Walnuss-Kuchen"
              : "Bolo de Maçã com Nozes da Vovó",
          description: req.description,
          markdownBody: req.markdownBody.replace("./photo-1.webp", "./foto-1.webp"),
        };
      },
    });

    // Verify hallucinated `./foto-1.webp` was automatically repaired back to `./photo-1.webp`!
    const savedDeMd = readFileSync(join(tempRecipesRoot, ingestedEn.slug, "de.md"), "utf8");
    expect(savedDeMd).toContain("(./photo-1.webp)");
    expect(savedDeMd).not.toContain("foto-1.webp");

    // Issue #2 (External contributor PR path with `--no-translate` in Deutsch):
    const externalGermanIssue = [
      "### Recipe Title",
      "",
      "Schwäbischer Kartoffelsalat",
      "",
      "### Your Name",
      "",
      "Moritz",
      "",
      "### Language",
      "",
      "Deutsch (de)",
      "",
      "### Servings",
      "",
      "6",
      "",
      "### Tags",
      "",
      "- [x] lunch",
      "- [x] dinner",
      "",
      "### Short Description",
      "",
      "Warm potato salad dressed with hot broth, vinegar, and mustard.",
      "",
      "### Ingredients",
      "",
      "1 kg festkochende Kartoffeln",
      "250 ml heiße Fleischbrühe",
      "3 EL Essig",
      "",
      "### Instructions",
      "",
      "Kartoffeln kochen, pellen und noch warm in Scheiben schneiden.",
      "Heiße Brühe und Essig darübergeben und ziehen lassen.",
      "",
      "### Notes & Photos",
      "",
      "_No response_",
    ].join("\n");

    const ingestedDeOnly = await ingestRecipeIssue({
      recipesRoot: tempRecipesRoot,
      issueBody: externalGermanIssue,
      date: "2026-12-22",
    });
    await healRecipesDirectory(tempRecipesRoot);

    // Build all recipes (existing baseline + 2 issue-ingested) and run check-recipes static HTML audit!
    const stats = await buildSite(tempProject);
    expect(stats.recipeCount).toBe(baselineRecipeCount + 2);

    const validationErrors = validateRepositoryContent(tempProject);
    expect(validationErrors).toEqual([]);

    // Verify real-browser axe-core WCAG 2.2 AA + target-size passes on the newly generated Issue pages!
    const distDir = join(tempProject, "dist");
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        const rel = url.pathname.replace(/^\/+/, "");
        const candidate =
          rel === "" || rel.endsWith("/")
            ? join(distDir, rel, "index.html")
            : existsSync(join(distDir, rel))
              ? join(distDir, rel)
              : join(distDir, rel, "index.html");
        if (!existsSync(candidate)) {
          return new Response("Not Found", { status: 404 });
        }
        return new Response(Bun.file(candidate));
      },
    });

    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();

      for (const route of [
        `/recipes/${ingestedEn.slug}/`,
        `/de/recipes/${ingestedEn.slug}/`,
        `/de/recipes/${ingestedDeOnly.slug}/`,
        `/recipes/${ingestedDeOnly.slug}/`, // English fallback shell wrapping German recipe (WCAG 3.1.2 lang="de")
      ]) {
        await page.goto(`http://127.0.0.1:${server.port}${route}`, {
          waitUntil: "domcontentloaded",
        });
        await page.addScriptTag({ content: axeSource });
        const violations = await page.evaluate(async () => {
          const axeGlobal = (
            globalThis as unknown as {
              axe: {
                run: (
                  ctx: Document,
                  opts: unknown,
                ) => Promise<{ violations: Array<{ id: string; description: string }> }>;
              };
            }
          ).axe;
          const res = await axeGlobal.run(document, {
            runOnly: {
              type: "tag",
              values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"],
            },
            rules: { "target-size": { enabled: true } },
          });
          return res.violations.map((v) => `${v.id}: ${v.description}`);
        });
        expect(violations).toEqual([]);
      }

      // Confirm WCAG 3.1.2 lang="de" on fallback English route wrapping the German-only recipe
      expect(await page.getAttribute("#recipe-content", "lang")).toBe("de");
      await context.close();
    } finally {
      await browser.close();
      server.stop(true);
    }
  }, 35_000);
});

describe("SSRF, media hardening, sanitization, YAML healing, and hash compatibility", () => {
  test("blocks non-HTTPS, credentialed, private/metadata IPs, raw IPs, disallowed hosts, and DNS-to-private URLs", async () => {
    expect(isPrivateOrReservedIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("10.0.0.5")).toBe(true);
    expect(isPrivateOrReservedIp("172.16.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("192.168.1.10")).toBe(true);
    expect(isPrivateOrReservedIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedIp("100.64.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("::1")).toBe(true);
    expect(isPrivateOrReservedIp("fe80::1")).toBe(true);
    expect(isPrivateOrReservedIp("fc00::1")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedIp("140.82.121.4")).toBe(false);

    await expect(
      validateImageDownloadUrl("http://github.com/user-attachments/assets/abc"),
    ).rejects.toThrow(/non-HTTPS/i);
    await expect(
      validateImageDownloadUrl("https://user:pass@github.com/user-attachments/assets/abc"),
    ).rejects.toThrow(/credential/i);
    await expect(
      validateImageDownloadUrl("https://169.254.169.254/latest/meta-data/"),
    ).rejects.toThrow(/private|reserved/i);
    await expect(validateImageDownloadUrl("https://localhost/secret.png")).rejects.toThrow(
      /localhost|internal/i,
    );
    await expect(validateImageDownloadUrl("https://evil.example/photo.png")).rejects.toThrow(
      /disallowed/i,
    );
    await expect(validateImageDownloadUrl("https://140.82.121.4/photo.png")).rejects.toThrow(
      /IP literal/i,
    );
    await expect(
      validateImageDownloadUrl("https://github.com/user-attachments/assets/abc", {
        lookupImpl: async () => [{ address: "127.0.0.1", family: 4 }],
      }),
    ).rejects.toThrow(/private|reserved/i);

    const valid = await validateImageDownloadUrl(
      "https://github.com/user-attachments/assets/11111111-2222-3333-4444-555555555555",
      {
        lookupImpl: async () => [{ address: "140.82.121.4", family: 4 }],
      },
    );
    expect(valid.hostname).toBe("github.com");
  });

  test("blocks bad redirects, follows allowed S3/githubusercontent redirects, enforces byte cap, and checks magic bytes", async () => {
    // 1. Redirect to metadata IP is blocked
    await expect(
      downloadValidatedImage("https://github.com/user-attachments/assets/bad-meta", {
        fetchImpl: async () =>
          new Response(null, {
            status: 302,
            headers: { location: "http://169.254.169.254/latest/meta-data/" },
          }),
      }),
    ).rejects.toThrow(/non-HTTPS|private|metadata/i);

    // 2. Redirect to arbitrary host is blocked
    await expect(
      downloadValidatedImage("https://github.com/user-attachments/assets/bad-host", {
        fetchImpl: async () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://attacker.example/evil.png" },
          }),
      }),
    ).rejects.toThrow(/disallowed/i);

    // 3. Redirect to private-user-images.githubusercontent.com succeeds with zero Authorization header
    const seenUrls: string[] = [];
    const okDownload = await downloadValidatedImage(
      "https://github.com/user-attachments/assets/ok-redirect",
      {
        fetchImpl: async (input, init) => {
          const url =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          seenUrls.push(url);
          expect(new Headers(init?.headers).get("authorization")).toBeNull();
          expect(init?.redirect).toBe("manual");
          if (seenUrls.length === 1) {
            return new Response(null, {
              status: 302,
              headers: {
                location:
                  "https://private-user-images.githubusercontent.com/1234/photo.png?token=sig",
              },
            });
          }
          return new Response(TINY_PNG_BYTES, {
            status: 200,
            headers: { "content-type": "image/png" },
          });
        },
      },
    );
    expect(seenUrls).toHaveLength(2);
    expect(okDownload.ext).toBe(".png");
    expect(okDownload.format).toBe("png");

    // 4. Streaming byte cap enforced even without content-length
    await expect(
      downloadValidatedImage("https://github.com/user-attachments/assets/too-big", {
        maxBytes: 20,
        fetchImpl: async () =>
          new Response(new Uint8Array(100), {
            status: 200,
          }),
      }),
    ).rejects.toThrow(/maximum allowed size/i);

    // 5. Magic-byte validation rejects HTML/SVG disguised as PNG
    expect(
      detectImageFormatFromBytes(new TextEncoder().encode("<html>not image</html>")),
    ).toBeUndefined();
    expect(
      detectImageFormatFromBytes(new TextEncoder().encode("<svg onload=alert(1)></svg>")),
    ).toBeUndefined();
    expect(detectImageFormatFromBytes(TINY_PNG_BYTES)?.ext).toBe(".png");
    await expect(
      downloadValidatedImage("https://github.com/user-attachments/assets/fake-png", {
        fetchImpl: async () =>
          new Response(new TextEncoder().encode("<html>spoof</html>"), {
            status: 200,
            headers: { "content-type": "image/png" },
          }),
      }),
    ).rejects.toThrow(/magic-byte/i);
  });

  test("enforces max image count per recipe, strips broken markdown attachment refs, and uses safe ffmpeg args", async () => {
    const ffmpegArgs = buildFfmpegArgs("/tmp/in.gif", "/tmp/out.webp", 1200, 80);
    expect(ffmpegArgs).toContain("-protocol_whitelist");
    const protoIdx = ffmpegArgs.indexOf("-protocol_whitelist");
    expect(ffmpegArgs[protoIdx + 1]).toBe("file");
    expect(ffmpegArgs).toContain("-nostdin");

    const recipesRoot = createTempDir("mowery-media-limits-");
    let fetchCalls = 0;
    const issueBody = [
      "### Recipe Title",
      "Photo Cap Test",
      "### Ingredients",
      "- 1 egg",
      "### Instructions",
      "1. Cook egg.",
      "### Notes & Photos",
      "![Photo 1](https://github.com/user-attachments/assets/1111)",
      "![Photo 2](https://github.com/user-attachments/assets/2222)",
      "![Photo 3](https://github.com/user-attachments/assets/3333)",
      "![Broken](https://github.com/user-attachments/assets/404-broken)",
    ].join("\n");

    const res = await ingestRecipeIssue({
      recipesRoot,
      issueBody,
      date: "2026-12-25",
      maxImages: 2,
      fetchImpl: async (input) => {
        fetchCalls += 1;
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes("404-broken")) {
          return new Response("Not Found", { status: 404 });
        }
        return new Response(TINY_PNG_BYTES, { status: 200 });
      },
    });
    expect(res.images).toHaveLength(2);
    expect(fetchCalls).toBe(2);
    const saved = readFileSync(res.filePath, "utf8");
    expect(saved).not.toContain("user-attachments/assets/3333");
    expect(saved).not.toContain("user-attachments/assets/404-broken");
  });

  test("sanitizes raw HTML and dangerous URLs in both issue submissions and Gemini translations", async () => {
    const cleaned = sanitizeMarkdownHtmlAndUrls(
      [
        "Safe intro <script>alert(1)</script>!",
        '<iframe src="https://evil.example"></iframe>',
        "[click me](javascript:alert(1))",
        "[vb](vbscript:msgbox(1))",
        "![xss](data:text/html,<script>alert(1)</script>)",
        "[good](https://example.com/recipe)",
      ].join("\n"),
      "Soup",
    );
    expect(cleaned).not.toContain("<script");
    expect(cleaned).not.toContain("<iframe");
    expect(cleaned).not.toContain("javascript:");
    expect(cleaned).not.toContain("vbscript:");
    expect(cleaned).not.toContain("data:text/html");
    expect(cleaned).toContain("click me");
    expect(cleaned).toContain("[good](https://example.com/recipe)");

    const recipesRoot = createTempDir("mowery-xss-translate-");
    const dir = join(recipesRoot, "safe_broth");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "en.md"),
      `---\ntitle: "Safe Broth"\ndescription: "Warm broth."\n---\n\n## Ingredients\n\n- 1 L water\n`,
      "utf8",
    );

    await translateRecipes(recipesRoot, {
      translator: async () => ({
        title: "<b>Sichere Brühe</b><script>alert(1)</script>",
        description: "<img src=x onerror=alert(1)>Warme Brühe.",
        markdownBody:
          '## Zutaten\n\n- 1 L Wasser\n\n<script>alert("xss")</script>\n[link](javascript:alert(2))\n![bad](data:text/html,boom)',
      }),
    });

    const deRaw = readFileSync(join(dir, "de.md"), "utf8");
    expect(deRaw).not.toContain("<script");
    expect(deRaw).not.toContain("onerror=");
    expect(deRaw).not.toContain("javascript:");
    expect(deRaw).not.toContain("data:text/html");
    expect(deRaw).toContain('title: "Sichere Brühe"');
    expect(deRaw).toContain('description: "Warme Brühe."');
  });

  test("preserves nested YAML maps, leading '+' values, single quotes with double quotes, and refuses destructive lossy overwrites", async () => {
    const validNestedYaml = [
      "---",
      "title: 'Grandma''s \"Best\" Soup'",
      'description: "+1 extra flavorful broth"',
      "nutrition:",
      "  calories: 250",
      "  protein: 12",
      "---",
      "",
      "- 1 carrot",
      "",
    ].join("\n");
    const parsedNested = parseAndHealRecipeMarkdown(validNestedYaml, "nested_soup");
    expect(parsedNested.healed).toBe(false);
    expect(parsedNested.lossy).toBe(false);
    expect(parsedNested.frontmatter["title"]).toBe('Grandma\'s "Best" Soup');
    expect(parsedNested.frontmatter["description"]).toBe("+1 extra flavorful broth");
    expect(parsedNested.frontmatter["nutrition"]).toEqual({ calories: 250, protein: 12 });

    // Lossy salvage must NEVER overwrite the original file on disk
    const recipesRoot = createTempDir("mowery-lossy-yaml-");
    const brokenDir = join(recipesRoot, "broken_recipe");
    mkdirSync(brokenDir, { recursive: true });
    const brokenRaw = [
      "---",
      'title: "Broken [unclosed',
      "tags: [a, [b, c",
      'weird: "a" "b" "c"',
      "---",
      "",
      "- 1 egg",
      "",
    ].join("\n");
    const brokenPath = join(brokenDir, "en.md");
    writeFileSync(brokenPath, brokenRaw, "utf8");

    const parsedLossy = parseAndHealRecipeMarkdown(brokenRaw, "broken_recipe");
    expect(parsedLossy.lossy).toBe(true);

    const summary = await healRecipesDirectory(recipesRoot);
    expect(summary.skippedLossyFiles).toContain(brokenPath);
    expect(readFileSync(brokenPath, "utf8")).toBe(brokenRaw);
  });

  test("supports ':' bullets/steps, fractional servings, and caps long recipe slugs safely", () => {
    expect(formatIngredientsMarkdown(": 2 cups flour\n: 1 tsp salt\nSauce:\n1 tbsp butter:")).toBe(
      "- 2 cups flour\n- 1 tsp salt\n### Sauce:\n- 1 tbsp butter:",
    );
    expect(
      formatInstructionsMarkdown("1: Preheat oven.\n2: Mix batter.\n: Bake until golden."),
    ).toBe("1. Preheat oven.\n2. Mix batter.\n3. Bake until golden.");

    expect(parseServingsInput("4")).toBe(4);
    expect(parseServingsInput("4.5 servings")).toBe(4.5);
    expect(parseServingsInput("4,5")).toBe(4.5);
    expect(parseServingsInput("1/2")).toBe(0.5);
    expect(parseServingsInput("1 1/2 loaves")).toBe(1.5);
    expect(parseServingsInput("2½")).toBe(2.5);
    expect(parseServingsInput("0")).toBeUndefined();

    const longSlug = slugifyRecipeTitle(
      "Grandma's Extra Special Super Delicious Slow Roasted Herb Garlic Butter Chicken With Crispy Potatoes And Rosemary",
    );
    expect(longSlug.length).toBeLessThanOrEqual(MAX_RECIPE_SLUG_LENGTH);
    expect(longSlug.endsWith("_")).toBe(false);
  });

  test("does not move flat images when target <locale>.md exists and never overwrites existing <stem>.webp", async () => {
    const recipesRoot = createTempDir("mowery-collision-");

    // 1. Existing recipe folder with en.md — flat duplicate must NOT steal its image
    const existingDir = join(recipesRoot, "existing_dish");
    mkdirSync(existingDir, { recursive: true });
    writeFileSync(
      join(existingDir, "en.md"),
      `---\ntitle: "Existing Dish"\n---\n\n- 1 egg\n`,
      "utf8",
    );
    const flatImgPath = join(recipesRoot, "shared.png");
    writeFileSync(flatImgPath, TINY_PNG_BYTES);
    writeFileSync(
      join(recipesRoot, "existing_dish.md"),
      `---\ntitle: "Duplicate Flat"\nimages:\n  - "./shared.png"\n---\n\n- 2 eggs\n`,
      "utf8",
    );

    // 2. Existing distinct photo.webp in another folder + incoming photo.png must produce photo-2.webp
    const imgDir = join(recipesRoot, "distinct_photo");
    mkdirSync(imgDir, { recursive: true });
    const existingWebpSentinel = new TextEncoder().encode(
      "RIFF\x10\x00\x00\x00WEBPexisting-sentinel",
    );
    writeFileSync(join(imgDir, "photo.webp"), existingWebpSentinel);
    writeFileSync(join(imgDir, "photo.png"), TINY_PNG_BYTES);
    writeFileSync(
      join(imgDir, "en.md"),
      `---\ntitle: "Distinct Photo"\nimages:\n  - "./photo.webp"\n  - "./photo.png"\n---\n\n![Old](./photo.webp)\n![New](./photo.png)\n`,
      "utf8",
    );

    await healRecipesDirectory(recipesRoot);

    // Flat image was NOT moved into existing_dish because existing_dish/en.md already existed
    expect(existsSync(flatImgPath)).toBe(true);
    expect(existsSync(join(existingDir, "shared.png"))).toBe(false);

    // Existing photo.webp was NOT overwritten; photo.png became photo-2.webp
    expect(Buffer.compare(readFileSync(join(imgDir, "photo.webp")), existingWebpSentinel)).toBe(0);
    expect(existsSync(join(imgDir, "photo-2.webp"))).toBe(true);
    const updatedMd = readFileSync(join(imgDir, "en.md"), "utf8");
    expect(updatedMd).toContain("./photo.webp");
    expect(updatedMd).toContain("./photo-2.webp");
  });

  test("keeps legacy body-only hashes compatible while v2 hashes detect title/description changes", async () => {
    const body = "## Ingredients\n\n- 1 cup oats";
    const legacyHash = hashMarkdownBody(body);
    expect(matchesRecipeContentHash(legacyHash, "Old Title", "Old Desc", body)).toBe(true);
    expect(matchesRecipeContentHash(legacyHash, "New Title", "New Desc", body)).toBe(true);

    const v2Hash = hashRecipeContent("Old Title", "Old Desc", body);
    expect(v2Hash.startsWith("v2:")).toBe(true);
    expect(matchesRecipeContentHash(v2Hash, "Old Title", "Old Desc", body)).toBe(true);
    expect(matchesRecipeContentHash(v2Hash, "New Title", "Old Desc", body)).toBe(false);
    expect(matchesRecipeContentHash(v2Hash, "Old Title", "New Desc", body)).toBe(false);

    // Verify editing source description triggers re-translation for a v2-hashed auto file
    const recipesRoot = createTempDir("mowery-v2-hash-");
    const dishDir = join(recipesRoot, "oat_porridge");
    mkdirSync(dishDir, { recursive: true });
    const enPath = join(dishDir, "en.md");
    writeFileSync(
      enPath,
      `---\ntitle: "Oat Porridge"\ndescription: "Warm oats."\n---\n\n${body}\n`,
      "utf8",
    );

    let callCount = 0;
    const translator = async (req: TranslationRequest) => {
      callCount += 1;
      return {
        title: req.targetLocale === "de" ? "Haferbrei" : "Mingau de Aveia",
        description: `${req.description} (${req.targetLocale})`,
        markdownBody: body,
      };
    };

    await translateRecipes(recipesRoot, { translator });
    expect(callCount).toBe(2);

    // Unchanged source -> 0 calls
    await translateRecipes(recipesRoot, { translator });
    expect(callCount).toBe(2);

    // Update ONLY description (body unchanged!) -> v2 hash invalidates and triggers 2 re-translations
    writeFileSync(
      enPath,
      `---\ntitle: "Oat Porridge"\ndescription: "Creamy cinnamon oats."\n---\n\n${body}\n`,
      "utf8",
    );
    await translateRecipes(recipesRoot, { translator });
    expect(callCount).toBe(4);
  });
});
