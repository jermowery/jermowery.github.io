import type { Locale, TempUnit, UnitSystem } from "./types.ts";

export interface UiStrings {
  readonly siteTitle: string;
  readonly siteTagline: string;
  readonly htmlLang: string;
  readonly ogLocale: string;
  readonly routePrefix: string;
  readonly skipToMain: string;
  readonly opensInNewTab: string;
  readonly languageNavLabel: string;
  readonly categoryNavLabel: string;
  readonly kitchenControlsLabel: string;
  readonly themeGroupLabel: string;
  readonly themeSystem: string;
  readonly themeLight: string;
  readonly themeDark: string;
  readonly themeStatusAnnouncement: (modeLabel: string) => string;
  readonly searchPlaceholder: string;
  readonly searchSubmit: string;
  readonly searchClear: string;
  readonly searchSuggestionsLabel: string;
  readonly searchSuggestionsCount: (count: number) => string;
  readonly searchCategoryBadge: string;
  readonly searchIngredientMatchHint: string;
  readonly noSearchResults: string;
  readonly addRecipe: string;
  readonly allRecipes: string;
  readonly recipesCount: (count: number) => string;
  readonly byAuthor: (author: string) => string;
  readonly scaleLabel: string;
  readonly servingsLabel: string;
  readonly unitsLabel: string;
  readonly unitOriginal: string;
  readonly unitUs: string;
  readonly unitMetric: string;
  readonly unitSystemNames: Readonly<Record<UnitSystem, string>>;
  readonly tempLabel: string;
  readonly tempOriginal: string;
  readonly tempUnitChanged: (unit: TempUnit) => string;
  readonly clearTagFilter: string;
  readonly wakeLockLabel: string;
  readonly copyIngredients: string;
  readonly ingredientsCopied: string;
  readonly resetChecks: string;
  readonly timersHeading: string;
  readonly startTimerLabel: (durationLabel: string) => string;
  readonly timerPause: string;
  readonly timerResume: string;
  readonly timerReset: string;
  readonly timerMinimize: string;
  readonly timerExpand: string;
  readonly timerAddMinute: string;
  readonly timerAddMinuteLabel: string;
  readonly timerDismissLabel: (label: string) => string;
  readonly timerDoneNotice: (label: string) => string;
  readonly shareRecipe: string;
  readonly shareCopied: string;
  readonly printRecipe: string;
  readonly editOnGithub: string;
  readonly autoTranslatedNotice: (fromName: string) => string;
  readonly fallbackLanguageNotice: (fromName: string) => string;
  readonly improveTranslation: string;
  readonly offlineNotice: string;
  readonly backToAllRecipes: string;
  readonly notFoundTitle: string;
  readonly notFoundBody: string;
  readonly notFoundSuggestionsHeading: string;
  readonly privacyNavLabel: string;
  readonly privacyTitle: string;
  readonly privacyUpdated: string;
  readonly privacySummary: string;
  readonly privacySections: ReadonlyArray<{ readonly heading: string; readonly body: string }>;
  readonly privacyContactLabel: string;
  readonly manifestShortName: string;
  readonly manifestDescription: string;
  readonly playStoreFooterLabel: string;
  readonly manifestScreenshotLabels: {
    readonly catalogPhone: string;
    readonly scalingPhone: string;
    readonly catalogWide: string;
    readonly recipeWide: string;
  };
  readonly languageNames: Readonly<Record<Locale, string>>;
}

const LANGUAGE_NAMES_EN: Readonly<Record<Locale, string>> = {
  en: "English",
  de: "German",
  "pt-BR": "Portuguese",
};

const LANGUAGE_NAMES_DE: Readonly<Record<Locale, string>> = {
  en: "Englisch",
  de: "Deutsch",
  "pt-BR": "Portugiesisch",
};

const LANGUAGE_NAMES_PT: Readonly<Record<Locale, string>> = {
  en: "Inglês",
  de: "Alemão",
  "pt-BR": "Português",
};

