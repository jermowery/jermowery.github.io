import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

interface AssetLinksEntry {
  relation: string[];
  target: {
    namespace: string;
    package_name?: string;
    sha256_cert_fingerprints?: string[];
    site?: string;
  };
}

const TARGET_PACKAGE = "dev.mowery.recipes";
const SHA256_COLON_REGEX = /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/;
const SHA256_HEX_REGEX = /^[0-9A-F]{64}$/;

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isAssetLinksEntry(value: unknown): value is AssetLinksEntry {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (!isStringArray(record["relation"])) {
    return false;
  }
  const target = record["target"];
  if (typeof target !== "object" || target === null) {
    return false;
  }
  const targetRecord = target as Record<string, unknown>;
  if (typeof targetRecord["namespace"] !== "string") {
    return false;
  }
  if (
    targetRecord["package_name"] !== undefined &&
    typeof targetRecord["package_name"] !== "string"
  ) {
    return false;
  }
  if (
    targetRecord["sha256_cert_fingerprints"] !== undefined &&
    !isStringArray(targetRecord["sha256_cert_fingerprints"])
  ) {
    return false;
  }
  if (targetRecord["site"] !== undefined && typeof targetRecord["site"] !== "string") {
    return false;
  }
  return true;
}

function parseAssetLinks(raw: string, assetLinksPath: string): AssetLinksEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in ${assetLinksPath}: ${detail}`);
  }
  if (!Array.isArray(parsed) || !parsed.every(isAssetLinksEntry)) {
    throw new Error(`Unexpected assetlinks.json schema in ${assetLinksPath}`);
  }
  return parsed;
}

function writeFileAtomic(targetPath: string, content: string): void {
  const dir = dirname(targetPath);
  const tmpPath = join(
    dir,
    `.assetlinks.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  try {
    writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o644 });
    renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Preserve original error.
    }
    throw err;
  }
}

export function normalizeFingerprint(raw: string): string {
  const trimmed = raw.trim().toUpperCase().replace(/\s+/g, "");
  if (SHA256_COLON_REGEX.test(trimmed)) {
    return trimmed;
  }
  if (SHA256_HEX_REGEX.test(trimmed)) {
    const pairs = trimmed.match(/.{2}/g);
    if (pairs !== null) {
      return pairs.join(":");
    }
  }
  throw new Error(
    `Invalid SHA-256 fingerprint "${raw}". Expected 32 colon-separated hex bytes (AA:BB:...).`,
  );
}

export function addPlayFingerprint(projectRoot: string, rawFingerprint: string): boolean {
  const fingerprint = normalizeFingerprint(rawFingerprint);
  const assetLinksPath = join(projectRoot, "static", ".well-known", "assetlinks.json");
  if (!existsSync(assetLinksPath)) {
    throw new Error(`assetlinks.json not found: ${assetLinksPath}`);
  }
  const entries = parseAssetLinks(readFileSync(assetLinksPath, "utf8"), assetLinksPath);

  let target = entries.find(
    (entry) =>
      entry.target.namespace === "android_app" && entry.target.package_name === TARGET_PACKAGE,
  );
  if (target === undefined) {
    target = {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: TARGET_PACKAGE,
        sha256_cert_fingerprints: [],
      },
    };
    entries.push(target);
  }

  const fingerprints = target.target.sha256_cert_fingerprints ?? [];
  if (fingerprints.includes(fingerprint)) {
    return false;
  }

  target.target.sha256_cert_fingerprints = [...fingerprints, fingerprint];
  writeFileAtomic(assetLinksPath, `${JSON.stringify(entries, null, 2)}\n`);
  return true;
}

if (import.meta.main) {
  const rawFp = process.argv[2];
  if (rawFp === undefined || rawFp.trim() === "") {
    console.error("Usage: bun run play:fingerprint <SHA-256_FINGERPRINT>");
    process.exit(1);
  }
  const projectRoot = resolve(import.meta.dir, "..");
  const added = addPlayFingerprint(projectRoot, rawFp);
  if (added) {
    console.log(
      `Added SHA-256 fingerprint for ${TARGET_PACKAGE} to static/.well-known/assetlinks.json.`,
    );
  } else {
    console.log(`SHA-256 fingerprint already present for ${TARGET_PACKAGE}; no changes needed.`);
  }
}
