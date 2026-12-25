import { estimateIsoTotalTime } from "../shared/durations.ts";
import {
  UI_STRINGS,
  homeUrl,
  localizeTagLabel,
  manifestUrl,
  normalizeSearchText,
  privacyUrl,
  recipeUrl,
  slugifyTag,
  tagUrl,
} from "../shared/i18n.ts";
import { escapeHtml } from "../shared/recipe-parser.ts";
import { LOCALES, type Locale } from "../shared/types.ts";
import type { LoadedLocaleRecipe, LoadedRecipeGroup } from "./content-loader.ts";

export const SITE_ORIGIN = "https://mowery.dev";
const ADD_RECIPE_ISSUE_URL =
  "https://github.com/jermowery/jermowery.github.io/issues/new?template=add-recipe.yml";
const ISSUES_URL = "https://github.com/jermowery/jermowery.github.io/issues";

export interface TagCountItem {
  readonly tag: string;
  readonly slug: string;
  readonly count: number;
}

export function splitRecipeHtmlColumns(htmlBody: string): string {
  const chunks = htmlBody.split(/(?=<h2\b)/g).filter((c) => c.trim() !== "");
  if (chunks.length < 2) {
    return `<div class="recipe-single-layout">${htmlBody}</div>`;
  }

  const ingredientChunks: string[] = [];
  const stepChunks: string[] = [];

  for (const chunk of chunks) {
    const hasIngredientList = chunk.includes('class="ingredient-list"');
    const hasInstructionList = chunk.includes('class="instruction-list"');
    const hasInlineImg = chunk.includes('class="recipe-img"');

    if (hasIngredientList && !hasInstructionList && !hasInlineImg) {
      ingredientChunks.push(chunk);
    } else {
      stepChunks.push(chunk);
    }
  }

  if (ingredientChunks.length === 0 || stepChunks.length === 0) {
    return `<div class="recipe-single-layout">${htmlBody}</div>`;
  }

  // Use plain <div> rather than <aside> so ingredients remain part of <main> semantics (not a nested complementary landmark)
  return `<div class="recipe-split-layout">
    <div class="recipe-ingredients-col">
      ${ingredientChunks.join("\n")}
    </div>
    <div class="recipe-steps-col">
      ${stepChunks.join("\n")}
    </div>
  </div>`;
}

export interface AssetManifestPaths {
  readonly cssPath: string;
  readonly jsPath: string;
}

export function escapeJsonForScriptTag(json: string): string {
  return json
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

export function buildRecipeSchemaJsonLd(recipe: LoadedLocaleRecipe, ogImageUrl: string): string {
  const images: string[] = [];
  if (recipe.heroImage !== undefined) {
    images.push(
      recipe.heroImage.startsWith("http") ? recipe.heroImage : `${SITE_ORIGIN}${recipe.heroImage}`,
    );
  }
  const absOg = `${SITE_ORIGIN}${ogImageUrl}`;
  if (!images.includes(absOg)) {
    images.push(absOg);
  }

  const schema: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Recipe",
    name: recipe.frontmatter.title,
    description: recipe.description,
    url: `${SITE_ORIGIN}${recipe.url}`,
    inLanguage: UI_STRINGS[recipe.locale].htmlLang,
    image: images,
  };

  if (recipe.frontmatter.author !== undefined) {
    schema["author"] = {
      "@type": "Person",
      name: recipe.frontmatter.author,
    };
  }
  if (recipe.frontmatter.date !== undefined) {
    schema["datePublished"] = recipe.frontmatter.date;
  }
  if (recipe.frontmatter.servings !== undefined) {
    schema["recipeYield"] = `${recipe.frontmatter.servings} servings`;
  }
  if (recipe.frontmatter.tags.length > 0) {
    schema["recipeCategory"] = recipe.frontmatter.tags[0];
    schema["keywords"] = recipe.frontmatter.tags.join(", ");
  }
  if (recipe.schemaIngredients.length > 0) {
    schema["recipeIngredient"] = recipe.schemaIngredients;
  }
  if (recipe.schemaInstructions.length > 0) {
    schema["recipeInstructions"] = recipe.schemaInstructions.map((stepText, idx) => ({
      "@type": "HowToStep",
      position: idx + 1,
      text: stepText,
    }));
    const isoTotalTime = estimateIsoTotalTime(recipe.schemaInstructions);
    if (isoTotalTime !== undefined) {
      schema["totalTime"] = isoTotalTime;
    }
  }

  return escapeJsonForScriptTag(JSON.stringify(schema));
}

interface PageShellOptions {
  readonly locale: Locale;
  readonly pageTitle: string;
  readonly description: string;
  readonly canonicalPath: string;
  readonly alternatePaths: Readonly<Record<Locale, string>>;
  readonly ogImagePath: string;
  readonly ogType: "website" | "article";
  readonly author?: string;
  readonly publishedDate?: string;
  readonly tags?: readonly string[];
  readonly jsonLd?: string;
  readonly robotsMeta?: string;
  readonly assets?: AssetManifestPaths;
  readonly bodyHtml: string;
}

