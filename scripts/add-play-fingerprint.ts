import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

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

function normalizeFingerprint(raw: string): string {
  const trimmed = raw.trim().toUpperCase().replace(/\s+/g, "");
  if (SHA256_COLON_REGEX.test(trimmed)) {
    return trimmed;
  }
  if (/^[0-9A-F]{64}$/.test(trimmed)) {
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
  const entries = JSON.parse(readFileSync(assetLinksPath, "utf8")) as AssetLinksEntry[];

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
  writeFileSync(assetLinksPath, `${JSON.stringify(entries, null, 2)}\n`, "utf8");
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
