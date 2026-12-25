import { lookup } from "node:dns/promises";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import type { Locale } from "../shared/types.ts";
import {
  type FrontmatterRecord,
  extractFrontmatterString,
  hashMarkdownBody,
  hashRecipeContent,
  isV2ContentHash,
  matchesRecipeContentHash,
  normalizeExistingSlug,
  parseAndHealRecipeMarkdown,
  parseLocaleInput,
  serializeRecipeMarkdown,
} from "./yaml.ts";

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface LookupAddress {
  readonly address: string;
  readonly family: number;
}

export type LookupLike = (hostname: string) => Promise<readonly LookupAddress[]>;

export type SpawnSyncLike = (args: readonly string[]) => { readonly exitCode: number };

export interface HealSummary {
  readonly foldedFlatFiles: readonly string[];
  readonly normalizedLocaleFiles: readonly string[];
  readonly convertedImages: readonly string[];
  readonly healedMarkdownFiles: readonly string[];
  readonly skippedLossyFiles?: readonly string[];
}

export type ValidatedImageExt = ".jpg" | ".png" | ".gif" | ".webp";

export interface DetectedImageFormat {
  readonly ext: ValidatedImageExt;
  readonly format: "jpeg" | "png" | "gif" | "webp";
}

export interface ValidateImageUrlOptions {
  readonly isRedirect?: boolean | undefined;
  readonly allowedHosts?: readonly string[] | undefined;
  readonly lookupImpl?: LookupLike | undefined;
}

export interface DownloadImageOptions {
  readonly fetchImpl?: FetchLike | undefined;
  readonly lookupImpl?: LookupLike | undefined;
  readonly allowedHosts?: readonly string[] | undefined;
  readonly maxBytes?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly maxRedirects?: number | undefined;
}

export interface DownloadedImage {
  readonly bytes: Uint8Array;
  readonly ext: ValidatedImageExt;
  readonly format: DetectedImageFormat["format"];
  readonly finalUrl: string;
}

export const MAX_IMAGE_DOWNLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGES_PER_RECIPE = 10;
export const IMAGE_DOWNLOAD_TIMEOUT_MS = 15_000;
export const MAX_IMAGE_REDIRECTS = 5;

export const DEFAULT_ALLOWED_IMAGE_HOSTS: readonly string[] = [
  "github.com",
  "user-images.githubusercontent.com",
  "private-user-images.githubusercontent.com",
  "objects.githubusercontent.com",
  "raw.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "camo.githubusercontent.com",
];

const S3_AMAZONAWS_HOST_RE = /^[a-z0-9.-]+\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/i;
const RAW_IMAGE_EXT_RE = /\.(?:png|jpe?g)$/i;
const ANY_IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|avif)$/i;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export const defaultLookup: LookupLike = async (hostname: string) => {
  const results = await lookup(hostname, { all: true, verbatim: true });
  return results.map((entry) => ({ address: entry.address, family: entry.family }));
};

function defaultSpawnSync(args: readonly string[]): { readonly exitCode: number } {
  const proc = Bun.spawnSync([...args]);
  return { exitCode: proc.exitCode ?? 1 };
}

function parseIpv4Octets(ip: string): readonly [number, number, number, number] | undefined {
  const parts = ip.split(".");
  if (parts.length !== 4) {
    return undefined;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return undefined;
    }
    const n = Number.parseInt(part, 10);
    if (n < 0 || n > 255) {
      return undefined;
    }
    octets.push(n);
  }
  const [a, b, c, d] = octets;
  if (a === undefined || b === undefined || c === undefined || d === undefined) {
    return undefined;
  }
  return [a, b, c, d];
}

