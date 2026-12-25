import { join, resolve } from "node:path";
import { ingestRecipeIssue } from "../src/sync/issue.ts";
import { healRecipesDirectory } from "../src/sync/media.ts";
import { translateRecipes } from "../src/sync/translate.ts";

export type {
  FrontmatterRecord,
  ParsedRecipeMarkdown,
} from "../src/sync/yaml.ts";
export {
  MAX_RECIPE_SLUG_LENGTH,
  hashMarkdownBody,
  hashRecipeContent,
  matchesRecipeContentHash,
  parseAndHealRecipeMarkdown,
  parseLocaleInput,
  serializeRecipeMarkdown,
  sha256Hex,
  slugifyRecipeTitle,
  titleCaseFromSlug,
} from "../src/sync/yaml.ts";

export type {
  DetectedImageFormat,
  DownloadedImage,
  DownloadImageOptions,
  FetchLike,
  HealSummary,
  LookupAddress,
  LookupLike,
  SpawnSyncLike,
  ValidatedImageExt,
  ValidateImageUrlOptions,
} from "../src/sync/media.ts";
export {
  buildFfmpegArgs,
  chooseAvailableWebpFilename,
  convertImageToWebp,
  DEFAULT_ALLOWED_IMAGE_HOSTS,
  detectImageFormatFromBytes,
  downloadValidatedImage,
  healRecipesDirectory,
  IMAGE_DOWNLOAD_TIMEOUT_MS,
  isPrivateOrReservedIp,
  MAX_IMAGE_DOWNLOAD_BYTES,
  MAX_IMAGE_REDIRECTS,
  MAX_IMAGES_PER_RECIPE,
  readResponseBytesWithLimit,
  validateImageDownloadUrl,
} from "../src/sync/media.ts";

export type {
  IngestIssueOptions,
  IngestIssueResult,
} from "../src/sync/issue.ts";
export {
  formatIngredientsMarkdown,
  formatInstructionsMarkdown,
  ingestRecipeIssue,
  isSafeMarkdownUrl,
  neutralizeHugoShortcodeTokens,
  parseIssueFormSections,
  parseServingsInput,
  sanitizeMarkdownHtmlAndUrls,
  sanitizeMarkdownImageAlt,
  sanitizeSingleLineText,
} from "../src/sync/issue.ts";

export type {
  RecipeTranslatorFn,
  TranslateRecipesOptions,
  TranslateSummary,
  TranslationPayload,
  TranslationRequest,
} from "../src/sync/translate.ts";
export { translateRecipes } from "../src/sync/translate.ts";

interface CliArgs {
  readonly recipesRoot: string;
  readonly noTranslate: boolean;
}

function parseCliArgs(argv: readonly string[]): CliArgs {
  let recipesRoot = join(process.cwd(), "content", "recipes");
  let noTranslate = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) {
      continue;
    }
    if (arg === "--no-translate") {
      noTranslate = true;
    } else if (arg === "--recipes-dir") {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        recipesRoot = resolve(next);
        i += 1;
      }
    } else if (arg.startsWith("--recipes-dir=")) {
      recipesRoot = resolve(arg.slice("--recipes-dir=".length));
    }
  }

  return { recipesRoot, noTranslate };
}

async function runCli(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));

  const healResult = await healRecipesDirectory(args.recipesRoot);
  if (
    healResult.foldedFlatFiles.length > 0 ||
    healResult.normalizedLocaleFiles.length > 0 ||
    healResult.convertedImages.length > 0 ||
    healResult.healedMarkdownFiles.length > 0 ||
    (healResult.skippedLossyFiles?.length ?? 0) > 0
  ) {
    console.log(
      `[sync-content] Healed recipes: folded=${healResult.foldedFlatFiles.length}, renamed=${healResult.normalizedLocaleFiles.length}, webp=${healResult.convertedImages.length}, frontmatter=${healResult.healedMarkdownFiles.length}, skippedLossy=${healResult.skippedLossyFiles?.length ?? 0}`,
    );
  }

  const issueBody = process.env["ISSUE_BODY"] ?? "";
  if (issueBody.trim().length > 0) {
    const ghOutput = process.env["GITHUB_OUTPUT"];
    const ingested = await ingestRecipeIssue({
      recipesRoot: args.recipesRoot,
      ...(ghOutput !== undefined ? { githubOutputPath: ghOutput } : {}),
    });
    console.log(
      `[sync-content] Ingested recipe issue -> ${ingested.slug}/${ingested.locale}.md (${ingested.liveUrl})`,
    );
  }

  const translateResult = await translateRecipes(args.recipesRoot, {
    noTranslate: args.noTranslate,
  });
  if (
    translateResult.promotedToHuman.length > 0 ||
    translateResult.translatedFiles.length > 0 ||
    translateResult.warnings.length > 0
  ) {
    console.log(
      `[sync-content] Translations: promotedToHuman=${translateResult.promotedToHuman.length}, translated=${translateResult.translatedFiles.length}, warnings=${translateResult.warnings.length}`,
    );
  }
}

if (import.meta.main) {
  await runCli();
}
