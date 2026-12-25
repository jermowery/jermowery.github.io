import {
  UI_STRINGS,
  homeUrl,
  localizeTagLabel,
  normalizeSearchText,
  slugifyTag,
} from "../shared/i18n.ts";
import type { Locale } from "../shared/types.ts";
import { runWithViewTransition, safeDecodeURIComponent } from "./dom.ts";
import { loadOfflineBundle } from "./offline.ts";

interface SearchableRecipeRecord {
  readonly slug: string;
  readonly title: string;
  readonly author?: string;
  readonly tags: readonly string[];
  readonly url: string;
  readonly searchText: string;
}

interface AutocompleteSuggestion {
  readonly kind: "recipe" | "tag";
  readonly id: string;
  readonly titleText: string;
  readonly badgeText: string;
  readonly metaAuthorText?: string;
  readonly metaSecondText: string;
  readonly highlightTitle: boolean;
  readonly highlightAuthor: boolean;
  readonly url: string;
  readonly tagSlug?: string;
}

export function extractInitialSearchQuery(urlParams: URLSearchParams): string | null {
  const direct = urlParams.get("query") ?? urlParams.get("q");
  if (direct !== null && direct.trim() !== "") {
    return direct.trim();
  }
  // Support Web Share Target (`/?source=share&title=...&text=...&url=...`)
  const sharedText = urlParams.get("text") ?? "";
  const cleanedText = sharedText
    .replace(/https?:\/\/\S+/gi, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .find((line) => line !== "");
  const sharedTitle = (urlParams.get("title") ?? "").replace(/\s+/g, " ").trim();
  const candidate = cleanedText ?? sharedTitle;
  return candidate !== "" ? candidate.slice(0, 80) : null;
}

function buildHighlightedFragment(text: string, rawTokens: readonly string[]): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const normTokens = [
    ...new Set(rawTokens.map((t) => normalizeSearchText(t.trim())).filter((t) => t.length > 0)),
  ].sort((a, b) => b.length - a.length);

  if (normTokens.length === 0 || text === "") {
    fragment.appendChild(document.createTextNode(text));
    return fragment;
  }

  // Map normalized character indices back to original UTF-16 code unit slices (diacritic-insensitive)
  const normChars: string[] = [];
  const origStarts: number[] = [];
  const origEnds: number[] = [];
  let offset = 0;

  for (const ch of text) {
    const stripped = normalizeSearchText(ch);
    for (const nc of stripped) {
      normChars.push(nc);
      origStarts.push(offset);
      origEnds.push(offset + ch.length);
    }
    offset += ch.length;
  }

  const normText = normChars.join("");
  const ranges: Array<[number, number]> = [];

  for (const tok of normTokens) {
    let from = 0;
    while (from < normText.length) {
      const hit = normText.indexOf(tok, from);
      if (hit === -1) {
        break;
      }
      ranges.push([hit, hit + tok.length]);
      from = hit + tok.length;
    }
  }

  if (ranges.length === 0) {
    fragment.appendChild(document.createTextNode(text));
    return fragment;
  }

  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: Array<[number, number]> = [];
  for (const [s, e] of ranges) {
    const last = merged[merged.length - 1];
    if (last !== undefined && s <= last[1]) {
      last[1] = Math.max(last[1], e);
    } else {
      merged.push([s, e]);
    }
  }

  let cursor = 0;
  for (const [s, e] of merged) {
    const origStart = origStarts[s];
    const origEnd = origEnds[e - 1];
    if (origStart === undefined || origEnd === undefined || origStart < cursor) {
      continue;
    }
    if (origStart > cursor) {
      fragment.appendChild(document.createTextNode(text.slice(cursor, origStart)));
    }
    const mark = document.createElement("mark");
    mark.className = "search-highlight";
    mark.textContent = text.slice(origStart, origEnd);
    fragment.appendChild(mark);
    cursor = origEnd;
  }

  if (cursor < text.length) {
    fragment.appendChild(document.createTextNode(text.slice(cursor)));
  }

  return fragment;
}