function isPrivateIpv4Octets(octets: readonly [number, number, number, number]): boolean {
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 ("this" network)
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function expandIpv6ToHextets(ip: string): readonly number[] | undefined {
  let normalized = ip.toLowerCase();
  const zoneIdx = normalized.indexOf("%");
  if (zoneIdx !== -1) {
    normalized = normalized.slice(0, zoneIdx);
  }
  if (normalized.startsWith("[") && normalized.endsWith("]")) {
    normalized = normalized.slice(1, -1);
  }
  if (!normalized.includes(":")) {
    return undefined;
  }

  // Handle trailing dotted-quad IPv4 suffix (e.g. ::ffff:127.0.0.1)
  const lastColon = normalized.lastIndexOf(":");
  const tail = normalized.slice(lastColon + 1);
  if (tail.includes(".")) {
    const octets = parseIpv4Octets(tail);
    if (octets === undefined) {
      return undefined;
    }
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) {
    return undefined;
  }
  const left = (halves[0] ?? "").split(":").filter((g) => g.length > 0);
  const right = halves.length === 2 ? (halves[1] ?? "").split(":").filter((g) => g.length > 0) : [];

  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 0)) {
    return undefined;
  }
  const groups = [
    ...left,
    ...(halves.length === 2 ? Array.from<string>({ length: missing }).fill("0") : []),
    ...right,
  ];
  if (groups.length !== 8) {
    return undefined;
  }
  const hextets: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) {
      return undefined;
    }
    hextets.push(Number.parseInt(g, 16));
  }
  return hextets;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const trimmed = rawIp.trim().replace(/^\[|\]$/g, "");
  const v4 = parseIpv4Octets(trimmed);
  if (v4 !== undefined) {
    return isPrivateIpv4Octets(v4);
  }
  const v6 = expandIpv6ToHextets(trimmed);
  if (v6 === undefined) {
    return false;
  }
  const [h0 = 0, h1 = 0, h2 = 0, h3 = 0, h4 = 0, h5 = 0, h6 = 0, h7 = 0] = v6;
  const allZeroPrefix = h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0;
  // :: (unspecified) and ::1 (loopback)
  if (allZeroPrefix && h5 === 0 && h6 === 0 && (h7 === 0 || h7 === 1)) {
    return true;
  }
  // ::ffff:0:0/96 (IPv4-mapped IPv6) or ::0:0:0/96 (IPv4-compatible)
  if (allZeroPrefix && (h5 === 0xffff || h5 === 0)) {
    const mapped: readonly [number, number, number, number] = [
      (h6 >> 8) & 0xff,
      h6 & 0xff,
      (h7 >> 8) & 0xff,
      h7 & 0xff,
    ];
    return isPrivateIpv4Octets(mapped);
  }
  // fc00::/7 (Unique Local Address)
  if ((h0 & 0xfe00) === 0xfc00) return true;
  // fe80::/10 (Link-local)
  if ((h0 & 0xffc0) === 0xfe80) return true;
  // ff00::/8 (Multicast)
  if ((h0 & 0xff00) === 0xff00) return true;
  // 2001:db8::/32 (Documentation)
  if (h0 === 0x2001 && h1 === 0x0db8) return true;
  // 64:ff9b::/96 (NAT64 well-known prefix embedding IPv4)
  if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    const embedded: readonly [number, number, number, number] = [
      (h6 >> 8) & 0xff,
      h6 & 0xff,
      (h7 >> 8) & 0xff,
      h7 & 0xff,
    ];
    return isPrivateIpv4Octets(embedded);
  }
  return false;
}

function isIpLiteral(hostname: string): boolean {
  const unbracketed = hostname.replace(/^\[|\]$/g, "");
  return (
    parseIpv4Octets(unbracketed) !== undefined || expandIpv6ToHextets(unbracketed) !== undefined
  );
}

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, "");
  return (
    lower === "" ||
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal") ||
    lower === "metadata.google.internal" ||
    lower === "metadata.goog"
  );
}

function isAllowedHost(
  hostname: string,
  isRedirect: boolean,
  allowedHosts: readonly string[],
): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, "");
  if (allowedHosts.some((allowed) => allowed.toLowerCase() === lower)) {
    return true;
  }
  if (isRedirect) {
    if (lower.endsWith(".githubusercontent.com")) {
      return true;
    }
    if (S3_AMAZONAWS_HOST_RE.test(lower)) {
      return true;
    }
  }
  return false;
}

