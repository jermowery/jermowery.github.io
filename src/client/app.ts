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
const TIMERS_STORAGE_KEY = "mowery_recipes_timers_v1";

type ThemeMode = "system" | "light" | "dark";

interface DocumentWithViewTransition {
  readonly startViewTransition?: (updateCallback: () => void) => {
    readonly finished: Promise<void>;
  };
}

interface NavigatorWithBadge {
  readonly setAppBadge?: (contents?: number) => Promise<void>;
  readonly clearAppBadge?: () => Promise<void>;
  readonly vibrate?: (pattern: number | readonly number[]) => boolean;
}

interface RelatedApplicationRecord {
  readonly platform: string;
  readonly id?: string;
  readonly url?: string;
  readonly version?: string;
}

interface NavigatorWithRelatedApps {
  readonly getInstalledRelatedApps?: () => Promise<readonly RelatedApplicationRecord[]>;
}

function runWithViewTransition(updateDom: () => void): void {
  const prefersReduced =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const docVt = document as unknown as DocumentWithViewTransition;
  if (!prefersReduced && typeof docVt.startViewTransition === "function") {
    try {
      docVt.startViewTransition(updateDom);
      return;
    } catch {
      // Fallback to immediate DOM update
    }
  }
  updateDom();
}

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
    const themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (themeMeta !== null) {
      themeMeta.setAttribute("content", resolved === "dark" ? "#161412" : "#faf7f2");
    }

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

