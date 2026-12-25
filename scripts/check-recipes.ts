import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadAllRecipes, splitMarkdownFrontmatter } from "../src/build/content-loader.ts";
import { sanitizeRecipeUrl } from "../src/build/markdown.ts";
import { LOCALES } from "../src/shared/types.ts";

const UNSAFE_HTML_RE =
  /<\s*(?:script|iframe|object|embed|applet|form|svg|math|base|meta|link)\b|\bon[a-z]+\s*=/iu;

export function validateRepositoryContent(
  projectRoot: string = resolve(import.meta.dir, ".."),
): readonly string[] {
  const errors: string[] = [];
  const recipesRoot = join(projectRoot, "content", "recipes");

  if (!existsSync(recipesRoot)) {
    return [`Missing content/recipes directory at ${recipesRoot}`];
  }

  // 0. Ensure no legacy Hugo directories, config files, or submodule metadata remain
  for (const legacyPath of [
    "themes",
    ".gitmodules",
    "archetypes",
    "layouts",
    "config.toml",
    "hugo.toml",
    ".hugo_build.lock",
  ]) {
    if (existsSync(join(projectRoot, legacyPath))) {
      errors.push(`Legacy Hugo artifact "${legacyPath}" must not exist in repository root.`);
    }
  }

  // 1. Check for stray flat .md files in content/recipes/
  for (const entry of readdirSync(recipesRoot)) {
    const full = join(recipesRoot, entry);
    if (statSync(full).isFile() && entry.endsWith(".md")) {
      errors.push(
        `Stray flat Markdown file found at content/recipes/${entry}; move into content/recipes/<slug>/en.md (or run bun run sync).`,
      );
    }
  }

  // 2. Check every recipe folder for valid frontmatter, zero Hugo shortcodes, safe HTML/URLs, and valid local image paths
  const folderCount = readdirSync(recipesRoot, { withFileTypes: true }).filter((entry) =>
    entry.isDirectory(),
  ).length;
  const groups = loadAllRecipes(recipesRoot, join(projectRoot, ".cache", "images"));
  if (groups.length === 0) {
    errors.push("Expected at least 1 recipe folder in content/recipes, found 0.");
  } else if (groups.length !== folderCount) {
    errors.push(
      `Loaded ${groups.length} recipe groups, but content/recipes contains ${folderCount} subdirectories.`,
    );
  }

  for (const group of groups) {
    const files = readdirSync(group.folderPath);
    const mdFiles = files.filter((f) => f.endsWith(".md"));
    if (mdFiles.length === 0) {
      errors.push(`Recipe folder content/recipes/${group.slug} contains no .md files.`);
    }

    for (const mdFile of mdFiles) {
      const fullMd = join(group.folderPath, mdFile);
      const raw = readFileSync(fullMd, "utf8");
      if (raw.includes("{{<") || raw.includes("{{%")) {
        errors.push(`Unconverted Hugo shortcode found in content/recipes/${group.slug}/${mdFile}.`);
      }

      const { rawYaml, body } = splitMarkdownFrontmatter(raw);
      if (body.trim() === "") {
        errors.push(`Empty recipe body in content/recipes/${group.slug}/${mdFile}.`);
      }

      if (UNSAFE_HTML_RE.test(body)) {
        errors.push(
          `Unsafe raw HTML or inline event handler found in content/recipes/${group.slug}/${mdFile}.`,
        );
      }

      if (rawYaml.trim() !== "") {
        try {
          Bun.YAML.parse(rawYaml);
        } catch (err) {
          errors.push(
            `Invalid YAML frontmatter in content/recipes/${group.slug}/${mdFile}: ${String(err)}`,
          );
        }
      }

      // Check local markdown image references ![...](...)
      const imgRegex = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
      for (const match of raw.matchAll(imgRegex)) {
        const ref = match[1];
        if (ref === undefined) {
          continue;
        }
        const safe = sanitizeRecipeUrl(ref, "image");
        if (safe === "") {
          errors.push(
            `Unsafe or invalid image URL "${ref}" in content/recipes/${group.slug}/${mdFile}.`,
          );
          continue;
        }
        if (/^https?:\/\//i.test(safe) || safe.startsWith("/")) {
          continue;
        }
        const cleanRef = safe.replace(/^\.\//, "");
        if (!existsSync(join(group.folderPath, cleanRef))) {
          errors.push(
            `Broken local image link "${ref}" in content/recipes/${group.slug}/${mdFile}.`,
          );
        }
      }

      // Check markdown links [...](...) (skipping image embeds already checked above)
      const linkRegex = /(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
      for (const match of body.matchAll(linkRegex)) {
        const href = match[1];
        if (href === undefined) {
          continue;
        }
        if (sanitizeRecipeUrl(href, "link") === "") {
          errors.push(
            `Unsafe or invalid link URL "${href}" in content/recipes/${group.slug}/${mdFile}.`,
          );
        }
      }
    }

    for (const loc of LOCALES) {
      const r = group.byLocale[loc];
      if (r.frontmatter.title.trim() === "") {
        errors.push(`Empty title for ${group.slug} (${loc}).`);
      }
      if (r.frontmatter.featuredImage !== undefined) {
        const safeFeatured = sanitizeRecipeUrl(r.frontmatter.featuredImage, "image");
        if (safeFeatured === "") {
          errors.push(
            `Unsafe featured_image "${r.frontmatter.featuredImage}" in ${group.slug} (${loc}).`,
          );
        } else if (!/^https?:\/\//i.test(safeFeatured) && !safeFeatured.startsWith("/")) {
          const cleanRef = safeFeatured.replace(/^\.\//, "");
          if (!existsSync(join(group.folderPath, cleanRef))) {
            errors.push(
              `Broken featured_image "${r.frontmatter.featuredImage}" in ${group.slug} (${loc}).`,
            );
          }
        }
      }
      for (const imgEntry of r.frontmatter.images) {
        const safeImg = sanitizeRecipeUrl(imgEntry, "image");
        if (safeImg === "") {
          errors.push(`Unsafe frontmatter image "${imgEntry}" in ${group.slug} (${loc}).`);
        } else if (!/^https?:\/\//i.test(safeImg) && !safeImg.startsWith("/")) {
          const cleanRef = safeImg.replace(/^\.\//, "");
          if (!existsSync(join(group.folderPath, cleanRef))) {
            errors.push(`Broken frontmatter image "${imgEntry}" in ${group.slug} (${loc}).`);
          }
        }
      }
      if (r.fileExistsOnDisk && r.schemaIngredients.length === 0) {
        errors.push(
          `Recipe ${group.slug} (${loc}) has no structured ingredient items (schemaIngredients is empty).`,
        );
      }
      if (r.fileExistsOnDisk && r.schemaInstructions.length === 0) {
        errors.push(
          `Recipe ${group.slug} (${loc}) has no instruction items (schemaInstructions is empty).`,
        );
      }
    }
  }

  // 3. Check required static root files
  const cnamePath = join(projectRoot, "static", "CNAME");
  if (!existsSync(cnamePath) || readFileSync(cnamePath, "utf8").trim() !== "mowery.dev") {
    errors.push("static/CNAME must exist and equal 'mowery.dev'.");
  }

  const assetLinksPath = join(projectRoot, "static", ".well-known", "assetlinks.json");
  if (!existsSync(assetLinksPath)) {
    errors.push("static/.well-known/assetlinks.json must exist for Android App Links.");
  } else {
    try {
      const parsedLinks = JSON.parse(readFileSync(assetLinksPath, "utf8")) as Array<{
        readonly relation?: readonly string[];
        readonly target?: {
          readonly namespace?: string;
          readonly package_name?: string;
          readonly site?: string;
        };
      }>;
      const packages = new Set(parsedLinks.map((entry) => entry.target?.package_name ?? ""));
      for (const requiredPkg of ["dev.mowery.cliploop", "dev.mowery.recipes"]) {
        if (!packages.has(requiredPkg)) {
          errors.push(`static/.well-known/assetlinks.json is missing ${requiredPkg}.`);
        }
      }
      const hasQueryWebApk = parsedLinks.some(
        (entry) =>
          entry.relation?.includes("delegate_permission/common.query_webapk") === true &&
          entry.target?.namespace === "web" &&
          entry.target.site === "https://mowery.dev/manifest.webmanifest",
      );
      if (!hasQueryWebApk) {
        errors.push(
          "static/.well-known/assetlinks.json is missing delegate_permission/common.query_webapk for https://mowery.dev/manifest.webmanifest.",
        );
      }
    } catch (err: unknown) {
      errors.push(`static/.well-known/assetlinks.json is not valid JSON: ${String(err)}`);
    }
  }

  // 4. If dist/ exists, audit all generated HTML files for baseline HTML accessibility & security invariants
  const distDir = join(projectRoot, "dist");
  if (existsSync(distDir)) {
    const walkHtml = (dir: string): string[] => {
      const results: string[] = [];
      for (const item of readdirSync(dir)) {
        const full = join(dir, item);
        if (statSync(full).isDirectory()) {
          results.push(...walkHtml(full));
        } else if (item.endsWith(".html")) {
          results.push(full);
        }
      }
      return results;
    };

    for (const htmlFile of walkHtml(distDir)) {
      const rel = htmlFile.slice(distDir.length + 1);
      const html = readFileSync(htmlFile, "utf8");

      if (!/<html\b[^>]*\blang="[a-zA-Z-]+"/.test(html)) {
        errors.push(`Generated HTML ${rel} is missing <html lang="...">.`);
      }
      if (html.includes("user-scalable=no") || html.includes("maximum-scale=1")) {
        errors.push(`Generated HTML ${rel} restricts viewport zooming.`);
      }
      if (html.includes("googletagmanager.com") || html.includes("google-analytics.com")) {
        errors.push(
          `Generated HTML ${rel} contains disallowed analytics tracker references (zero-tracking invariant).`,
        );
      }
      if (/\b(?:href|src)\s*=\s*["']\s*(?:javascript|vbscript):/i.test(html)) {
        errors.push(`Generated HTML ${rel} contains disallowed javascript:/vbscript: URL.`);
      }
      if (/<\s*(?:iframe|object|embed)\b/i.test(html)) {
        errors.push(`Generated HTML ${rel} contains disallowed embedded frame/object tag.`);
      }
      if (
        !html.includes('class="skip-link"') ||
        !html.includes('id="main-content" tabindex="-1"')
      ) {
        errors.push(
          `Generated HTML ${rel} is missing skip-link or <main id="main-content" tabindex="-1">.`,
        );
      }

      const h1Matches = html.match(/<h1\b/g) ?? [];
      if (h1Matches.length !== 1) {
        errors.push(
          `Generated HTML ${rel} has ${h1Matches.length} <h1> elements (expected exactly 1).`,
        );
      }

      // Verify sequential heading hierarchy (no skipped heading levels)
      const headingLevels = [...html.matchAll(/<h([1-6])\b/g)].map((m) =>
        Number.parseInt(m[1] ?? "1", 10),
      );
      let prevLevel = 0;
      for (const lvl of headingLevels) {
        if (prevLevel > 0 && lvl > prevLevel + 1) {
          errors.push(`Skipped heading level h${prevLevel} -> h${lvl} in generated HTML ${rel}.`);
          break;
        }
        prevLevel = lvl;
      }

      // Check every <img> tag has an explicit alt attribute (may be alt="" for decorative card thumbs)
      for (const imgMatch of html.matchAll(/<img\b[^>]*>/g)) {
        if (!/\balt="/.test(imgMatch[0])) {
          errors.push(`<img> missing alt attribute in ${rel}: ${imgMatch[0]}`);
        }
      }
    }
  }

  return errors;
}

if (import.meta.main) {
  const errors = validateRepositoryContent();
  if (errors.length > 0) {
    console.error("Recipe validation failed:");
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log("All recipe folders, frontmatter, image links, and domain assets passed validation.");
}