export const UI_STRINGS: Readonly<Record<Locale, UiStrings>> = {
  en: {
    siteTitle: "mowery.dev Recipes",
    siteTagline: "Family and friends recipe collection",
    htmlLang: "en",
    ogLocale: "en_US",
    routePrefix: "",
    skipToMain: "Skip to main content",
    opensInNewTab: "opens in a new tab",
    languageNavLabel: "Language",
    categoryNavLabel: "Recipe categories",
    kitchenControlsLabel: "Recipe scaling and unit controls",
    themeGroupLabel: "Color theme",
    themeSystem: "System",
    themeLight: "Light",
    themeDark: "Dark",
    themeStatusAnnouncement: (mode) => `Color theme set to ${mode}.`,
    searchPlaceholder: "Search recipes...",
    searchSubmit: "Search",
    searchClear: "Clear search",
    searchSuggestionsLabel: "Search suggestions",
    searchSuggestionsCount: (n) =>
      n === 1 ? "1 suggestion available." : `${n} suggestions available.`,
    searchCategoryBadge: "Category",
    searchIngredientMatchHint: "Matches ingredients or steps",
    noSearchResults: "No matching recipes found.",
    addRecipe: "+ Add Recipe",
    allRecipes: "All",
    recipesCount: (n) => (n === 1 ? "1 recipe" : `${n} recipes`),
    byAuthor: (author) => `By ${author}`,
    scaleLabel: "Scale",
    servingsLabel: "Servings",
    unitsLabel: "Units",
    unitOriginal: "As Written",
    unitUs: "US",
    unitMetric: "Metric",
    unitSystemNames: {
      original: "As Written",
      us: "US",
      metric: "Metric",
    },
    tempLabel: "Oven",
    tempOriginal: "Auto",
    tempUnitChanged: (unit) =>
      unit === "F"
        ? "Oven temperatures set to °F."
        : unit === "C"
          ? "Oven temperatures set to °C."
          : "Oven temperatures set to original.",
    clearTagFilter: "Clear category filter",
    wakeLockLabel: "Keep Awake",
    copyIngredients: "Copy ingredients",
    ingredientsCopied: "Ingredients copied to clipboard.",
    resetChecks: "Clear checks",
    timersHeading: "Kitchen timers",
    startTimerLabel: (d) => `Start ${d} timer`,
    timerPause: "Pause",
    timerResume: "Resume",
    timerReset: "Reset",
    timerMinimize: "Minimize timers",
    timerExpand: "Expand timers",
    timerAddMinute: "+1 min",
    timerAddMinuteLabel: "Add 1 minute",
    timerDismissLabel: (label) => `Dismiss ${label} timer`,
    timerDoneNotice: (label) => `Timer finished: ${label}.`,
    shareRecipe: "Share",
    shareCopied: "Link copied",
    printRecipe: "Print",
    editOnGithub: "Edit on GitHub",
    autoTranslatedNotice: (from) => `Automatically translated from ${from}.`,
    fallbackLanguageNotice: (from) => `Shown in original ${from}.`,
    improveTranslation: "Improve translation on GitHub",
    offlineNotice: "Offline mode — showing saved cookbook copy",
    backToAllRecipes: "All recipes",
    notFoundTitle: "Page not found",
    notFoundBody:
      "We couldn't find a recipe at that address. Search above or check the closest matches below.",
    notFoundSuggestionsHeading: "Closest matching recipes",
    privacyNavLabel: "Privacy",
    privacyTitle: "Privacy Policy",
    privacyUpdated: "Last updated: December 2026",
    privacySummary:
      "Recipes (mowery.dev and the dev.mowery.recipes Android app) collects zero personal data. There are no accounts, no ads, no cookies, no analytics, and no tracking.",
    privacySections: [
      {
        heading: "Zero Data Collection & No Tracking",
        body: "Neither the website nor the Android app collects, sells, or shares personal information. We do not embed Google Analytics, advertising SDKs, telemetry, or third-party tracking scripts.",
      },
      {
        heading: "Local Device Storage Only",
        body: "Preferences such as your color theme, serving scale, unit system, checked ingredients, active kitchen timers, and the offline recipe cache are stored strictly on your device using standard browser storage (localStorage, sessionStorage, and Cache Storage). That data never leaves your device.",
      },
      {
        heading: "Optional Recipe Contributions via GitHub",
        body: "Choosing Add Recipe or Edit on GitHub opens GitHub in your browser. Any public recipe issue or pull request you submit there is governed by GitHub's privacy policy. The Recipes app itself has no login or account system.",
      },
      {
        heading: "Contact",
        body: "If you have questions about this policy, open an issue in the public repository:",
      },
    ],
    privacyContactLabel: "mowery.dev Issues on GitHub",
    manifestShortName: "Recipes",
    manifestDescription:
      "Family and friends recipe collection with offline support, scaling, kitchen timers, and unit conversions",
    playStoreFooterLabel: "Google Play",
    manifestScreenshotLabels: {
      catalogPhone: "Browse, search, and filter family recipes on phone",
      scalingPhone: "Scale servings and convert units while cooking",
      catalogWide: "Browse the offline cookbook on tablet and desktop",
      recipeWide: "Two-column recipe view with timers and checkboxes",
    },
    languageNames: LANGUAGE_NAMES_EN,
  },
  de: {
    siteTitle: "mowery.dev Rezepte",
    siteTagline: "Rezeptsammlung von Familie und Freunden",
    htmlLang: "de",
    ogLocale: "de_DE",
    routePrefix: "/de",
    skipToMain: "Zum Hauptinhalt springen",
    opensInNewTab: "öffnet in einem neuen Tab",
    languageNavLabel: "Sprache",
    categoryNavLabel: "Rezeptkategorien",
    kitchenControlsLabel: "Mengen- und Einheitensteuerung",
    themeGroupLabel: "Farbschema",
    themeSystem: "System",
    themeLight: "Hell",
    themeDark: "Dunkel",
    themeStatusAnnouncement: (mode) => `Farbschema auf ${mode} gesetzt.`,
    searchPlaceholder: "Rezepte suchen...",
    searchSubmit: "Suchen",
    searchClear: "Suche löschen",
    searchSuggestionsLabel: "Suchvorschläge",
    searchSuggestionsCount: (n) =>
      n === 1 ? "1 Vorschlag verfügbar." : `${n} Vorschläge verfügbar.`,
    searchCategoryBadge: "Kategorie",
    searchIngredientMatchHint: "Treffer in Zutaten oder Zubereitung",
    noSearchResults: "Keine passenden Rezepte gefunden.",
    addRecipe: "+ Rezept hinzufügen",
    allRecipes: "Alle",
    recipesCount: (n) => (n === 1 ? "1 Rezept" : `${n} Rezepte`),
    byAuthor: (author) => `Von ${author}`,
    scaleLabel: "Menge",
    servingsLabel: "Portionen",
    unitsLabel: "Einheiten",
    unitOriginal: "Original",
    unitUs: "US",
    unitMetric: "Metrisch",
    unitSystemNames: {
      original: "Original",
      us: "US",
      metric: "Metrisch",
    },
    tempLabel: "Ofen",
    tempOriginal: "Auto",
    tempUnitChanged: (unit) =>
      unit === "F"
        ? "Ofentemperaturen auf °F gesetzt."
        : unit === "C"
          ? "Ofentemperaturen auf °C gesetzt."
          : "Ofentemperaturen auf Original gesetzt.",
    clearTagFilter: "Kategoriefilter löschen",
    wakeLockLabel: "Display wach",
    copyIngredients: "Zutaten kopieren",
    ingredientsCopied: "Zutaten in die Zwischenablage kopiert.",
    resetChecks: "Haken löschen",
    timersHeading: "Küchentimer",
    startTimerLabel: (d) => `Timer für ${d} starten`,
    timerPause: "Pause",
    timerResume: "Weiter",
    timerReset: "Zurücksetzen",
    timerMinimize: "Timer minimieren",
    timerExpand: "Timer erweitern",
    timerAddMinute: "+1 Min.",
    timerAddMinuteLabel: "1 Minute hinzufügen",
    timerDismissLabel: (label) => `Timer ${label} schließen`,
    timerDoneNotice: (label) => `Timer abgelaufen: ${label}.`,
    shareRecipe: "Teilen",
    shareCopied: "Link kopiert",
    printRecipe: "Drucken",
    editOnGithub: "Auf GitHub bearbeiten",
    autoTranslatedNotice: (from) => `Automatisch aus dem ${from}en übersetzt.`,
    fallbackLanguageNotice: (from) => `Im Original (${from}) angezeigt.`,
    improveTranslation: "Übersetzung auf GitHub verbessern",
    offlineNotice: "Offline-Modus — gespeicherte Kopie",
    backToAllRecipes: "Alle Rezepte",
    notFoundTitle: "Seite nicht gefunden",
    notFoundBody:
      "Unter dieser Adresse wurde kein Rezept gefunden. Nutze die Suche oben oder schau dir ähnliche Rezepte unten an.",
    notFoundSuggestionsHeading: "Ähnliche Rezepte",
    privacyNavLabel: "Datenschutz",
    privacyTitle: "Datenschutzerklärung",
    privacyUpdated: "Stand: Dezember 2026",
    privacySummary:
      "Recipes (mowery.dev und die Android-App dev.mowery.recipes) erhebt keinerlei personenbezogene Daten. Es gibt keine Benutzerkonten, keine Werbung, keine Cookies, keine Analyse-Tools und kein Tracking.",
    privacySections: [
      {
        heading: "Keine Datenerhebung & kein Tracking",
        body: "Weder die Website noch die Android-App erheben, verkaufen oder teilen personenbezogene Daten. Es werden weder Google Analytics noch Werbe-SDKs, Telemetrie oder Tracker von Drittanbietern eingebunden.",
      },
      {
        heading: "Ausschließlich lokale Speicherung",
        body: "Einstellungen wie Farbschema, Portionsfaktor, Einheitensystem, abgehakte Zutaten, aktive Küchentimer und der Offline-Rezeptcache werden ausschließlich lokal auf deinem Gerät (localStorage, sessionStorage und Cache Storage) gespeichert und niemals übertragen.",
      },
      {
        heading: "Optionale Rezeptbeiträge über GitHub",
        body: "Über „Rezept hinzufügen“ oder „Auf GitHub bearbeiten“ wird GitHub in deinem Browser geöffnet. Öffentliche Issues oder Pull Requests unterliegen der Datenschutzerklärung von GitHub. Die App selbst besitzt kein Konto-System.",
      },
      {
        heading: "Kontakt",
        body: "Bei Fragen zu dieser Datenschutzerklärung erstelle bitte ein Issue im öffentlichen Repository:",
      },
    ],
    privacyContactLabel: "mowery.dev Issues auf GitHub",
    manifestShortName: "Rezepte",
    manifestDescription:
      "Rezeptsammlung von Familie und Freunden mit Offline-Modus, Mengenrechner, Küchentimern und Einheitenumrechnung",
    playStoreFooterLabel: "Google Play",
    manifestScreenshotLabels: {
      catalogPhone: "Familienrezepte auf dem Smartphone durchsuchen und filtern",
      scalingPhone: "Portionen skalieren und Einheiten beim Kochen umrechnen",
      catalogWide: "Offline-Kochbuch auf Tablet und Desktop durchstöbern",
      recipeWide: "Zweispaltige Rezeptansicht mit Timern und Checklisten",
    },
    languageNames: LANGUAGE_NAMES_DE,
  },
  "pt-BR": {
    siteTitle: "mowery.dev Receitas",
    siteTagline: "Coleção de receitas da família e amigos",
    htmlLang: "pt-BR",
    ogLocale: "pt_BR",
    routePrefix: "/pt-br",
    skipToMain: "Pular para o conteúdo principal",
    opensInNewTab: "abre em uma nova aba",
    languageNavLabel: "Idioma",
    categoryNavLabel: "Categorias de receitas",
    kitchenControlsLabel: "Controles de porções e unidades",
    themeGroupLabel: "Tema de cores",
    themeSystem: "Sistema",
    themeLight: "Claro",
    themeDark: "Escuro",
    themeStatusAnnouncement: (mode) => `Tema de cores definido para ${mode}.`,
    searchPlaceholder: "Buscar receitas...",
    searchSubmit: "Buscar",
    searchClear: "Limpar busca",
    searchSuggestionsLabel: "Sugestões de busca",
    searchSuggestionsCount: (n) =>
      n === 1 ? "1 sugestão disponível." : `${n} sugestões disponíveis.`,
    searchCategoryBadge: "Categoria",
    searchIngredientMatchHint: "Encontrado nos ingredientes ou preparo",
    noSearchResults: "Nenhuma receita encontrada.",
    addRecipe: "+ Adicionar Receita",
    allRecipes: "Todas",
    recipesCount: (n) => (n === 1 ? "1 receita" : `${n} receitas`),
    byAuthor: (author) => `Por ${author}`,
    scaleLabel: "Escala",
    servingsLabel: "Porções",
    unitsLabel: "Unidades",
    unitOriginal: "Original",
    unitUs: "EUA",
    unitMetric: "Métrico",
    unitSystemNames: {
      original: "Original",
      us: "EUA",
      metric: "Métrico",
    },
    tempLabel: "Forno",
    tempOriginal: "Auto",
    tempUnitChanged: (unit) =>
      unit === "F"
        ? "Temperaturas do forno em °F."
        : unit === "C"
          ? "Temperaturas do forno em °C."
          : "Temperaturas do forno no original.",
    clearTagFilter: "Limpar filtro de categoria",
    wakeLockLabel: "Tela acesa",
    copyIngredients: "Copiar ingredientes",
    ingredientsCopied: "Ingredientes copiados para a área de transferência.",
    resetChecks: "Limpar marcações",
    timersHeading: "Timers de cozinha",
    startTimerLabel: (d) => `Iniciar timer de ${d}`,
    timerPause: "Pausar",
    timerResume: "Retomar",
    timerReset: "Reiniciar",
    timerMinimize: "Minimizar timers",
    timerExpand: "Expandir timers",
    timerAddMinute: "+1 min",
    timerAddMinuteLabel: "Adicionar 1 minuto",
    timerDismissLabel: (label) => `Fechar timer ${label}`,
    timerDoneNotice: (label) => `Timer concluído: ${label}.`,
    shareRecipe: "Compartilhar",
    shareCopied: "Link copiado",
    printRecipe: "Imprimir",
    editOnGithub: "Editar no GitHub",
    autoTranslatedNotice: (from) => `Traduzido automaticamente do ${from}.`,
    fallbackLanguageNotice: (from) => `Exibido no original em ${from}.`,
    improveTranslation: "Melhorar tradução no GitHub",
    offlineNotice: "Modo offline — exibindo cópia salva",
    backToAllRecipes: "Todas as receitas",
    notFoundTitle: "Página não encontrada",
    notFoundBody:
      "Não encontramos nenhuma receita neste endereço. Use a busca acima ou veja receitas parecidas abaixo.",
    notFoundSuggestionsHeading: "Receitas parecidas",
    privacyNavLabel: "Privacidade",
    privacyTitle: "Política de Privacidade",
    privacyUpdated: "Última atualização: dezembro de 2026",
    privacySummary:
      "O Recipes (mowery.dev e o aplicativo Android dev.mowery.recipes) não coleta nenhum dado pessoal. Não há contas, anúncios, cookies, ferramentas de análise ou rastreamento.",
    privacySections: [
      {
        heading: "Zero Coleta de Dados e Sem Rastreamento",
        body: "Nem o site nem o aplicativo Android coletam, vendem ou compartilham informações pessoais. Não incluímos Google Analytics, SDKs de anúncios, telemetria ou scripts de rastreamento de terceiros.",
      },
      {
        heading: "Armazenamento Apenas Local no Dispositivo",
        body: "Preferências como tema de cores, escala de porções, sistema de unidades, ingredientes marcados, timers de cozinha ativos e o cache offline de receitas ficam salvos exclusivamente no seu dispositivo (localStorage, sessionStorage e Cache Storage) e nunca são enviados para nenhum servidor.",
      },
      {
        heading: "Contribuições Opcionais via GitHub",
        body: "Ao escolher Adicionar Receita ou Editar no GitHub, o GitHub é aberto no navegador. Qualquer issue ou pull request público enviado segue a política de privacidade do GitHub. O aplicativo não possui login nem cadastro.",
      },
      {
        heading: "Contato",
        body: "Se tiver dúvidas sobre esta política, abra uma issue no repositório público:",
      },
    ],
    privacyContactLabel: "Issues do mowery.dev no GitHub",
    manifestShortName: "Receitas",
    manifestDescription:
      "Coleção de receitas da família e amigos com modo offline, ajuste de porções, timers de cozinha e conversão de unidades",
    playStoreFooterLabel: "Google Play",
    manifestScreenshotLabels: {
      catalogPhone: "Explore, busque e filtre receitas da família no celular",
      scalingPhone: "Ajuste porções e converta unidades enquanto cozinha",
      catalogWide: "Navegue pelo livro de receitas offline no tablet e desktop",
      recipeWide: "Receita em duas colunas com timers e lista marcável",
    },
    languageNames: LANGUAGE_NAMES_PT,
  },
};