/**
 * Validates that an image download URL uses HTTPS, carries no credentials,
 * is not a loopback/private/link-local/metadata host or IP (including DNS
 * resolution when `lookupImpl` is supplied), and is on the trusted allowlist.
 */
export async function validateImageDownloadUrl(
  rawUrl: string,
  options?: ValidateImageUrlOptions,
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid image URL: ${rawUrl}`);
  }

  if (parsed.protocol !== "https:") {
    throw new Error(`Blocked non-HTTPS image URL: ${rawUrl}`);
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error(`Blocked credential-bearing image URL: ${rawUrl}`);
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (isBlockedHostname(hostname)) {
    throw new Error(`Blocked internal/localhost image host: ${hostname}`);
  }

  if (isIpLiteral(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error(`Blocked private/reserved image IP: ${hostname}`);
    }
    throw new Error(`Blocked raw IP literal image URL: ${hostname}`);
  }

  const allowedHosts = options?.allowedHosts ?? DEFAULT_ALLOWED_IMAGE_HOSTS;
  const isRedirect = options?.isRedirect === true;
  if (!isAllowedHost(hostname, isRedirect, allowedHosts)) {
    throw new Error(`Blocked disallowed image host: ${hostname}`);
  }

  const lookupFn = options?.lookupImpl;
  if (lookupFn !== undefined) {
    const records = await lookupFn(hostname);
    if (records.length === 0) {
      throw new Error(`DNS resolution returned no records for image host: ${hostname}`);
    }
    for (const record of records) {
      if (isPrivateOrReservedIp(record.address)) {
        throw new Error(
          `Blocked image host ${hostname} resolving to private/reserved IP ${record.address}`,
        );
      }
    }
  }

  return parsed;
}

/**
 * Strictly validates image bytes using magic-byte signatures (JPEG, PNG, GIF, WebP).
 */
export function detectImageFormatFromBytes(bytes: Uint8Array): DetectedImageFormat | undefined {
  if (bytes.byteLength < 12) {
    return undefined;
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: ".jpg", format: "jpeg" };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { ext: ".png", format: "png" };
  }
  // GIF: GIF87a or GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return { ext: ".gif", format: "gif" };
  }
  // WebP: RIFF????WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { ext: ".webp", format: "webp" };
  }
  return undefined;
}

export async function readResponseBytesWithLimit(
  response: Response,
  maxBytes: number = MAX_IMAGE_DOWNLOAD_BYTES,
): Promise<Uint8Array> {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(`Image exceeds maximum allowed size (${declared} > ${maxBytes} bytes)`);
    }
  }

  if (response.body === null) {
    return new Uint8Array(0);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value === undefined || value.byteLength === 0) {
        continue;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("Image exceeded maximum download size");
        throw new Error(`Image exceeds maximum allowed size (> ${maxBytes} bytes)`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/**
 * Downloads a remote image with SSRF defenses:
 * - Strict HTTPS + trusted host allowlist + private/metadata IP blocking
 * - Optional/default DNS resolution check against private IPs
 * - Manual redirect handling re-validating every hop (never sending Authorization)
 * - Timeout via AbortSignal.timeout()
 * - Streaming hard byte cap
 * - Magic-byte format verification
 */
export async function downloadValidatedImage(
  rawUrl: string,
  options?: DownloadImageOptions,
): Promise<DownloadedImage> {
  const fetchFn: FetchLike = options?.fetchImpl ?? fetch;
  // Always run real DNS lookup when using default fetch; when tests inject a
  // mock fetchImpl they may also inject a custom lookupImpl to verify DNS blocking.
  const lookupImpl: LookupLike | undefined =
    options?.lookupImpl ?? (options?.fetchImpl === undefined ? defaultLookup : undefined);
  const allowedHosts = options?.allowedHosts ?? DEFAULT_ALLOWED_IMAGE_HOSTS;
  const maxBytes = options?.maxBytes ?? MAX_IMAGE_DOWNLOAD_BYTES;
  const timeoutMs = options?.timeoutMs ?? IMAGE_DOWNLOAD_TIMEOUT_MS;
  const maxRedirects = options?.maxRedirects ?? MAX_IMAGE_REDIRECTS;

  let currentUrl = await validateImageDownloadUrl(rawUrl, {
    isRedirect: false,
    allowedHosts,
    lookupImpl,
  });

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    // CRITICAL: Never attach Authorization headers when fetching GitHub user-attachments;
    // GitHub redirects to pre-signed S3 URLs that return HTTP 403 if Authorization is sent.
    const response = await fetchFn(currentUrl.href, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get("location");
      if (location === null || location.trim().length === 0) {
        throw new Error(`Redirect response (${response.status}) missing Location header`);
      }
      if (hop === maxRedirects) {
        throw new Error(`Exceeded maximum image redirects (${maxRedirects})`);
      }
      const nextHref = new URL(location, currentUrl).href;
      currentUrl = await validateImageDownloadUrl(nextHref, {
        isRedirect: true,
        allowedHosts,
        lookupImpl,
      });
      continue;
    }

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} downloading image`);
    }

    const bytes = await readResponseBytesWithLimit(response, maxBytes);
    if (bytes.byteLength === 0) {
      throw new Error("Downloaded image was empty");
    }

    const detected = detectImageFormatFromBytes(bytes);
    if (detected === undefined) {
      throw new Error("Downloaded bytes failed image magic-byte validation");
    }

    return {
      bytes,
      ext: detected.ext,
      format: detected.format,
      finalUrl: currentUrl.href,
    };
  }

  throw new Error(`Exceeded maximum image redirects (${maxRedirects})`);
}

