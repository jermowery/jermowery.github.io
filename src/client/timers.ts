import { formatTimerClock, parseStepDurations } from "../shared/durations.ts";
import { UI_STRINGS } from "../shared/i18n.ts";
import type { Locale } from "../shared/types.ts";
import { type NavigatorWithBadge, TIMERS_STORAGE_KEY } from "./dom.ts";

interface KitchenTimerEntry {
  readonly id: string;
  readonly label: string;
  readonly durationSec: number;
  remainingSec: number;
  endTimeMs: number | null;
  status: "running" | "paused" | "done";
}

let sharedAudioCtx: AudioContext | undefined;

function getSharedAudioContext(): AudioContext | undefined {
  if (sharedAudioCtx !== undefined && sharedAudioCtx.state !== "closed") {
    return sharedAudioCtx;
  }
  const AudioCtx =
    window.AudioContext ??
    (window as unknown as { readonly webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (AudioCtx === undefined) {
    return undefined;
  }
  try {
    sharedAudioCtx = new AudioCtx();
    return sharedAudioCtx;
  } catch {
    return undefined;
  }
}

function playKitchenChime(): void {
  const ctx = getSharedAudioContext();
  if (ctx === undefined) {
    return;
  }
  const scheduleNotes = (): void => {
    try {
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
    } catch {
      // Ignore audio scheduling restrictions
    }
  };

  if (ctx.state === "suspended") {
    void ctx.resume().then(scheduleNotes, () => {
      // Autoplay blocked before user gesture
    });
  } else {
    scheduleNotes();
  }
}

function parseStoredTimers(raw: string | null): KitchenTimerEntry[] {
  if (raw === null) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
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
        typeof rec["durationSec"] !== "number" ||
        !Number.isFinite(rec["durationSec"]) ||
        rec["durationSec"] <= 0
      ) {
        continue;
      }
      const status =
        rec["status"] === "paused" || rec["status"] === "done" ? rec["status"] : "running";
      const endTimeMs =
        typeof rec["endTimeMs"] === "number" && Number.isFinite(rec["endTimeMs"])
          ? rec["endTimeMs"]
          : null;
      let remainingSec =
        typeof rec["remainingSec"] === "number" && Number.isFinite(rec["remainingSec"])
          ? rec["remainingSec"]
          : rec["durationSec"];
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
    return hydrated;
  } catch {
    return [];
  }
}