export function localePrefix(locale: Locale): string {
  return UI_STRINGS[locale].routePrefix;
}

export function recipeUrl(slug: string, locale: Locale): string {
  return `${localePrefix(locale)}/recipes/${slug}/`;
}

export function homeUrl(locale: Locale): string {
  const prefix = localePrefix(locale);
  return prefix === "" ? "/" : `${prefix}/`;
}

export function tagUrl(tagSlug: string, locale: Locale): string {
  return `${localePrefix(locale)}/tags/${tagSlug}/`;
}

export function privacyUrl(locale: Locale): string {
  return `${localePrefix(locale)}/privacy/`;
}

export function manifestUrl(locale: Locale): string {
  return `${localePrefix(locale)}/manifest.webmanifest`;
}

export function slugifyTag(tag: string): string {
  return tag
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function normalizeSearchText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "");
}

const TAG_LABELS: Readonly<Record<Locale, Readonly<Record<string, string>>>> = {
  en: {
    bread: "bread",
    breakfast: "breakfast",
    cookies: "cookies",
    dessert: "dessert",
    dinner: "dinner",
    drink: "drink",
    family: "family",
    lunch: "lunch",
    pasta: "pasta",
    pie: "pie",
    sauce: "sauce",
    snack: "snack",
    soup: "soup",
    stollen: "stollen",
    unfinished: "unfinished",
    zucchini: "zucchini",
  },
  de: {
    bread: "Brot",
    breakfast: "Frühstück",
    cookies: "Kekse",
    dessert: "Dessert",
    dinner: "Abendessen",
    drink: "Getränk",
    family: "Familie",
    lunch: "Mittagessen",
    pasta: "Pasta",
    pie: "Kuchen",
    sauce: "Soße",
    snack: "Snack",
    soup: "Suppe",
    stollen: "Stollen",
    unfinished: "Unfertig",
    zucchini: "Zucchini",
  },
  "pt-BR": {
    bread: "Pão",
    breakfast: "Café da manhã",
    cookies: "Biscoitos",
    dessert: "Sobremesa",
    dinner: "Jantar",
    drink: "Bebida",
    family: "Família",
    lunch: "Almoço",
    pasta: "Massa",
    pie: "Torta",
    sauce: "Molho",
    snack: "Lanche",
    soup: "Sopa",
    stollen: "Stollen",
    unfinished: "Em andamento",
    zucchini: "Abobrinha",
  },
};

export function localizeTagLabel(tag: string, locale: Locale): string {
  const key = slugifyTag(tag);
  return TAG_LABELS[locale][key] ?? tag;
}
