import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import { extname, join, resolve } from "node:path";

export interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

export interface PreparedImageVariant {
  readonly width: number;
  readonly height: number;
  readonly lqipDataUri?: string;
  readonly thumbFileName?: string;
  readonly thumbCachedPath?: string;
  readonly thumbUrl?: string;
  readonly thumbWidth?: number;
  readonly thumbHeight?: number;
}

const dimensionCache = new Map<string, ImageDimensions>();
const variantCache = new Map<string, PreparedImageVariant>();

function readUint16LE(buf: Uint8Array, offset: number): number {
  return (buf[offset] ?? 0) | ((buf[offset + 1] ?? 0) << 8);
}

function readUint24LE(buf: Uint8Array, offset: number): number {
  return (buf[offset] ?? 0) | ((buf[offset + 1] ?? 0) << 8) | ((buf[offset + 2] ?? 0) << 16);
}

function readUint32BE(buf: Uint8Array, offset: number): number {
  return (
    (((buf[offset] ?? 0) << 24) |
      ((buf[offset + 1] ?? 0) << 16) |
      ((buf[offset + 2] ?? 0) << 8) |
      (buf[offset + 3] ?? 0)) >>>
    0
  );
}

function readUint32LE(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset] ?? 0) |
      ((buf[offset + 1] ?? 0) << 8) |
      ((buf[offset + 2] ?? 0) << 16) |
      ((buf[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

function asciiSlice(buf: Uint8Array, start: number, end: number): string {
  let out = "";
  for (let i = start; i < end; i += 1) {
    out += String.fromCharCode(buf[i] ?? 0);
  }
  return out;
}

/**
 * Reads intrinsic pixel width and height directly from WebP or PNG file headers (<64 bytes read).
 */
export function readLocalImageDimensions(filePath: string): ImageDimensions | undefined {
  const cached = dimensionCache.get(filePath);
  if (cached !== undefined) {
    return cached;
  }
  if (!existsSync(filePath)) {
    return undefined;
  }

  const header = new Uint8Array(64);
  let bytesRead = 0;
  const fd = openSync(filePath, "r");
  try {
    bytesRead = readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }

  if (bytesRead < 24) {
    return undefined;
  }

  // 1. WebP (RIFF....WEBP)
  if (asciiSlice(header, 0, 4) === "RIFF" && asciiSlice(header, 8, 12) === "WEBP") {
    const chunkType = asciiSlice(header, 12, 16);
    if (chunkType === "VP8 " && bytesRead >= 30) {
      if (header[23] === 0x9d && header[24] === 0x01 && header[25] === 0x2a) {
        const width = readUint16LE(header, 26) & 0x3fff;
        const height = readUint16LE(header, 28) & 0x3fff;
        if (width > 0 && height > 0) {
          const dims = { width, height };
          dimensionCache.set(filePath, dims);
          return dims;
        }
      }
    } else if (chunkType === "VP8L" && bytesRead >= 25 && header[20] === 0x2f) {
      const bits = readUint32LE(header, 21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      if (width > 0 && height > 0) {
        const dims = { width, height };
        dimensionCache.set(filePath, dims);
        return dims;
      }
    } else if (chunkType === "VP8X" && bytesRead >= 30) {
      const width = readUint24LE(header, 24) + 1;
      const height = readUint24LE(header, 27) + 1;
      if (width > 0 && height > 0) {
        const dims = { width, height };
        dimensionCache.set(filePath, dims);
        return dims;
      }
    }
  }

  // 2. PNG (\x89PNG\r\n\x1a\n + IHDR)
  if (
    header[0] === 0x89 &&
    asciiSlice(header, 1, 4) === "PNG" &&
    asciiSlice(header, 12, 16) === "IHDR"
  ) {
    const width = readUint32BE(header, 16);
    const height = readUint32BE(header, 20);
    if (width > 0 && height > 0) {
      const dims = { width, height };
      dimensionCache.set(filePath, dims);
      return dims;
    }
  }

  return undefined;
}

/**
 * Generates and caches a 24px blurred WebP LQIP data-URI (~200 bytes) and, for images wider than
 * 640px, a 600px `-thumb.webp` responsive card thumbnail (~25-45 KB).
 */
export function getOrCreateImageVariant(options: {
  readonly srcPath: string;
  readonly slug: string;
  readonly imgFileName: string;
  readonly cacheDir?: string;
}): PreparedImageVariant | undefined {
  const { srcPath, slug, imgFileName } = options;
  if (!existsSync(srcPath)) {
    return undefined;
  }

  const fileSize = statSync(srcPath).size;
  const memoKey = `${srcPath}:${fileSize}`;
  const memoized = variantCache.get(memoKey);
  if (memoized !== undefined) {
    return memoized;
  }

  const dims = readLocalImageDimensions(srcPath);
  if (dims === undefined) {
    return undefined;
  }

  const resolvedCacheDir =
    options.cacheDir ?? join(resolve(srcPath, "..", "..", "..", ".."), ".cache", "images");
  mkdirSync(resolvedCacheDir, { recursive: true });

  const ext = extname(imgFileName);
  const stem = ext !== "" ? imgFileName.slice(0, -ext.length) : imgFileName;
  const safeCachePrefix = `${slug}-${stem}-${fileSize}`.replace(/[^a-zA-Z0-9._-]/g, "_");

  // 1. 24px WebP blur-up LQIP
  let lqipDataUri: string | undefined;
  const cachedLqipPath = join(resolvedCacheDir, `${safeCachePrefix}-lqip24.webp`);
  if (!existsSync(cachedLqipPath)) {
    Bun.spawnSync([
      "cwebp",
      "-quiet",
      "-resize",
      "24",
      "0",
      "-q",
      "35",
      srcPath,
      "-o",
      cachedLqipPath,
    ]);
  }
  if (existsSync(cachedLqipPath)) {
    const lqipBytes = readFileSync(cachedLqipPath);
    if (lqipBytes.byteLength > 0 && lqipBytes.byteLength < 2048) {
      lqipDataUri = `data:image/webp;base64,${Buffer.from(lqipBytes).toString("base64")}`;
    }
  }

  // 2. 600px responsive card thumbnail (`<stem>-thumb.webp`) when source width > 640px
  let thumbFileName: string | undefined;
  let thumbCachedPath: string | undefined;
  let thumbUrl: string | undefined;
  let thumbWidth: number | undefined;
  let thumbHeight: number | undefined;

  if (dims.width > 640) {
    const candidateThumbName = `${stem}-thumb.webp`;
    const candidateCachePath = join(resolvedCacheDir, `${safeCachePrefix}-600w.webp`);
    if (!existsSync(candidateCachePath)) {
      Bun.spawnSync([
        "cwebp",
        "-quiet",
        "-resize",
        "600",
        "0",
        "-q",
        "78",
        srcPath,
        "-o",
        candidateCachePath,
      ]);
    }
    if (existsSync(candidateCachePath)) {
      const tDims = readLocalImageDimensions(candidateCachePath);
      if (tDims !== undefined) {
        thumbFileName = candidateThumbName;
        thumbCachedPath = candidateCachePath;
        thumbUrl = `/recipes/${slug}/${candidateThumbName}`;
        thumbWidth = tDims.width;
        thumbHeight = tDims.height;
      }
    }
  }

  const result: PreparedImageVariant = {
    width: dims.width,
    height: dims.height,
    ...(lqipDataUri !== undefined ? { lqipDataUri } : {}),
    ...(thumbFileName !== undefined ? { thumbFileName } : {}),
    ...(thumbCachedPath !== undefined ? { thumbCachedPath } : {}),
    ...(thumbUrl !== undefined ? { thumbUrl } : {}),
    ...(thumbWidth !== undefined ? { thumbWidth } : {}),
    ...(thumbHeight !== undefined ? { thumbHeight } : {}),
  };

  variantCache.set(memoKey, result);
  return result;
}