function parseCardTagLabels(card: HTMLElement, locale: Locale): string[] {
  const rawAttr = card.getAttribute("data-tag-labels");
  if (rawAttr !== null && rawAttr.trim() !== "") {
    try {
      const parsed: unknown = JSON.parse(rawAttr);
      if (Array.isArray(parsed)) {
        const labels = parsed.filter((x): x is string => typeof x === "string" && x.trim() !== "");
        if (labels.length > 0) {
          return labels;
        }
      }
    } catch {
      const csv = rawAttr
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (csv.length > 0) {
        return csv;
      }
    }
  }
  const chips = Array.from(card.querySelectorAll(".card-tag-chip"))
    .map((el) => el.textContent?.trim() ?? "")
    .filter((t) => t.length > 0);
  if (chips.length > 0) {
    return chips;
  }
  return (card.getAttribute("data-tags") ?? "")
    .split(",")
    .filter(Boolean)
    .map((slug) => localizeTagLabel(slug, locale));
}

function resolveTagFromLocation(pathname: string): string {
  const decoded = safeDecodeURIComponent(pathname);
  const tagMatch = /^(?:\/(?:de|pt-br))?\/tags\/([^/]+)\/?$/i.exec(decoded);
  return tagMatch?.[1] !== undefined ? slugifyTag(tagMatch[1]) : "all";
}

