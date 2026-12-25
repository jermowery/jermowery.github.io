import { UI_STRINGS } from "../shared/i18n.ts";
import type { Locale, TempUnit, UnitSystem } from "../shared/types.ts";

export const STORAGE_UNIT_KEY = "mowery_recipes_unit_system";
export const STORAGE_TEMP_KEY = "mowery_recipes_temp_unit";
export const STORAGE_LOCALE_KEY = "mowery_recipes_locale";
export const STORAGE_THEME_KEY = "theme-mode";
export const CHECKLIST_PREFIX = "mowery_recipes_checks:";
export const TIMERS_STORAGE_KEY = "mowery_recipes_timers_v1";

export type ThemeMode = "system" | "light" | "dark";

export interface DocumentWithViewTransition {
  readonly startViewTransition?: (updateCallback: () => void) => {
    readonly finished: Promise<void>;
  };
}

export interface NavigatorWithBadge {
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

export interface WakeLockSentinelLike {
  readonly released: boolean;
  release(): Promise<void>;
  addEventListener(type: "release", listener: () => void): void;
}

export interface NavigatorWithWakeLock {
  readonly wakeLock?: {
    request(type: "screen"): Promise<WakeLockSentinelLike>;
  };
}

export function safeDecodeURIComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function runWithViewTransition(updateDom: () => void): void {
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

export function getPageLocale(): Locale {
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

export function readStoredUnitSystem(): UnitSystem {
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

export function readStoredTempUnit(): TempUnit {
  try {
    const raw = localStorage.getItem(STORAGE_TEMP_KEY);
    if (raw === "F" || raw === "C" || raw === "original") {
      return raw;
    }
  } catch {
    // Ignore storage access restrictions
  }
  return "original";
}

export function readStoredThemeMode(): ThemeMode {
  try {
    const raw = localStorage.getItem(STORAGE_THEME_KEY);
    if (raw === "light" || raw === "dark" || raw === "system") {
      return raw;
    }
  } catch {
    // Ignore storage access restrictions
  }
  return "system";
}

export function savePreference(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage access restrictions
  }
}

export function setupThemeSelector(locale: Locale): void {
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

export function registerServiceWorker(): void {
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
        // Non-fatal in local dev environments
      });
    });
  }
}

export function setupOfflineBanner(): void {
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

export async function setupRelatedAppDetection(): Promise<void> {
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

export function setupLanguageMemory(): void {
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

export function setupImagePlaceholders(): void {
  const imgs = document.querySelectorAll<HTMLImageElement>(".img-placeholder img");
  for (const img of imgs) {
    const box = img.parentElement;
    if (box === null || box.classList.contains("is-loaded")) {
      continue;
    }
    if (img.complete) {
      if (img.naturalWidth > 0) {
        box.classList.add("is-loaded", "is-cached");
      } else {
        box.classList.add("is-loaded", "is-error");
      }
      continue;
    }
    const reveal = (): void => {
      box.classList.add("is-loaded");
    };
    const markError = (): void => {
      box.classList.add("is-loaded", "is-error");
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
    img.addEventListener("error", markError, { once: true });
  }
}

export function setupStickyOffsets(): void {
  const header = document.querySelector<HTMLElement>(".site-header");
  const toolbar = document.getElementById("kitchen-toolbar");
  const root = document.documentElement;

  const updateOffsets = (): void => {
    const headerSticky = header !== null && window.getComputedStyle(header).position === "sticky";
    const headerHeight = headerSticky ? Math.ceil(header.getBoundingClientRect().height) : 0;
    const toolbarSticky =
      toolbar !== null && window.getComputedStyle(toolbar).position === "sticky";
    const toolbarHeight = toolbarSticky ? Math.ceil(toolbar.getBoundingClientRect().height) : 0;

    root.style.setProperty("--header-height", `${headerHeight}px`);
    root.style.setProperty("--toolbar-height", `${toolbarHeight}px`);
  };

  updateOffsets();
  window.addEventListener("resize", updateOffsets, { passive: true });

  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(updateOffsets);
    if (header !== null) {
      observer.observe(header);
    }
    if (toolbar !== null) {
      observer.observe(toolbar);
    }
  }
}
