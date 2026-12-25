import type { Locale } from "../shared/types.ts";
import { CHECKLIST_PREFIX } from "./dom.ts";

/**
 * Progressive-enhancement checklists using genuine native `<input type="checkbox">` inside `<li>`
 * so `<ul>`/`<ol>` keep valid `listitem` children, Space toggles natively, forced-colors renders
 * native system checkboxes, and inline `<a href>` links inside steps still navigate normally.
 */
export function setupChecklists(locale: Locale): void {
  const recipeBody = document.getElementById("recipe-content");
  if (recipeBody === null) {
    return;
  }

  // Keep CSS step counter aligned with `<ol start="N">` (e.g. `start="0"` in rice/en.md)
  for (const ol of recipeBody.querySelectorAll<HTMLOListElement>("ol.instruction-list")) {
    if (ol.start !== 1) {
      ol.style.setProperty("--step-counter-start", String(ol.start - 1));
    }
  }

  const slug = recipeBody.getAttribute("data-recipe-slug") ?? window.location.pathname;
  const storageKey = `${CHECKLIST_PREFIX}${locale}:${slug}`;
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
    // Ignore storage access errors
  }

  const persistChecks = (): void => {
    try {
      if (checkedIndices.size === 0) {
        localStorage.removeItem(storageKey);
      } else {
        localStorage.setItem(storageKey, JSON.stringify([...checkedIndices]));
      }
    } catch {
      // Ignore storage access errors
    }
    if (resetBtn !== null) {
      resetBtn.hidden = checkedIndices.size === 0;
    }
  };

  const items = recipeBody.querySelectorAll<HTMLLIElement>(
    ".ingredient-list > li, .instruction-list > li",
  );

  let firstCheckbox: HTMLInputElement | undefined;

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

    if (firstCheckbox === undefined) {
      firstCheckbox = checkbox;
    }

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

    // Allow tapping anywhere on the row (except links, buttons, timer rows, or text selection) to toggle
    li.addEventListener("click", (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target === checkbox || target?.closest("a, input, button, .step-timer-row") !== null) {
        return;
      }
      const selection = window.getSelection();
      if (selection !== null && selection.type === "Range" && selection.toString().trim() !== "") {
        return;
      }
      checkbox.click();
    });
  });

  if (resetBtn !== null) {
    resetBtn.hidden = checkedIndices.size === 0;
    resetBtn.addEventListener("click", () => {
      const hadFocus = document.activeElement === resetBtn;
      checkedIndices.clear();
      for (const li of recipeBody.querySelectorAll<HTMLLIElement>(".checkable-item")) {
        li.classList.remove("is-checked");
        const cb = li.querySelector<HTMLInputElement>("input.step-checkbox");
        if (cb !== null) {
          cb.checked = false;
        }
      }
      persistChecks();

      if (hadFocus) {
        const focusTarget =
          firstCheckbox ??
          document.getElementById("copy-ingredients-btn") ??
          document.getElementById("kitchen-toolbar") ??
          document.getElementById("main-content");
        focusTarget?.focus();
      }
    });
  }
}