export function renderPageShell(opts: PageShellOptions): string {
  const strings = UI_STRINGS[opts.locale];
  const cssPath = opts.assets?.cssPath ?? "/css/style.css";
  const jsPath = opts.assets?.jsPath ?? "/js/app.js";
  const robotsContent = opts.robotsMeta ?? "index, follow";
  const canonicalUrl = `${SITE_ORIGIN}${opts.canonicalPath}`;
  const ogImageUrl = opts.ogImagePath.startsWith("http")
    ? opts.ogImagePath
    : `${SITE_ORIGIN}${opts.ogImagePath}`;

  const hreflangLinks = LOCALES.map((loc) => {
    const href = `${SITE_ORIGIN}${opts.alternatePaths[loc]}`;
    return `<link rel="alternate" hreflang="${UI_STRINGS[loc].htmlLang}" href="${escapeHtml(href)}" />`;
  }).join("\n  ");

  const xDefaultHref = `${SITE_ORIGIN}${opts.alternatePaths.en}`;

  const ogAlternateLocales = LOCALES.filter((loc) => loc !== opts.locale)
    .map((loc) => `<meta property="og:locale:alternate" content="${UI_STRINGS[loc].ogLocale}" />`)
    .join("\n  ");

  const articleMeta =
    opts.ogType === "article"
      ? [
          opts.author !== undefined
            ? `<meta name="author" content="${escapeHtml(opts.author)}" />\n  <meta property="article:author" content="${escapeHtml(opts.author)}" />`
            : "",
          opts.publishedDate !== undefined
            ? `<meta property="article:published_time" content="${escapeHtml(opts.publishedDate)}" />`
            : "",
          ...(opts.tags ?? []).map(
            (t) => `<meta property="article:tag" content="${escapeHtml(t)}" />`,
          ),
        ]
          .filter(Boolean)
          .join("\n  ")
      : "";

  const langSwitcherHtml = LOCALES.map((loc) => {
    const isActive = loc === opts.locale;
    const label = loc === "pt-BR" ? "PT" : loc.toUpperCase();
    return `<a class="lang-link${isActive ? " is-active" : ""}" href="${escapeHtml(opts.alternatePaths[loc])}" data-set-locale="${loc}" hreflang="${UI_STRINGS[loc].htmlLang}"${isActive ? ' aria-current="page"' : ""}>${label}</a>`;
  }).join("");

  return `<!DOCTYPE html>
<html lang="${strings.htmlLang}" data-locale="${opts.locale}" data-theme-mode="system">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <title>${escapeHtml(opts.pageTitle)}</title>
  <meta name="description" content="${escapeHtml(opts.description)}" />
  <meta name="robots" content="${escapeHtml(robotsContent)}" />
  <meta name="theme-color" content="#faf7f2" />
  <script>
    (function () {
      document.documentElement.classList.add("js-ready");
      var stored = null;
      try {
        stored = localStorage.getItem("theme-mode");
      } catch (e) {}
      var mode = stored === "light" || stored === "dark" ? stored : "system";
      var dark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
      var resolved = mode === "system" ? (dark ? "dark" : "light") : mode;
      document.documentElement.setAttribute("data-theme-mode", mode);
      document.documentElement.setAttribute("data-theme", resolved);
      var themeMeta = document.querySelector('meta[name="theme-color"]');
      if (themeMeta) {
        themeMeta.setAttribute("content", resolved === "dark" ? "#161412" : "#faf7f2");
      }
    })();
  </script>
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}" />
  ${hreflangLinks}
  <link rel="alternate" hreflang="x-default" href="${escapeHtml(xDefaultHref)}" />
  <link rel="alternate" type="application/rss+xml" title="${escapeHtml(strings.siteTitle)}" href="${SITE_ORIGIN}/feed.xml" />

  <meta property="og:site_name" content="${escapeHtml(strings.siteTitle)}" />
  <meta property="og:type" content="${opts.ogType}" />
  <meta property="og:title" content="${escapeHtml(opts.pageTitle)}" />
  <meta property="og:description" content="${escapeHtml(opts.description)}" />
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}" />
  <meta property="og:locale" content="${strings.ogLocale}" />
  ${ogAlternateLocales}
  <meta property="og:image" content="${escapeHtml(ogImageUrl)}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="${escapeHtml(opts.pageTitle)}" />

  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(opts.pageTitle)}" />
  <meta name="twitter:description" content="${escapeHtml(opts.description)}" />
  <meta name="twitter:image" content="${escapeHtml(ogImageUrl)}" />
  ${articleMeta}

  <link rel="icon" href="/favicon.ico" sizes="32x32" />
  <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
  <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
  <link rel="manifest" href="${escapeHtml(manifestUrl(opts.locale))}" />
  <link rel="stylesheet" href="${escapeHtml(cssPath)}" />
  <link rel="modulepreload" href="${escapeHtml(jsPath)}" />
  <script type="speculationrules">
    {"prefetch":[{"where":{"and":[{"href_matches":"/*"},{"not":{"href_matches":"/feed.xml"}},{"not":{"href_matches":"/sitemap.xml"}}]},"eagerness":"moderate"}]}
  </script>
  ${opts.jsonLd !== undefined ? `<script type="application/ld+json">${opts.jsonLd}</script>` : ""}
</head>
<body>
  <a class="skip-link" href="#main-content">${escapeHtml(strings.skipToMain)}</a>
  <span id="new-tab-hint" hidden>${escapeHtml(strings.opensInNewTab)}</span>
  <div id="offline-banner" class="offline-banner" role="status" hidden>${escapeHtml(strings.offlineNotice)}</div>
  <header class="site-header">
    <div class="container header-inner">
      <a class="brand-link" href="${escapeHtml(homeUrl(opts.locale))}">
        <span>mowery<span class="brand-dot">.</span>dev</span>
      </a>
      <div class="search-box-wrap">
        <form class="search-form" action="${escapeHtml(homeUrl(opts.locale))}" method="get" role="search">
          <label class="sr-only" for="recipe-search-input">${escapeHtml(strings.searchPlaceholder)}</label>
          <div class="search-input-shell">
            <svg class="search-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="11" cy="11" r="7"></circle>
              <line x1="20" y1="20" x2="16.2" y2="16.2"></line>
            </svg>
            <div class="search-field-wrap">
              <input id="recipe-search-input" class="search-input" type="text" inputmode="search" enterkeyhint="search" name="query" placeholder="${escapeHtml(strings.searchPlaceholder)}" autocomplete="off" spellcheck="false" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="nav-search-results" />
              <button id="recipe-search-clear" class="search-clear-btn" type="button" aria-label="${escapeHtml(strings.searchClear)}" hidden>×</button>
            </div>
            <button id="recipe-search-submit" class="search-submit-btn" type="submit">${escapeHtml(strings.searchSubmit)}</button>
          </div>
        </form>
        <ul id="nav-search-results" class="search-dropdown" role="listbox" aria-label="${escapeHtml(strings.searchSuggestionsLabel)}" hidden></ul>
        <div id="nav-search-empty" class="search-dropdown search-dropdown-empty" hidden></div>
        <div id="search-autocomplete-status" class="sr-only" aria-live="polite" aria-atomic="true"></div>
      </div>
      <div class="header-controls">
        <nav class="lang-switcher" aria-label="${escapeHtml(strings.languageNavLabel)}">
          ${langSwitcherHtml}
        </nav>
        <a class="btn-add-recipe" href="${ADD_RECIPE_ISSUE_URL}" target="_blank" rel="noopener noreferrer" aria-describedby="new-tab-hint">${escapeHtml(strings.addRecipe)}</a>
      </div>
    </div>
  </header>

  <main id="main-content" tabindex="-1">
    ${opts.bodyHtml}
    <section id="kitchen-timers-dock" class="timers-dock print-hide" aria-labelledby="timers-dock-heading" hidden>
      <div class="timers-dock-header">
        <h2 id="timers-dock-heading" class="timers-dock-title">${escapeHtml(strings.timersHeading)}</h2>
      </div>
      <div id="kitchen-timers-list" class="timers-dock-list"></div>
      <p id="timers-live-status" class="sr-only" aria-live="polite" aria-atomic="true"></p>
    </section>
  </main>

  <footer class="site-footer">
    <div class="container footer-inner">
      <span>© mowery.dev · ${escapeHtml(strings.siteTagline)}</span>
      <div class="footer-controls">
        <div class="theme-switcher" role="group" aria-label="${escapeHtml(strings.themeGroupLabel)}">
          <button type="button" class="theme-mode-btn" data-theme-value="system" aria-pressed="true">
            <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="16" height="16">
              <path fill="none" stroke="currentColor" stroke-width="2" d="M3 4h18v12H3zM8 20h8" />
            </svg>
            <span>${escapeHtml(strings.themeSystem)}</span>
          </button>
          <button type="button" class="theme-mode-btn" data-theme-value="light" aria-pressed="false">
            <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="16" height="16">
              <circle cx="12" cy="12" r="5" fill="currentColor" />
            </svg>
            <span>${escapeHtml(strings.themeLight)}</span>
          </button>
          <button type="button" class="theme-mode-btn" data-theme-value="dark" aria-pressed="false">
            <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="16" height="16">
              <path fill="currentColor" d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z" />
            </svg>
            <span>${escapeHtml(strings.themeDark)}</span>
          </button>
        </div>
        <p id="theme-status" class="sr-only" aria-live="polite"></p>
        <a class="footer-link" href="${escapeHtml(privacyUrl(opts.locale))}">${escapeHtml(strings.privacyNavLabel)}</a>
        <a class="footer-link" id="play-store-footer-link" href="https://play.google.com/store/apps/details?id=dev.mowery.recipes" target="_blank" rel="noopener noreferrer" aria-describedby="new-tab-hint">${escapeHtml(strings.playStoreFooterLabel)}</a>
        <a class="footer-link" href="https://github.com/jermowery/jermowery.github.io" target="_blank" rel="noopener noreferrer" aria-describedby="new-tab-hint">GitHub</a>
      </div>
    </div>
  </footer>
  <script>
    (function () {
      var imgs = document.querySelectorAll(".img-placeholder img");
      for (var i = 0; i < imgs.length; i++) {
        (function (img) {
          var box = img.parentElement;
          if (!box) return;
          if (img.complete && img.naturalWidth > 0) {
            box.classList.add("is-loaded", "is-cached");
            return;
          }
          var done = function () {
            box.classList.add("is-loaded");
          };
          img.addEventListener(
            "load",
            function () {
              if (img.decode) img.decode().then(done, done);
              else done();
            },
            { once: true },
          );
          img.addEventListener("error", done, { once: true });
        })(imgs[i]);
      }
    })();
  </script>
  <script type="module" src="${escapeHtml(jsPath)}"></script>
</body>
</html>
`;
}

