import {
  UI_STRINGS,
  homeUrl,
  localizeTagLabel,
  normalizeSearchText,
  slugifyTag,
} from "../shared/i18n.ts";
import type { Locale, OfflineRecipeBundle, OfflineRecipeEntry } from "../shared/types.ts";
import { getPageLocale, safeDecodeURIComponent, setupImagePlaceholders } from "./dom.ts";

const cachedBundlesByUrl = new Map<string, OfflineRecipeBundle>();
const inFlightBundlesByUrl = new Map<string, Promise<OfflineRecipeBundle | undefined>>();

async function fetchBundleOnce(url: string): Promise<OfflineRecipeBundle | undefined> {
  const existing = cachedBundlesByUrl.get(url);
  if (existing !== undefined) {
    return existing;
  }
  const pending = inFlightBundlesByUrl.get(url);
  if (pending !== undefined) {
    return await pending;
  }

  const request = (async (): Promise<OfflineRecipeBundle | undefined> => {
    try {
      const res = await fetch(url);
      if (!res.ok) {
        return undefined;
      }
      const data = (await res.json()) as OfflineRecipeBundle;
      cachedBundlesByUrl.set(url, data);
      return data;
    } catch {
      return undefined;
    } finally {
      inFlightBundlesByUrl.delete(url);
    }
  })();

  inFlightBundlesByUrl.set(url, request);
  return await request;
}

export async function loadOfflineBundle(locale?: Locale): Promise<OfflineRecipeBundle | undefined> {
  const targetUrl =
    locale !== undefined
      ? `/recipes-offline.${locale.toLowerCase()}.json`
      : "/recipes-offline.json";

  const fullCached = cachedBundlesByUrl.get("/recipes-offline.json");
  if (fullCached !== undefined) {
    return fullCached;
  }

  const bundle = await fetchBundleOnce(targetUrl);
  if (bundle !== undefined) {
    return bundle;
  }

  if (targetUrl !== "/recipes-offline.json") {
    return await fetchBundleOnce("/recipes-offline.json");
  }
  return undefined;
}

function buildCardElement(
  recipe: OfflineRecipeEntry,
  locale: Locale,
  headingTag: "h2" | "h3",
): HTMLElement {
  const strings = UI_STRINGS[locale];
  const localizedTags = recipe.tags.map((t) => localizeTagLabel(t, locale));
  const tagSlugs = recipe.tags.map(slugifyTag).filter(Boolean);

  const article = document.createElement("article");
  article.className = "recipe-card";
  article.setAttribute("data-recipe-card", "");
  article.setAttribute("data-slug", recipe.slug);
  article.setAttribute("data-author", recipe.author ?? "");
  article.setAttribute("data-tags", tagSlugs.join(","));
  article.setAttribute("data-tag-labels", JSON.stringify(localizedTags));
  article.setAttribute("data-search", recipe.searchText);

  const link = document.createElement("a");
  link.className = "recipe-card-link";
  link.href = recipe.url;

  if (recipe.heroImage !== undefined) {
    const media = document.createElement("div");
    media.className = "card-media img-placeholder";
    const img = document.createElement("img");
    img.src = recipe.heroImage;
    img.alt = "";
    img.width = 600;
    img.height = 375;
    img.loading = "lazy";
    img.decoding = "async";
    media.appendChild(img);
    link.appendChild(media);
  } else {
    const banner = document.createElement("div");
    banner.className = "card-typographic-banner";
    banner.setAttribute("aria-hidden", "true");
    const cat = document.createElement("span");
    cat.className = "banner-category";
    cat.textContent = localizedTags[0] ?? "recipe";
    const ornament = document.createElement("span");
    ornament.className = "banner-ornament";
    ornament.textContent = "✦";
    banner.appendChild(cat);
    banner.appendChild(ornament);
    link.appendChild(banner);
  }

  const body = document.createElement("div");
  body.className = "recipe-card-body";

  const heading = document.createElement(headingTag);
  heading.textContent = recipe.title;
  body.appendChild(heading);

  if (recipe.author !== undefined) {
    const author = document.createElement("p");
    author.className = "card-author";
    author.textContent = strings.byAuthor(recipe.author);
    body.appendChild(author);
  }

  const desc = document.createElement("p");
  desc.className = "card-desc";
  desc.textContent = recipe.description;
  body.appendChild(desc);

  if (localizedTags.length > 0) {
    const tagsWrap = document.createElement("div");
    tagsWrap.className = "card-tags";
    for (const label of localizedTags.slice(0, 3)) {
      const chip = document.createElement("span");
      chip.className = "card-tag-chip";
      chip.textContent = label;
      tagsWrap.appendChild(chip);
    }
    body.appendChild(tagsWrap);
  }

  link.appendChild(body);
  article.appendChild(link);
  return article;
}