export function setupCatalogSearchAndFilters(locale: Locale): void {
  const searchInput = document.querySelector<HTMLInputElement>("#recipe-search-input");
  const clearBtn = document.querySelector<HTMLButtonElement>("#recipe-search-clear");
  const dropdown = document.querySelector<HTMLUListElement>("#nav-search-results");
  const emptyDropdown = document.querySelector<HTMLElement>("#nav-search-empty");
  const liveStatus = document.getElementById("search-autocomplete-status");
  const searchWrap = document.querySelector<HTMLElement>(".search-box-wrap");
  const grid = document.getElementById("recipe-card-grid");
  const emptyState = document.getElementById("search-empty-state");
  const countBadge = document.getElementById("catalog-recipe-count");
  const tagChips = document.querySelectorAll<HTMLAnchorElement>("a[data-filter-tag]");

  if (searchInput === null) {
    return;
  }

  const strings = UI_STRINGS[locale];
  const cards =
    grid !== null ? Array.from(grid.querySelectorAll<HTMLElement>("[data-recipe-card]")) : [];
  let activeTag = grid?.getAttribute("data-initial-tag") ?? "all";
  let corpusMap: Map<string, string> | undefined;

  // Seed instant searchable records from DOM cards when on a catalog/tag page
  let records: SearchableRecipeRecord[] = cards.map((card) => {
    const slug = card.getAttribute("data-slug") ?? "";
    const title = card.querySelector("h2")?.textContent?.trim() ?? slug;
    const dataAuthor = card.getAttribute("data-author")?.trim() ?? "";
    const rawAuthorEl = card.querySelector(".card-author")?.textContent?.trim() ?? "";
    const cleanedAuthor =
      dataAuthor !== "" ? dataAuthor : rawAuthorEl.replace(/^(?:By|Von|Por)\s+/i, "").trim();
    const tags = parseCardTagLabels(card, locale);
    const url =
      card.querySelector<HTMLAnchorElement>("a.recipe-card-link")?.getAttribute("href") ?? "/";
    const searchText =
      card.getAttribute("data-search") ?? normalizeSearchText(`${title} ${cleanedAuthor}`);
    return {
      slug,
      title,
      ...(cleanedAuthor !== "" ? { author: cleanedAuthor } : {}),
      tags,
      url,
      searchText,
    };
  });

  let currentSuggestions: AutocompleteSuggestion[] = [];
  let activeIndex = -1;

  const ensureCorpus = async (): Promise<void> => {
    if (corpusMap !== undefined) {
      return;
    }
    const bundle = await loadOfflineBundle(locale);
    if (bundle !== undefined) {
      corpusMap = new Map();
      const loadedRecords: SearchableRecipeRecord[] = [];
      for (const r of bundle.recipes) {
        if (r.locale === locale) {
          corpusMap.set(r.slug, r.searchText);
          loadedRecords.push({
            slug: r.slug,
            title: r.title,
            ...(r.author !== undefined ? { author: r.author } : {}),
            tags: r.tags.map((t) => localizeTagLabel(t, locale)),
            url: r.url,
            searchText: r.searchText,
          });
        }
      }
      if (loadedRecords.length > 0) {
        records = loadedRecords;
      }
    }
  };

  const announceStatus = (msg: string): void => {
    if (liveStatus !== null) {
      liveStatus.textContent = msg;
    }
  };

  const closeAutocomplete = (): void => {
    currentSuggestions = [];
    activeIndex = -1;
    if (dropdown !== null) {
      dropdown.hidden = true;
      dropdown.replaceChildren();
    }
    if (emptyDropdown !== null) {
      emptyDropdown.hidden = true;
      emptyDropdown.textContent = "";
    }
    searchInput.setAttribute("aria-expanded", "false");
    searchInput.removeAttribute("aria-activedescendant");
  };

  const setActiveSuggestion = (nextIndex: number): void => {
    if (dropdown === null || currentSuggestions.length === 0) {
      activeIndex = -1;
      searchInput.removeAttribute("aria-activedescendant");
      return;
    }
    activeIndex = nextIndex;
    const optionEls = dropdown.querySelectorAll<HTMLLIElement>('li[role="option"]');
    optionEls.forEach((li, idx) => {
      const selected = idx === activeIndex;
      li.setAttribute("aria-selected", selected ? "true" : "false");
      if (selected) {
        searchInput.setAttribute("aria-activedescendant", li.id);
        li.scrollIntoView({ block: "nearest" });
      }
    });
    if (activeIndex < 0) {
      searchInput.removeAttribute("aria-activedescendant");
    }
  };

  const buildAutocompleteSuggestions = (rawQuery: string): AutocompleteSuggestion[] => {
    const trimmed = rawQuery.trim();
    const normQuery = normalizeSearchText(trimmed);
    const normTokens = normQuery === "" ? [] : normQuery.split(/\s+/).filter((t) => t.length > 0);

    // Aggregate categories/tags across current locale records
    const tagMap = new Map<string, { display: string; slug: string; count: number }>();
    for (const rec of records) {
      for (const rawTag of rec.tags) {
        const displayTag = localizeTagLabel(rawTag, locale);
        const tSlug = slugifyTag(rawTag);
        if (tSlug === "") {
          continue;
        }
        const prev = tagMap.get(tSlug);
        tagMap.set(tSlug, {
          display: prev?.display ?? displayTag,
          slug: tSlug,
          count: (prev?.count ?? 0) + 1,
        });
      }
    }

    const suggestions: AutocompleteSuggestion[] = [];
    let optCounter = 0;

    if (normTokens.length === 0) {
      const topTags = [...tagMap.values()]
        .sort((a, b) => b.count - a.count || a.display.localeCompare(b.display))
        .slice(0, 3);
      for (const t of topTags) {
        suggestions.push({
          kind: "tag",
          id: `search-opt-${optCounter}`,
          titleText: t.display,
          badgeText: strings.searchCategoryBadge,
          metaSecondText: strings.recipesCount(t.count),
          highlightTitle: false,
          highlightAuthor: false,
          url: `${strings.routePrefix}/tags/${t.slug}/`,
          tagSlug: t.slug,
        });
        optCounter += 1;
      }
      for (const rec of records.slice(0, 5)) {
        suggestions.push({
          kind: "recipe",
          id: `search-opt-${optCounter}`,
          titleText: rec.title,
          badgeText: rec.tags[0] ?? "",
          ...(rec.author !== undefined ? { metaAuthorText: strings.byAuthor(rec.author) } : {}),
          metaSecondText: rec.tags.slice(0, 2).join(", "),
          highlightTitle: false,
          highlightAuthor: false,
          url: rec.url,
        });
        optCounter += 1;
      }
      return suggestions;
    }

    // 1. Up to 2 matching category/tag suggestions
    const matchingTags = [...tagMap.values()]
      .filter((t) => {
        const normTag = normalizeSearchText(t.display);
        return normTokens.every((tok) => normTag.includes(tok));
      })
      .sort((a, b) => {
        const aStarts = normalizeSearchText(a.display).startsWith(normQuery) ? 1 : 0;
        const bStarts = normalizeSearchText(b.display).startsWith(normQuery) ? 1 : 0;
        return bStarts - aStarts || b.count - a.count || a.display.localeCompare(b.display);
      })
      .slice(0, 2);

    for (const t of matchingTags) {
      suggestions.push({
        kind: "tag",
        id: `search-opt-${optCounter}`,
        titleText: t.display,
        badgeText: strings.searchCategoryBadge,
        metaSecondText: strings.recipesCount(t.count),
        highlightTitle: true,
        highlightAuthor: false,
        url: `${strings.routePrefix}/tags/${t.slug}/`,
        tagSlug: t.slug,
      });
      optCounter += 1;
    }

    // 2. Up to 7 relevance-ranked recipe suggestions
    const scoredRecipes: Array<{
      readonly rec: SearchableRecipeRecord;
      readonly score: number;
      readonly bodyOnlyMatch: boolean;
    }> = [];

    for (const rec of records) {
      if (!normTokens.every((tok) => rec.searchText.includes(tok))) {
        continue;
      }
      const normTitle = normalizeSearchText(rec.title);
      const normAuthor = normalizeSearchText(rec.author ?? "");
      const normTags = normalizeSearchText(rec.tags.join(" "));
      const titleWords = normTitle.split(/[^a-z0-9]+/).filter(Boolean);

      let score = 10;
      if (normTitle === normQuery) {
        score += 120;
      } else if (normTitle.startsWith(normQuery)) {
        score += 85;
      } else if (normTokens.every((tok) => titleWords.some((w) => w.startsWith(tok)))) {
        score += 60;
      } else if (normTitle.includes(normQuery)) {
        score += 45;
      }
      if (normAuthor !== "" && normTokens.some((tok) => normAuthor.includes(tok))) {
        score += 25;
      }
      if (normTags !== "" && normTokens.some((tok) => normTags.includes(tok))) {
        score += 20;
      }

      const headerBlob = `${normTitle} ${normAuthor} ${normTags}`;
      const bodyOnlyMatch = !normTokens.every((tok) => headerBlob.includes(tok));
      scoredRecipes.push({ rec, score, bodyOnlyMatch });
    }

    scoredRecipes.sort((a, b) => b.score - a.score || a.rec.title.localeCompare(b.rec.title));

    for (const item of scoredRecipes.slice(0, 7)) {
      const { rec, bodyOnlyMatch } = item;
      suggestions.push({
        kind: "recipe",
        id: `search-opt-${optCounter}`,
        titleText: rec.title,
        badgeText: rec.tags[0] ?? "",
        ...(rec.author !== undefined ? { metaAuthorText: strings.byAuthor(rec.author) } : {}),
        metaSecondText: bodyOnlyMatch
          ? strings.searchIngredientMatchHint
          : rec.tags.slice(0, 2).join(", "),
        highlightTitle: true,
        highlightAuthor: true,
        url: rec.url,
      });
      optCounter += 1;
    }

    return suggestions;
  };

  const applyFilter = (): void => {
    const rawQuery = searchInput.value.trim();
    if (clearBtn !== null) {
      clearBtn.hidden = searchInput.value === "";
    }
    if (grid === null) {
      return;
    }

    const query = normalizeSearchText(rawQuery);
    const tokens = query === "" ? [] : query.split(/\s+/).filter((t) => t.length > 0);

    let visibleCount = 0;
    for (const card of cards) {
      const cardTags = (card.getAttribute("data-tags") ?? "").split(",").filter(Boolean);
      const slug = card.getAttribute("data-slug") ?? "";
      const inlineSearch = card.getAttribute("data-search") ?? "";
      const fullSearch = corpusMap?.get(slug) ?? inlineSearch;

      const tagMatches = activeTag === "all" || cardTags.includes(activeTag);
      const queryMatches = tokens.every((tok) => fullSearch.includes(tok));
      const show = tagMatches && queryMatches;
      card.hidden = !show;
      if (show) {
        visibleCount += 1;
      }
    }

    if (emptyState !== null) {
      emptyState.hidden = visibleCount > 0;
      if (visibleCount === 0 && activeTag !== "all") {
        let clearFilterLink = emptyState.querySelector<HTMLAnchorElement>(".clear-tag-filter-link");
        if (clearFilterLink === null) {
          emptyState.appendChild(document.createTextNode(" "));
          clearFilterLink = document.createElement("a");
          clearFilterLink.className = "clear-tag-filter-link";
          clearFilterLink.href = homeUrl(locale);
          clearFilterLink.textContent = strings.clearTagFilter;
          clearFilterLink.addEventListener("click", (ev: MouseEvent) => {
            if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) {
              return;
            }
            ev.preventDefault();
            activeTag = "all";
            searchInput.value = "";
            window.history.pushState(null, "", homeUrl(locale));
            applyFilter();
          });
          emptyState.appendChild(clearFilterLink);
        }
      }
    }

    if (countBadge !== null) {
      countBadge.textContent = strings.recipesCount(visibleCount);
    }
    for (const chip of tagChips) {
      const chipTag = chip.getAttribute("data-filter-tag") ?? "all";
      const isSelected = chipTag === activeTag;
      chip.classList.toggle("is-active", isSelected);
      if (isSelected) {
        chip.setAttribute("aria-current", "page");
      } else {
        chip.removeAttribute("aria-current");
      }
    }
  };

  const renderAutocomplete = (forceOpenWhenEmpty: boolean): void => {
    if (dropdown === null) {
      return;
    }
    const raw = searchInput.value.trim();
    if (raw === "" && !forceOpenWhenEmpty) {
      closeAutocomplete();
      return;
    }
    const rawTokens = raw === "" ? [] : raw.split(/\s+/).filter((t) => t.length > 0);

    const suggestions = buildAutocompleteSuggestions(raw);
    if (suggestions.length === 0) {
      currentSuggestions = [];
      activeIndex = -1;
      dropdown.hidden = true;
      dropdown.replaceChildren();
      searchInput.setAttribute("aria-expanded", "false");
      searchInput.removeAttribute("aria-activedescendant");
      if (emptyDropdown !== null) {
        emptyDropdown.textContent = strings.noSearchResults;
        emptyDropdown.hidden = false;
      }
      announceStatus(strings.noSearchResults);
      return;
    }

    if (emptyDropdown !== null) {
      emptyDropdown.hidden = true;
      emptyDropdown.textContent = "";
    }

    currentSuggestions = suggestions;
    activeIndex = -1;

    const fragment = document.createDocumentFragment();
    suggestions.forEach((s, idx) => {
      const li = document.createElement("li");
      li.id = s.id;
      li.className = "search-dropdown-item";
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", "false");
      li.setAttribute("data-opt-index", String(idx));

      const row = document.createElement("span");
      row.className = "search-dropdown-row";

      const titleSpan = document.createElement("span");
      titleSpan.className = "search-dropdown-title";
      if (s.highlightTitle && rawTokens.length > 0) {
        titleSpan.appendChild(buildHighlightedFragment(s.titleText, rawTokens));
      } else {
        titleSpan.textContent = s.titleText;
      }
      row.appendChild(titleSpan);

      if (s.badgeText !== "") {
        const badgeSpan = document.createElement("span");
        badgeSpan.className = "search-dropdown-badge";
        badgeSpan.textContent = s.badgeText;
        row.appendChild(badgeSpan);
      }

      li.appendChild(row);

      const hasAuthor = s.metaAuthorText !== undefined && s.metaAuthorText !== "";
      const hasSecond = s.metaSecondText !== "";
      if (hasAuthor || hasSecond) {
        const metaSpan = document.createElement("span");
        metaSpan.className = "search-dropdown-meta";
        if (hasAuthor && s.metaAuthorText !== undefined) {
          if (s.highlightAuthor && rawTokens.length > 0) {
            metaSpan.appendChild(buildHighlightedFragment(s.metaAuthorText, rawTokens));
          } else {
            metaSpan.textContent = s.metaAuthorText;
          }
          if (hasSecond) {
            metaSpan.appendChild(document.createTextNode(" · "));
          }
        }
        if (hasSecond) {
          metaSpan.appendChild(document.createTextNode(s.metaSecondText));
        }
        li.appendChild(metaSpan);
      }

      fragment.appendChild(li);
    });

    dropdown.replaceChildren(fragment);
    dropdown.hidden = false;
    searchInput.setAttribute("aria-expanded", "true");
    searchInput.removeAttribute("aria-activedescendant");
    announceStatus(strings.searchSuggestionsCount(suggestions.length));
  };

  const activateSuggestion = (suggestion: AutocompleteSuggestion): void => {
    if (suggestion.kind === "tag" && grid !== null && suggestion.tagSlug !== undefined) {
      activeTag = suggestion.tagSlug;
      searchInput.value = "";
      window.history.pushState(null, "", suggestion.url);
      closeAutocomplete();
      runWithViewTransition(applyFilter);
      return;
    }
    closeAutocomplete();
    window.location.assign(suggestion.url);
  };

  // Modifier shortcut Ctrl+K / Cmd+K (satisfies WCAG 2.1.4 by requiring a non-printing modifier key)
  document.addEventListener("keydown", (event: KeyboardEvent) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      searchInput.focus();
    }
  });

  const urlParams = new URLSearchParams(window.location.search);
  const initialQuery = extractInitialSearchQuery(urlParams);
  if (initialQuery !== null) {
    searchInput.value = initialQuery;
    void ensureCorpus().then(applyFilter);
  }

  searchInput.addEventListener("focus", () => {
    void ensureCorpus();
  });

  searchInput.addEventListener("input", () => {
    applyFilter();
    if (corpusMap === undefined) {
      if (records.length > 0) {
        renderAutocomplete(false);
      }
      void ensureCorpus().then(() => {
        applyFilter();
        if (document.activeElement === searchInput) {
          renderAutocomplete(false);
        }
      });
    } else {
      renderAutocomplete(false);
    }
  });

  searchInput.addEventListener("keydown", (event: KeyboardEvent) => {
    const isMenuOpen = dropdown !== null && !dropdown.hidden;
    const isEmptyOpen = emptyDropdown !== null && !emptyDropdown.hidden;

    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!isMenuOpen) {
        const openAndSelectFirst = (): void => {
          renderAutocomplete(true);
          if (currentSuggestions.length > 0) {
            setActiveSuggestion(0);
          }
        };
        if (records.length === 0) {
          void ensureCorpus().then(openAndSelectFirst);
        } else {
          openAndSelectFirst();
        }
      } else if (currentSuggestions.length > 0) {
        const next = activeIndex < 0 ? 0 : (activeIndex + 1) % currentSuggestions.length;
        setActiveSuggestion(next);
      }
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!isMenuOpen) {
        const openAndSelectLast = (): void => {
          renderAutocomplete(true);
          if (currentSuggestions.length > 0) {
            setActiveSuggestion(currentSuggestions.length - 1);
          }
        };
        if (records.length === 0) {
          void ensureCorpus().then(openAndSelectLast);
        } else {
          openAndSelectLast();
        }
      } else if (currentSuggestions.length > 0) {
        const prev = activeIndex <= 0 ? currentSuggestions.length - 1 : activeIndex - 1;
        setActiveSuggestion(prev);
      }
    } else if (event.key === "Enter") {
      if (isMenuOpen && activeIndex >= 0) {
        const picked = currentSuggestions[activeIndex];
        if (picked !== undefined) {
          event.preventDefault();
          activateSuggestion(picked);
          return;
        }
      }
      if (grid !== null) {
        event.preventDefault();
        closeAutocomplete();
        applyFilter();
      }
    } else if (event.key === "Escape") {
      if (isMenuOpen || isEmptyOpen) {
        event.preventDefault();
        closeAutocomplete();
      } else if (searchInput.value !== "") {
        event.preventDefault();
        searchInput.value = "";
        applyFilter();
        closeAutocomplete();
      }
    } else if (event.key === "Tab") {
      closeAutocomplete();
    }
  });

  if (dropdown !== null) {
    dropdown.addEventListener("mousedown", (event: MouseEvent) => {
      // Keep focus on the combobox input so click fires reliably without premature blur
      event.preventDefault();
    });

    dropdown.addEventListener("click", (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const optionEl = target?.closest<HTMLLIElement>("li[data-opt-index]") ?? null;
      if (optionEl === null) {
        return;
      }
      const idx = Number.parseInt(optionEl.getAttribute("data-opt-index") ?? "-1", 10);
      const picked = currentSuggestions[idx];
      if (picked !== undefined) {
        activateSuggestion(picked);
      }
    });
  }

  if (clearBtn !== null) {
    clearBtn.addEventListener("click", () => {
      searchInput.value = "";
      closeAutocomplete();
      applyFilter();
      searchInput.focus();
    });
  }

  document.addEventListener("click", (event: MouseEvent) => {
    if (event.target instanceof Node && searchWrap !== null && !searchWrap.contains(event.target)) {
      closeAutocomplete();
    }
  });

  for (const chip of tagChips) {
    chip.addEventListener("click", (event: MouseEvent) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      event.preventDefault();
      activeTag = chip.getAttribute("data-filter-tag") ?? "all";
      const href = chip.getAttribute("href");
      if (href !== null) {
        window.history.pushState(null, "", href);
      }
      closeAutocomplete();
      runWithViewTransition(() => {
        applyFilter();
      });
    });
  }

  if (grid !== null) {
    window.addEventListener("popstate", () => {
      activeTag = resolveTagFromLocation(window.location.pathname);
      const params = new URLSearchParams(window.location.search);
      searchInput.value = extractInitialSearchQuery(params) ?? "";
      closeAutocomplete();
      applyFilter();
    });
  }
}
