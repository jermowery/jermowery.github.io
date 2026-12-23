import { UI_STRINGS, homeUrl, normalizeSearchText, slugifyTag } from "../shared/i18n.ts";
import { escapeHtml } from "../shared/recipe-parser.ts";
import type {
  CanonicalUnit,
  Locale,
  OfflineRecipeBundle,
  OfflineRecipeEntry,
  TempUnit,
  UnitSystem,
} from "../shared/types.ts";
import { convertOvenTemp, formatScaledIngredientQuantity } from "../shared/units.ts";

const STORAGE_UNIT_KEY = "mowery_recipes_unit_system";
const STORAGE_TEMP_KEY = "mowery_recipes_temp_unit";
const STORAGE_LOCALE_KEY = "mowery_recipes_locale";
const STORAGE_THEME_KEY = "theme-mode";
const CHECKLIST_PREFIX = "mowery_recipes_checks:";

type ThemeMode = "system" | "light" | "dark";

interface WakeLockSentinelLike {
  readonly released: boolean;
  release(): Promise<void>;
  addEventListener(type: "release", listener: () => void): void;
}

interface NavigatorWithWakeLock {
  readonly wakeLock?: {
    request(type: "screen"): Promise<WakeLockSentinelLike>;
  };
}

function getPageLocale(): Locale {
  const langAttr =
    document.documentElement.getAttribute("data-locale") ?? document.documentElement.lang;
  if (langAttr === "de") {
    return "de";
  }
  if (langAttr.toLowerCase() === "pt-br") {
    return "pt-BR";
  }
  if (window.location.pathname.startsWith("/de/") || window.location.pathname === "/de") {
    return "de";
  }
  if (window.location.pathname.startsWith("/pt-br/") || window.location.pathname === "/pt-br") {
    return "pt-BR";
  }
  return "en";
}

function readStoredUnitSystem(): UnitSystem {
  try {
    const raw = localStorage.getItem(STORAGE_UNIT_KEY);
    if (raw === "us" || raw === "metric" || raw === "original") {
      return raw;
    }
  } catch {
    // Ignore storage access restrictions
  }
  return "original";
}

function readStoredTempUnit(): TempUnit {
  try {
    const raw = localStorage.getItem(STORAGE_TEMP_KEY);
    if (raw === "F" || raw === "C" || raw === "original") {
      return raw;
    }
  } catch {
    // Ignore
  }
  return "original";
}

function readStoredThemeMode(): ThemeMode {
  try {
    const raw = localStorage.getItem(STORAGE_THEME_KEY);
    if (raw === "light" || raw === "dark" || raw === "system") {
      return raw;
    }
  } catch {
    // Ignore
  }
  return "system";
}

function savePreference(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore
  }
}

function setupThemeSelector(locale: Locale): void {
  const buttons = document.querySelectorAll<HTMLButtonElement>(".theme-mode-btn[data-theme-value]");
  const statusEl = document.getElementById("theme-status");
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)");
  const strings = UI_STRINGS[locale];
  let currentMode: ThemeMode = readStoredThemeMode();

  const resolveTheme = (mode: ThemeMode): "light" | "dark" => {
    if (mode === "system") {
      return prefersDark.matches ? "dark" : "light";
    }
    return mode;
  };

  const applyTheme = (mode: ThemeMode, announce: boolean): void => {
    currentMode = mode;
    const resolved = resolveTheme(mode);
    document.documentElement.setAttribute("data-theme-mode", mode);
    document.documentElement.setAttribute("data-theme", resolved);

    for (const btn of buttons) {
      const val = btn.getAttribute("data-theme-value");
      const active = val === mode;
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    }

    if (announce && statusEl !== null) {
      const modeLabel =
        mode === "light"
          ? strings.themeLight
          : mode === "dark"
            ? strings.themeDark
            : strings.themeSystem;
      statusEl.textContent = strings.themeStatusAnnouncement(modeLabel);
    }
  };

  // Activate ONLY on explicit click (Enter / Space / pointer), NEVER on focus or hover
  for (const btn of buttons) {
    btn.addEventListener("click", () => {
      const raw = btn.getAttribute("data-theme-value");
      if (raw === "system" || raw === "light" || raw === "dark") {
        savePreference(STORAGE_THEME_KEY, raw);
        applyTheme(raw, true);
      }
    });
  }

  prefersDark.addEventListener("change", () => {
    if (currentMode === "system") {
      applyTheme("system", false);
    }
  });

  applyTheme(currentMode, false);
}

