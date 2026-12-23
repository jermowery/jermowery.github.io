export const LOCALES = ["en", "de", "pt-BR"] as const;

export type Locale = (typeof LOCALES)[number];

export type UnitSystem = "original" | "us" | "metric";

export type TempUnit = "original" | "F" | "C";

export type TranslationStatus = "human" | "auto" | "fallback";

export type CanonicalUnit =
  | "tsp"
  | "tbsp"
  | "fl_oz"
  | "cup"
  | "pint"
  | "quart"
  | "liter"
  | "ml"
  | "g"
  | "kg"
  | "oz"
  | "lb"
  | "stick"
  | "can_condensed_milk"
  | "packet_vanilla_sugar"
  | "pinch"
  | "dash"
  | "clove";

export interface RecipeFrontmatter {
  readonly title: string;
  readonly author?: string;
  readonly date?: string;
  readonly description?: string;
  readonly servings?: number;
  readonly tags: readonly string[];
  readonly images: readonly string[];
  readonly featuredImage?: string;
  readonly translationStatus: TranslationStatus;
  readonly translatedFrom?: Locale;
  readonly sourceBodyHash?: string;
  readonly aiBodyHash?: string;
}

export interface IngredientToken {
  readonly minQty: number;
  readonly maxQty?: number;
  readonly unit?: CanonicalUnit;
  readonly rawUnitText?: string;
  readonly itemText: string;
  readonly parentheticalAlt?: string;
  readonly rawPrefix: string;
  readonly rawMatchedText: string;
  readonly rawRemainder: string;
}

export interface OfflineRecipeEntry {
  readonly slug: string;
  readonly locale: Locale;
  readonly url: string;
  readonly title: string;
  readonly author?: string;
  readonly date?: string;
  readonly description: string;
  readonly servings?: number;
  readonly tags: readonly string[];
  readonly heroImage?: string;
  readonly translationStatus: TranslationStatus;
  readonly translatedFrom?: Locale;
  readonly htmlBody: string;
  readonly searchText: string;
  readonly editUrl: string;
}

export interface OfflineRecipeBundle {
  readonly buildHash: string;
  readonly generatedAt: string;
  readonly recipes: readonly OfflineRecipeEntry[];
}
