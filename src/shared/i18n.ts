import type { Locale } from "./types.ts";

export interface UiStrings {
  readonly siteTitle: string;
  readonly siteTagline: string;
  readonly htmlLang: string;
  readonly ogLocale: string;
  readonly routePrefix: string;
  readonly searchPlaceholder: string;
  readonly searchClear: string;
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
  readonly tempLabel: string;
  readonly tempOriginal: string;
  readonly wakeLockLabel: string;
  readonly wakeLockActive: string;
  readonly resetChecks: string;
  readonly shareRecipe: string;
  readonly shareCopied: string;
  readonly printRecipe: string;
  readonly editOnGithub: string;
  readonly autoTranslatedNotice: (fromName: string) => string;
  readonly fallbackLanguageNotice: (fromName: string) => string;
  readonly improveTranslation: string;
  readonly offlineNotice: string;
  readonly convertedFromTooltip: (original: string) => string;
  readonly backToAllRecipes: string;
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
    searchPlaceholder: "Search recipes, ingredients, or authors...",
    searchClear: "Clear search",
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
    tempLabel: "Oven",
    tempOriginal: "Auto",
    wakeLockLabel: "Keep Awake",
    wakeLockActive: "Screen Awake",
    resetChecks: "Clear checks",
    shareRecipe: "Share",
    shareCopied: "Link copied",
    printRecipe: "Print",
    editOnGithub: "Edit on GitHub",
    autoTranslatedNotice: (from) => `Automatically translated from ${from}.`,
    fallbackLanguageNotice: (from) => `Shown in original ${from}.`,
    improveTranslation: "Improve translation on GitHub",
    offlineNotice: "Offline mode — showing saved cookbook copy",
    convertedFromTooltip: (orig) => `Approx. converted from ${orig}`,
    backToAllRecipes: "All recipes",
    languageNames: LANGUAGE_NAMES_EN,
  },
  de: {
    siteTitle: "mowery.dev Rezepte",
    siteTagline: "Rezeptsammlung von Familie und Freunden",
    htmlLang: "de",
    ogLocale: "de_DE",
    routePrefix: "/de",
    searchPlaceholder: "Rezepte, Zutaten oder Autoren suchen...",
    searchClear: "Suche löschen",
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
    tempLabel: "Ofen",
    tempOriginal: "Auto",
    wakeLockLabel: "Display wach",
    wakeLockActive: "Display aktiv",
    resetChecks: "Haken löschen",
    shareRecipe: "Teilen",
    shareCopied: "Link kopiert",
    printRecipe: "Drucken",
    editOnGithub: "Auf GitHub bearbeiten",
    autoTranslatedNotice: (from) => `Automatisch aus dem ${from}en übersetzt.`,
    fallbackLanguageNotice: (from) => `Im Original (${from}) angezeigt.`,
    improveTranslation: "Übersetzung auf GitHub verbessern",
    offlineNotice: "Offline-Modus — gespeicherte Kopie",
    convertedFromTooltip: (orig) => `Ca. umgerechnet von ${orig}`,
    backToAllRecipes: "Alle Rezepte",
    languageNames: LANGUAGE_NAMES_DE,
  },
  "pt-BR": {
    siteTitle: "mowery.dev Receitas",
    siteTagline: "Coleção de receitas da família e amigos",
    htmlLang: "pt-BR",
    ogLocale: "pt_BR",
    routePrefix: "/pt-br",
    searchPlaceholder: "Buscar receitas, ingredientes ou autores...",
    searchClear: "Limpar busca",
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
    tempLabel: "Forno",
    tempOriginal: "Auto",
    wakeLockLabel: "Tela acesa",
    wakeLockActive: "Tela ativa",
    resetChecks: "Limpar marcações",
    shareRecipe: "Compartilhar",
    shareCopied: "Link copiado",
    printRecipe: "Imprimir",
    editOnGithub: "Editar no GitHub",
    autoTranslatedNotice: (from) => `Traduzido automaticamente do ${from}.`,
    fallbackLanguageNotice: (from) => `Exibido no original em ${from}.`,
    improveTranslation: "Melhorar tradução no GitHub",
    offlineNotice: "Modo offline — exibindo cópia salva",
    convertedFromTooltip: (orig) => `Convertido aprox. de ${orig}`,
    backToAllRecipes: "Todas as receitas",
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
