import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type FetchLike,
  type TranslationRequest,
  hashMarkdownBody,
  healRecipesDirectory,
  ingestRecipeIssue,
  parseAndHealRecipeMarkdown,
  translateRecipes,
} from "../scripts/sync-content.ts";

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
      expect(init?.redirect).toBe("follow");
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
    expect(ptAfter.frontmatter["source_body_hash"]).toBe(hashMarkdownBody(enAfter.body));
    expect(ptAfter.frontmatter["ai_body_hash"]).toBe(hashMarkdownBody(ptAfter.body));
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