export function renderCatalogPage(options: {
  readonly locale: Locale;
  readonly recipes: readonly LoadedLocaleRecipe[];
  readonly tags: readonly TagCountItem[];
  readonly activeTagSlug: string;
  readonly activeTagDisplay?: string;
  readonly canonicalPath: string;
  readonly alternatePaths: Readonly<Record<Locale, string>>;
  readonly assets?: AssetManifestPaths;
}): string {
  const strings = UI_STRINGS[options.locale];
  const localizedActiveTag =
    options.activeTagDisplay !== undefined
      ? localizeTagLabel(options.activeTagDisplay, options.locale)
      : undefined;
  const heading =
    localizedActiveTag !== undefined
      ? `${localizedActiveTag.charAt(0).toUpperCase()}${localizedActiveTag.slice(1)}`
      : strings.siteTitle;

  const pageTitle =
    localizedActiveTag !== undefined ? `${heading} · ${strings.siteTitle}` : strings.siteTitle;

  const allChipActive = options.activeTagSlug === "all";
  const tagChipsHtml = [
    `<a class="filter-chip${allChipActive ? " is-active" : ""}" href="${escapeHtml(homeUrl(options.locale))}" data-filter-tag="all"${allChipActive ? ' aria-current="page"' : ""}><span>${escapeHtml(strings.allRecipes)}</span><span class="chip-count">${options.recipes.length}</span></a>`,
    ...options.tags.map((t) => {
      const isSelected = t.slug === options.activeTagSlug;
      const label = localizeTagLabel(t.tag, options.locale);
      return `<a class="filter-chip${isSelected ? " is-active" : ""}" href="${escapeHtml(tagUrl(t.slug, options.locale))}" data-filter-tag="${escapeHtml(t.slug)}"${isSelected ? ' aria-current="page"' : ""}><span>${escapeHtml(label)}</span><span class="chip-count">${t.count}</span></a>`;
    }),
  ].join("\n        ");

  const visibleInitial =
    options.activeTagSlug === "all"
      ? options.recipes.length
      : options.recipes.filter((r) =>
          r.frontmatter.tags.map(slugifyTag).includes(options.activeTagSlug),
        ).length;

  const cardsHtml = options.recipes
    .map((recipe, idx) => {
      const cardTagSlugs = recipe.frontmatter.tags.map(slugifyTag);
      const hiddenAttr =
        options.activeTagSlug !== "all" && !cardTagSlugs.includes(options.activeTagSlug)
          ? " hidden"
          : "";
      const primaryCategory = localizeTagLabel(
        recipe.frontmatter.tags[0] ?? "recipe",
        options.locale,
      );
      const localizedTagLabels = recipe.frontmatter.tags.map((t) =>
        localizeTagLabel(t, options.locale),
      );
      const variant = recipe.heroImageVariant;
      const cardImgSrc = variant?.thumbUrl ?? recipe.heroImage;
      const dimAttrs =
        variant?.thumbWidth !== undefined && variant.thumbHeight !== undefined
          ? ` width="${variant.thumbWidth}" height="${variant.thumbHeight}"`
          : variant !== undefined
            ? ` width="${variant.width}" height="${variant.height}"`
            : ' width="600" height="375"';
      const srcsetAttrs =
        recipe.heroImage !== undefined &&
        variant?.thumbUrl !== undefined &&
        variant.thumbWidth !== undefined
          ? ` srcset="${escapeHtml(variant.thumbUrl)} ${variant.thumbWidth}w, ${escapeHtml(recipe.heroImage)} ${variant.width}w" sizes="(max-width: 42rem) 92vw, (max-width: 68rem) 46vw, 360px"`
          : "";
      const lqipStyle =
        variant?.lqipDataUri !== undefined
          ? ` style="${escapeHtml(`--lqip: url('${variant.lqipDataUri}')`)}"`
          : "";
      const loadAttrs =
        idx < 6 ? 'loading="eager" decoding="async"' : 'loading="lazy" decoding="async"';
      // Decorative alt="" on card thumbnail because <h2> inside the same <a> already names the link (avoids redundant double announcement)
      const mediaHtml =
        cardImgSrc !== undefined
          ? `<div class="card-media img-placeholder"${lqipStyle}><img src="${escapeHtml(cardImgSrc)}" alt=""${dimAttrs}${srcsetAttrs} ${loadAttrs} /></div>`
          : `<div class="card-typographic-banner" aria-hidden="true"><span class="banner-category">${escapeHtml(primaryCategory)}</span><span class="banner-ornament">✦</span></div>`;

      const tagPills = localizedTagLabels
        .slice(0, 3)
        .map((label) => `<span class="card-tag-chip">${escapeHtml(label)}</span>`)
        .join("");

      const inlinePreviewSearch = normalizeSearchText(
        [
          recipe.frontmatter.title,
          recipe.frontmatter.author ?? "",
          recipe.frontmatter.tags.join(" "),
          localizedTagLabels.join(" "),
          recipe.description,
        ].join(" "),
      );

      return `<article class="recipe-card" data-recipe-card data-slug="${escapeHtml(recipe.slug)}" data-author="${escapeHtml(recipe.frontmatter.author ?? "")}" data-tags="${escapeHtml(cardTagSlugs.join(","))}" data-tag-labels="${escapeHtml(JSON.stringify(localizedTagLabels))}" data-search="${escapeHtml(inlinePreviewSearch)}"${hiddenAttr}>
          <a class="recipe-card-link" href="${escapeHtml(recipe.url)}">
            ${mediaHtml}
            <div class="recipe-card-body">
              <h2>${escapeHtml(recipe.frontmatter.title)}</h2>
              ${recipe.frontmatter.author !== undefined ? `<p class="card-author">${escapeHtml(strings.byAuthor(recipe.frontmatter.author))}</p>` : ""}
              <p class="card-desc">${escapeHtml(recipe.description)}</p>
              ${tagPills !== "" ? `<div class="card-tags">${tagPills}</div>` : ""}
            </div>
          </a>
        </article>`;
    })
    .join("\n        ");

  const bodyHtml = `
    <section class="catalog-section container" aria-labelledby="catalog-heading">
      <div class="catalog-header">
        <h1 id="catalog-heading">${escapeHtml(heading)}</h1>
        <span id="catalog-recipe-count" class="count-pill" aria-live="polite">${escapeHtml(strings.recipesCount(visibleInitial))}</span>
      </div>
      <nav class="tag-filter-bar" aria-label="${escapeHtml(strings.categoryNavLabel)}">
        ${tagChipsHtml}
      </nav>
      <div id="recipe-card-grid" class="recipe-grid" data-initial-tag="${escapeHtml(options.activeTagSlug)}">
        ${cardsHtml}
      </div>
      <p id="search-empty-state" class="empty-state"${visibleInitial > 0 ? " hidden" : ""}>${escapeHtml(strings.noSearchResults)}</p>
    </section>
  `;

  return renderPageShell({
    locale: options.locale,
    pageTitle,
    description: strings.siteTagline,
    canonicalPath: options.canonicalPath,
    alternatePaths: options.alternatePaths,
    ogImagePath: "/og/home.jpg",
    ogType: "website",
    ...(options.assets !== undefined ? { assets: options.assets } : {}),
    bodyHtml,
  });
}