function registerServiceWorker(): void {
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
        // Non-fatal in local dev environments
      });
    });
  }
}

function setupOfflineBanner(): void {
  const banner = document.getElementById("offline-banner");
  if (banner === null) {
    return;
  }
  const sync = (): void => {
    banner.hidden = navigator.onLine;
  };
  window.addEventListener("online", sync);
  window.addEventListener("offline", sync);
  sync();
}

function setupLanguageMemory(): void {
  const links = document.querySelectorAll<HTMLAnchorElement>("a[data-set-locale]");
  for (const link of links) {
    link.addEventListener("click", () => {
      const targetLocale = link.getAttribute("data-set-locale");
      if (targetLocale !== null) {
        savePreference(STORAGE_LOCALE_KEY, targetLocale);
      }
    });
  }
}

function setupShareAndPrint(locale: Locale): void {
  const strings = UI_STRINGS[locale];
  const shareBtn = document.getElementById("share-recipe-btn");
  if (shareBtn !== null) {
    shareBtn.addEventListener("click", async () => {
      const title = document.querySelector("h1")?.textContent?.trim() ?? document.title;
      const url = window.location.href;
      if (typeof navigator.share === "function") {
        try {
          await navigator.share({ title, url });
          return;
        } catch {
          // Dismissed
        }
      }
      if (navigator.clipboard !== undefined) {
        try {
          await navigator.clipboard.writeText(url);
          const labelEl = shareBtn.querySelector(".btn-label");
          if (labelEl !== null) {
            const prev = labelEl.textContent;
            labelEl.textContent = strings.shareCopied;
            setTimeout(() => {
              labelEl.textContent = prev;
            }, 1800);
          }
        } catch {
          // Ignore
        }
      }
    });
  }

  const printBtn = document.getElementById("print-recipe-btn");
  if (printBtn !== null) {
    printBtn.addEventListener("click", () => {
      window.print();
    });
  }
}