function buildSegmentedGroup(
  labelId: string,
  labelText: string,
  buttons: ReadonlyArray<{
    readonly attrName: string;
    readonly attrValue: string;
    readonly text: string;
    readonly active?: boolean;
  }>,
): HTMLElement {
  const group = document.createElement("div");
  group.className = "toolbar-group";

  const label = document.createElement("span");
  label.className = "toolbar-label";
  label.id = labelId;
  label.textContent = labelText;

  const seg = document.createElement("div");
  seg.className = "segmented-control";
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-labelledby", labelId);

  for (const b of buttons) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute(b.attrName, b.attrValue);
    btn.setAttribute("aria-pressed", b.active ? "true" : "false");
    if (b.active) {
      btn.className = "is-active";
    }
    btn.textContent = b.text;
    seg.appendChild(btn);
  }

  group.appendChild(label);
  group.appendChild(seg);
  return group;
}

export async function hydrateOfflineShellIfNeeded(): Promise<Locale> {
  const shellMount = document.getElementById("offline-shell-mount");
  const locale = getPageLocale();
  if (shellMount === null) {
    return locale;
  }

  const strings = UI_STRINGS[locale];
  document.documentElement.lang = strings.htmlLang;
  document.documentElement.setAttribute("data-locale", locale);

  const bundle = await loadOfflineBundle(locale);
  if (bundle === undefined) {
    const container = document.createElement("div");
    container.className = "container";
    const h1 = document.createElement("h1");
    h1.textContent = strings.siteTitle;
    const p = document.createElement("p");
    p.className = "empty-state";
    p.textContent = strings.noSearchResults;
    container.appendChild(h1);
    container.appendChild(p);
    shellMount.replaceChildren(container);
    return locale;
  }

  const path = safeDecodeURIComponent(window.location.pathname);
  const recipeMatch = /^(?:\/(?:de|pt-br))?\/recipes\/([^/]+)\/?$/i.exec(path);

  if (recipeMatch !== null && recipeMatch[1] !== undefined) {
    const slug = recipeMatch[1];
    const entry: OfflineRecipeEntry | undefined =
      bundle.recipes.find((r) => r.slug === slug && r.locale === locale) ??
      bundle.recipes.find((r) => r.slug === slug);

    if (entry === undefined) {
      const container = document.createElement("div");
      container.className = "container";
      const h1 = document.createElement("h1");
      h1.textContent = strings.siteTitle;
      const p = document.createElement("p");
      p.className = "empty-state";
      p.textContent = strings.noSearchResults;
      const backP = document.createElement("p");
      const backA = document.createElement("a");
      backA.href = homeUrl(locale);
      backA.textContent = strings.backToAllRecipes;
      backP.appendChild(backA);
      container.appendChild(h1);
      container.appendChild(p);
      container.appendChild(backP);
      shellMount.replaceChildren(container);
      return locale;
    }

    document.title = `${entry.title} | ${strings.siteTitle}`;

    const article = document.createElement("article");
    article.className = "recipe-page container";

    const header = document.createElement("header");
    header.className = "recipe-header";

    const backLink = document.createElement("a");
    backLink.className = "back-link";
    backLink.href = homeUrl(locale);
    backLink.textContent = `← ${strings.backToAllRecipes}`;
    header.appendChild(backLink);

    const h1 = document.createElement("h1");
    h1.textContent = entry.title;
    header.appendChild(h1);

    const metaRow = document.createElement("div");
    metaRow.className = "recipe-meta-row";

    const byline = document.createElement("div");
    byline.className = "recipe-byline";
    if (entry.author !== undefined) {
      const authorEl = document.createElement("span");
      authorEl.className = "recipe-author";
      authorEl.textContent = strings.byAuthor(entry.author);
      byline.appendChild(authorEl);
    }
    if (entry.date !== undefined) {
      const timeEl = document.createElement("time");
      timeEl.setAttribute("datetime", entry.date);
      timeEl.textContent = entry.date;
      byline.appendChild(timeEl);
    }
    metaRow.appendChild(byline);

    if (entry.tags.length > 0) {
      const tagList = document.createElement("div");
      tagList.className = "tag-list";
      for (const rawTag of entry.tags) {
        const pill = document.createElement("a");
        pill.className = "tag-pill";
        pill.href = `${strings.routePrefix}/tags/${slugifyTag(rawTag)}/`;
        pill.textContent = localizeTagLabel(rawTag, locale);
        tagList.appendChild(pill);
      }
      metaRow.appendChild(tagList);
    }
    header.appendChild(metaRow);

    const utilityActions = document.createElement("div");
    utilityActions.className = "recipe-utility-actions";

    const shareBtn = document.createElement("button");
    shareBtn.type = "button";
    shareBtn.id = "share-recipe-btn";
    shareBtn.className = "utility-btn";
    const shareLabel = document.createElement("span");
    shareLabel.className = "btn-label";
    shareLabel.textContent = strings.shareRecipe;
    shareBtn.appendChild(shareLabel);
    utilityActions.appendChild(shareBtn);

    const printBtn = document.createElement("button");
    printBtn.type = "button";
    printBtn.id = "print-recipe-btn";
    printBtn.className = "utility-btn print-hide";
    printBtn.textContent = strings.printRecipe;
    utilityActions.appendChild(printBtn);

    const editLink = document.createElement("a");
    editLink.className = "utility-btn";
    editLink.href = entry.editUrl;
    editLink.target = "_blank";
    editLink.rel = "noopener noreferrer";
    editLink.setAttribute("aria-describedby", "new-tab-hint");
    editLink.textContent = strings.editOnGithub;
    utilityActions.appendChild(editLink);

    header.appendChild(utilityActions);

    if (
      (entry.translationStatus === "auto" || entry.translationStatus === "fallback") &&
      entry.translatedFrom !== undefined
    ) {
      const banner = document.createElement("div");
      banner.className = "translation-banner";
      const notice = document.createElement("span");
      const fromName = strings.languageNames[entry.translatedFrom];
      notice.textContent =
        entry.translationStatus === "auto"
          ? strings.autoTranslatedNotice(fromName)
          : strings.fallbackLanguageNotice(fromName);
      const improve = document.createElement("a");
      improve.href = entry.editUrl;
      improve.target = "_blank";
      improve.rel = "noopener noreferrer";
      improve.setAttribute("aria-describedby", "new-tab-hint");
      improve.textContent = strings.improveTranslation;
      banner.appendChild(notice);
      banner.appendChild(improve);
      header.appendChild(banner);
    }

    article.appendChild(header);

    const heroAlreadyInline =
      entry.heroImage !== undefined && entry.htmlBody.includes(`src="${entry.heroImage}"`);
    if (entry.heroImage !== undefined && !heroAlreadyInline) {
      const heroWrap = document.createElement("div");
      heroWrap.className = "recipe-hero img-placeholder";
      const heroImg = document.createElement("img");
      heroImg.src = entry.heroImage;
      heroImg.alt = entry.title;
      heroImg.width = 1200;
      heroImg.height = 750;
      heroImg.loading = "eager";
      heroImg.decoding = "async";
      heroWrap.appendChild(heroImg);
      article.appendChild(heroWrap);
    }

    const toolbar = document.createElement("div");
    toolbar.id = "kitchen-toolbar";
    toolbar.className = "kitchen-toolbar";
    toolbar.setAttribute("role", "region");
    toolbar.setAttribute("aria-label", strings.kitchenControlsLabel);
    if (entry.servings !== undefined) {
      toolbar.setAttribute("data-base-servings", String(entry.servings));
    }

    const scaleGroup = buildSegmentedGroup("scale-group-label", strings.scaleLabel, [
      { attrName: "data-scale", attrValue: "0.5", text: "½×" },
      { attrName: "data-scale", attrValue: "1", text: "1×", active: true },
      { attrName: "data-scale", attrValue: "2", text: "2×" },
      { attrName: "data-scale", attrValue: "3", text: "3×" },
    ]);

    if (entry.servings !== undefined) {
      const stepper = document.createElement("div");
      stepper.className = "servings-stepper";
      const servingsLabel = document.createElement("label");
      servingsLabel.className = "toolbar-label";
      servingsLabel.htmlFor = "servings-input";
      servingsLabel.textContent = strings.servingsLabel;
      const servingsInput = document.createElement("input");
      servingsInput.id = "servings-input";
      servingsInput.className = "servings-input";
      servingsInput.type = "number";
      servingsInput.min = "0.25";
      servingsInput.step = "0.5";
      servingsInput.value = String(entry.servings);
      stepper.appendChild(servingsLabel);
      stepper.appendChild(servingsInput);
      scaleGroup.appendChild(stepper);
    }

    toolbar.appendChild(scaleGroup);
    toolbar.appendChild(
      buildSegmentedGroup("units-group-label", strings.unitsLabel, [
        {
          attrName: "data-unit-system",
          attrValue: "original",
          text: strings.unitOriginal,
          active: true,
        },
        { attrName: "data-unit-system", attrValue: "us", text: strings.unitUs },
        { attrName: "data-unit-system", attrValue: "metric", text: strings.unitMetric },
      ]),
    );
    toolbar.appendChild(
      buildSegmentedGroup("temp-group-label", strings.tempLabel, [
        {
          attrName: "data-temp-unit",
          attrValue: "original",
          text: strings.tempOriginal,
          active: true,
        },
        { attrName: "data-temp-unit", attrValue: "F", text: "°F" },
        { attrName: "data-temp-unit", attrValue: "C", text: "°C" },
      ]),
    );

    const toolbarActions = document.createElement("div");
    toolbarActions.className = "toolbar-actions";

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.id = "copy-ingredients-btn";
    copyBtn.className = "action-chip";
    copyBtn.textContent = strings.copyIngredients;
    toolbarActions.appendChild(copyBtn);

    const wakeBtn = document.createElement("button");
    wakeBtn.type = "button";
    wakeBtn.id = "wake-lock-btn";
    wakeBtn.className = "action-chip";
    wakeBtn.setAttribute("aria-pressed", "false");
    wakeBtn.textContent = strings.wakeLockLabel;
    toolbarActions.appendChild(wakeBtn);

    const resetChecksBtn = document.createElement("button");
    resetChecksBtn.type = "button";
    resetChecksBtn.id = "reset-checks-btn";
    resetChecksBtn.className = "action-chip";
    resetChecksBtn.hidden = true;
    resetChecksBtn.textContent = strings.resetChecks;
    toolbarActions.appendChild(resetChecksBtn);

    toolbar.appendChild(toolbarActions);

    const liveStatus = document.createElement("div");
    liveStatus.id = "kitchen-live-status";
    liveStatus.className = "sr-only";
    liveStatus.setAttribute("aria-live", "polite");
    toolbar.appendChild(liveStatus);

    article.appendChild(toolbar);

    const contentDiv = document.createElement("div");
    contentDiv.id = "recipe-content";
    contentDiv.className = "recipe-body";
    contentDiv.setAttribute("data-recipe-slug", entry.slug);
    if (
      entry.translationStatus === "fallback" &&
      entry.translatedFrom !== undefined &&
      entry.translatedFrom !== locale
    ) {
      contentDiv.lang = UI_STRINGS[entry.translatedFrom].htmlLang;
    }
    // Hydrate build-sanitized recipe HTML from the offline cookbook bundle
    contentDiv.innerHTML = entry.htmlBody;
    article.appendChild(contentDiv);

    shellMount.replaceChildren(article);
    return locale;
  }

  const tagMatch = /^(?:\/(?:de|pt-br))?\/tags\/([^/]+)\/?$/i.exec(path);
  const initialTag = tagMatch?.[1] !== undefined ? slugifyTag(tagMatch[1]) : "all";
  const localeRecipes = bundle.recipes.filter((r) => r.locale === locale);

  const tagCounts = new Map<string, { display: string; count: number }>();
  for (const r of localeRecipes) {
    for (const rawTag of r.tags) {
      const tSlug = slugifyTag(rawTag);
      if (tSlug === "") {
        continue;
      }
      const prev = tagCounts.get(tSlug);
      tagCounts.set(tSlug, {
        display: prev?.display ?? localizeTagLabel(rawTag, locale),
        count: (prev?.count ?? 0) + 1,
      });
    }
  }
  const sortedTags = [...tagCounts.entries()]
    .map(([slug, info]) => ({ slug, label: info.display, count: info.count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  const section = document.createElement("section");
  section.className = "catalog-section container";
  section.setAttribute("aria-labelledby", "catalog-heading");

  const header = document.createElement("div");
  header.className = "catalog-header";

  const activeTagInfo = sortedTags.find((t) => t.slug === initialTag);
  const h1 = document.createElement("h1");
  h1.id = "catalog-heading";
  h1.textContent =
    activeTagInfo !== undefined
      ? `${activeTagInfo.label.charAt(0).toUpperCase()}${activeTagInfo.label.slice(1)}`
      : strings.siteTitle;
  header.appendChild(h1);

  const visibleCount =
    initialTag === "all"
      ? localeRecipes.length
      : localeRecipes.filter((r) => r.tags.map(slugifyTag).includes(initialTag)).length;

  const countPill = document.createElement("span");
  countPill.id = "catalog-recipe-count";
  countPill.className = "count-pill";
  countPill.setAttribute("aria-live", "polite");
  countPill.textContent = strings.recipesCount(visibleCount);
  header.appendChild(countPill);

  section.appendChild(header);

  const filterBar = document.createElement("nav");
  filterBar.className = "tag-filter-bar";
  filterBar.setAttribute("aria-label", strings.categoryNavLabel);

  const makeFilterChip = (
    slug: string,
    label: string,
    count: number,
    href: string,
    active: boolean,
  ): HTMLAnchorElement => {
    const a = document.createElement("a");
    a.className = active ? "filter-chip is-active" : "filter-chip";
    a.href = href;
    a.setAttribute("data-filter-tag", slug);
    if (active) {
      a.setAttribute("aria-current", "page");
    }
    const labelSpan = document.createElement("span");
    labelSpan.textContent = label;
    const countSpan = document.createElement("span");
    countSpan.className = "chip-count";
    countSpan.textContent = String(count);
    a.appendChild(labelSpan);
    a.appendChild(countSpan);
    return a;
  };

  filterBar.appendChild(
    makeFilterChip(
      "all",
      strings.allRecipes,
      localeRecipes.length,
      homeUrl(locale),
      initialTag === "all",
    ),
  );
  for (const t of sortedTags) {
    filterBar.appendChild(
      makeFilterChip(
        t.slug,
        t.label,
        t.count,
        `${strings.routePrefix}/tags/${t.slug}/`,
        t.slug === initialTag,
      ),
    );
  }
  section.appendChild(filterBar);

  const grid = document.createElement("div");
  grid.id = "recipe-card-grid";
  grid.className = "recipe-grid";
  grid.setAttribute("data-initial-tag", initialTag);

  for (const r of localeRecipes) {
    const card = buildCardElement(r, locale, "h2");
    const cardTagSlugs = r.tags.map(slugifyTag);
    if (initialTag !== "all" && !cardTagSlugs.includes(initialTag)) {
      card.hidden = true;
    }
    grid.appendChild(card);
  }
  section.appendChild(grid);

  const emptyState = document.createElement("p");
  emptyState.id = "search-empty-state";
  emptyState.className = "empty-state";
  emptyState.hidden = visibleCount > 0;
  emptyState.textContent = strings.noSearchResults;
  section.appendChild(emptyState);

  shellMount.replaceChildren(section);
  return locale;
}

function computeDiceBigrams(value: string): Set<string> {
  const clean = normalizeSearchText(value).replace(/[^a-z0-9]+/g, "");
  const bigrams = new Set<string>();
  for (let i = 0; i < clean.length - 1; i += 1) {
    bigrams.add(clean.slice(i, i + 2));
  }
  return bigrams;
}

export async function setupNotFoundRecovery(): Promise<void> {
  const section = document.getElementById("not-found-section");
  const suggestionsWrap = document.getElementById("not-found-suggestions");
  const grid = document.getElementById("not-found-grid");
  if (section === null || suggestionsWrap === null || grid === null) {
    return;
  }

  const locale = getPageLocale();
  const strings = UI_STRINGS[locale];

  // Localize 404 copy when hit under /de/... or /pt-br/...
  document.documentElement.lang = strings.htmlLang;
  document.documentElement.setAttribute("data-locale", locale);
  const headingEl = document.getElementById("not-found-heading");
  const bodyEl = document.getElementById("not-found-body");
  const homeLinkEl = document.getElementById("not-found-home-link");
  const subHeadingEl = document.getElementById("not-found-suggestions-heading");
  if (headingEl !== null) {
    headingEl.textContent = strings.notFoundTitle;
  }
  if (bodyEl !== null) {
    bodyEl.textContent = strings.notFoundBody;
  }
  if (homeLinkEl !== null) {
    homeLinkEl.textContent = strings.backToAllRecipes;
    homeLinkEl.setAttribute("href", homeUrl(locale));
  }
  if (subHeadingEl !== null) {
    subHeadingEl.textContent = strings.notFoundSuggestionsHeading;
  }

  const bundle = await loadOfflineBundle(locale);
  if (bundle === undefined) {
    return;
  }

  const rawPath = safeDecodeURIComponent(window.location.pathname)
    .replace(/^\/(?:de|pt-br)(?=\/|$)/i, "")
    .replace(/^\/recipes\/?/i, "")
    .replace(/\/+$/g, "")
    .replace(/\.html$/i, "");
  const queryText = rawPath === "404" ? "" : rawPath;
  const queryBigrams = computeDiceBigrams(queryText);
  const queryTokens = normalizeSearchText(queryText)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);

  const candidates = bundle.recipes.filter((r) => r.locale === locale);
  const scored = candidates.map((r) => {
    if (queryBigrams.size === 0 && queryTokens.length === 0) {
      return { recipe: r, score: 0 };
    }
    const targetBigrams = computeDiceBigrams(`${r.slug} ${r.title}`);
    let shared = 0;
    for (const bg of queryBigrams) {
      if (targetBigrams.has(bg)) {
        shared += 1;
      }
    }
    const dice =
      queryBigrams.size + targetBigrams.size > 0
        ? (2 * shared) / (queryBigrams.size + targetBigrams.size)
        : 0;
    const normTitleAndSlug = normalizeSearchText(`${r.slug} ${r.title}`);
    let tokenBonus = 0;
    for (const tok of queryTokens) {
      if (normTitleAndSlug.includes(tok)) {
        tokenBonus += 0.35;
      }
    }
    return { recipe: r, score: dice + tokenBonus };
  });

  scored.sort((a, b) => b.score - a.score || a.recipe.title.localeCompare(b.recipe.title));
  const picks = scored.slice(0, 4).map((s) => s.recipe);
  if (picks.length === 0) {
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const r of picks) {
    fragment.appendChild(buildCardElement(r, locale, "h3"));
  }
  grid.replaceChildren(fragment);
  suggestionsWrap.hidden = false;
  setupImagePlaceholders();
}
