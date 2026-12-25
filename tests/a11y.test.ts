import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, normalize, resolve } from "node:path";
import { type Browser, chromium, firefox } from "playwright";
import { buildSite } from "../scripts/build.ts";
import { loadAllRecipes } from "../src/build/content-loader.ts";

const projectRoot = resolve(import.meta.dir, "..");
const distDir = join(projectRoot, "dist");
const axeSource = readFileSync(join(projectRoot, "node_modules", "axe-core", "axe.min.js"), "utf8");

interface AxeViolationNode {
  readonly html: string;
  readonly target: readonly string[];
  readonly failureSummary?: string;
}

interface AxeViolation {
  readonly id: string;
  readonly impact?: string;
  readonly description: string;
  readonly nodes: readonly AxeViolationNode[];
}

interface AxeRunResult {
  readonly violations: readonly AxeViolation[];
}

let server: ReturnType<typeof Bun.serve> | undefined;
let baseUrl = "";
let browser: Browser | undefined;

beforeAll(async () => {
  await buildSite(projectRoot);

  server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      const decoded = decodeURIComponent(url.pathname);
      const safeRel = normalize(decoded).replace(/^(\.\.(\/|\\|$))+/, "");
      let candidate = join(distDir, safeRel);
      if (!candidate.startsWith(distDir)) {
        return new Response("Forbidden", { status: 403 });
      }
      if (existsSync(candidate) && statSync(candidate).isDirectory()) {
        candidate = join(candidate, "index.html");
      } else if (!existsSync(candidate) && existsSync(join(candidate, "index.html"))) {
        candidate = join(candidate, "index.html");
      }
      if (!existsSync(candidate) || statSync(candidate).isDirectory()) {
        const custom404 = join(distDir, "404.html");
        if (existsSync(custom404)) {
          return new Response(Bun.file(custom404), {
            status: 404,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          });
        }
        return new Response("Not Found", { status: 404 });
      }
      return new Response(Bun.file(candidate));
    },
  });

  baseUrl = `http://127.0.0.1:${server.port}`;
  browser = await chromium.launch({ headless: true });
}, 30_000);

afterAll(async () => {
  if (browser !== undefined) {
    await browser.close();
  }
  if (server !== undefined) {
    server.stop(true);
  }
});

async function runAxeOnPage(page: import("playwright").Page): Promise<readonly AxeViolation[]> {
  await page.addScriptTag({ content: axeSource });
  const results = (await page.evaluate(async () => {
    const axeGlobal = (
      globalThis as unknown as {
        axe: {
          run: (context: Document, options: unknown) => Promise<{ violations: AxeViolation[] }>;
        };
      }
    ).axe;
    return await axeGlobal.run(document, {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"],
      },
      rules: {
        "target-size": { enabled: true },
      },
    });
  })) as AxeRunResult;

  return results.violations;
}

function formatViolations(
  route: string,
  mode: string,
  violations: readonly AxeViolation[],
): string {
  if (violations.length === 0) {
    return "";
  }
  return violations
    .map((v) => {
      const details = v.nodes
        .slice(0, 3)
        .map((n) => `  target=${n.target.join(" ")} html=${n.html}\n  ${n.failureSummary ?? ""}`)
        .join("\n");
      return `[${route} @ ${mode}] ${v.id} (${v.impact ?? "unknown"}): ${v.description}\n${details}`;
    })
    .join("\n\n");
}