function setupRecipeKitchenControls(locale: Locale): void {
  const toolbar = document.getElementById("kitchen-toolbar");
  const recipeBody = document.getElementById("recipe-content");
  if (toolbar === null || recipeBody === null) {
    return;
  }

  const strings = UI_STRINGS[locale];
  const baseServingsAttr = toolbar.getAttribute("data-base-servings");
  const baseServings =
    baseServingsAttr !== null && baseServingsAttr !== ""
      ? Number.parseFloat(baseServingsAttr)
      : undefined;

  let currentScale = 1;
  let currentUnitSystem: UnitSystem = readStoredUnitSystem();
  let currentTempUnit: TempUnit = readStoredTempUnit();

  const scaleButtons = toolbar.querySelectorAll<HTMLButtonElement>("button[data-scale]");
  const servingsInput = toolbar.querySelector<HTMLInputElement>("#servings-input");
  const unitButtons = toolbar.querySelectorAll<HTMLButtonElement>("button[data-unit-system]");
  const tempButtons = toolbar.querySelectorAll<HTMLButtonElement>("button[data-temp-unit]");
  const liveStatus = document.getElementById("kitchen-live-status");

  const applyKitchenState = (announce: boolean): void => {
    for (const btn of scaleButtons) {
      const btnScale = Number.parseFloat(btn.getAttribute("data-scale") ?? "1");
      const active = Math.abs(btnScale - currentScale) < 0.01;
      btn.setAttribute("aria-pressed", active ? "true" : "false");
      btn.classList.toggle("is-active", active);
    }

    if (servingsInput !== null && baseServings !== undefined && baseServings > 0) {
      const computedServings = Math.round(baseServings * currentScale * 10) / 10;
      if (document.activeElement !== servingsInput) {
        servingsInput.value = String(computedServings);
      }
    }

    for (const btn of unitButtons) {
      const sys = btn.getAttribute("data-unit-system");
      const active = sys === currentUnitSystem;
      btn.setAttribute("aria-pressed", active ? "true" : "false");
      btn.classList.toggle("is-active", active);
    }

    const effectiveTemp: TempUnit =
      currentTempUnit !== "original"
        ? currentTempUnit
        : currentUnitSystem === "metric"
          ? "C"
          : currentUnitSystem === "us"
            ? "F"
            : "original";

    for (const btn of tempButtons) {
      const t = btn.getAttribute("data-temp-unit");
      const active = t === currentTempUnit;
      btn.setAttribute("aria-pressed", active ? "true" : "false");
      btn.classList.toggle("is-active", active);
    }

    const qtySpans = recipeBody.querySelectorAll<HTMLElement>("span.ing-qty");
    for (const span of qtySpans) {
      const origText = span.getAttribute("data-orig") ?? span.textContent ?? "";
      if (Math.abs(currentScale - 1) < 1e-4 && currentUnitSystem === "original") {
        span.textContent = origText;
        span.classList.remove("is-approx");
      } else {
        const minQty = Number.parseFloat(span.getAttribute("data-min") ?? "0");
        const maxAttr = span.getAttribute("data-max");
        const maxQty = maxAttr !== null ? Number.parseFloat(maxAttr) : undefined;
        const unitAttr = span.getAttribute("data-unit") as CanonicalUnit | null;
        const rawUnitAttr = span.getAttribute("data-raw-unit") ?? undefined;
        const itemText = span.getAttribute("data-item") ?? "";

        if (minQty > 0) {
          const formatted = formatScaledIngredientQuantity({
            minQty,
            ...(maxQty !== undefined && !Number.isNaN(maxQty) ? { maxQty } : {}),
            ...(unitAttr !== null ? { unit: unitAttr } : {}),
            ...(rawUnitAttr !== undefined ? { rawUnitText: rawUnitAttr } : {}),
            itemText,
            scale: currentScale,
            system: currentUnitSystem,
            locale,
          });
          span.textContent = formatted.text;
          span.classList.toggle("is-approx", formatted.approximate);

          const parentLi = span.closest("li");
          if (parentLi !== null) {
            const altSpans = parentLi.querySelectorAll<HTMLElement>("span.ing-alt");
            for (const alt of altSpans) {
              alt.hidden = currentUnitSystem !== "original" && formatted.suppressParenthetical;
            }
          }
        }
      }

      if (currentUnitSystem === "original") {
        const parentLi = span.closest("li");
        if (parentLi !== null) {
          const altSpans = parentLi.querySelectorAll<HTMLElement>("span.ing-alt");
          for (const alt of altSpans) {
            alt.hidden = false;
          }
        }
      }
    }

    const tempSpans = recipeBody.querySelectorAll<HTMLElement>("span.temp-val");
    for (const span of tempSpans) {
      const orig = span.getAttribute("data-orig") ?? span.textContent ?? "";
      if (effectiveTemp === "original") {
        span.textContent = orig;
        continue;
      }
      const val = Number.parseFloat(span.getAttribute("data-temp-val") ?? "0");
      const fromUnit = span.getAttribute("data-temp-unit");
      if (val > 0 && (fromUnit === "F" || fromUnit === "C")) {
        span.textContent = convertOvenTemp(val, fromUnit, effectiveTemp);
      }
    }

    if (announce && liveStatus !== null) {
      liveStatus.textContent = `${strings.scaleLabel}: ${currentScale}x, ${strings.unitsLabel}: ${currentUnitSystem}`;
    }
  };

  for (const btn of scaleButtons) {
    btn.addEventListener("click", () => {
      const next = Number.parseFloat(btn.getAttribute("data-scale") ?? "1");
      if (Number.isFinite(next) && next > 0) {
        currentScale = next;
        applyKitchenState(true);
      }
    });
  }

  if (servingsInput !== null && baseServings !== undefined && baseServings > 0) {
    servingsInput.addEventListener("input", () => {
      const val = servingsInput.valueAsNumber;
      if (Number.isFinite(val) && val > 0) {
        currentScale = val / baseServings;
        applyKitchenState(true);
      }
    });
  }

  for (const btn of unitButtons) {
    btn.addEventListener("click", () => {
      const sys = btn.getAttribute("data-unit-system");
      if (sys === "original" || sys === "us" || sys === "metric") {
        currentUnitSystem = sys;
        savePreference(STORAGE_UNIT_KEY, sys);
        applyKitchenState(true);
      }
    });
  }

  for (const btn of tempButtons) {
    btn.addEventListener("click", () => {
      const t = btn.getAttribute("data-temp-unit");
      if (t === "original" || t === "F" || t === "C") {
        currentTempUnit = t;
        savePreference(STORAGE_TEMP_KEY, t);
        applyKitchenState(true);
      }
    });
  }

  applyKitchenState(false);
}