export function renderRecipeDetailPage(options: {
  readonly group: LoadedRecipeGroup;
  readonly locale: Locale;
  readonly ogImagePath: string;
  readonly assets?: AssetManifestPaths;
  readonly preSplitBodyHtml?: string;
}): string {
  const { group, locale, ogImagePath } = options;
  const recipe = group.byLocale[locale];
  const strings = UI_STRINGS[locale];

  const alternatePaths: Record<Locale, string> = {
    en: recipeUrl(recipe.slug, "en"),
    de: recipeUrl(recipe.slug, "de"),
    "pt-BR": recipeUrl(recipe.slug, "pt-BR"),
  };

  const tagsHtml = recipe.frontmatter.tags
    .map((t) => {
      const label = localizeTagLabel(t, locale);
      return `<a class="tag-pill" href="${escapeHtml(tagUrl(slugifyTag(t), locale))}">${escapeHtml(label)}</a>`;
    })
    .join("");

  let provenanceHtml = "";
  if (
    recipe.frontmatter.translationStatus === "auto" &&
    recipe.frontmatter.translatedFrom !== undefined
  ) {
    const fromName = strings.languageNames[recipe.frontmatter.translatedFrom];
    provenanceHtml = `<div class="translation-banner">
      <span>${escapeHtml(strings.autoTranslatedNotice(fromName))}</span>
      <a href="${escapeHtml(recipe.editUrl)}" target="_blank" rel="noopener noreferrer" aria-describedby="new-tab-hint">${escapeHtml(strings.improveTranslation)} →</a>
    </div>`;
  } else if (
    recipe.frontmatter.translationStatus === "fallback" &&
    recipe.frontmatter.translatedFrom !== undefined
  ) {
    const fromName = strings.languageNames[recipe.frontmatter.translatedFrom];
    provenanceHtml = `<div class="translation-banner">
      <span>${escapeHtml(strings.fallbackLanguageNotice(fromName))}</span>
      <a href="${escapeHtml(recipe.editUrl)}" target="_blank" rel="noopener noreferrer" aria-describedby="new-tab-hint">${escapeHtml(strings.improveTranslation)} →</a>
    </div>`;
  }

  const heroAlreadyInline =
    recipe.heroImage !== undefined &&
    recipe.htmlBody.includes(`src="${escapeHtml(recipe.heroImage)}"`);
  const heroVariant = recipe.heroImageVariant;
  const heroDimAttrs =
    heroVariant !== undefined
      ? ` width="${heroVariant.width}" height="${heroVariant.height}"`
      : ' width="1200" height="750"';
  const heroSrcsetAttrs =
    recipe.heroImage !== undefined &&
    heroVariant?.thumbUrl !== undefined &&
    heroVariant.thumbWidth !== undefined
      ? ` srcset="${escapeHtml(heroVariant.thumbUrl)} ${heroVariant.thumbWidth}w, ${escapeHtml(recipe.heroImage)} ${heroVariant.width}w" sizes="(max-width: 54rem) 94vw, 832px"`
      : "";
  const heroLqipStyle =
    heroVariant?.lqipDataUri !== undefined
      ? ` style="${escapeHtml(`--lqip: url('${heroVariant.lqipDataUri}')`)}"`
      : "";
  const heroHtml =
    recipe.heroImage !== undefined && !heroAlreadyInline
      ? `<div class="recipe-hero img-placeholder"${heroLqipStyle}><img src="${escapeHtml(recipe.heroImage)}" alt="${escapeHtml(recipe.frontmatter.title)}"${heroDimAttrs}${heroSrcsetAttrs} loading="eager" fetchpriority="high" decoding="async" /></div>`
      : "";

  const servingsStepperHtml =
    recipe.frontmatter.servings !== undefined
      ? `<div class="servings-stepper">
          <label class="toolbar-label" for="servings-input">${escapeHtml(strings.servingsLabel)}</label>
          <input id="servings-input" class="servings-input" type="number" min="0.5" max="200" step="0.5" value="${recipe.frontmatter.servings}" />
        </div>`
      : "";

  const bodyColumnsHtml = options.preSplitBodyHtml ?? splitRecipeHtmlColumns(recipe.htmlBody);

  const bodyHtml = `
    <article class="recipe-page container">
      <header class="recipe-header">
        <a class="back-link" href="${escapeHtml(homeUrl(locale))}">← ${escapeHtml(strings.backToAllRecipes)}</a>
        <h1>${escapeHtml(recipe.frontmatter.title)}</h1>
        <div class="recipe-meta-row">
          <div class="recipe-byline">
            ${recipe.frontmatter.author !== undefined ? `<span class="recipe-author">${escapeHtml(strings.byAuthor(recipe.frontmatter.author))}</span>` : ""}
            ${recipe.frontmatter.date !== undefined ? `<time datetime="${escapeHtml(recipe.frontmatter.date)}">${escapeHtml(recipe.frontmatter.date)}</time>` : ""}
          </div>
          ${tagsHtml !== "" ? `<div class="tag-list">${tagsHtml}</div>` : ""}
        </div>
        <div class="recipe-utility-actions">
          <button type="button" id="share-recipe-btn" class="utility-btn"><span class="btn-label">${escapeHtml(strings.shareRecipe)}</span></button>
          <button type="button" id="print-recipe-btn" class="utility-btn print-hide">${escapeHtml(strings.printRecipe)}</button>
          <a class="utility-btn" href="${escapeHtml(recipe.editUrl)}" target="_blank" rel="noopener noreferrer" aria-describedby="new-tab-hint">${escapeHtml(strings.editOnGithub)}</a>
        </div>
        ${provenanceHtml}
      </header>

      ${heroHtml}

      <div id="kitchen-toolbar" class="kitchen-toolbar" role="region" aria-label="${escapeHtml(strings.kitchenControlsLabel)}"${recipe.frontmatter.servings !== undefined ? ` data-base-servings="${recipe.frontmatter.servings}"` : ""}>
        <div class="toolbar-group">
          <span class="toolbar-label" id="scale-group-label">${escapeHtml(strings.scaleLabel)}</span>
          <div class="segmented-control" role="group" aria-labelledby="scale-group-label">
            <button type="button" data-scale="0.5" aria-pressed="false">½×</button>
            <button type="button" data-scale="1" class="is-active" aria-pressed="true">1×</button>
            <button type="button" data-scale="2" aria-pressed="false">2×</button>
            <button type="button" data-scale="3" aria-pressed="false">3×</button>
          </div>
          ${servingsStepperHtml}
        </div>

        <div class="toolbar-group">
          <span class="toolbar-label" id="units-group-label">${escapeHtml(strings.unitsLabel)}</span>
          <div class="segmented-control" role="group" aria-labelledby="units-group-label">
            <button type="button" data-unit-system="original" class="is-active" aria-pressed="true">${escapeHtml(strings.unitOriginal)}</button>
            <button type="button" data-unit-system="us" aria-pressed="false">${escapeHtml(strings.unitUs)}</button>
            <button type="button" data-unit-system="metric" aria-pressed="false">${escapeHtml(strings.unitMetric)}</button>
          </div>
        </div>

        <div class="toolbar-group">
          <span class="toolbar-label" id="temp-group-label">${escapeHtml(strings.tempLabel)}</span>
          <div class="segmented-control" role="group" aria-labelledby="temp-group-label">
            <button type="button" data-temp-unit="original" class="is-active" aria-pressed="true">${escapeHtml(strings.tempOriginal)}</button>
            <button type="button" data-temp-unit="F" aria-pressed="false">°F</button>
            <button type="button" data-temp-unit="C" aria-pressed="false">°C</button>
          </div>
        </div>

        <div class="toolbar-actions">
          <button type="button" id="copy-ingredients-btn" class="action-chip">${escapeHtml(strings.copyIngredients)}</button>
          <button type="button" id="wake-lock-btn" class="action-chip" aria-pressed="false">${escapeHtml(strings.wakeLockLabel)}</button>
          <button type="button" id="reset-checks-btn" class="action-chip" hidden>${escapeHtml(strings.resetChecks)}</button>
        </div>
        <div id="kitchen-live-status" class="sr-only" aria-live="polite"></div>
      </div>

      <div id="recipe-content" class="recipe-body" data-recipe-slug="${escapeHtml(recipe.slug)}"${recipe.sourceLocale !== locale ? ` lang="${UI_STRINGS[recipe.sourceLocale].htmlLang}"` : ""}>
        ${bodyColumnsHtml}
      </div>
    </article>
  `;

  const jsonLd = buildRecipeSchemaJsonLd(recipe, ogImagePath);

  return renderPageShell({
    locale,
    pageTitle: `${recipe.frontmatter.title} | ${strings.siteTitle}`,
    description: recipe.description,
    canonicalPath: recipe.url,
    alternatePaths,
    ogImagePath,
    ogType: "article",
    ...(recipe.frontmatter.author !== undefined ? { author: recipe.frontmatter.author } : {}),
    ...(recipe.frontmatter.date !== undefined ? { publishedDate: recipe.frontmatter.date } : {}),
    tags: recipe.frontmatter.tags,
    jsonLd,
    ...(options.assets !== undefined ? { assets: options.assets } : {}),
    bodyHtml,
  });
}