function extractInitialSearchQuery(urlParams: URLSearchParams): string | null {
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

async function setupRelatedAppDetection(): Promise<void> {
  const playLink = document.getElementById("play-store-footer-link");
  if (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches
  ) {
    if (playLink !== null) {
      playLink.hidden = true;
    }
    return;
  }

  const navRelated = navigator as unknown as NavigatorWithRelatedApps;
  if (typeof navRelated.getInstalledRelatedApps !== "function") {
    return;
  }
  try {
    const installed = await navRelated.getInstalledRelatedApps();
    const hasRelated = installed.some(
      (app) =>
        (app.platform === "play" && app.id === "dev.mowery.recipes") || app.platform === "webapp",
    );
    if (hasRelated) {
      document.documentElement.setAttribute("data-related-app-installed", "true");
      if (playLink !== null) {
        playLink.hidden = true;
      }
    }
  } catch {
    // Ignore permission or browser restrictions
  }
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

  // Read shareable query parameters (?scale=2&units=metric&temp=C) on initial load
  const initialParams = new URLSearchParams(window.location.search);
  const paramScale = initialParams.get("scale");
  if (paramScale !== null) {
    const parsedScale = Number.parseFloat(paramScale);
    if (Number.isFinite(parsedScale) && parsedScale >= 0.1 && parsedScale <= 50) {
      currentScale = parsedScale;
    }
  }
  const paramUnits = initialParams.get("units");
  if (paramUnits === "original" || paramUnits === "us" || paramUnits === "metric") {
    currentUnitSystem = paramUnits;
  }
  const paramTemp = initialParams.get("temp");
  if (paramTemp === "original" || paramTemp === "F" || paramTemp === "C") {
    currentTempUnit = paramTemp;
  }

  const syncKitchenUrlParams = (): void => {
    try {
      const url = new URL(window.location.href);
      if (Math.abs(currentScale - 1) >= 0.01) {
        const rounded = Math.round(currentScale * 100) / 100;
        url.searchParams.set("scale", String(rounded));
      } else {
        url.searchParams.delete("scale");
      }
      if (currentUnitSystem !== "original") {
        url.searchParams.set("units", currentUnitSystem);
      } else {
        url.searchParams.delete("units");
      }
      if (currentTempUnit !== "original") {
        url.searchParams.set("temp", currentTempUnit);
      } else {
        url.searchParams.delete("temp");
      }
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    } catch {
      // Ignore URL update errors
    }
  };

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

    if (announce) {
      syncKitchenUrlParams();
      if (liveStatus !== null) {
        liveStatus.textContent = `${strings.scaleLabel}: ${currentScale}x, ${strings.unitsLabel}: ${currentUnitSystem}`;
      }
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

const cachedBundlesByUrl = new Map<string, OfflineRecipeBundle>();

async function loadOfflineBundle(locale?: Locale): Promise<OfflineRecipeBundle | undefined> {
  const targetUrl =
    locale !== undefined
      ? `/recipes-offline.${locale.toLowerCase()}.json`
      : "/recipes-offline.json";
  const cached =
    cachedBundlesByUrl.get(targetUrl) ?? cachedBundlesByUrl.get("/recipes-offline.json");
  if (cached !== undefined) {
    return cached;
  }
  try {
    const res = await fetch(targetUrl);
    if (res.ok) {
      const data = (await res.json()) as OfflineRecipeBundle;
      cachedBundlesByUrl.set(targetUrl, data);
      return data;
    }
    if (targetUrl !== "/recipes-offline.json") {
      const fallbackRes = await fetch("/recipes-offline.json");
      if (fallbackRes.ok) {
        const data = (await fallbackRes.json()) as OfflineRecipeBundle;
        cachedBundlesByUrl.set("/recipes-offline.json", data);
        return data;
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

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
  readonly titleHtml: string;
  readonly badgeText: string;
  readonly metaText: string;
  readonly url: string;
  readonly tagSlug?: string;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function highlightQueryHtml(text: string, rawTokens: readonly string[]): string {
  const cleanTokens = [...new Set(rawTokens.map((t) => t.trim()).filter((t) => t.length > 0))].sort(
    (a, b) => b.length - a.length,
  );
  if (cleanTokens.length === 0) {
    return escapeHtml(text);
  }
  const pattern = new RegExp(`(${cleanTokens.map(escapeRegExp).join("|")})`, "giu");
  const parts = text.split(pattern);
  return parts
    .map((part, idx) =>
      idx % 2 === 1
        ? `<mark class="search-highlight">${escapeHtml(part)}</mark>`
        : escapeHtml(part),
    )
    .join("");
}

function setupCatalogSearchAndFilters(locale: Locale): void {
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
    const rawAuthor = card.querySelector(".card-author")?.textContent?.trim() ?? "";
    const cleanedAuthor = rawAuthor.replace(/^(?:By|Von|Por)\s+/i, "").trim();
    const tags = Array.from(card.querySelectorAll(".card-tag-chip"))
      .map((el) => el.textContent?.trim() ?? "")
      .filter((t) => t.length > 0);
    const fallbackTags = (card.getAttribute("data-tags") ?? "").split(",").filter(Boolean);
    const url =
      card.querySelector<HTMLAnchorElement>("a.recipe-card-link")?.getAttribute("href") ?? "/";
    const searchText =
      card.getAttribute("data-search") ?? normalizeSearchText(`${title} ${cleanedAuthor}`);
    return {
      slug,
      title,
      ...(cleanedAuthor !== "" ? { author: cleanedAuthor } : {}),
      tags: tags.length > 0 ? tags : fallbackTags,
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
            tags: r.tags,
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
      dropdown.innerHTML = "";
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
    const rawTokens = trimmed === "" ? [] : trimmed.split(/\s+/).filter((t) => t.length > 0);
    const normQuery = normalizeSearchText(trimmed);
    const normTokens = normQuery === "" ? [] : normQuery.split(/\s+/).filter((t) => t.length > 0);

    // Aggregate categories/tags across current locale records
    const tagMap = new Map<string, { display: string; slug: string; count: number }>();
    for (const rec of records) {
      for (const rawTag of rec.tags) {
        const tSlug = slugifyTag(rawTag);
        if (tSlug === "") {
          continue;
        }
        const prev = tagMap.get(tSlug);
        tagMap.set(tSlug, {
          display: prev?.display ?? rawTag,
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
          titleHtml: escapeHtml(t.display),
          badgeText: strings.searchCategoryBadge,
          metaText: strings.recipesCount(t.count),
          url: `${strings.routePrefix}/tags/${t.slug}/`,
          tagSlug: t.slug,
        });
        optCounter += 1;
      }
      for (const rec of records.slice(0, 5)) {
        const metaParts = [
          rec.author !== undefined ? strings.byAuthor(rec.author) : "",
          rec.tags.slice(0, 2).join(", "),
        ].filter((p) => p !== "");
        suggestions.push({
          kind: "recipe",
          id: `search-opt-${optCounter}`,
          titleHtml: escapeHtml(rec.title),
          badgeText: rec.tags[0] ?? "",
          metaText: metaParts.join(" · "),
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
        titleHtml: highlightQueryHtml(t.display, rawTokens),
        badgeText: strings.searchCategoryBadge,
        metaText: strings.recipesCount(t.count),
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
      const authorLabel =
        rec.author !== undefined ? highlightQueryHtml(strings.byAuthor(rec.author), rawTokens) : "";
      const secondPart = bodyOnlyMatch
        ? escapeHtml(strings.searchIngredientMatchHint)
        : escapeHtml(rec.tags.slice(0, 2).join(", "));
      const metaHtml = [authorLabel, secondPart].filter((p) => p !== "").join(" · ");

      suggestions.push({
        kind: "recipe",
        id: `search-opt-${optCounter}`,
        titleHtml: highlightQueryHtml(rec.title, rawTokens),
        badgeText: rec.tags[0] ?? "",
        metaText: metaHtml,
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

    const suggestions = buildAutocompleteSuggestions(raw);
    if (suggestions.length === 0) {
      currentSuggestions = [];
      activeIndex = -1;
      dropdown.hidden = true;
      dropdown.innerHTML = "";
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
    dropdown.innerHTML = suggestions
      .map((s, idx) => {
        const badgeHtml =
          s.badgeText !== ""
            ? `<span class="search-dropdown-badge">${escapeHtml(s.badgeText)}</span>`
            : "";
        const metaRowHtml =
          s.metaText !== "" ? `<span class="search-dropdown-meta">${s.metaText}</span>` : "";
        return `<li id="${s.id}" class="search-dropdown-item" role="option" aria-selected="false" data-opt-index="${idx}"><span class="search-dropdown-row"><span class="search-dropdown-title">${s.titleHtml}</span>${badgeHtml}</span>${metaRowHtml}</li>`;
      })
      .join("");
    dropdown.hidden = false;
    searchInput.setAttribute("aria-expanded", "true");
    searchInput.removeAttribute("aria-activedescendant");
    announceStatus(strings.searchSuggestionsCount(suggestions.length));
  };

  const activateSuggestion = (suggestion: AutocompleteSuggestion): void => {
    if (suggestion.kind === "tag" && grid !== null && suggestion.tagSlug !== undefined) {
      activeTag = suggestion.tagSlug;
      searchInput.value = "";
      window.history.replaceState(null, "", suggestion.url);
      closeAutocomplete();
      applyFilter();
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
        window.history.replaceState(null, "", href);
      }
      closeAutocomplete();
      runWithViewTransition(() => {
        applyFilter();
      });
    });
  }
}

function setupCopyIngredients(locale: Locale): void {
  const copyBtn = document.getElementById("copy-ingredients-btn");
  const recipeBody = document.getElementById("recipe-content");
  const liveStatus = document.getElementById("kitchen-live-status");
  if (copyBtn === null || recipeBody === null) {
    return;
  }

  const strings = UI_STRINGS[locale];
  const items = recipeBody.querySelectorAll<HTMLLIElement>(".ingredient-list > li");
  if (items.length === 0) {
    copyBtn.hidden = true;
    return;
  }

  copyBtn.addEventListener("click", async () => {
    const title = document.querySelector("article.recipe-page h1")?.textContent?.trim() ?? "";
    const activeScaleBtn = document.querySelector<HTMLButtonElement>(
      '#kitchen-toolbar button[data-scale][aria-pressed="true"]',
    );
    const scaleLabel = activeScaleBtn?.textContent?.trim() ?? "";
    const headerLine =
      scaleLabel !== "" && scaleLabel !== "1×" ? `${title} (${scaleLabel})` : title;

    const lines: string[] = [];
    if (headerLine !== "") {
      lines.push(headerLine, "");
    }
    for (const li of recipeBody.querySelectorAll<HTMLLIElement>(".ingredient-list > li")) {
      const textSource = li.querySelector<HTMLElement>(".step-text") ?? li;
      const cleaned = (textSource.textContent ?? "").replace(/\s+/g, " ").trim();
      if (cleaned !== "") {
        lines.push(`- ${cleaned}`);
      }
    }
    lines.push("", window.location.href);

    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      if (liveStatus !== null) {
        liveStatus.textContent = strings.ingredientsCopied;
      }
      const originalLabel = strings.copyIngredients;
      copyBtn.textContent = `✓ ${originalLabel}`;
      window.setTimeout(() => {
        copyBtn.textContent = originalLabel;
      }, 2000);
    } catch {
      // Clipboard blocked in non-secure or restricted contexts
    }
  });
}

interface KitchenTimerEntry {
  readonly id: string;
  readonly label: string;
  readonly durationSec: number;
  remainingSec: number;
  endTimeMs: number | null;
  status: "running" | "paused" | "done";
}

function parseStepDurationMatches(
  text: string,
): ReadonlyArray<{ readonly seconds: number; readonly shortLabel: string }> {
  const regex =
    /\b(\d+(?:[.,]\d+)?)(?:\s*(?:-|–|—|to|bis|a)\s*(\d+(?:[.,]\d+)?))?\s*(hours?|hrs?|stunden?|std\.?|horas?|minutes?|mins?|min\.?|minuten?|minutos?|seconds?|secs?|sekunden?|sek\.?|segundos?)\b/giu;
  const results: Array<{ readonly seconds: number; readonly shortLabel: string }> = [];
  const seenSec = new Set<number>();

  for (const match of text.matchAll(regex)) {
    const rawFirst = (match[1] ?? "").replace(",", ".");
    const unitRaw = (match[3] ?? "").toLowerCase();
    const amount = Number.parseFloat(rawFirst);
    if (!Number.isFinite(amount) || amount <= 0) {
      continue;
    }

    let seconds = 0;
    let shortLabel = "";
    if (/^(?:h|std)/i.test(unitRaw)) {
      if (amount > 24) {
        continue;
      }
      seconds = Math.round(amount * 3600);
      const wholeH = Math.floor(seconds / 3600);
      const remM = Math.round((seconds % 3600) / 60);
      shortLabel = remM > 0 ? `${wholeH}h ${remM}m` : `${wholeH}h`;
    } else if (/^(?:m)/i.test(unitRaw)) {
      if (amount > 720) {
        continue;
      }
      seconds = Math.round(amount * 60);
      shortLabel = seconds >= 60 ? `${Math.round(seconds / 60)}m` : `${seconds}s`;
    } else {
      if (amount > 3600) {
        continue;
      }
      seconds = Math.round(amount);
      shortLabel = `${seconds}s`;
    }

    if (seconds >= 10 && !seenSec.has(seconds)) {
      seenSec.add(seconds);
      results.push({ seconds, shortLabel });
    }
  }
  return results;
}

function formatTimerClock(totalSeconds: number): string {
  const clamped = Math.max(0, Math.ceil(totalSeconds));
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
}

function playKitchenChime(): void {
  try {
    const AudioCtx =
      window.AudioContext ??
      (window as unknown as { readonly webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (AudioCtx === undefined) {
      return;
    }
    const ctx = new AudioCtx();
    const notes = [523.25, 659.25, 783.99];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * 0.16;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.46);
    });
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 1200);
  } catch {
    // Ignore audio context restrictions
  }
}

function setupKitchenTimers(locale: Locale): void {
  const dock = document.getElementById("kitchen-timers-dock");
  const listEl = document.getElementById("kitchen-timers-list");
  const statusEl = document.getElementById("timers-live-status");
  if (dock === null || listEl === null) {
    return;
  }

  const strings = UI_STRINGS[locale];
  const navBadge = navigator as unknown as NavigatorWithBadge;
  let timers: KitchenTimerEntry[] = [];
  let tickHandle: number | undefined;

  const loadStoredTimers = (): void => {
    try {
      const raw = sessionStorage.getItem(TIMERS_STORAGE_KEY);
      if (raw === null) {
        return;
      }
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) {
        return;
      }
      const now = Date.now();
      const hydrated: KitchenTimerEntry[] = [];
      for (const item of parsed) {
        if (typeof item !== "object" || item === null) {
          continue;
        }
        const rec = item as Record<string, unknown>;
        if (
          typeof rec["id"] !== "string" ||
          typeof rec["label"] !== "string" ||
          typeof rec["durationSec"] !== "number"
        ) {
          continue;
        }
        const status =
          rec["status"] === "paused" || rec["status"] === "done" ? rec["status"] : "running";
        const endTimeMs = typeof rec["endTimeMs"] === "number" ? rec["endTimeMs"] : null;
        let remainingSec =
          typeof rec["remainingSec"] === "number" ? rec["remainingSec"] : rec["durationSec"];
        let finalStatus: "running" | "paused" | "done" = status;
        if (status === "running" && endTimeMs !== null) {
          remainingSec = Math.max(0, Math.ceil((endTimeMs - now) / 1000));
          if (remainingSec <= 0) {
            finalStatus = "done";
          }
        }
        hydrated.push({
          id: rec["id"],
          label: rec["label"],
          durationSec: rec["durationSec"],
          remainingSec,
          endTimeMs: finalStatus === "running" ? endTimeMs : null,
          status: finalStatus,
        });
      }
      timers = hydrated;
    } catch {
      timers = [];
    }
  };

  const persistTimers = (): void => {
    try {
      if (timers.length === 0) {
        sessionStorage.removeItem(TIMERS_STORAGE_KEY);
      } else {
        sessionStorage.setItem(TIMERS_STORAGE_KEY, JSON.stringify(timers));
      }
    } catch {
      // Ignore storage limits
    }
    const activeCount = timers.filter((t) => t.status === "running").length;
    if (activeCount > 0 && typeof navBadge.setAppBadge === "function") {
      void navBadge.setAppBadge(activeCount).catch(() => {});
    } else if (activeCount === 0 && typeof navBadge.clearAppBadge === "function") {
      void navBadge.clearAppBadge().catch(() => {});
    }
  };

  const ensureTickLoop = (): void => {
    const hasRunning = timers.some((t) => t.status === "running");
    if (hasRunning && tickHandle === undefined) {
      tickHandle = window.setInterval(() => {
        const now = Date.now();
        let anyFinishedNow = false;
        let finishedLabel = "";

        for (const t of timers) {
          if (t.status === "running" && t.endTimeMs !== null) {
            const rem = Math.max(0, Math.ceil((t.endTimeMs - now) / 1000));
            t.remainingSec = rem;
            if (rem <= 0) {
              t.status = "done";
              t.endTimeMs = null;
              anyFinishedNow = true;
              finishedLabel = t.label;
            } else {
              const readout = listEl.querySelector<HTMLElement>(
                `[data-timer-id="${t.id}"] .timer-readout`,
              );
              if (readout !== null) {
                readout.textContent = formatTimerClock(rem);
              }
            }
          }
        }

        if (anyFinishedNow) {
          persistTimers();
          renderDock();
          playKitchenChime();
          navBadge.vibrate?.([180, 90, 180]);
          if (statusEl !== null) {
            statusEl.textContent = strings.timerDoneNotice(finishedLabel);
          }
        }
      }, 1000);
    } else if (!hasRunning && tickHandle !== undefined) {
      window.clearInterval(tickHandle);
      tickHandle = undefined;
    }
  };

  const renderDock = (): void => {
    if (timers.length === 0) {
      dock.hidden = true;
      listEl.innerHTML = "";
      ensureTickLoop();
      return;
    }

    dock.hidden = false;
    listEl.innerHTML = timers
      .map((t) => {
        const toggleLabel = t.status === "running" ? strings.timerPause : strings.timerResume;
        const toggleBtnHtml =
          t.status !== "done"
            ? `<button type="button" class="timer-ctrl-btn" data-timer-action="toggle" data-id="${escapeHtml(t.id)}">${escapeHtml(toggleLabel)}</button>`
            : "";
        return `<div class="timer-card${t.status === "done" ? " is-done" : ""}" data-timer-id="${escapeHtml(t.id)}">
          <div class="timer-info">
            <span class="timer-readout">${escapeHtml(formatTimerClock(t.remainingSec))}</span>
            <span class="timer-label">${escapeHtml(t.label)}</span>
          </div>
          <div class="timer-controls">
            ${toggleBtnHtml}
            <button type="button" class="timer-ctrl-btn" data-timer-action="add-min" data-id="${escapeHtml(t.id)}">${escapeHtml(strings.timerAddMinute)}</button>
            <button type="button" class="timer-ctrl-btn" data-timer-action="dismiss" data-id="${escapeHtml(t.id)}" aria-label="${escapeHtml(strings.timerDismissLabel(t.label))}">×</button>
          </div>
        </div>`;
      })
      .join("");
    ensureTickLoop();
  };

  const startNewTimer = (seconds: number, label: string): void => {
    const id = `t-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    timers.push({
      id,
      label,
      durationSec: seconds,
      remainingSec: seconds,
      endTimeMs: Date.now() + seconds * 1000,
      status: "running",
    });
    persistTimers();
    renderDock();
    if (statusEl !== null) {
      statusEl.textContent = `${strings.timersHeading}: ${label}`;
    }
  };

  listEl.addEventListener("click", (event: MouseEvent) => {
    const target = event.target as HTMLElement | null;
    const btn = target?.closest<HTMLButtonElement>("button[data-timer-action]") ?? null;
    if (btn === null) {
      return;
    }
    const action = btn.getAttribute("data-timer-action");
    const id = btn.getAttribute("data-id");
    const timer = timers.find((t) => t.id === id);
    if (timer === undefined) {
      return;
    }

    if (action === "toggle") {
      if (timer.status === "running") {
        if (timer.endTimeMs !== null) {
          timer.remainingSec = Math.max(1, Math.ceil((timer.endTimeMs - Date.now()) / 1000));
        }
        timer.status = "paused";
        timer.endTimeMs = null;
      } else if (timer.status === "paused") {
        timer.status = "running";
        timer.endTimeMs = Date.now() + timer.remainingSec * 1000;
      }
    } else if (action === "add-min") {
      timer.remainingSec += 60;
      if (timer.status === "done") {
        timer.status = "running";
        timer.endTimeMs = Date.now() + timer.remainingSec * 1000;
      } else if (timer.status === "running") {
        timer.endTimeMs = Date.now() + timer.remainingSec * 1000;
      }
    } else if (action === "dismiss") {
      timers = timers.filter((t) => t.id !== id);
    }

    persistTimers();
    renderDock();
  });

  // Auto-detect durations inside recipe steps and inject >= 44x44px timer chips
  const recipeBody = document.getElementById("recipe-content");
  if (recipeBody !== null) {
    const recipeTitle = document.querySelector("article.recipe-page h1")?.textContent?.trim() ?? "";
    const stepContainers = recipeBody.querySelectorAll<HTMLElement>(
      ".instruction-list > li, .recipe-steps-col > p, .recipe-single-layout > p",
    );

    for (const container of stepContainers) {
      const textHost = container.querySelector<HTMLElement>(".step-text") ?? container;
      const plain = textHost.textContent ?? "";
      const durations = parseStepDurationMatches(plain);
      if (durations.length === 0) {
        continue;
      }

      const row = document.createElement("div");
      row.className = "step-timer-row print-hide";

      for (const dur of durations) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "step-timer-chip";
        chip.setAttribute("data-timer-seconds", String(dur.seconds));
        chip.innerHTML = `<span aria-hidden="true">⏱</span><span>${escapeHtml(strings.startTimerLabel(dur.shortLabel))}</span>`;
        chip.addEventListener("click", (e: MouseEvent) => {
          e.stopPropagation();
          const timerName =
            recipeTitle !== "" ? `${recipeTitle} (${dur.shortLabel})` : dur.shortLabel;
          startNewTimer(dur.seconds, timerName);
        });
        row.appendChild(chip);
      }

      textHost.appendChild(row);
    }
  }

  loadStoredTimers();
  renderDock();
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
            <button type="button" id="copy-ingredients-btn" class="action-chip">${escapeHtml(strings.copyIngredients)}</button>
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

function setupImagePlaceholders(): void {
  const imgs = document.querySelectorAll<HTMLImageElement>(".img-placeholder img");
  for (const img of imgs) {
    const box = img.parentElement;
    if (box === null || box.classList.contains("is-loaded")) {
      continue;
    }
    if (img.complete && img.naturalWidth > 0) {
      box.classList.add("is-loaded", "is-cached");
      continue;
    }
    const reveal = (): void => {
      box.classList.add("is-loaded");
    };
    img.addEventListener(
      "load",
      () => {
        if (typeof img.decode === "function") {
          void img.decode().then(reveal, reveal);
        } else {
          reveal();
        }
      },
      { once: true },
    );
    img.addEventListener("error", reveal, { once: true });
  }
}

function computeDiceBigrams(value: string): Set<string> {
  const clean = normalizeSearchText(value).replace(/[^a-z0-9]+/g, "");
  const bigrams = new Set<string>();
  for (let i = 0; i < clean.length - 1; i += 1) {
    bigrams.add(clean.slice(i, i + 2));
  }
  return bigrams;
}

async function setupNotFoundRecovery(): Promise<void> {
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

  const rawPath = decodeURIComponent(window.location.pathname)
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

  grid.innerHTML = picks
    .map((r) => {
      const primaryCat = r.tags[0] ?? "recipe";
      const mediaHtml =
        r.heroImage !== undefined
          ? `<div class="card-media img-placeholder"><img src="${escapeHtml(r.heroImage)}" alt="" width="600" height="375" loading="lazy" decoding="async" /></div>`
          : `<div class="card-typographic-banner" aria-hidden="true"><span class="banner-category">${escapeHtml(primaryCat)}</span><span class="banner-ornament">✦</span></div>`;
      return `<article class="recipe-card">
        <a class="recipe-card-link" href="${escapeHtml(r.url)}">
          ${mediaHtml}
          <div class="recipe-card-body">
            <h3>${escapeHtml(r.title)}</h3>
            ${r.author !== undefined ? `<p class="card-author">${escapeHtml(strings.byAuthor(r.author))}</p>` : ""}
            <p class="card-desc">${escapeHtml(r.description)}</p>
          </div>
        </a>
      </article>`;
    })
    .join("");
  suggestionsWrap.hidden = false;
  setupImagePlaceholders();
}

async function init(): Promise<void> {
  registerServiceWorker();
  setupOfflineBanner();
  const locale = await hydrateOfflineShellIfNeeded();
  await setupNotFoundRecovery();
  setupImagePlaceholders();
  setupThemeSelector(locale);
  void setupRelatedAppDetection();
  setupLanguageMemory();
  setupShareAndPrint(locale);
  setupRecipeKitchenControls(locale);
  setupChecklists();
  setupCopyIngredients(locale);
  setupWakeLock();
  setupKitchenTimers(locale);
  setupCatalogSearchAndFilters(locale);
}

void init();