/**
 * Progressive-enhancement checklists using genuine native `<input type="checkbox">` inside `<li>`
 * so `<ul>`/`<ol>` keep valid `listitem` children, Space toggles natively, forced-colors renders
 * native system checkboxes, and inline `<a href>` links inside steps still navigate normally.
 */
function setupChecklists(): void {
  const recipeBody = document.getElementById("recipe-content");
  if (recipeBody === null) {
    return;
  }

  const slug = recipeBody.getAttribute("data-recipe-slug") ?? window.location.pathname;
  const storageKey = `${CHECKLIST_PREFIX}${slug}`;
  const resetBtn = document.getElementById("reset-checks-btn");

  let checkedIndices = new Set<number>();
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        checkedIndices = new Set(parsed.filter((x): x is number => typeof x === "number"));
      }
    }
  } catch {
    // Ignore
  }

  const persistChecks = (): void => {
    try {
      if (checkedIndices.size === 0) {
        localStorage.removeItem(storageKey);
      } else {
        localStorage.setItem(storageKey, JSON.stringify([...checkedIndices]));
      }
    } catch {
      // Ignore
    }
    if (resetBtn !== null) {
      resetBtn.hidden = checkedIndices.size === 0;
    }
  };

  const items = recipeBody.querySelectorAll<HTMLLIElement>(
    ".ingredient-list > li, .instruction-list > li",
  );

  items.forEach((li, index) => {
    if (li.querySelector("ul, ol") !== null) {
      return;
    }
    li.classList.add("checkable-item");

    const labelId = `recipe-item-text-${index}`;
    const textSpan = document.createElement("span");
    textSpan.id = labelId;
    textSpan.className = "step-text";
    while (li.firstChild !== null) {
      textSpan.appendChild(li.firstChild);
    }

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "step-checkbox";
    checkbox.setAttribute("aria-labelledby", labelId);

    const isChecked = checkedIndices.has(index);
    checkbox.checked = isChecked;
    li.classList.toggle("is-checked", isChecked);

    li.appendChild(checkbox);
    li.appendChild(textSpan);

    checkbox.addEventListener("change", () => {
      if (checkbox.checked) {
        checkedIndices.add(index);
      } else {
        checkedIndices.delete(index);
      }
      li.classList.toggle("is-checked", checkbox.checked);
      persistChecks();
    });

    // Allow tapping anywhere on the row (except links or the checkbox itself) to toggle
    li.addEventListener("click", (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target === checkbox || target?.closest("a, input, button") !== null) {
        return;
      }
      checkbox.click();
    });
  });

  if (resetBtn !== null) {
    resetBtn.hidden = checkedIndices.size === 0;
    resetBtn.addEventListener("click", () => {
      checkedIndices.clear();
      for (const li of recipeBody.querySelectorAll<HTMLLIElement>(".checkable-item")) {
        li.classList.remove("is-checked");
        const cb = li.querySelector<HTMLInputElement>("input.step-checkbox");
        if (cb !== null) {
          cb.checked = false;
        }
      }
      persistChecks();
    });
  }
}