/**
 * Builds hardened ffmpeg arguments for fallback WebP transcoding.
 * Restricts protocols strictly to `file` and resolves absolute input/output paths.
 */
export function buildFfmpegArgs(
  srcPath: string,
  webpPath: string,
  maxWidth: number,
  quality: number,
): readonly string[] {
  const safeMaxWidth =
    Number.isInteger(maxWidth) && maxWidth > 0 && maxWidth <= 10_000 ? maxWidth : 1200;
  const safeQuality = Number.isInteger(quality) && quality >= 1 && quality <= 100 ? quality : 80;

  return [
    "ffmpeg",
    "-nostdin",
    "-y",
    "-loglevel",
    "error",
    "-protocol_whitelist",
    "file",
    "-i",
    resolve(srcPath),
    "-vf",
    `scale='min(${safeMaxWidth},iw)':-2`,
    "-frames:v",
    "1",
    "-quality",
    String(safeQuality),
    resolve(webpPath),
  ];
}

export function convertImageToWebp(
  srcPath: string,
  webpPath: string,
  maxWidth: number,
  quality: number,
  spawnFn: SpawnSyncLike = defaultSpawnSync,
): boolean {
  const safeSrc = resolve(srcPath);
  const safeDest = resolve(webpPath);
  const safeMaxWidth =
    Number.isInteger(maxWidth) && maxWidth > 0 && maxWidth <= 10_000 ? maxWidth : 1200;
  const safeQuality = Number.isInteger(quality) && quality >= 1 && quality <= 100 ? quality : 80;
  const tmpOut = `${safeDest}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.webp`;

  try {
    const primary = spawnFn([
      "cwebp",
      "-resize",
      String(safeMaxWidth),
      "0",
      "-q",
      String(safeQuality),
      safeSrc,
      "-o",
      tmpOut,
    ]);
    if (primary.exitCode === 0 && existsSync(tmpOut)) {
      renameSync(tmpOut, safeDest);
      return true;
    }

    const fallback = spawnFn(["cwebp", "-q", String(safeQuality), safeSrc, "-o", tmpOut]);
    if (fallback.exitCode === 0 && existsSync(tmpOut)) {
      renameSync(tmpOut, safeDest);
      return true;
    }

    const ffmpegProc = spawnFn(buildFfmpegArgs(safeSrc, tmpOut, safeMaxWidth, safeQuality));
    if (ffmpegProc.exitCode === 0 && existsSync(tmpOut)) {
      renameSync(tmpOut, safeDest);
      return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    if (existsSync(tmpOut)) {
      try {
        unlinkSync(tmpOut);
      } catch {
        // Best-effort cleanup
      }
    }
  }
}

export function chooseAvailableWebpFilename(
  recipeDir: string,
  stem: string,
  reservedNames?: ReadonlySet<string>,
): string {
  const cleanStem = stem.trim().length > 0 ? stem.trim() : "image";
  let candidate = `${cleanStem}.webp`;
  let suffix = 2;
  while (existsSync(join(recipeDir, candidate)) || reservedNames?.has(candidate) === true) {
    candidate = `${cleanStem}-${suffix}.webp`;
    suffix += 1;
  }
  return candidate;
}

function chooseAvailableAssetFilename(
  recipeDir: string,
  fileName: string,
  srcPath: string,
): { readonly fileName: string; readonly reuseExisting: boolean } {
  const destPath = join(recipeDir, fileName);
  if (!existsSync(destPath)) {
    return { fileName, reuseExisting: false };
  }
  // If identical bytes already exist at destination, reuse it safely.
  try {
    const srcBytes = readFileSync(srcPath);
    const destBytes = readFileSync(destPath);
    if (srcBytes.byteLength === destBytes.byteLength && Buffer.compare(srcBytes, destBytes) === 0) {
      return { fileName, reuseExisting: true };
    }
  } catch {
    // Fall through to collision-safe rename
  }
  const ext = extname(fileName);
  const stem = ext.length > 0 ? fileName.slice(0, -ext.length) : fileName;
  let suffix = 2;
  while (existsSync(join(recipeDir, `${stem}-${suffix}${ext}`))) {
    suffix += 1;
  }
  return { fileName: `${stem}-${suffix}${ext}`, reuseExisting: false };
}

function parseFlatRecipeFilename(
  fileName: string,
): { readonly slug: string; readonly locale: Locale } | undefined {
  const lower = fileName.toLowerCase();
  if (!lower.endsWith(".md") || lower === "readme.md" || lower === "_index.md") {
    return undefined;
  }
  const match = /^(.+?)(?:\.(en|de|pt-br|pt_br))?\.md$/i.exec(fileName);
  const basePart = match?.[1];
  if (basePart === undefined) {
    return undefined;
  }
  const slug = normalizeExistingSlug(basePart);
  const locale = parseLocaleInput(match?.[2] ?? "en");
  return { slug, locale };
}

function canonicalLocaleFilenameInFolder(fileName: string, slug: string): string | undefined {
  if (!fileName.toLowerCase().endsWith(".md")) {
    return undefined;
  }
  if (fileName === "en.md" || fileName === "de.md" || fileName === "pt-BR.md") {
    return fileName;
  }

  const lower = fileName.toLowerCase();
  const lowerSlug = slug.toLowerCase();

  if (
    lower === "en.md" ||
    lower === "index.md" ||
    lower === "index.en.md" ||
    lower === `${lowerSlug}.md` ||
    lower === `${lowerSlug}.en.md`
  ) {
    return "en.md";
  }
  if (lower === "de.md" || lower === "index.de.md" || lower === `${lowerSlug}.de.md`) {
    return "de.md";
  }
  if (
    lower === "pt-br.md" ||
    lower === "pt_br.md" ||
    lower === "index.pt-br.md" ||
    lower === "index.pt_br.md" ||
    lower === `${lowerSlug}.pt-br.md` ||
    lower === `${lowerSlug}.pt_br.md`
  ) {
    return "pt-BR.md";
  }
  return undefined;
}

function collectLocalImageRefs(frontmatter: FrontmatterRecord, body: string): readonly string[] {
  const refs = new Set<string>();

  const addCandidate = (raw: string): void => {
    const trimmed = raw.trim();
    if (
      trimmed.length === 0 ||
      /^https?:\/\//i.test(trimmed) ||
      trimmed.startsWith("data:") ||
      trimmed.startsWith("//") ||
      !ANY_IMAGE_EXT_RE.test(trimmed)
    ) {
      return;
    }
    refs.add(trimmed);
  };

  const imagesVal = frontmatter["images"];
  if (Array.isArray(imagesVal)) {
    for (const item of imagesVal) {
      if (typeof item === "string") {
        addCandidate(item);
      }
    }
  }
  for (const key of ["featured_image", "featuredImage"] as const) {
    const val = frontmatter[key];
    if (typeof val === "string") {
      addCandidate(val);
    }
  }

  const mdLinkRe = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  for (const match of body.matchAll(mdLinkRe)) {
    if (match[1] !== undefined) {
      addCandidate(match[1]);
    }
  }

  return [...refs];
}

function resolveFlatImageSourcePath(recipesRoot: string, rawRef: string): string | undefined {
  const normalizedRoot = resolve(recipesRoot);
  const candidates: string[] = [];

  if (rawRef.startsWith("/recipes/")) {
    candidates.push(resolve(normalizedRoot, rawRef.slice("/recipes/".length)));
    candidates.push(resolve(normalizedRoot, "images", basename(rawRef)));
    candidates.push(resolve(normalizedRoot, basename(rawRef)));
  } else if (rawRef.startsWith("/")) {
    candidates.push(resolve(normalizedRoot, basename(rawRef)));
  } else {
    candidates.push(resolve(normalizedRoot, rawRef));
    candidates.push(resolve(normalizedRoot, basename(rawRef)));
  }

  for (const candidate of candidates) {
    if (
      (candidate.startsWith(`${normalizedRoot}/`) || candidate === normalizedRoot) &&
      existsSync(candidate)
    ) {
      return candidate;
    }
  }
  return undefined;
}

function replaceImageReferenceStrings(
  frontmatter: FrontmatterRecord,
  body: string,
  replacements: ReadonlyMap<string, string>,
): { readonly body: string; readonly changed: boolean } {
  if (replacements.size === 0) {
    return { body, changed: false };
  }

  let changed = false;

  const mapSinglePath = (val: string): string => {
    const direct = replacements.get(val);
    if (direct !== undefined && direct !== val) {
      changed = true;
      return direct;
    }
    const baseReplacement = replacements.get(basename(val));
    if (baseReplacement !== undefined && !/^https?:\/\//i.test(val) && val !== baseReplacement) {
      changed = true;
      return baseReplacement;
    }
    return val;
  };

  const imagesVal = frontmatter["images"];
  if (Array.isArray(imagesVal)) {
    frontmatter["images"] = imagesVal.map((item) =>
      typeof item === "string" ? mapSinglePath(item) : item,
    );
  }
  for (const key of ["featured_image", "featuredImage"] as const) {
    const val = frontmatter[key];
    if (typeof val === "string") {
      frontmatter[key] = mapSinglePath(val);
    }
  }

  let updatedBody = body;
  for (const [oldRef, newRef] of replacements) {
    if (oldRef === newRef) {
      continue;
    }
    for (const token of [oldRef, `./${oldRef}`, `/recipes/images/${oldRef}`]) {
      const parenFrom = `(${token})`;
      const parenTo = `(${newRef})`;
      if (updatedBody.includes(parenFrom)) {
        updatedBody = updatedBody.replaceAll(parenFrom, parenTo);
        changed = true;
      }
    }
  }

  return { body: updatedBody, changed };
}

function safeRenameFile(srcPath: string, destPath: string): void {
  if (srcPath === destPath) {
    return;
  }
  if (srcPath.toLowerCase() === destPath.toLowerCase()) {
    const tempPath = `${destPath}.tmp-rename-${Date.now()}`;
    renameSync(srcPath, tempPath);
    renameSync(tempPath, destPath);
    return;
  }
  renameSync(srcPath, destPath);
}

export async function healRecipesDirectory(recipesRoot: string): Promise<HealSummary> {
  const foldedFlatFiles: string[] = [];
  const normalizedLocaleFiles: string[] = [];
  const convertedImages: string[] = [];
  const healedMarkdownFiles: string[] = [];
  const skippedLossyFiles: string[] = [];

  if (!existsSync(recipesRoot)) {
    return {
      foldedFlatFiles,
      normalizedLocaleFiles,
      convertedImages,
      healedMarkdownFiles,
      skippedLossyFiles,
    };
  }

  // 1. Fold any stray flat `content/recipes/<name>.md` or `<name>.<lang>.md` into `<slug>/<locale>.md`
  const topEntries = readdirSync(recipesRoot, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );

  for (const entry of topEntries) {
    if (!entry.isFile()) {
      continue;
    }
    const parsedName = parseFlatRecipeFilename(entry.name);
    if (parsedName === undefined) {
      continue;
    }

    const flatPath = join(recipesRoot, entry.name);
    const targetDir = join(recipesRoot, parsedName.slug);
    const targetMdPath = join(targetDir, `${parsedName.locale}.md`);

    // Check existence BEFORE creating folders or moving any flat images!
    if (existsSync(targetMdPath)) {
      console.warn(
        `[sync-content] Warning: skipping flat file ${entry.name} because ${parsedName.slug}/${parsedName.locale}.md already exists.`,
      );
      continue;
    }

    const rawText = readFileSync(flatPath, "utf8");
    const parsedDoc = parseAndHealRecipeMarkdown(rawText, parsedName.slug);
    if (parsedDoc.lossy) {
      console.warn(
        `[sync-content] Warning: skipping lossy YAML salvage for flat file ${entry.name}; leaving original untouched.`,
      );
      skippedLossyFiles.push(flatPath);
      continue;
    }

    mkdirSync(targetDir, { recursive: true });
    const localRefs = collectLocalImageRefs(parsedDoc.frontmatter, parsedDoc.body);
    const movedRefMap = new Map<string, string>();

    for (const ref of localRefs) {
      const imgFileName = basename(ref);
      const srcImgPath = resolveFlatImageSourcePath(recipesRoot, ref);
      if (srcImgPath !== undefined) {
        const chosen = chooseAvailableAssetFilename(targetDir, imgFileName, srcImgPath);
        const destImgPath = join(targetDir, chosen.fileName);
        if (srcImgPath !== destImgPath && !chosen.reuseExisting) {
          renameSync(srcImgPath, destImgPath);
        } else if (srcImgPath !== destImgPath && chosen.reuseExisting) {
          unlinkSync(srcImgPath);
        }
        if (existsSync(destImgPath)) {
          movedRefMap.set(ref, `./${chosen.fileName}`);
          movedRefMap.set(imgFileName, `./${chosen.fileName}`);
        }
      } else if (existsSync(join(targetDir, imgFileName))) {
        movedRefMap.set(ref, `./${imgFileName}`);
        movedRefMap.set(imgFileName, `./${imgFileName}`);
      }
    }

    const rewritten = replaceImageReferenceStrings(
      parsedDoc.frontmatter,
      parsedDoc.body,
      movedRefMap,
    );
    if (parsedDoc.healed || rewritten.changed) {
      writeFileSync(
        targetMdPath,
        serializeRecipeMarkdown(parsedDoc.frontmatter, rewritten.body),
        "utf8",
      );
    } else {
      writeFileSync(targetMdPath, rawText, "utf8");
    }
    unlinkSync(flatPath);
    foldedFlatFiles.push(targetMdPath);
  }

  // 2. Normalize locale filenames, convert raw `.png`/`.jpg`/`.jpeg` -> `.webp`, and heal frontmatter
  const recipeDirs = readdirSync(recipesRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const dirEntry of recipeDirs) {
    const slug = dirEntry.name;
    const recipeDir = join(recipesRoot, slug);
    const initialFiles = readdirSync(recipeDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );

    // Skip a legacy shared `images/` directory if it holds no recipe markdown files
    if (
      slug === "images" &&
      !initialFiles.some((f) => f.isFile() && f.name.toLowerCase().endsWith(".md"))
    ) {
      continue;
    }

    // 2a. Normalize locale filenames (`index.md` -> `en.md`, `pt-br.md` -> `pt-BR.md`, etc.)
    for (const fileEntry of initialFiles) {
      if (!fileEntry.isFile()) {
        continue;
      }
      const canonical = canonicalLocaleFilenameInFolder(fileEntry.name, slug);
      if (canonical === undefined || canonical === fileEntry.name) {
        continue;
      }
      const srcMd = join(recipeDir, fileEntry.name);
      const destMd = join(recipeDir, canonical);
      const isCaseOnly = fileEntry.name.toLowerCase() === canonical.toLowerCase();
      if (isCaseOnly || !existsSync(destMd)) {
        safeRenameFile(srcMd, destMd);
        normalizedLocaleFiles.push(destMd);
      }
    }

    // 2b. Convert raw `.png`, `.jpg`, `.jpeg` files inside `content/recipes/<slug>/` to `.webp`
    // without ever silently overwriting an existing distinct `<stem>.webp`
    const imageReplacementMap = new Map<string, string>();
    const reservedWebpNames = new Set<string>();
    const afterRenameFiles = readdirSync(recipeDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );

    for (const fileEntry of afterRenameFiles) {
      if (!fileEntry.isFile() || !RAW_IMAGE_EXT_RE.test(fileEntry.name)) {
        continue;
      }
      const srcImgPath = join(recipeDir, fileEntry.name);
      const srcBytes = readFileSync(srcImgPath);
      if (detectImageFormatFromBytes(srcBytes) === undefined) {
        console.warn(
          `[sync-content] Warning: skipping ${slug}/${fileEntry.name} (failed image magic-byte validation).`,
        );
        continue;
      }
      const stem = fileEntry.name.replace(RAW_IMAGE_EXT_RE, "");
      const webpName = chooseAvailableWebpFilename(recipeDir, stem, reservedWebpNames);
      const webpPath = join(recipeDir, webpName);

      if (convertImageToWebp(srcImgPath, webpPath, 1400, 82)) {
        reservedWebpNames.add(webpName);
        unlinkSync(srcImgPath);
        imageReplacementMap.set(fileEntry.name, `./${webpName}`);
        imageReplacementMap.set(`./${fileEntry.name}`, `./${webpName}`);
        convertedImages.push(webpPath);
      }
    }

    // 2c. Heal frontmatter & update `.webp` references in `.md` files ONLY when lossless changes occurred
    const mdFiles = readdirSync(recipeDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const mdEntry of mdFiles) {
      const mdPath = join(recipeDir, mdEntry.name);
      const rawContent = readFileSync(mdPath, "utf8");
      const parsed = parseAndHealRecipeMarkdown(rawContent, slug);

      // Never overwrite a file on disk if YAML parsing fell back to lossy salvage!
      if (parsed.lossy) {
        console.warn(
          `[sync-content] Warning: refusing to overwrite ${slug}/${mdEntry.name} due to lossy YAML salvage; fix frontmatter manually.`,
        );
        skippedLossyFiles.push(mdPath);
        continue;
      }

      const title = extractFrontmatterString(parsed.frontmatter, "title");
      const description = extractFrontmatterString(parsed.frontmatter, "description");
      const existingAiHash =
        typeof parsed.frontmatter["ai_body_hash"] === "string"
          ? parsed.frontmatter["ai_body_hash"].trim()
          : undefined;
      const matchedPreRewrite =
        existingAiHash !== undefined &&
        matchesRecipeContentHash(existingAiHash, title, description, parsed.body);

      const rewritten = replaceImageReferenceStrings(
        parsed.frontmatter,
        parsed.body,
        imageReplacementMap,
      );

      if (
        rewritten.changed &&
        parsed.frontmatter["translation_status"] === "auto" &&
        existingAiHash !== undefined &&
        matchedPreRewrite
      ) {
        parsed.frontmatter["ai_body_hash"] = isV2ContentHash(existingAiHash)
          ? hashRecipeContent(title, description, rewritten.body)
          : hashMarkdownBody(rewritten.body);
      }

      if (parsed.healed || rewritten.changed) {
        const serialized = serializeRecipeMarkdown(parsed.frontmatter, rewritten.body);
        if (serialized !== rawContent) {
          writeFileSync(mdPath, serialized, "utf8");
          healedMarkdownFiles.push(mdPath);
        }
      }
    }
  }

  return {
    foldedFlatFiles,
    normalizedLocaleFiles,
    convertedImages,
    healedMarkdownFiles,
    skippedLossyFiles,
  };
}
