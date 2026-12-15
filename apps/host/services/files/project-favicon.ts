import { stat } from "node:fs/promises";
import { basename, join } from "node:path";

import type { FileInfo } from "../../../../packages/protocol/protocol.ts";
import { findFile, kindFrom, resolveFilePath } from "./file-view.ts";
import { gitCommonDirFor, lruPut } from "./git-fast.ts";

/**
 * Where a project keeps its icon, best first. A site's favicon leads; then the icons frameworks
 * and app builders keep (Next.js app/, Electron's build/ and resources/, Expo and Flutter
 * assets/), then a square logo, which may be a wordmark.
 */
export const FAVICON_CANDIDATES = [
  "favicon.svg", "favicon.ico", "favicon.png",
  "public/favicon.svg", "public/favicon.ico", "public/favicon.png",
  "static/favicon.svg", "static/favicon.ico", "static/favicon.png",
  "app/icon.svg", "app/icon.png", "app/favicon.ico",
  "src/app/icon.svg", "src/app/icon.png", "src/app/favicon.ico",
  "public/icon.svg", "public/icon.png", "public/apple-touch-icon.png",
  "icon.svg", "icon.png", "build/icon.png", "resources/icon.png", "assets/icon.png",
  "logo.svg", "logo.png", "assets/logo.svg", "assets/logo.png", "public/logo.svg", "public/logo.png",
  "src/assets/logo.svg", "src/assets/logo.png", ".github/logo.svg", ".github/logo.png",
] as const;

export const FAVICON_CACHE_TTL_MS = 60_000;
const ROOT_CACHE_MAX = 128;
const REPO_CACHE_MAX = 64;
let cacheTtlMs = FAVICON_CACHE_TTL_MS;

const rootCache = new Map<string, { icon: FileInfo | null; expiresAt: number }>();
const repoCache = new Map<string, { candidate: string | null; expiresAt: number }>();
const inFlight = new Map<string, Promise<FileInfo | null>>();

export function clearProjectFaviconCache(): void {
  rootCache.clear();
  repoCache.clear();
}

export function setProjectFaviconCacheTtl(ms = FAVICON_CACHE_TTL_MS): void {
  cacheTtlMs = ms;
}

async function statImageFile(fullPath: string): Promise<FileInfo | null> {
  let info;
  try {
    info = await stat(fullPath);
  } catch {
    return null;
  }
  if (!info.isFile()) return null;
  const mime = Bun.file(fullPath).type.split(";")[0] || "application/octet-stream";
  if (kindFrom(mime, () => null) !== "image") return null;
  return {
    path: fullPath,
    name: basename(fullPath),
    size: info.size,
    modified: info.mtime.toISOString(),
    mime,
    kind: "image",
  };
}

function hasNonAscii(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) > 0x7f) return true;
  }
  return false;
}

async function scanFavicon(resolvedRoot: string, repoKey: string | null): Promise<{ candidate: string | null; icon: FileInfo | null }> {
  // Use a sibling checkout's positive candidate as a priority-preserving hint: check [0..hintIdx]
  // in parallel so any higher-priority override in this checkout still wins, while skipping lower-
  // priority candidates when the hint hits. Never skip scanning based on a sibling's negative result.
  let hintIdx = -1;
  if (repoKey !== null && cacheTtlMs > 0) {
    const shared = repoCache.get(repoKey);
    if (shared !== undefined && Date.now() < shared.expiresAt) {
      lruPut(repoCache, repoKey, shared, REPO_CACHE_MAX);
      if (shared.candidate !== null) {
        hintIdx = FAVICON_CANDIDATES.indexOf(shared.candidate as (typeof FAVICON_CANDIDATES)[number]);
      }
    }
  }
  if (hintIdx >= 0) {
    const prefix = FAVICON_CANDIDATES.slice(0, hintIdx + 1);
    const prefixResults = await Promise.all(prefix.map((candidate) => statImageFile(join(resolvedRoot, candidate))));
    for (let index = 0; index < prefixResults.length; index++) {
      const found = prefixResults[index];
      if (found != null) return { candidate: prefix[index]!, icon: found };
    }
    const suffix = FAVICON_CANDIDATES.slice(hintIdx + 1);
    const suffixResults = await Promise.all(suffix.map((candidate) => statImageFile(join(resolvedRoot, candidate))));
    for (let index = 0; index < suffixResults.length; index++) {
      const found = suffixResults[index];
      if (found != null) return { candidate: suffix[index]!, icon: found };
    }
  } else {
    // Parallel non-blocking stat across all candidates (replaces 33 sequential worker-pool roundtrips).
    const results = await Promise.all(FAVICON_CANDIDATES.map((candidate) => statImageFile(join(resolvedRoot, candidate))));
    for (let index = 0; index < results.length; index++) {
      const found = results[index];
      if (found != null) return { candidate: FAVICON_CANDIDATES[index]!, icon: found };
    }
  }

  // Fallback for non-ASCII roots whose on-disk form differs (macOS NFD/NFC).
  if (hasNonAscii(resolvedRoot)) {
    const rootExists = await stat(resolvedRoot).then((s) => s.isDirectory(), () => false);
    if (!rootExists) {
      const fallback = await Promise.all(FAVICON_CANDIDATES.map(async (candidate) => {
        const found = await findFile(join(resolvedRoot, candidate), null, () => Promise.resolve(null));
        return found !== null && "info" in found && found.info.kind === "image" ? { candidate, icon: found.info } : null;
      }));
      for (const hit of fallback) if (hit !== null) return hit;
    }
  }

  return { candidate: null, icon: null };
}

/**
 * The best candidate in `root` that is an image, or null. Each place is read as GET /api/fs/stat
 * reads `<root>/<place>` with no pane: `root` is absolute or `~/…`, and a relative one, with no
 * pane folder to be relative to, keeps no icon.
 */
export async function findProjectFavicon(root: string): Promise<FileInfo | null> {
  const resolvedRoot = resolveFilePath(root, null);
  if (resolvedRoot === null) return null;
  const now = Date.now();
  if (cacheTtlMs > 0) {
    const cached = rootCache.get(resolvedRoot);
    if (cached !== undefined && now < cached.expiresAt) {
      lruPut(rootCache, resolvedRoot, cached, ROOT_CACHE_MAX);
      return cached.icon;
    }
    if (cached !== undefined) rootCache.delete(resolvedRoot);
  }
  const existing = inFlight.get(resolvedRoot);
  if (existing !== undefined) return existing;

  const repoKey = gitCommonDirFor(resolvedRoot);
  const promise = scanFavicon(resolvedRoot, repoKey).then(({ candidate, icon }) => {
    if (cacheTtlMs > 0) {
      const expiresAt = Date.now() + cacheTtlMs;
      lruPut(rootCache, resolvedRoot, { icon, expiresAt }, ROOT_CACHE_MAX);
      if (repoKey !== null) lruPut(repoCache, repoKey, { candidate, expiresAt }, REPO_CACHE_MAX);
    }
    return icon;
  }).finally(() => {
    if (inFlight.get(resolvedRoot) === promise) inFlight.delete(resolvedRoot);
  });
  inFlight.set(resolvedRoot, promise);
  return promise;
}
