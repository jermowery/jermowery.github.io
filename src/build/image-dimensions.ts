import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, extname, join, resolve } from "node:path";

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

function readUint16BE(buf: Uint8Array, offset: number): number {
  return ((buf[offset] ?? 0) << 8) | (buf[offset + 1] ?? 0);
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

function parseJpegDimensions(fd: number, fileSize: number): ImageDimensions | undefined {
  // Scan JPEG markers sequentially starting after SOI (0xFF 0xD8)
  const buf = new Uint8Array(Math.min(fileSize, 65536));
  let offset = 2;
  let chunkStart = 0;
  let chunkLen = readSync(fd, buf, 0, buf.length, 0);

  const ensureBytes = (pos: number, needed: number): boolean => {
    if (pos + needed > fileSize) {
      return false;
    }
    if (pos >= chunkStart && pos + needed <= chunkStart + chunkLen) {
      return true;
    }
    chunkStart = pos;
    const toRead = Math.min(buf.length, fileSize - pos);
    chunkLen = readSync(fd, buf, 0, toRead, pos);
    return chunkLen >= needed;
  };

  while (offset + 4 <= fileSize) {
    if (!ensureBytes(offset, 4)) {
      return undefined;
    }
    let rel = offset - chunkStart;
    // Skip any 0xFF fill bytes before marker
    while (buf[rel] === 0xff) {
      offset += 1;
      if (!ensureBytes(offset, 3)) {
        return undefined;
      }
      rel = offset - chunkStart;
    }
    // Previous byte had to be 0xFF
    if (offset === 2) {
      return undefined;
    }
    const marker = buf[rel] ?? 0;
    offset += 1;

    // Standalone markers without length field (TEM, RST0-RST7, SOI, EOI)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      if (marker === 0xd9 || marker === 0xda) {
        return undefined;
      }
      continue;
    }
    // Start of Scan (SOS): image data follows, no SOF found before it
    if (marker === 0xda) {
      return undefined;
    }

    if (!ensureBytes(offset, 2)) {
      return undefined;
    }
    const segLen = readUint16BE(buf, offset - chunkStart);
    if (segLen < 2) {
      return undefined;
    }

    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (segLen < 7 || !ensureBytes(offset, 7)) {
        return undefined;
      }
      const height = readUint16BE(buf, offset - chunkStart + 3);
      const width = readUint16BE(buf, offset - chunkStart + 5);
      if (width > 0 && height > 0) {
        return { width, height };
      }
      return undefined;
    }

    offset += segLen;
  }

  return undefined;
}

/**
 * Finds the nearest repository/project root containing `package.json` above `startPath`,
 * falling back cleanly to `dirname(startPath)` so callers never depend on fixed `..` depth.
 */