export function renderOfflineShellPage(assets?: AssetManifestPaths): string {
  return renderPageShell({
    locale: "en",
    pageTitle: "mowery.dev Recipes",
    description: UI_STRINGS.en.siteTagline,
    canonicalPath: "/",
    alternatePaths: { en: "/", de: "/de/", "pt-BR": "/pt-br/" },
    ogImagePath: "/og/home.jpg",
    ogType: "website",
    ...(assets !== undefined ? { assets } : {}),
    bodyHtml: `<div id="offline-shell-mount"><div class="container"><h1 class="sr-only">mowery.dev Recipes</h1><p>Loading saved recipe...</p></div></div>`,
  });
}

export function renderNotFoundPage(assets?: AssetManifestPaths): string {
  const strings = UI_STRINGS.en;
  const bodyHtml = `
    <section id="not-found-section" class="not-found-section container" aria-labelledby="not-found-heading">
      <div class="not-found-card">
        <h1 id="not-found-heading">${escapeHtml(strings.notFoundTitle)}</h1>
        <p id="not-found-body" class="not-found-body">${escapeHtml(strings.notFoundBody)}</p>
        <p class="not-found-actions">
          <a id="not-found-home-link" class="btn-add-recipe" href="/">${escapeHtml(strings.backToAllRecipes)}</a>
        </p>
      </div>
      <div id="not-found-suggestions" class="not-found-suggestions" hidden>
        <h2 id="not-found-suggestions-heading">${escapeHtml(strings.notFoundSuggestionsHeading)}</h2>
        <div id="not-found-grid" class="recipe-grid"></div>
      </div>
    </section>
  `;
  return renderPageShell({
    locale: "en",
    pageTitle: `${strings.notFoundTitle} | ${strings.siteTitle}`,
    description: strings.siteTagline,
    canonicalPath: "/404.html",
    alternatePaths: { en: "/", de: "/de/", "pt-BR": "/pt-br/" },
    ogImagePath: "/og/home.jpg",
    ogType: "website",
    robotsMeta: "noindex, follow",
    ...(assets !== undefined ? { assets } : {}),
    bodyHtml,
  });
}

