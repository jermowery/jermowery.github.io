import { closeSync, existsSync, openSync, readSync } from "node:fs";

export interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

const dimensionCache = new Map<string, ImageDimensions>();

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