function setupWakeLock(): void {
  const wakeBtn = document.getElementById("wake-lock-btn");
  if (wakeBtn === null) {
    return;
  }

  const nav = navigator as unknown as NavigatorWithWakeLock;
  if (nav.wakeLock === undefined) {
    wakeBtn.hidden = true;
    return;
  }

  let sentinel: WakeLockSentinelLike | undefined;
  let wanted = false;

  // Keep visible button label constant; aria-pressed communicates toggle state (frontend-a11y)
  const updateUi = (active: boolean): void => {
    wakeBtn.setAttribute("aria-pressed", active ? "true" : "false");
    wakeBtn.classList.toggle("is-active", active);
  };

  const acquire = async (): Promise<void> => {
    if (nav.wakeLock === undefined) {
      return;
    }
    try {
      sentinel = await nav.wakeLock.request("screen");
      updateUi(true);
      sentinel.addEventListener("release", () => {
        updateUi(false);
      });
    } catch {
      wanted = false;
      updateUi(false);
    }
  };

  wakeBtn.addEventListener("click", async () => {
    if (sentinel !== undefined && !sentinel.released) {
      wanted = false;
      await sentinel.release();
      sentinel = undefined;
      updateUi(false);
    } else {
      wanted = true;
      await acquire();
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (
      wanted &&
      document.visibilityState === "visible" &&
      (sentinel === undefined || sentinel.released)
    ) {
      void acquire();
    }
  });
}

let cachedOfflineBundle: OfflineRecipeBundle | undefined;

async function loadOfflineBundle(): Promise<OfflineRecipeBundle | undefined> {
  if (cachedOfflineBundle !== undefined) {
    return cachedOfflineBundle;
  }
  try {
    const res = await fetch("/recipes-offline.json");
    if (!res.ok) {
      return undefined;
    }
    const data = (await res.json()) as OfflineRecipeBundle;
    cachedOfflineBundle = data;
    return data;
  } catch {
    return undefined;
  }
}

function setupCatalogSearchAndFilters(locale: Locale): void {
  const searchInput = document.querySelector<HTMLInputElement>("#recipe-search-input");
  const clearBtn = document.querySelector<HTMLButtonElement>("#recipe-search-clear");
  const grid = document.getElementById("recipe-card-grid");
  const emptyState = document.getElementById("search-empty-state");
  const countBadge = document.getElementById("catalog-recipe-count");
  const tagChips = document.querySelectorAll<HTMLAnchorElement>("a[data-filter-tag]");

  if (searchInput === null) {
    return;
  }

  // Modifier shortcut Ctrl+K / Cmd+K (satisfies WCAG 2.1.4 by requiring a non-printing modifier key)
  document.addEventListener("keydown", (event: KeyboardEvent) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      searchInput.focus();
    } else if (event.key === "Escape" && document.activeElement === searchInput) {
      searchInput.value = "";
      searchInput.dispatchEvent(new Event("input"));
    }
  });

  if (grid === null) {
    const dropdown = document.getElementById("nav-search-results");
    searchInput.addEventListener("input", async () => {
      const q = normalizeSearchText(searchInput.value.trim());
      if (clearBtn !== null) {
        clearBtn.hidden = searchInput.value === "";
      }
      if (dropdown === null) {
        return;
      }
      if (q.length < 2) {
        dropdown.hidden = true;
        dropdown.innerHTML = "";
        return;
      }
      const bundle = await loadOfflineBundle();
      if (bundle === undefined) {
        return;
      }
      const tokens = q.split(/\s+/).filter((t) => t.length > 0);
      const matches = bundle.recipes
        .filter((r) => r.locale === locale && tokens.every((tok) => r.searchText.includes(tok)))
        .slice(0, 8);

      if (matches.length === 0) {
        dropdown.innerHTML = `<div class="search-dropdown-empty">${escapeHtml(UI_STRINGS[locale].noSearchResults)}</div>`;
        dropdown.hidden = false;
        return;
      }
      dropdown.innerHTML = matches
        .map(
          (m) =>
            `<a class="search-dropdown-item" href="${escapeHtml(m.url)}"><strong>${escapeHtml(m.title)}</strong>${m.author !== undefined ? `<span>${escapeHtml(m.author)}</span>` : ""}</a>`,
        )
        .join("");
      dropdown.hidden = false;
    });

    if (clearBtn !== null) {
      clearBtn.addEventListener("click", () => {
        searchInput.value = "";
        clearBtn.hidden = true;
        if (dropdown !== null) {
          dropdown.hidden = true;
        }
        searchInput.focus();
      });
    }

    document.addEventListener("click", (e: MouseEvent) => {
      if (
        dropdown !== null &&
        !dropdown.hidden &&
        !(
          e.target instanceof Node &&
          (dropdown.contains(e.target) || searchInput.contains(e.target))
        )
      ) {
        dropdown.hidden = true;
      }
    });
    return;
  }

  const cards = Array.from(grid.querySelectorAll<HTMLElement>("[data-recipe-card]"));
  let activeTag = grid.getAttribute("data-initial-tag") ?? "all";
  let corpusMap: Map<string, string> | undefined;

  const ensureCorpus = async (): Promise<void> => {
    if (corpusMap !== undefined) {
      return;
    }
    const bundle = await loadOfflineBundle();
    if (bundle !== undefined) {
      corpusMap = new Map();
      for (const r of bundle.recipes) {
        if (r.locale === locale) {
          corpusMap.set(r.slug, r.searchText);
        }
      }
    }
  };

  const applyFilter = (): void => {
    const rawQuery = searchInput.value.trim();
    const query = normalizeSearchText(rawQuery);
    const tokens = query === "" ? [] : query.split(/\s+/).filter((t) => t.length > 0);

    if (clearBtn !== null) {
      clearBtn.hidden = rawQuery === "";
    }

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
    }
    if (countBadge !== null) {
      countBadge.textContent = UI_STRINGS[locale].recipesCount(visibleCount);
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

  const urlParams = new URLSearchParams(window.location.search);
  const initialQuery = urlParams.get("query") ?? urlParams.get("q");
  if (initialQuery !== null && initialQuery.trim() !== "") {
    searchInput.value = initialQuery;
    void ensureCorpus().then(applyFilter);
  }

  searchInput.addEventListener("focus", () => {
    void ensureCorpus();
  });

  searchInput.addEventListener("input", () => {
    if (corpusMap === undefined) {
      void ensureCorpus().then(applyFilter);
    }
    applyFilter();
  });

  if (clearBtn !== null) {
    clearBtn.addEventListener("click", () => {
      searchInput.value = "";
      applyFilter();
      searchInput.focus();
    });
  }

  for (const chip of tagChips) {
    chip.addEventListener("click", (event: MouseEvent) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      event.preventDefault();
      activeTag = chip.getAttribute("data-filter-tag") ?? "all";
      const href = chip.getAttribute("href");
      if (href !== null) {
        window.history.replaceState(null, "", href);
      }
      applyFilter();
    });
  }
}