export function renderPrivacyPage(options: {
  readonly locale: Locale;
  readonly assets?: AssetManifestPaths;
}): string {
  const strings = UI_STRINGS[options.locale];
  const sectionsHtml = strings.privacySections
    .map((sec, idx) => {
      const isLast = idx === strings.privacySections.length - 1;
      const contactLink = isLast
        ? ` <a href="${ISSUES_URL}" target="_blank" rel="noopener noreferrer" aria-describedby="new-tab-hint">${escapeHtml(strings.privacyContactLabel)}</a>.`
        : "";
      return `      <section class="privacy-section">
        <h2>${escapeHtml(sec.heading)}</h2>
        <p>${escapeHtml(sec.body)}${contactLink}</p>
      </section>`;
    })
    .join("\n");

  const bodyHtml = `
    <article class="privacy-page container" aria-labelledby="privacy-heading">
      <a class="back-link" href="${escapeHtml(homeUrl(options.locale))}">← ${escapeHtml(strings.backToAllRecipes)}</a>
      <h1 id="privacy-heading">${escapeHtml(strings.privacyTitle)}</h1>
      <p class="privacy-updated">${escapeHtml(strings.privacyUpdated)}</p>
      <p class="privacy-summary">${escapeHtml(strings.privacySummary)}</p>
${sectionsHtml}
    </article>
  `;

  return renderPageShell({
    locale: options.locale,
    pageTitle: `${strings.privacyTitle} | ${strings.siteTitle}`,
    description: strings.privacySummary,
    canonicalPath: privacyUrl(options.locale),
    alternatePaths: {
      en: privacyUrl("en"),
      de: privacyUrl("de"),
      "pt-BR": privacyUrl("pt-BR"),
    },
    ogImagePath: "/og/home.jpg",
    ogType: "website",
    ...(options.assets !== undefined ? { assets: options.assets } : {}),
    bodyHtml,
  });
}

