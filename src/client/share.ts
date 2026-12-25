import { UI_STRINGS } from "../shared/i18n.ts";
import type { Locale } from "../shared/types.ts";
import type { NavigatorWithWakeLock, WakeLockSentinelLike } from "./dom.ts";

export function setupShareAndPrint(locale: Locale): void {
  const strings = UI_STRINGS[locale];
  const shareBtn = document.getElementById("share-recipe-btn");
  if (shareBtn !== null) {
    let sharingInFlight = false;
    let feedbackTimer: number | undefined;
    const labelEl = shareBtn.querySelector(".btn-label");
    const defaultLabel = labelEl?.textContent ?? strings.shareRecipe;

    shareBtn.addEventListener("click", async () => {
      if (sharingInFlight) {
        return;
      }
      sharingInFlight = true;
      try {
        const title = document.querySelector("h1")?.textContent?.trim() ?? document.title;
        const url = window.location.href;
        if (typeof navigator.share === "function") {
          try {
            await navigator.share({ title, url });
            return;
          } catch (err: unknown) {
            if (err instanceof DOMException && err.name === "AbortError") {
              return;
            }
            // Fall through to clipboard copy for non-abort share errors
          }
        }
        if (navigator.clipboard !== undefined) {
          try {
            await navigator.clipboard.writeText(url);
            if (labelEl !== null) {
              labelEl.textContent = strings.shareCopied;
              if (feedbackTimer !== undefined) {
                window.clearTimeout(feedbackTimer);
              }
              feedbackTimer = window.setTimeout(() => {
                labelEl.textContent = defaultLabel;
                feedbackTimer = undefined;
              }, 1800);
            }
          } catch {
            // Clipboard blocked in restricted contexts
          }
        }
      } finally {
        sharingInFlight = false;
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

export function setupWakeLock(): void {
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
  let wakeLockQueue: Promise<void> = Promise.resolve();

  // Keep visible button label constant; aria-pressed communicates toggle state
  const updateUi = (active: boolean): void => {
    wakeBtn.setAttribute("aria-pressed", active ? "true" : "false");
    wakeBtn.classList.toggle("is-active", active);
  };

  const enqueue = (task: () => Promise<void>): Promise<void> => {
    wakeLockQueue = wakeLockQueue.then(task, task);
    return wakeLockQueue;
  };

  const acquireSerialized = (): Promise<void> =>
    enqueue(async () => {
      if (!wanted || nav.wakeLock === undefined) {
        return;
      }
      if (sentinel !== undefined && !sentinel.released) {
        updateUi(true);
        return;
      }
      try {
        const acquired = await nav.wakeLock.request("screen");
        if (!wanted) {
          await acquired.release().catch(() => {});
          updateUi(false);
          return;
        }
        sentinel = acquired;
        updateUi(true);
        acquired.addEventListener("release", () => {
          if (sentinel === acquired) {
            sentinel = undefined;
          }
          updateUi(false);
        });
      } catch {
        wanted = false;
        updateUi(false);
      }
    });

  const releaseSerialized = (): Promise<void> =>
    enqueue(async () => {
      wanted = false;
      const current = sentinel;
      sentinel = undefined;
      if (current !== undefined && !current.released) {
        try {
          await current.release();
        } catch {
          // Ignore release failure
        }
      }
      updateUi(false);
    });

  wakeBtn.addEventListener("click", () => {
    if (wanted) {
      void releaseSerialized();
    } else {
      wanted = true;
      void acquireSerialized();
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (
      wanted &&
      document.visibilityState === "visible" &&
      (sentinel === undefined || sentinel.released)
    ) {
      void acquireSerialized();
    }
  });
}
