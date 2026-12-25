import { UI_STRINGS } from "../shared/i18n.ts";
import type { CanonicalUnit, Locale, TempUnit, UnitSystem } from "../shared/types.ts";
import { convertOvenTemp, formatScaledIngredientQuantity } from "../shared/units.ts";
import {
  STORAGE_TEMP_KEY,
  STORAGE_UNIT_KEY,
  readStoredTempUnit,
  readStoredUnitSystem,
  savePreference,
} from "./dom.ts";

const MIN_SCALE = 0.1;
const MAX_SCALE = 50;
const MIN_SERVINGS = 0.25;
const MAX_SERVINGS = 200;

function formatScaleLabel(scale: number): string {
  const rounded = Math.round(scale * 100) / 100;
  if (Math.abs(rounded - 0.5) < 0.01) {
    return "½×";
  }
  return `${rounded}×`;
}

function clampScale(rawScale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, rawScale));
}

export function setupRecipeKitchenControls(locale: Locale): void {
  const toolbar = document.getElementById("kitchen-toolbar");
  const recipeBody = document.getElementById("recipe-content");
  if (toolbar === null || recipeBody === null) {
    return;
  }

  const strings = UI_STRINGS[locale];
  const baseServingsAttr = toolbar.getAttribute("data-base-servings");
  const rawBaseServings =
    baseServingsAttr !== null && baseServingsAttr !== ""
      ? Number.parseFloat(baseServingsAttr)
      : undefined;
  const baseServings =
    rawBaseServings !== undefined && Number.isFinite(rawBaseServings) && rawBaseServings > 0
      ? rawBaseServings
      : undefined;

  let currentScale = 1;
  let currentUnitSystem: UnitSystem = readStoredUnitSystem();
  let currentTempUnit: TempUnit = readStoredTempUnit();

  // Read shareable query parameters (?scale=2&units=metric&temp=C) on initial load
  const initialParams = new URLSearchParams(window.location.search);
  const paramScale = initialParams.get("scale");
  if (paramScale !== null) {
    const parsedScale = Number.parseFloat(paramScale);
    if (Number.isFinite(parsedScale) && parsedScale >= MIN_SCALE && parsedScale <= MAX_SCALE) {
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

  const announceChange = (includeTemp: boolean, effectiveTemp: TempUnit): void => {
    if (liveStatus === null) {
      return;
    }
    const baseMsg = `${strings.scaleLabel}: ${formatScaleLabel(currentScale)}, ${strings.unitsLabel}: ${strings.unitSystemNames[currentUnitSystem]}`;
    liveStatus.textContent = includeTemp
      ? `${baseMsg}, ${strings.tempUnitChanged(effectiveTemp)}`
      : baseMsg;
  };

  const applyKitchenState = (announce: boolean, tempChanged = false): void => {
    toolbar.setAttribute("data-current-scale", String(Math.round(currentScale * 100) / 100));

    for (const btn of scaleButtons) {
      const btnScale = Number.parseFloat(btn.getAttribute("data-scale") ?? "1");
      const active = Math.abs(btnScale - currentScale) < 0.01;
      btn.setAttribute("aria-pressed", active ? "true" : "false");
      btn.classList.toggle("is-active", active);
    }

    if (servingsInput !== null && baseServings !== undefined) {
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

    const isScaled = Math.abs(currentScale - 1) >= 1e-4;
    const qtySpans = recipeBody.querySelectorAll<HTMLElement>("span.ing-qty");
    for (const span of qtySpans) {
      const origText = span.getAttribute("data-orig") ?? span.textContent ?? "";
      const parentLi = span.closest("li");
      if (!isScaled && currentUnitSystem === "original") {
        span.textContent = origText;
        span.classList.remove("is-approx");
        if (parentLi !== null) {
          for (const alt of parentLi.querySelectorAll<HTMLElement>("span.ing-alt")) {
            alt.hidden = false;
          }
        }
        continue;
      }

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

        if (parentLi !== null) {
          // Hide unscaled parenthetical equivalents whenever scaled OR converted away
          const shouldHideAlt =
            isScaled || (currentUnitSystem !== "original" && formatted.suppressParenthetical);
          for (const alt of parentLi.querySelectorAll<HTMLElement>("span.ing-alt")) {
            alt.hidden = shouldHideAlt;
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
      announceChange(tempChanged, effectiveTemp);
    }
  };

  for (const btn of scaleButtons) {
    btn.addEventListener("click", () => {
      const next = Number.parseFloat(btn.getAttribute("data-scale") ?? "1");
      if (Number.isFinite(next) && next > 0) {
        currentScale = clampScale(next);
        applyKitchenState(true);
      }
    });
  }

  if (servingsInput !== null && baseServings !== undefined) {
    const minServings = Math.max(MIN_SERVINGS, baseServings * MIN_SCALE);
    const maxServings = Math.min(MAX_SERVINGS, baseServings * MAX_SCALE);
    servingsInput.min = String(Math.round(minServings * 100) / 100);
    servingsInput.max = String(Math.round(maxServings * 100) / 100);

    servingsInput.addEventListener("input", () => {
      const val = servingsInput.valueAsNumber;
      if (Number.isFinite(val) && val > 0) {
        const clampedServings = Math.min(maxServings, Math.max(minServings, val));
        currentScale = clampScale(clampedServings / baseServings);
        applyKitchenState(true);
      }
    });

    servingsInput.addEventListener("change", () => {
      const val = servingsInput.valueAsNumber;
      if (!Number.isFinite(val) || val <= 0) {
        servingsInput.value = String(Math.round(baseServings * currentScale * 10) / 10);
        return;
      }
      const clampedServings = Math.min(maxServings, Math.max(minServings, val));
      const roundedServings = Math.round(clampedServings * 10) / 10;
      servingsInput.value = String(roundedServings);
      currentScale = clampScale(roundedServings / baseServings);
      applyKitchenState(true);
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
        applyKitchenState(true, true);
      }
    });
  }

  applyKitchenState(false);
}

function getVisibleText(node: HTMLElement): string {
  const clone = node.cloneNode(true) as HTMLElement;
  for (const hiddenEl of clone.querySelectorAll("[hidden], .step-timer-row, .print-hide")) {
    hiddenEl.remove();
  }
  return (clone.textContent ?? "").replace(/\s+/g, " ").trim();
}

export function setupCopyIngredients(locale: Locale): void {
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

  let resetTimer: number | undefined;

  copyBtn.addEventListener("click", async () => {
    const title = document.querySelector("article.recipe-page h1")?.textContent?.trim() ?? "";
    const toolbar = document.getElementById("kitchen-toolbar");
    const scaleAttr = Number.parseFloat(toolbar?.getAttribute("data-current-scale") ?? "1");
    const hasCustomScale = Number.isFinite(scaleAttr) && Math.abs(scaleAttr - 1) >= 0.01;
    const scaleLabel = hasCustomScale ? formatScaleLabel(scaleAttr) : "";
    const headerLine = scaleLabel !== "" ? `${title} (${scaleLabel})` : title;

    const lines: string[] = [];
    if (headerLine !== "") {
      lines.push(headerLine, "");
    }
    for (const li of recipeBody.querySelectorAll<HTMLLIElement>(".ingredient-list > li")) {
      const textSource = li.querySelector<HTMLElement>(".step-text") ?? li;
      const cleaned = getVisibleText(textSource);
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
      if (resetTimer !== undefined) {
        window.clearTimeout(resetTimer);
      }
      resetTimer = window.setTimeout(() => {
        copyBtn.textContent = originalLabel;
        resetTimer = undefined;
      }, 2000);
    } catch {
      // Clipboard blocked in non-secure or restricted contexts
    }
  });
}