export function renderSitemapXml(groups: readonly LoadedRecipeGroup[]): string {
  const urlEntries: string[] = [];

  const homeAlts = LOCALES.map(
    (loc) =>
      `    <xhtml:link rel="alternate" hreflang="${escapeHtml(UI_STRINGS[loc].htmlLang)}" href="${escapeHtml(`${SITE_ORIGIN}${homeUrl(loc)}`)}" />`,
  ).join("\n");
  for (const loc of LOCALES) {
    urlEntries.push(`  <url>
    <loc>${escapeHtml(`${SITE_ORIGIN}${homeUrl(loc)}`)}</loc>
${homeAlts}
    <xhtml:link rel="alternate" hreflang="x-default" href="${escapeHtml(`${SITE_ORIGIN}/`)}" />
  </url>`);
  }

  const privacyAlts = LOCALES.map(
    (loc) =>
      `    <xhtml:link rel="alternate" hreflang="${escapeHtml(UI_STRINGS[loc].htmlLang)}" href="${escapeHtml(`${SITE_ORIGIN}${privacyUrl(loc)}`)}" />`,
  ).join("\n");
  for (const loc of LOCALES) {
    urlEntries.push(`  <url>
    <loc>${escapeHtml(`${SITE_ORIGIN}${privacyUrl(loc)}`)}</loc>
${privacyAlts}
    <xhtml:link rel="alternate" hreflang="x-default" href="${escapeHtml(`${SITE_ORIGIN}${privacyUrl("en")}`)}" />
  </url>`);
  }

  for (const group of groups) {
    const alts = LOCALES.map(
      (loc) =>
        `    <xhtml:link rel="alternate" hreflang="${escapeHtml(UI_STRINGS[loc].htmlLang)}" href="${escapeHtml(`${SITE_ORIGIN}${group.byLocale[loc].url}`)}" />`,
    ).join("\n");
    for (const loc of LOCALES) {
      const r = group.byLocale[loc];
      const lastmod =
        r.frontmatter.date !== undefined && /^\d{4}-\d{2}-\d{2}/.test(r.frontmatter.date)
          ? `\n    <lastmod>${escapeHtml(r.frontmatter.date.slice(0, 10))}</lastmod>`
          : "";
      urlEntries.push(`  <url>
    <loc>${escapeHtml(`${SITE_ORIGIN}${r.url}`)}</loc>${lastmod}
${alts}
    <xhtml:link rel="alternate" hreflang="x-default" href="${escapeHtml(`${SITE_ORIGIN}${group.byLocale.en.url}`)}" />
  </url>`);
    }
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:xhtml="http://www.w3.org/1999/xhtml">
${urlEntries.join("\n")}
</urlset>
`;
}

export function renderRssFeedXml(groups: readonly LoadedRecipeGroup[]): string {
  const sorted = [...groups].sort((a, b) => {
    const da = a.byLocale.en.frontmatter.date ?? "1970-01-01";
    const db = b.byLocale.en.frontmatter.date ?? "1970-01-01";
    return db.localeCompare(da);
  });

  const itemsXml = sorted
    .slice(0, 30)
    .map((group) => {
      const r = group.byLocale.en;
      const pubDate =
        r.frontmatter.date !== undefined && /^\d{4}-\d{2}-\d{2}/.test(r.frontmatter.date)
          ? new Date(`${r.frontmatter.date.slice(0, 10)}T12:00:00Z`).toUTCString()
          : undefined;
      const absUrl = escapeHtml(`${SITE_ORIGIN}${r.url}`);
      return `    <item>
      <title>${escapeHtml(r.frontmatter.title)}</title>
      <link>${absUrl}</link>
      <guid isPermaLink="true">${absUrl}</guid>
      <description>${escapeHtml(r.description)}</description>${
        pubDate !== undefined && !pubDate.includes("Invalid")
          ? `\n      <pubDate>${escapeHtml(pubDate)}</pubDate>`
          : ""
      }
    </item>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeHtml(UI_STRINGS.en.siteTitle)}</title>
    <link>${escapeHtml(`${SITE_ORIGIN}/`)}</link>
    <description>${escapeHtml(UI_STRINGS.en.siteTagline)}</description>
    <language>en-us</language>
    <atom:link href="${escapeHtml(`${SITE_ORIGIN}/feed.xml`)}" rel="self" type="application/rss+xml" />
${itemsXml}
  </channel>
</rss>
`;
}

export function renderRobotsTxt(): string {
  return `User-agent: *
Allow: /

Sitemap: ${SITE_ORIGIN}/sitemap.xml
`;
}

const PWA_SHORTCUT_ICONS = [
  {
    src: "/icon_192.png",
    sizes: "192x192",
    type: "image/png",
    purpose: "any",
  },
] as const;

export const PWA_SCREENSHOT_DIR_BY_LOCALE: Readonly<Record<Locale, string>> = {
  en: "en",
  de: "de",
  "pt-BR": "pt-br",
};

export function renderWebManifest(locale: Locale): string {
  const strings = UI_STRINGS[locale];
  const screenshotLang = PWA_SCREENSHOT_DIR_BY_LOCALE[locale];
  const currentManifestPath = manifestUrl(locale);

  const shortcutMeta: Readonly<Record<Locale, string>> = {
    en: "All Recipes",
    de: "Rezepte (Deutsch)",
    "pt-BR": "Receitas (Português)",
  };

  const orderedLocales: readonly Locale[] = [
    locale,
    ...LOCALES.filter((other) => other !== locale),
  ];

  const manifest = {
    id: "/?source=pwa",
    lang: strings.htmlLang,
    dir: "ltr",
    short_name: strings.manifestShortName,
    name: strings.siteTitle,
    description: strings.manifestDescription,
    icons: [
      {
        src: "/favicon.svg",
        type: "image/svg+xml",
        sizes: "any",
        purpose: "any",
      },
      {
        src: "/icon_192.png",
        type: "image/png",
        sizes: "192x192",
        purpose: "any",
      },
      {
        src: "/icon_512.png",
        type: "image/png",
        sizes: "512x512",
        purpose: "any",
      },
      {
        src: "/maskable_icon_192.png",
        type: "image/png",
        sizes: "192x192",
        purpose: "maskable",
      },
      {
        src: "/maskable_icon_512.png",
        type: "image/png",
        sizes: "512x512",
        purpose: "maskable",
      },
    ],
    start_url: `${homeUrl(locale)}?source=pwa`,
    scope: "/",
    display: "standalone",
    display_override: ["standalone", "minimal-ui"],
    launch_handler: {
      client_mode: ["navigate-existing", "auto"],
    },
    edge_side_panel: {
      preferred_width: 400,
    },
    background_color: "#faf7f2",
    theme_color: "#faf7f2",
    categories: ["food", "lifestyle"],
    prefer_related_applications: true,
    related_applications: [
      {
        platform: "play",
        url: "https://play.google.com/store/apps/details?id=dev.mowery.recipes",
        id: "dev.mowery.recipes",
      },
      {
        platform: "webapp",
        url: `${SITE_ORIGIN}${currentManifestPath}`,
        id: `${SITE_ORIGIN}/?source=pwa`,
      },
    ],
    share_target: {
      action: `${homeUrl(locale)}?source=share`,
      method: "GET",
      params: {
        title: "title",
        text: "text",
        url: "url",
      },
    },
    screenshots: [
      {
        src: `/pwa/${screenshotLang}/phone-catalog.webp`,
        sizes: "1080x1920",
        type: "image/webp",
        form_factor: "narrow",
        label: strings.manifestScreenshotLabels.catalogPhone,
      },
      {
        src: `/pwa/${screenshotLang}/phone-scaling.webp`,
        sizes: "1080x1920",
        type: "image/webp",
        form_factor: "narrow",
        label: strings.manifestScreenshotLabels.scalingPhone,
      },
      {
        src: `/pwa/${screenshotLang}/wide-catalog.webp`,
        sizes: "1920x1200",
        type: "image/webp",
        form_factor: "wide",
        label: strings.manifestScreenshotLabels.catalogWide,
      },
      {
        src: `/pwa/${screenshotLang}/wide-recipe.webp`,
        sizes: "1920x1200",
        type: "image/webp",
        form_factor: "wide",
        label: strings.manifestScreenshotLabels.recipeWide,
      },
    ],
    shortcuts: orderedLocales.map((loc) => ({
      name: shortcutMeta[loc],
      url: `${homeUrl(loc)}?source=pwa`,
      icons: PWA_SHORTCUT_ICONS,
    })),
  };

  return `${JSON.stringify(manifest, null, 2).replace(
    /\[\n\s+("[^"]+",)\n\s+("[^"]+")\n\s+\]/g,
    "[$1 $2]",
  )}\n`;
}