function findDefaultImageCacheDir(srcPath: string): string {
  let current = resolve(dirname(srcPath));
  while (true) {
    if (existsSync(join(current, "package.json"))) {
      return join(current, ".cache", "images");
    }
    const parent = dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return join(resolve(dirname(srcPath)), ".cache", "images");
}

/**
 * Reads intrinsic pixel width and height directly from WebP, PNG, or JPEG file headers.
 */
export function readLocalImageDimensions(filePath: string): ImageDimensions | undefined {
  if (!existsSync(filePath)) {
    return undefined;
  }

  const stat = statSync(filePath);
  const cacheKey = `${filePath}:${stat.size}:${Math.floor(stat.mtimeMs)}`;
  const cached = dimensionCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  const header = new Uint8Array(64);
  let bytesRead = 0;
  let dims: ImageDimensions | undefined;
  const fd = openSync(filePath, "r");
  try {
    bytesRead = readSync(fd, header, 0, Math.min(header.length, stat.size), 0);

    // 1. WebP (RIFF....WEBP)
    if (
      bytesRead >= 24 &&
      asciiSlice(header, 0, 4) === "RIFF" &&
      asciiSlice(header, 8, 12) === "WEBP"
    ) {
      const chunkType = asciiSlice(header, 12, 16);
      if (chunkType === "VP8 " && bytesRead >= 30) {
        if (header[23] === 0x9d && header[24] === 0x01 && header[25] === 0x2a) {
          const width = readUint16LE(header, 26) & 0x3fff;
          const height = readUint16LE(header, 28) & 0x3fff;
          if (width > 0 && height > 0) {
            dims = { width, height };
          }
        }
      } else if (chunkType === "VP8L" && bytesRead >= 25 && header[20] === 0x2f) {
        const bits = readUint32LE(header, 21);
        const width = (bits & 0x3fff) + 1;
        const height = ((bits >>> 14) & 0x3fff) + 1;
        if (width > 0 && height > 0) {
          dims = { width, height };
        }
      } else if (chunkType === "VP8X" && bytesRead >= 30) {
        const width = readUint24LE(header, 24) + 1;
        const height = readUint24LE(header, 27) + 1;
        if (width > 0 && height > 0) {
          dims = { width, height };
        }
      }
    }

    // 2. PNG (\x89PNG\r\n\x1a\n + IHDR)
    if (
      dims === undefined &&
      bytesRead >= 24 &&
      header[0] === 0x89 &&
      asciiSlice(header, 1, 4) === "PNG" &&
      asciiSlice(header, 12, 16) === "IHDR"
    ) {
      const width = readUint32BE(header, 16);
      const height = readUint32BE(header, 20);
      if (width > 0 && height > 0) {
        dims = { width, height };
      }
    }

    // 3. JPEG (SOI 0xFF 0xD8 + SOF marker)
    if (dims === undefined && bytesRead >= 4 && header[0] === 0xff && header[1] === 0xd8) {
      dims = parseJpegDimensions(fd, stat.size);
    }
  } finally {
    closeSync(fd);
  }

  if (dims !== undefined) {
    dimensionCache.set(cacheKey, dims);
  }
  return dims;
}

function runCwebpResize(srcPath: string, outPath: string, width: number, quality: number): boolean {
  try {
    const proc = Bun.spawnSync([
      "cwebp",
      "-quiet",
      "-resize",
      String(width),
      "0",
      "-q",
      String(quality),
      srcPath,
      "-o",
      outPath,
    ]);
    if (proc.exitCode !== 0 || !existsSync(outPath) || statSync(outPath).size === 0) {
      if (existsSync(outPath)) {
        rmSync(outPath, { force: true });
      }
      return false;
    }
    return true;
  } catch {
    if (existsSync(outPath)) {
      rmSync(outPath, { force: true });
    }
    return false;
  }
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

  const stat = statSync(srcPath);
  const fileSize = stat.size;
  const mtimeSec = Math.floor(stat.mtimeMs);
  const resolvedCacheDir = options.cacheDir ?? findDefaultImageCacheDir(srcPath);
  const memoKey = `${resolvedCacheDir}:${srcPath}:${fileSize}:${mtimeSec}`;
  const memoized = variantCache.get(memoKey);
  if (memoized !== undefined) {
    return memoized;
  }

  const dims = readLocalImageDimensions(srcPath);
  if (dims === undefined) {
    return undefined;
  }

  mkdirSync(resolvedCacheDir, { recursive: true });

  const ext = extname(imgFileName);
  const stem = ext !== "" ? imgFileName.slice(0, -ext.length) : imgFileName;
  const safeCachePrefix = `${slug}-${stem}-${fileSize}-${mtimeSec}`.replace(
    /[^a-zA-Z0-9._-]/g,
    "_",
  );

  // 1. 24px WebP blur-up LQIP
  let lqipDataUri: string | undefined;
  const cachedLqipPath = join(resolvedCacheDir, `${safeCachePrefix}-lqip24.webp`);
  const lqipOk =
    (existsSync(cachedLqipPath) && statSync(cachedLqipPath).size > 0) ||
    runCwebpResize(srcPath, cachedLqipPath, 24, 35);
  if (lqipOk && existsSync(cachedLqipPath)) {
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
    const thumbOk =
      (existsSync(candidateCachePath) && statSync(candidateCachePath).size > 0) ||
      runCwebpResize(srcPath, candidateCachePath, 600, 78);
    if (thumbOk && existsSync(candidateCachePath)) {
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