async function hydrateOfflineShellIfNeeded(): Promise<Locale> {
  const shellMount = document.getElementById("offline-shell-mount");
  const locale = getPageLocale();
  if (shellMount === null) {
    return locale;
  }

  const strings = UI_STRINGS[locale];
  document.documentElement.lang = strings.htmlLang;
  document.documentElement.setAttribute("data-locale", locale);

  const bundle = await loadOfflineBundle();
  if (bundle === undefined) {
    shellMount.innerHTML = `<h1>${escapeHtml(strings.siteTitle)}</h1><p class="empty-state">${escapeHtml(strings.noSearchResults)}</p>`;
    return locale;
  }

  const path = window.location.pathname;
  const recipeMatch = /^(?:\/(?:de|pt-br))?\/recipes\/([^/]+)\/?$/i.exec(path);

  if (recipeMatch !== null && recipeMatch[1] !== undefined) {
    const slug = decodeURIComponent(recipeMatch[1]);
    const entry: OfflineRecipeEntry | undefined =
      bundle.recipes.find((r) => r.slug === slug && r.locale === locale) ??
      bundle.recipes.find((r) => r.slug === slug);

    if (entry === undefined) {
      shellMount.innerHTML = `<div class="container"><h1>${escapeHtml(strings.siteTitle)}</h1><p class="empty-state">${escapeHtml(strings.noSearchResults)}</p><p><a href="${escapeHtml(homeUrl(locale))}">${escapeHtml(strings.backToAllRecipes)}</a></p></div>`;
      return locale;
    }

    document.title = `${entry.title} | ${strings.siteTitle}`;
    const tagsHtml = entry.tags
      .map(
        (t) =>
          `<a class="tag-pill" href="${escapeHtml(`${strings.routePrefix}/tags/${slugifyTag(t)}/`)}">${escapeHtml(t)}</a>`,
      )
      .join("");

    const provenanceBanner =
      entry.translationStatus === "auto" && entry.translatedFrom !== undefined
        ? `<div class="translation-banner"><span>${escapeHtml(strings.autoTranslatedNotice(strings.languageNames[entry.translatedFrom]))}</span> <a href="${escapeHtml(entry.editUrl)}" target="_blank" rel="noopener noreferrer" aria-describedby="new-tab-hint">${escapeHtml(strings.improveTranslation)}</a></div>`
        : entry.translationStatus === "fallback" && entry.translatedFrom !== undefined
          ? `<div class="translation-banner"><span>${escapeHtml(strings.fallbackLanguageNotice(strings.languageNames[entry.translatedFrom]))}</span> <a href="${escapeHtml(entry.editUrl)}" target="_blank" rel="noopener noreferrer" aria-describedby="new-tab-hint">${escapeHtml(strings.improveTranslation)}</a></div>`
          : "";

    shellMount.innerHTML = `
      <article class="recipe-page container">
        <header class="recipe-header">
          <a class="back-link" href="${escapeHtml(homeUrl(locale))}">← ${escapeHtml(strings.backToAllRecipes)}</a>
          <h1>${escapeHtml(entry.title)}</h1>
          <div class="recipe-meta-row">
            ${entry.author !== undefined ? `<span class="recipe-author">${escapeHtml(strings.byAuthor(entry.author))}</span>` : ""}
            <div class="tag-list">${tagsHtml}</div>
          </div>
          ${provenanceBanner}
        </header>
        <div id="kitchen-toolbar" class="kitchen-toolbar" role="region" aria-label="${escapeHtml(strings.kitchenControlsLabel)}"${entry.servings !== undefined ? ` data-base-servings="${entry.servings}"` : ""}>
          <div class="toolbar-group">
            <span class="toolbar-label" id="scale-group-label">${escapeHtml(strings.scaleLabel)}</span>
            <div class="segmented-control" role="group" aria-labelledby="scale-group-label">
              <button type="button" data-scale="0.5" aria-pressed="false">½×</button>
              <button type="button" data-scale="1" class="is-active" aria-pressed="true">1×</button>
              <button type="button" data-scale="2" aria-pressed="false">2×</button>
              <button type="button" data-scale="3" aria-pressed="false">3×</button>
            </div>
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
            <button type="button" id="wake-lock-btn" class="action-chip" aria-pressed="false">${escapeHtml(strings.wakeLockLabel)}</button>
            <button type="button" id="reset-checks-btn" class="action-chip" hidden>${escapeHtml(strings.resetChecks)}</button>
          </div>
          <div id="kitchen-live-status" class="sr-only" aria-live="polite"></div>
        </div>
        <div id="recipe-content" class="recipe-body" data-recipe-slug="${escapeHtml(entry.slug)}"${entry.translationStatus === "fallback" && entry.translatedFrom !== undefined && entry.translatedFrom !== locale ? ` lang="${UI_STRINGS[entry.translatedFrom].htmlLang}"` : ""}>
          ${entry.htmlBody}
        </div>
      </article>
    `;
    return locale;
  }

  const tagMatch = /^(?:\/(?:de|pt-br))?\/tags\/([^/]+)\/?$/i.exec(path);
  const initialTag = tagMatch?.[1] ?? "all";
  const localeRecipes = bundle.recipes.filter((r) => r.locale === locale);
  const cardsHtml = localeRecipes
    .map((r) => {
      const tagSlugs = r.tags.map(slugifyTag).join(",");
      return `
        <article class="recipe-card" data-recipe-card data-slug="${escapeHtml(r.slug)}" data-tags="${escapeHtml(tagSlugs)}" data-search="${escapeHtml(r.searchText)}">
          <a class="recipe-card-link" href="${escapeHtml(r.url)}">
            <div class="recipe-card-body">
              <h2>${escapeHtml(r.title)}</h2>
              ${r.author !== undefined ? `<p class="card-author">${escapeHtml(strings.byAuthor(r.author))}</p>` : ""}
              <p class="card-desc">${escapeHtml(r.description)}</p>
            </div>
          </a>
        </article>
      `;
    })
    .join("");

  shellMount.innerHTML = `
    <section class="catalog-section container" aria-labelledby="catalog-heading">
      <div class="catalog-header">
        <h1 id="catalog-heading">${escapeHtml(strings.siteTitle)}</h1>
        <span id="catalog-recipe-count" class="count-pill" aria-live="polite">${escapeHtml(strings.recipesCount(localeRecipes.length))}</span>
      </div>
      <div id="recipe-card-grid" class="recipe-grid" data-initial-tag="${escapeHtml(initialTag)}">
        ${cardsHtml}
      </div>
      <p id="search-empty-state" class="empty-state" hidden>${escapeHtml(strings.noSearchResults)}</p>
    </section>
  `;
  return locale;
}

async function init(): Promise<void> {
  registerServiceWorker();
  setupOfflineBanner();
  const locale = await hydrateOfflineShellIfNeeded();
  setupThemeSelector(locale);
  setupLanguageMemory();
  setupShareAndPrint(locale);
  setupRecipeKitchenControls(locale);
  setupChecklists();
  setupWakeLock();
  setupCatalogSearchAndFilters(locale);
}

void init();
