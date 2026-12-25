import { setupChecklists } from "./checklists.ts";
import {
  registerServiceWorker,
  setupImagePlaceholders,
  setupLanguageMemory,
  setupOfflineBanner,
  setupRelatedAppDetection,
  setupStickyOffsets,
  setupThemeSelector,
} from "./dom.ts";
import { hydrateOfflineShellIfNeeded, setupNotFoundRecovery } from "./offline.ts";
import { setupCatalogSearchAndFilters } from "./search.ts";
import { setupShareAndPrint, setupWakeLock } from "./share.ts";
import { setupKitchenTimers } from "./timers.ts";
import { setupCopyIngredients, setupRecipeKitchenControls } from "./units-scale.ts";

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
  setupChecklists(locale);
  setupCopyIngredients(locale);
  setupWakeLock();
  setupKitchenTimers(locale);
  setupCatalogSearchAndFilters(locale);
  setupStickyOffsets();
}

void init();