export function setupKitchenTimers(locale: Locale): void {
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
  let isMinimized = false;
  const readoutById = new Map<string, HTMLElement>();

  // Inject Minimize / Expand toggle button into dock header cleanly
  const dockHeader = dock.querySelector<HTMLElement>(".timers-dock-header");
  let toggleDockBtn = dockHeader?.querySelector<HTMLButtonElement>(".timers-dock-toggle") ?? null;
  if (dockHeader !== null && toggleDockBtn === null) {
    toggleDockBtn = document.createElement("button");
    toggleDockBtn.type = "button";
    toggleDockBtn.className = "timers-dock-toggle";
    toggleDockBtn.setAttribute("aria-controls", listEl.id);
    dockHeader.appendChild(toggleDockBtn);
  }

  const updateDockSpacing = (): void => {
    const hasTimers = timers.length > 0;
    document.body.classList.toggle("has-active-timers", hasTimers);
    if (!hasTimers) {
      document.documentElement.style.setProperty("--timers-dock-height", "0px");
      return;
    }
    const height = Math.ceil(dock.getBoundingClientRect().height);
    document.documentElement.style.setProperty("--timers-dock-height", `${height}px`);
  };

  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(updateDockSpacing);
    observer.observe(dock);
  }

  const syncDockMinimizeUi = (): void => {
    dock.classList.toggle("is-minimized", isMinimized);
    if (toggleDockBtn !== null) {
      toggleDockBtn.textContent = isMinimized ? strings.timerExpand : strings.timerMinimize;
      toggleDockBtn.setAttribute("aria-expanded", isMinimized ? "false" : "true");
    }
    updateDockSpacing();
  };

  if (toggleDockBtn !== null) {
    toggleDockBtn.addEventListener("click", () => {
      isMinimized = !isMinimized;
      syncDockMinimizeUi();
    });
  }

  const syncAppBadge = (): void => {
    const activeCount = timers.filter((t) => t.status === "running").length;
    if (activeCount > 0 && typeof navBadge.setAppBadge === "function") {
      void navBadge.setAppBadge(activeCount).catch(() => {});
    } else if (activeCount === 0 && typeof navBadge.clearAppBadge === "function") {
      void navBadge.clearAppBadge().catch(() => {});
    }
  };

  const persistTimers = (): void => {
    try {
      if (timers.length === 0) {
        localStorage.removeItem(TIMERS_STORAGE_KEY);
      } else {
        localStorage.setItem(TIMERS_STORAGE_KEY, JSON.stringify(timers));
      }
    } catch {
      // Ignore storage limits
    }
    syncAppBadge();
  };

  const loadStoredTimers = (): void => {
    try {
      const raw = localStorage.getItem(TIMERS_STORAGE_KEY);
      timers = parseStoredTimers(raw);
    } catch {
      timers = [];
    }
  };

  const reconcileRunningTimers = (): { anyFinishedNow: boolean; finishedLabel: string } => {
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
          const readout = readoutById.get(t.id);
          if (readout !== undefined) {
            readout.textContent = formatTimerClock(rem);
          }
        }
      }
    }

    return { anyFinishedNow, finishedLabel };
  };

  const ensureTickLoop = (): void => {
    const hasRunning = timers.some((t) => t.status === "running");
    if (hasRunning && tickHandle === undefined) {
      tickHandle = window.setInterval(() => {
        const { anyFinishedNow, finishedLabel } = reconcileRunningTimers();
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

  const renderDock = (preferredFocus?: {
    readonly id?: string;
    readonly action?: string;
    readonly fallbackToToggle?: boolean;
  }): void => {
    const activeEl = document.activeElement;
    let capturedId = preferredFocus?.id;
    let capturedAction = preferredFocus?.action;
    const focusWasInsideList = activeEl instanceof HTMLElement && listEl.contains(activeEl);
    if (focusWasInsideList && activeEl instanceof HTMLButtonElement) {
      capturedId = capturedId ?? activeEl.getAttribute("data-id") ?? undefined;
      capturedAction = capturedAction ?? activeEl.getAttribute("data-timer-action") ?? undefined;
    }

    readoutById.clear();

    if (timers.length === 0) {
      dock.hidden = true;
      isMinimized = false;
      listEl.replaceChildren();
      ensureTickLoop();
      updateDockSpacing();
      return;
    }

    dock.hidden = false;
    const fragment = document.createDocumentFragment();
    let focusCandidate: HTMLButtonElement | undefined;

    for (const t of timers) {
      const card = document.createElement("div");
      card.className = t.status === "done" ? "timer-card is-done" : "timer-card";
      card.setAttribute("data-timer-id", t.id);

      const info = document.createElement("div");
      info.className = "timer-info";

      const readout = document.createElement("span");
      readout.className = "timer-readout";
      readout.textContent = formatTimerClock(t.remainingSec);
      readoutById.set(t.id, readout);

      const labelEl = document.createElement("span");
      labelEl.className = "timer-label";
      labelEl.textContent = t.label;

      info.appendChild(readout);
      info.appendChild(labelEl);

      const controls = document.createElement("div");
      controls.className = "timer-controls";

      const registerFocus = (btn: HTMLButtonElement, action: string): void => {
        if (capturedId === t.id && capturedAction === action) {
          focusCandidate = btn;
        }
      };

      if (t.status !== "done") {
        const toggleBtn = document.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = "timer-ctrl-btn";
        toggleBtn.setAttribute("data-timer-action", "toggle");
        toggleBtn.setAttribute("data-id", t.id);
        toggleBtn.textContent = t.status === "running" ? strings.timerPause : strings.timerResume;
        controls.appendChild(toggleBtn);
        registerFocus(toggleBtn, "toggle");
      }

      const addMinBtn = document.createElement("button");
      addMinBtn.type = "button";
      addMinBtn.className = "timer-ctrl-btn";
      addMinBtn.setAttribute("data-timer-action", "add-min");
      addMinBtn.setAttribute("data-id", t.id);
      addMinBtn.textContent = strings.timerAddMinute;
      addMinBtn.title = strings.timerAddMinuteLabel;
      controls.appendChild(addMinBtn);
      registerFocus(addMinBtn, "add-min");

      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.className = "timer-ctrl-btn";
      resetBtn.setAttribute("data-timer-action", "reset");
      resetBtn.setAttribute("data-id", t.id);
      resetBtn.textContent = strings.timerReset;
      controls.appendChild(resetBtn);
      registerFocus(resetBtn, "reset");

      const dismissBtn = document.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = "timer-ctrl-btn";
      dismissBtn.setAttribute("data-timer-action", "dismiss");
      dismissBtn.setAttribute("data-id", t.id);
      dismissBtn.setAttribute("aria-label", strings.timerDismissLabel(t.label));
      dismissBtn.textContent = "×";
      controls.appendChild(dismissBtn);
      registerFocus(dismissBtn, "dismiss");

      card.appendChild(info);
      card.appendChild(controls);
      fragment.appendChild(card);
    }

    listEl.replaceChildren(fragment);
    syncDockMinimizeUi();
    ensureTickLoop();

    if (focusWasInsideList || preferredFocus !== undefined) {
      if (focusCandidate !== undefined) {
        focusCandidate.focus();
      } else if (preferredFocus?.fallbackToToggle && toggleDockBtn !== null) {
        toggleDockBtn.focus();
      } else {
        const firstBtn = listEl.querySelector<HTMLButtonElement>("button.timer-ctrl-btn");
        firstBtn?.focus();
      }
    }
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
    isMinimized = false;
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
    if (id === null || action === null) {
      return;
    }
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
      persistTimers();
      renderDock({ id, action: "toggle" });
      return;
    }

    if (action === "add-min") {
      if (timer.status === "running" && timer.endTimeMs !== null) {
        timer.endTimeMs += 60_000;
        timer.remainingSec = Math.max(0, Math.ceil((timer.endTimeMs - Date.now()) / 1000));
      } else if (timer.status === "done") {
        timer.status = "running";
        timer.endTimeMs = Date.now() + 60_000;
        timer.remainingSec = 60;
      } else {
        timer.remainingSec += 60;
      }
      persistTimers();
      renderDock({ id, action: "add-min" });
      return;
    }

    if (action === "reset") {
      timer.remainingSec = timer.durationSec;
      timer.status = "paused";
      timer.endTimeMs = null;
      persistTimers();
      renderDock({ id, action: "reset" });
      return;
    }

    if (action === "dismiss") {
      const idx = timers.findIndex((t) => t.id === id);
      timers = timers.filter((t) => t.id !== id);
      persistTimers();
      const nextTimer = timers[Math.min(idx, timers.length - 1)];
      renderDock(
        nextTimer !== undefined
          ? { id: nextTimer.id, action: "dismiss" }
          : { fallbackToToggle: false },
      );
    }
  });

  // Cross-tab synchronization via localStorage `storage` event
  window.addEventListener("storage", (event: StorageEvent) => {
    if (event.key !== TIMERS_STORAGE_KEY && event.key !== null) {
      return;
    }
    loadStoredTimers();
    syncAppBadge();
    renderDock();
  });

  // Immediately resync elapsed times when tab returns to foreground
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") {
      return;
    }
    const { anyFinishedNow, finishedLabel } = reconcileRunningTimers();
    if (anyFinishedNow) {
      persistTimers();
      renderDock();
      playKitchenChime();
      navBadge.vibrate?.([180, 90, 180]);
      if (statusEl !== null) {
        statusEl.textContent = strings.timerDoneNotice(finishedLabel);
      }
    } else {
      syncAppBadge();
      ensureTickLoop();
    }
  });

  // Auto-detect durations inside recipe steps and inject >= 44x44px timer chips as sibling of .step-text
  const recipeBody = document.getElementById("recipe-content");
  if (recipeBody !== null) {
    const recipeTitle = document.querySelector("article.recipe-page h1")?.textContent?.trim() ?? "";
    const stepContainers = recipeBody.querySelectorAll<HTMLElement>(
      ".instruction-list > li, .recipe-steps-col > p, .recipe-single-layout > p",
    );

    for (const container of stepContainers) {
      if (container.querySelector(".step-timer-row") !== null) {
        continue;
      }
      const textHost = container.querySelector<HTMLElement>(":scope > .step-text") ?? container;
      const plain = textHost.textContent ?? "";
      const durations = parseStepDurations(plain);
      if (durations.length === 0) {
        continue;
      }

      const row = document.createElement("div");
      row.className = "step-timer-row print-hide";
      row.addEventListener("click", (e: MouseEvent) => {
        e.stopPropagation();
      });

      for (const dur of durations) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "step-timer-chip";
        chip.setAttribute("data-timer-seconds", String(dur.seconds));

        const iconSpan = document.createElement("span");
        iconSpan.setAttribute("aria-hidden", "true");
        iconSpan.textContent = "⏱";

        const labelSpan = document.createElement("span");
        labelSpan.textContent = strings.startTimerLabel(dur.shortLabel);

        chip.appendChild(iconSpan);
        chip.appendChild(labelSpan);

        chip.addEventListener("click", (e: MouseEvent) => {
          e.stopPropagation();
          // Prime shared AudioContext inside direct user gesture so end-of-timer chime works reliably
          const ctx = getSharedAudioContext();
          if (ctx !== undefined && ctx.state === "suspended") {
            void ctx.resume().catch(() => {});
          }
          const timerName =
            recipeTitle !== "" ? `${recipeTitle} (${dur.shortLabel})` : dur.shortLabel;
          startNewTimer(dur.seconds, timerName);
        });
        row.appendChild(chip);
      }

      // Append as sibling of `.step-text` inside `container` (valid HTML, clean checkbox accessible name)
      container.appendChild(row);
    }
  }

  loadStoredTimers();
  // Always sync badge on load so expired timers from previous sessions clear any stale badge
  syncAppBadge();
  renderDock();
}