describe("real-browser WCAG 2.2 AA + best-practice + target-size accessibility", () => {
  const routesToScan = [
    "/",
    "/tags/dessert/",
    "/recipes/waffles/",
    "/recipes/spinach_pasta/",
    "/recipes/brigadeiros/",
    "/recipes/sues_focaccia/",
    "/recipes/flan/",
    "/de/recipes/fondue/",
    "/de/recipes/waffles/",
    "/pt-br/",
    "/privacy/",
    "/de/privacy/",
  ] as const;

  test("passes axe-core with zero violations across routes in both light and dark modes", async () => {
    if (browser === undefined) {
      throw new Error("Browser failed to initialize");
    }

    for (const scheme of ["light", "dark"] as const) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        colorScheme: scheme,
      });
      const page = await context.newPage();

      for (const route of routesToScan) {
        await page.goto(`${baseUrl}${route}`, { waitUntil: "domcontentloaded" });
        // Ensure theme matches scheme
        await page.evaluate((s) => {
          document.documentElement.setAttribute("data-theme", s);
        }, scheme);

        const violations = await runAxeOnPage(page);
        expect(formatViolations(route, scheme, violations)).toBe("");
      }

      await context.close();
    }
  }, 30_000);

  test("passes axe-core in interactive states (checked ingredients/steps, Metric + 2x scale, print media, forced-colors)", async () => {
    if (browser === undefined) {
      throw new Error("Browser failed to initialize");
    }

    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      colorScheme: "light",
    });
    const page = await context.newPage();
    await page.goto(`${baseUrl}/recipes/waffles/`, { waitUntil: "domcontentloaded" });

    // Toggle 2x scale, Metric units, and check first ingredient & step
    await page.click('button[data-scale="2"]');
    await page.click('button[data-unit-system="metric"]');
    const firstCheckbox = page.locator("input.step-checkbox").first();
    await firstCheckbox.check();

    expect(
      formatViolations("/recipes/waffles/", "interactive-light", await runAxeOnPage(page)),
    ).toBe("");

    // Print media emulation scan (print/SKILL.md)
    await page.emulateMedia({ media: "print" });
    expect(formatViolations("/recipes/waffles/", "print", await runAxeOnPage(page))).toBe("");

    // Forced-colors emulation scan (color-contrast/SKILL.md)
    await page.emulateMedia({ media: "screen", forcedColors: "active" });
    expect(formatViolations("/recipes/waffles/", "forced-colors", await runAxeOnPage(page))).toBe(
      "",
    );

    await context.close();
  }, 20_000);

  test("enforces >= 44x44px touch targets on 360x640 mobile viewport and zero horizontal overflow at 320px reflow", async () => {
    if (browser === undefined) {
      throw new Error("Browser failed to initialize");
    }

    const context = await browser.newContext({
      viewport: { width: 360, height: 640 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();

    await page.goto(`${baseUrl}/recipes/waffles/`, { waitUntil: "domcontentloaded" });
    expect(formatViolations("/recipes/waffles/", "mobile-360x640", await runAxeOnPage(page))).toBe(
      "",
    );

    // Measure primary interactive control boxes on mobile (>= 44x44 CSS pixels)
    const undersized = await page.evaluate(() => {
      const selectors = [
        ".brand-link",
        ".search-input",
        ".search-submit-btn",
        ".lang-link",
        ".btn-add-recipe",
        ".utility-btn",
        ".segmented-control button",
        ".servings-input",
        ".action-chip:not([hidden])",
        ".theme-mode-btn",
        ".footer-link",
        ".tag-pill",
        ".checkable-item",
      ];
      const bad: string[] = [];
      for (const sel of selectors) {
        for (const el of document.querySelectorAll<HTMLElement>(sel)) {
          if (el.hidden || el.offsetParent === null) {
            continue;
          }
          const rect = el.getBoundingClientRect();
          if (rect.width < 43.5 || rect.height < 43.5) {
            bad.push(
              `${sel} ("${el.textContent?.trim().slice(0, 24) ?? ""}") -> ${rect.width.toFixed(1)}x${rect.height.toFixed(1)}`,
            );
          }
        }
      }
      return bad;
    });
    expect(undersized).toEqual([]);

    // WCAG 1.4.10 Reflow at 320px width: zero horizontal document OR internal chip-bar overflow, and chips wrap into multiple rows
    await page.setViewportSize({ width: 320, height: 568 });
    for (const route of ["/", "/recipes/waffles/"] as const) {
      await page.goto(`${baseUrl}${route}`, { waitUntil: "domcontentloaded" });
      const reflowReport = await page.evaluate(() => {
        const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
        const bar = document.querySelector<HTMLElement>(".tag-filter-bar");
        const barOverflow = bar !== null ? bar.scrollWidth - bar.clientWidth : 0;
        const chipTops = new Set<number>();
        const clippedChips: string[] = [];
        for (const chip of document.querySelectorAll<HTMLElement>(
          ".filter-chip, .tag-pill, .action-chip:not([hidden])",
        )) {
          if (chip.offsetParent === null) {
            continue;
          }
          const rect = chip.getBoundingClientRect();
          chipTops.add(Math.round(rect.top));
          if (rect.left < -0.5 || rect.right > window.innerWidth + 0.5) {
            clippedChips.push(
              `${chip.textContent?.trim() ?? "chip"} (${rect.left.toFixed(1)}..${rect.right.toFixed(1)})`,
            );
          }
        }
        return {
          docOverflow,
          barOverflow,
          rowCount: chipTops.size,
          clippedChips,
        };
      });
      expect(reflowReport.docOverflow).toBeLessThanOrEqual(1);
      expect(reflowReport.barOverflow).toBeLessThanOrEqual(1);
      expect(reflowReport.clippedChips).toEqual([]);
      if (route === "/") {
        expect(reflowReport.rowCount).toBeGreaterThanOrEqual(2);
      }
    }

    await context.close();
  }, 20_000);

  test("satisfies three-option theme selector & keyboard accessibility requirements (no theme change on focus, skip link works, Space toggles native checkboxes)", async () => {
    if (browser === undefined) {
      throw new Error("Browser failed to initialize");
    }

    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      colorScheme: "dark",
    });
    const page = await context.newPage();
    await page.goto(`${baseUrl}/recipes/waffles/`, { waitUntil: "domcontentloaded" });

    // 1. Default mode is "system", resolved theme tracks OS "dark", stored value is NOT overwritten to "dark"
    expect(await page.getAttribute("html", "data-theme-mode")).toBe("system");
    expect(await page.getAttribute("html", "data-theme")).toBe("dark");
    expect(await page.getAttribute('meta[name="theme-color"]', "content")).toBe("#161412");
    expect(await page.evaluate(() => localStorage.getItem("theme-mode"))).toBeNull();

    // 2. All 3 theme buttons exist and exactly one has aria-pressed="true"
    const themeBtns = page.locator(".theme-mode-btn");
    expect(await themeBtns.count()).toBe(3);
    expect(await page.locator('.theme-mode-btn[aria-pressed="true"]').count()).toBe(1);

    // 3. Focusing "Light" button MUST NOT preview or change the page theme!
    const lightBtn = page.locator('.theme-mode-btn[data-theme-value="light"]');
    await lightBtn.focus();
    expect(await page.getAttribute("html", "data-theme")).toBe("dark");

    // 4. Activating "Light" with Enter changes theme once, updates theme-color, and persists "light"
    await page.keyboard.press("Enter");
    expect(await page.getAttribute("html", "data-theme-mode")).toBe("light");
    expect(await page.getAttribute("html", "data-theme")).toBe("light");
    expect(await page.getAttribute('meta[name="theme-color"]', "content")).toBe("#faf7f2");
    expect(await page.evaluate(() => localStorage.getItem("theme-mode"))).toBe("light");

    // 5. Selecting "System" with Space restores OS tracking, theme-color, and stores "system" (not "dark")
    const sysBtn = page.locator('.theme-mode-btn[data-theme-value="system"]');
    await sysBtn.focus();
    await page.keyboard.press("Space");
    expect(await page.getAttribute("html", "data-theme-mode")).toBe("system");
    expect(await page.getAttribute("html", "data-theme")).toBe("dark");
    expect(await page.getAttribute('meta[name="theme-color"]', "content")).toBe("#161412");
    expect(await page.evaluate(() => localStorage.getItem("theme-mode"))).toBe("system");

    // 6. Skip link is first focusable element, visible on focus, and moves focus to <main id="main-content">
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.keyboard.press("Tab");
    const focusedClass = await page.evaluate(() => document.activeElement?.className ?? "");
    expect(focusedClass).toContain("skip-link");
    await page.keyboard.press("Enter");
    const activeIdAfterSkip = await page.evaluate(() => document.activeElement?.id ?? "");
    expect(activeIdAfterSkip).toBe("main-content");

    // 7. Native ingredient checkbox toggles with Space key
    const firstCb = page.locator("input.step-checkbox").first();
    await firstCb.focus();
    expect(await firstCb.isChecked()).toBe(false);
    await page.keyboard.press("Space");
    expect(await firstCb.isChecked()).toBe(true);

    await context.close();
  }, 20_000);

  test("verifies progressive enhancement (JS disabled), offline-shell hydration, and cross-browser Firefox WCAG 2.2 AA", async () => {
    if (browser === undefined) {
      throw new Error("Browser failed to initialize");
    }

    // 1. Progressive enhancement: core recipe catalog and recipe ingredients/instructions work with JavaScript disabled
    const noJsContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      javaScriptEnabled: false,
    });
    const noJsPage = await noJsContext.newPage();

    const expectedRecipeCount = loadAllRecipes(join(projectRoot, "content", "recipes")).length;

    await noJsPage.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
    expect(await noJsPage.locator("article.recipe-card").count()).toBe(expectedRecipeCount);
    expect(await noJsPage.locator('form[role="search"] button[type="submit"]').isVisible()).toBe(
      true,
    );

    await noJsPage.goto(`${baseUrl}/recipes/waffles/`, { waitUntil: "domcontentloaded" });
    expect(await noJsPage.locator("h1").textContent()).toContain("Waffles");
    const ingredientsText = (await noJsPage.locator(".recipe-body").textContent()) ?? "";
    expect(ingredientsText.toLowerCase()).toContain("flour");
    await noJsContext.close();

    // 2. Offline PWA shell hydration passes axe-core both as catalog fallback and as offline recipe fallback
    const offlineShellHtml = readFileSync(join(distDir, "offline-shell.html"), "utf8");
    const offlineContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      colorScheme: "light",
    });
    const offlinePage = await offlineContext.newPage();

    await offlinePage.goto(`${baseUrl}/offline-shell.html`, { waitUntil: "networkidle" });
    expect(await offlinePage.locator("article.recipe-card").count()).toBe(expectedRecipeCount);
    expect(
      formatViolations("/offline-shell.html", "hydrated-catalog", await runAxeOnPage(offlinePage)),
    ).toBe("");

    // Simulate Service Worker serving offline-shell.html when navigating to an uncached recipe URL offline
    await offlineContext.route(`${baseUrl}/recipes/waffles/`, (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: offlineShellHtml,
      }),
    );
    await offlinePage.goto(`${baseUrl}/recipes/waffles/`, { waitUntil: "networkidle" });
    expect(await offlinePage.locator("h1").textContent()).toContain("Waffles");
    expect(
      formatViolations(
        "/recipes/waffles/ (offline-shell)",
        "hydrated-recipe",
        await runAxeOnPage(offlinePage),
      ),
    ).toBe("");
    await offlineContext.close();

    // 3. Cross-browser verification in real headless Firefox when available in cache
    if (existsSync(firefox.executablePath())) {
      const ffBrowser = await firefox.launch({ headless: true });
      try {
        const ffContext = await ffBrowser.newContext({
          viewport: { width: 1280, height: 800 },
          colorScheme: "dark",
        });
        const ffPage = await ffContext.newPage();

        for (const route of ["/", "/recipes/waffles/"] as const) {
          await ffPage.goto(`${baseUrl}${route}`, { waitUntil: "domcontentloaded" });
          await ffPage.evaluate(() => {
            document.documentElement.setAttribute("data-theme", "dark");
          });
          expect(formatViolations(route, "firefox-dark", await runAxeOnPage(ffPage))).toBe("");
        }

        await ffContext.close();
      } finally {
        await ffBrowser.close();
      }
    }
  }, 35_000);

  test("search autocomplete combobox supports keyboard navigation, match highlighting, >= 44px options, and passes axe-core while open", async () => {
    if (browser === undefined) {
      throw new Error("Browser failed to initialize");
    }

    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      colorScheme: "light",
    });
    const page = await context.newPage();

    // 1. Catalog page (/): typing 1+ chars opens autocomplete listbox, highlights matches, and filters grid
    await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
    const searchInput = page.locator("#recipe-search-input");
    await searchInput.fill("ban");

    await page.waitForSelector('#nav-search-results:not([hidden]) li[role="option"]');
    expect(await searchInput.getAttribute("aria-expanded")).toBe("true");
    expect(await page.locator("#nav-search-results mark.search-highlight").count()).toBeGreaterThan(
      0,
    );

    // ArrowDown highlights first option and updates aria-activedescendant
    await searchInput.press("ArrowDown");
    expect(await searchInput.getAttribute("aria-activedescendant")).toBe("search-opt-0");
    expect(await page.locator("#search-opt-0").getAttribute("aria-selected")).toBe("true");

    // Verify >= 44px touch height on all visible autocomplete options
    const undersizedOpts = await page.evaluate(() => {
      const bad: string[] = [];
      for (const el of document.querySelectorAll<HTMLElement>(
        '#nav-search-results li[role="option"]',
      )) {
        const rect = el.getBoundingClientRect();
        if (rect.height < 43.5 || rect.width < 43.5) {
          bad.push(`${el.id}: ${rect.width.toFixed(1)}x${rect.height.toFixed(1)}`);
        }
      }
      return bad;
    });
    expect(undersizedOpts).toEqual([]);

    // Run axe-core with autocomplete open & option active in both light and dark modes
    expect(formatViolations("/", "autocomplete-open-light", await runAxeOnPage(page))).toBe("");
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    expect(formatViolations("/", "autocomplete-open-dark", await runAxeOnPage(page))).toBe("");

    // First Escape closes popup without clearing typed query; second Escape clears query
    await searchInput.press("Escape");
    expect(await searchInput.getAttribute("aria-expanded")).toBe("false");
    expect(await searchInput.getAttribute("aria-activedescendant")).toBeNull();
    expect(await searchInput.inputValue()).toBe("ban");

    await searchInput.press("Escape");
    expect(await searchInput.inputValue()).toBe("");

    // 2. Recipe detail page (/recipes/waffles/): ingredient query surfaces matches and ArrowDown + Enter navigates
    await page.goto(`${baseUrl}/recipes/waffles/`, { waitUntil: "domcontentloaded" });
    const detailSearch = page.locator("#recipe-search-input");
    await detailSearch.fill("brigadeiro");
    await page.waitForSelector('#nav-search-results:not([hidden]) li[role="option"]');

    expect(
      formatViolations("/recipes/waffles/", "autocomplete-detail-open", await runAxeOnPage(page)),
    ).toBe("");

    await detailSearch.press("ArrowDown");
    await Promise.all([page.waitForURL("**/recipes/brigadeiros/"), detailSearch.press("Enter")]);
    expect(page.url()).toContain("/recipes/brigadeiros/");

    await context.close();
  }, 25_000);

  test("verifies zero-layout-shift image placeholders, clean root View Transitions, Speculation Rules JSON, Copy Ingredients, and persistent Kitchen Timers", async () => {
    if (browser === undefined) {
      throw new Error("Browser failed to initialize");
    }

    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      colorScheme: "light",
    });
    const page = await context.newPage();

    // 1. Hold back recipe WebP image delivery to prove placeholder frame holds exact dimensions with zero layout shift
    let releaseImage: (() => void) | undefined;
    const imageGate = new Promise<void>((res) => {
      releaseImage = res;
    });
    await page.route("**/recipes/spinach_pasta/*.webp", async (route) => {
      await imageGate;
      await route.continue();
    });

    await page.goto(`${baseUrl}/recipes/spinach_pasta/`, { waitUntil: "domcontentloaded" });

    // Before image bytes arrive: placeholder has full width & height, is NOT yet .is-loaded, and no flying vt-media-* exists
    const beforeLoad = await page.evaluate(() => {
      const placeholder = document.querySelector<HTMLElement>(".img-placeholder");
      const img = placeholder?.querySelector<HTMLImageElement>("img");
      const rect = placeholder?.getBoundingClientRect();
      const anyFlyingVt = document.querySelectorAll("[style*='view-transition-name']").length;
      const specScript =
        document.querySelector('script[type="speculationrules"]')?.textContent ?? "";
      const parsedSpec = JSON.parse(specScript) as { prefetch?: unknown[] };
      return {
        hasPlaceholder: placeholder !== null,
        isLoaded: placeholder?.classList.contains("is-loaded") ?? false,
        widthAttr: Number.parseInt(img?.getAttribute("width") ?? "0", 10),
        heightAttr: Number.parseInt(img?.getAttribute("height") ?? "0", 10),
        boxWidth: rect?.width ?? 0,
        boxHeight: rect?.height ?? 0,
        anyFlyingVt,
        prefetchRules: parsedSpec.prefetch?.length ?? 0,
      };
    });

    expect(beforeLoad.hasPlaceholder).toBe(true);
    expect(beforeLoad.isLoaded).toBe(false);
    expect(beforeLoad.widthAttr).toBeGreaterThan(100);
    expect(beforeLoad.heightAttr).toBeGreaterThan(100);
    expect(beforeLoad.boxWidth).toBeGreaterThan(200);
    expect(beforeLoad.boxHeight).toBeGreaterThan(120);
    expect(beforeLoad.anyFlyingVt).toBe(0);
    expect(beforeLoad.prefetchRules).toBe(1);

    // Release image response and verify zero bounding-box layout shift + smooth .is-loaded reveal
    releaseImage?.();
    await page.waitForSelector(".img-placeholder.is-loaded");
    const afterLoad = await page.evaluate(() => {
      const rect = document.querySelector<HTMLElement>(".img-placeholder")?.getBoundingClientRect();
      return {
        boxWidth: rect?.width ?? 0,
        boxHeight: rect?.height ?? 0,
      };
    });
    expect(Math.abs(afterLoad.boxWidth - beforeLoad.boxWidth)).toBeLessThanOrEqual(1);
    expect(Math.abs(afterLoad.boxHeight - beforeLoad.boxHeight)).toBeLessThanOrEqual(1);

    // 2. Visit /recipes/rice/: verify Copy Ingredients button and step timer chips
    await page.goto(`${baseUrl}/recipes/rice/`, { waitUntil: "domcontentloaded" });
    expect(await page.locator("#copy-ingredients-btn").isVisible()).toBe(true);

    const firstTimerChip = page.locator(".step-timer-chip").first();
    expect(await firstTimerChip.isVisible()).toBe(true);
    await firstTimerChip.click();

    // Dock opens without checking off any step checkbox, and passes axe-core in light and dark modes
    expect(await page.locator("#kitchen-timers-dock").isVisible()).toBe(true);
    expect(await page.locator("input.step-checkbox:checked").count()).toBe(0);
    expect(formatViolations("/recipes/rice/", "timers-dock-light", await runAxeOnPage(page))).toBe(
      "",
    );
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    expect(formatViolations("/recipes/rice/", "timers-dock-dark", await runAxeOnPage(page))).toBe(
      "",
    );

    // 3. Navigate back to /: active timer persists across pages via localStorage and can be paused/reset/minimized/dismissed cleanly
    await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
    expect(await page.locator("#kitchen-timers-dock").isVisible()).toBe(true);
    expect(await page.locator("#kitchen-timers-list .timer-card").count()).toBe(1);
    expect(await page.evaluate(() => document.body.classList.contains("has-active-timers"))).toBe(
      true,
    );

    // Focus preservation inside timer dock when toggling Pause/Resume & +1 min
    const toggleBtn = page.locator('button[data-timer-action="toggle"]').first();
    await toggleBtn.focus();
    await page.keyboard.press("Enter");
    expect(
      await page.evaluate(() => document.activeElement?.getAttribute("data-timer-action")),
    ).toBe("toggle");

    const resetTimerBtn = page.locator('button[data-timer-action="reset"]').first();
    await resetTimerBtn.click();
    expect(
      await page.evaluate(() => document.activeElement?.getAttribute("data-timer-action")),
    ).toBe("reset");

    // Minimize / Expand dock toggle
    const dockToggle = page.locator(".timers-dock-toggle");
    await dockToggle.click();
    expect(await dockToggle.getAttribute("aria-expanded")).toBe("false");
    expect(
      await page
        .locator("#kitchen-timers-dock")
        .evaluate((el) => el.classList.contains("is-minimized")),
    ).toBe(true);
    await dockToggle.click();
    expect(await dockToggle.getAttribute("aria-expanded")).toBe("true");

    await page.locator('button[data-timer-action="dismiss"]').click();
    expect(await page.locator("#kitchen-timers-dock").isHidden()).toBe(true);
    expect(await page.evaluate(() => document.body.classList.contains("has-active-timers"))).toBe(
      false,
    );

    // 4. Shareable URL query parameters (?scale=2&units=metric) restore state on load and update on button click
    await page.goto(`${baseUrl}/recipes/waffles/?scale=2&units=metric`, {
      waitUntil: "domcontentloaded",
    });
    expect(await page.locator('button[data-scale="2"]').getAttribute("aria-pressed")).toBe("true");
    expect(
      await page.locator('button[data-unit-system="metric"]').getAttribute("aria-pressed"),
    ).toBe("true");
    await page.click('button[data-scale="3"]');
    expect(page.url()).toContain("scale=3");
    expect(page.url()).toContain("units=metric");

    // 5. Custom 404 page recovers mistyped recipe slugs with fuzzy suggestions and passes axe-core
    await page.goto(`${baseUrl}/recipes/bananabread/`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#not-found-suggestions:not([hidden]) article.recipe-card");
    const suggestedTitles = (await page.locator("#not-found-grid").textContent()) ?? "";
    expect(suggestedTitles.toLowerCase()).toContain("banana");
    expect(
      formatViolations("/recipes/bananabread/ (404)", "fuzzy-recovery", await runAxeOnPage(page)),
    ).toBe("");

    // 6. Web Share Target (`/?source=share&text=...`) strips URLs, pre-fills search, and filters cards
    await page.goto(`${baseUrl}/?source=share&text=Spinach%20https%3A%2F%2Fexample.com`, {
      waitUntil: "networkidle",
    });
    expect(await page.locator("#recipe-search-input").inputValue()).toBe("Spinach");
    expect(await page.locator("article.recipe-card:not([hidden])").count()).toBeGreaterThan(0);

    await context.close();
  }, 30_000);

  test("verifies unclipped card focus ring, timer row sibling structure, dark/contrast no-JS styles, dock footer clearance, and checklist reset focus", async () => {
    if (browser === undefined) {
      throw new Error("Browser failed to initialize");
    }

    // 1. No-JS dark mode works automatically via prefers-color-scheme when data-theme is absent
    const noJsDarkContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      colorScheme: "dark",
      javaScriptEnabled: false,
    });
    const noJsDarkPage = await noJsDarkContext.newPage();
    await noJsDarkPage.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
    const darkNoJsInfo = await noJsDarkPage.evaluate(() => ({
      dataTheme: document.documentElement.getAttribute("data-theme"),
      bg: getComputedStyle(document.documentElement).backgroundColor,
    }));
    expect(darkNoJsInfo.dataTheme).toBeNull();
    expect(darkNoJsInfo.bg).toBe("rgb(22, 20, 18)");
    await noJsDarkContext.close();

    // 2. Card focus ring not clipped + prefers-contrast: more wins in dark mode
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      colorScheme: "dark",
      contrast: "more",
    });
    const page = await context.newPage();
    await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });

    const cardOverflowAndContrast = await page.evaluate(() => {
      const card = document.querySelector<HTMLElement>(".recipe-card");
      const rootStyle = getComputedStyle(document.documentElement);
      return {
        cardOverflow: card !== null ? getComputedStyle(card).overflow : "",
        textPrimary: rootStyle.getPropertyValue("--text-primary").trim(),
        textMuted: rootStyle.getPropertyValue("--text-muted").trim(),
      };
    });
    expect(cardOverflowAndContrast.cardOverflow).not.toBe("hidden");
    expect(cardOverflowAndContrast.textMuted).toBe(cardOverflowAndContrast.textPrimary);

    // 3. .step-timer-row is a sibling (not descendant) of .step-text & #reset-checks-btn preserves focus
    await page.goto(`${baseUrl}/recipes/rice/`, { waitUntil: "domcontentloaded" });
    const timerDomCheck = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll<HTMLElement>(".step-timer-row"));
      const nestedInsideStepText = rows.some((row) => row.closest(".step-text") !== null);
      const firstOl = document.querySelector<HTMLOListElement>("ol.instruction-list");
      return {
        rowCount: rows.length,
        nestedInsideStepText,
        olStart: firstOl?.start ?? 1,
        counterVar: firstOl?.style.getPropertyValue("--step-counter-start") ?? "",
      };
    });
    expect(timerDomCheck.rowCount).toBeGreaterThan(0);
    expect(timerDomCheck.nestedInsideStepText).toBe(false);
    if (timerDomCheck.olStart === 0) {
      expect(timerDomCheck.counterVar).toBe("-1");
    }

    const firstCb = page.locator("input.step-checkbox").first();
    await firstCb.check();
    const resetBtn = page.locator("#reset-checks-btn");
    expect(await resetBtn.isVisible()).toBe(true);
    await resetBtn.focus();
    await page.keyboard.press("Enter");
    expect(await resetBtn.isHidden()).toBe(true);
    const activeAfterReset = await page.evaluate(() => document.activeElement?.tagName ?? "BODY");
    expect(activeAfterReset).not.toBe("BODY");

    // 4. .timers-dock never occludes footer theme switcher at bottom of page (1280x900 & 390x844)
    await page.locator(".step-timer-chip").first().click();
    for (const vp of [
      { width: 1280, height: 900 },
      { width: 390, height: 844 },
    ] as const) {
      await page.setViewportSize(vp);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(80);
      const footerClearance = await page.evaluate(() => {
        const dock = document.getElementById("kitchen-timers-dock");
        const themeGroup = document.querySelector<HTMLElement>(".theme-switcher");
        if (dock === null || themeGroup === null) {
          return { overlaps: true, hasClass: false };
        }
        const dockRect = dock.getBoundingClientRect();
        const themeRect = themeGroup.getBoundingClientRect();
        const overlaps =
          dockRect.left < themeRect.right &&
          dockRect.right > themeRect.left &&
          dockRect.top < themeRect.bottom &&
          dockRect.bottom > themeRect.top;
        return {
          overlaps,
          hasClass: document.body.classList.contains("has-active-timers"),
        };
      });
      expect(footerClearance.hasClass).toBe(true);
      expect(footerClearance.overlaps).toBe(false);
    }

    await context.close();
  }, 25_000);
});
