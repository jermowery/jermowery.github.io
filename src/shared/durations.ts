import { parseNumberOrFraction } from "./units.ts";

export interface ParsedDuration {
  readonly seconds: number;
  readonly minSeconds: number;
  readonly maxSeconds?: number;
  readonly shortLabel: string;
  readonly matchText: string;
}

export interface ParseStepDurationsOptions {
  /** Deduplicate durations that resolve to the same second count (default: true). */
  readonly deduplicate?: boolean;
  /** Minimum duration in seconds to include (default: 10). */
  readonly minDurationSec?: number;
}

const UNICODE_FRAC_CHARS = "¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞";
const QTY_PATTERN = `(?:\\d+\\s+\\d+\\/\\d+|\\d+\\/\\d+|\\d+\\s*[${UNICODE_FRAC_CHARS}]|[${UNICODE_FRAC_CHARS}]|\\d+(?:[.,]\\d+)?)`;

const UNIT_PATTERN =
  "(?:hours?|hrs?|stunden?|std\\.?|horas?|h\\b|minutes?|mins?|min\\.?|minuten?|minutos?|seconds?|secs?|sekunden?|sek\\.?|segundos?)";

const RANGE_SEP_PATTERN = "(?:-|–|—|\\bto\\b|\\bbis\\b|\\ba\\b)";

const DURATION_RE = new RegExp(
  `(?<![\\p{L}\\p{N}/.,])(${QTY_PATTERN})(?:\\s*${RANGE_SEP_PATTERN}\\s*(${QTY_PATTERN}))?\\s*(${UNIT_PATTERN})(?![\\p{L}\\p{N}])`,
  "giu",
);

const WORD_DURATION_RE =
  /(?<![\p{L}\p{N}])(?:(half\s+(?:an?\s+)?hour|eine?\s+halbe\s+stunde|halbe[rn]?\s+stunde|meia\s+hora)|(a\s+quarter\s+(?:of\s+an\s+)?hour|eine?\s+viertelstunde|viertelstunde))(?![\p{L}\p{N}])/giu;

function formatShortDuration(totalSeconds: number): string {
  if (totalSeconds >= 3600) {
    const wholeH = Math.floor(totalSeconds / 3600);
    const remM = Math.round((totalSeconds % 3600) / 60);
    return remM > 0 ? `${wholeH}h ${remM}m` : `${wholeH}h`;
  }
  if (totalSeconds >= 60) {
    const wholeM = Math.floor(totalSeconds / 60);
    const remS = totalSeconds % 60;
    return remS > 0 ? `${wholeM}m ${remS}s` : `${wholeM}m`;
  }
  return `${totalSeconds}s`;
}

function unitToSeconds(amount: number, unitRaw: string): { readonly seconds: number } | undefined {
  if (!Number.isFinite(amount) || amount <= 0) {
    return undefined;
  }
  const lower = unitRaw.toLowerCase();
  if (/^(?:h|std)/i.test(lower)) {
    if (amount > 24) {
      return undefined;
    }
    return { seconds: Math.round(amount * 3600) };
  }
  if (/^m/i.test(lower)) {
    if (amount > 720) {
      return undefined;
    }
    return { seconds: Math.round(amount * 60) };
  }
  if (amount > 3600) {
    return undefined;
  }
  return { seconds: Math.round(amount) };
}

/**
 * Parses cooking durations from step text across EN, DE, and PT-BR.
 * Handles ASCII/Unicode fractions ("1/2 hour", "½ hr"), mixed numbers ("1 1/2 hours"),
 * decimal commas ("1,5 Std."), ranges ("30-40 minutes"), and common word durations ("half an hour").
 */
export function parseStepDurations(
  text: string,
  options?: ParseStepDurationsOptions,
): readonly ParsedDuration[] {
  const deduplicate = options?.deduplicate ?? true;
  const minDurationSec = options?.minDurationSec ?? 10;

  const found: Array<{ readonly index: number; readonly item: ParsedDuration }> = [];

  for (const match of text.matchAll(DURATION_RE)) {
    const rawFirst = match[1];
    const rawSecond = match[2];
    const rawUnit = match[3];
    if (rawFirst === undefined || rawUnit === undefined) {
      continue;
    }

    const firstVal = parseNumberOrFraction(rawFirst);
    if (firstVal === undefined || firstVal <= 0) {
      continue;
    }

    const firstConv = unitToSeconds(firstVal, rawUnit);
    if (firstConv === undefined || firstConv.seconds < minDurationSec) {
      continue;
    }

    let maxSeconds: number | undefined;
    if (rawSecond !== undefined) {
      const secondVal = parseNumberOrFraction(rawSecond);
      if (secondVal !== undefined && secondVal >= firstVal) {
        const secondConv = unitToSeconds(secondVal, rawUnit);
        if (secondConv !== undefined && secondConv.seconds > firstConv.seconds) {
          maxSeconds = secondConv.seconds;
        }
      }
    }

    found.push({
      index: match.index ?? 0,
      item: {
        seconds: firstConv.seconds,
        minSeconds: firstConv.seconds,
        ...(maxSeconds !== undefined ? { maxSeconds } : {}),
        shortLabel: formatShortDuration(firstConv.seconds),
        matchText: match[0],
      },
    });
  }

  for (const match of text.matchAll(WORD_DURATION_RE)) {
    const seconds = match[1] !== undefined ? 1800 : 900;
    if (seconds < minDurationSec) {
      continue;
    }
    found.push({
      index: match.index ?? 0,
      item: {
        seconds,
        minSeconds: seconds,
        shortLabel: formatShortDuration(seconds),
        matchText: match[0],
      },
    });
  }

  found.sort((a, b) => a.index - b.index);

  if (!deduplicate) {
    return found.map((entry) => entry.item);
  }

  const seenSec = new Set<number>();
  const results: ParsedDuration[] = [];
  for (const entry of found) {
    if (!seenSec.has(entry.item.seconds)) {
      seenSec.add(entry.item.seconds);
      results.push(entry.item);
    }
  }
  return results;
}

/**
 * Formats a countdown timer clock as `MM:SS` or `H:MM:SS`.
 */
export function formatTimerClock(totalSeconds: number): string {
  const clamped = Math.max(0, Math.ceil(totalSeconds));
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * Estimates a Schema.org ISO-8601 `totalTime` duration string from recipe instruction steps.
 */
export function estimateIsoTotalTime(instructions: readonly string[]): string | undefined {
  let totalSeconds = 0;

  for (const step of instructions) {
    const durations = parseStepDurations(step, { deduplicate: false, minDurationSec: 60 });
    for (const d of durations) {
      const avgSec = d.maxSeconds !== undefined ? (d.minSeconds + d.maxSeconds) / 2 : d.minSeconds;
      if (avgSec > 0 && avgSec <= 720 * 60) {
        totalSeconds += avgSec;
      }
    }
  }

  const roundedMinutes = Math.round(totalSeconds / 60);
  if (roundedMinutes < 1 || roundedMinutes > 1440) {
    return undefined;
  }
  const hrs = Math.floor(roundedMinutes / 60);
  const remMins = roundedMinutes % 60;
  if (hrs > 0 && remMins > 0) {
    return `PT${hrs}H${remMins}M`;
  }
  if (hrs > 0) {
    return `PT${hrs}H`;
  }
  return `PT${remMins}M`;
}
