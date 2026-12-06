import { useSyncExternalStore } from "react";
import type { RepoDiffFile } from "../../shared/protocol.ts";
import type { RepoComparison } from "./repoDiff.ts";

const VIEWED_STORAGE_KEY = "ovis:diff-viewed:v1";
const HIDE_TESTS_STORAGE_KEY = "ovis:diff-hide-tests:v1";
const MAX_VIEWED_SCOPES = 32;

const TEST_DIR_SEGMENTS: ReadonlySet<string> = new Set([
  "__tests__",
  "__mocks__",
  "__fixtures__",
  "test",
  "tests",
  "spec",
  "specs",
]);

/**
 * Identifies common test, spec, mock, and snapshot paths across JS/TS, Go, Python,
 * Rust, Java/Kotlin, C#, Swift, Ruby, and C/C++ repositories.
 */
export function isTestDiffFile(path: string): boolean {
  const normalized = path.replaceAll("\\", "/").replace(/^\/+/, "");
  if (normalized === "") return false;
  const segments = normalized.split("/");
  const file = segments.at(-1) ?? "";
  const lowerFile = file.toLowerCase();

  for (let i = 0; i < segments.length - 1; i++) {
    if (TEST_DIR_SEGMENTS.has(segments[i]!.toLowerCase())) return true;
  }

  if (/\.(?:test|spec|e2e|stories)\.[^./]+$/i.test(lowerFile)) return true;
  if (/_(?:test|spec)\.[^./]+$/i.test(lowerFile)) return true;
  if (/^tests?_.+\.py$/i.test(lowerFile)) return true;
  if (/\.snap$/i.test(lowerFile)) return true;
  if (/(?:Test|Tests|Spec)\.(?:java|kt|kts|cs|swift|m|mm)$/.test(file)) return true;
  return false;
}

export type DiffFileFingerprint = Pick<RepoDiffFile, "status" | "old_path" | "additions" | "deletions" | "binary" | "revision">;

/** Compact fingerprint so a file edited after being marked Viewed automatically becomes unviewed again. */
export function diffFileSignature(file: DiffFileFingerprint): string {
  // Opening an untracked file may discover it is binary; that is not a new revision.
  const binary = file.status !== "untracked" && file.binary === true;
  return `${file.status}:${file.old_path ?? ""}:${file.additions ?? ""}:${file.deletions ?? ""}:${binary ? 1 : 0}:${file.revision ?? ""}`;
}

export function diffReviewScopeKey(
  machineId: string,
  repositoryRoot: string | null,
  comparison: RepoComparison,
): string {
  return [
    machineId,
    repositoryRoot ?? "",
    comparison.scope,
    comparison.base ?? "",
    comparison.head ?? "",
    comparison.comparison?.merge_base_oid ?? "",
  ].join("\n");
}

interface StoredReviewState {
  readonly scopes: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly order: readonly string[];
}

const EMPTY_SCOPES: StoredReviewState = { scopes: {}, order: [] };

const listeners = new Set<() => void>();
let snapshotVersion = 0;
let cachedState: StoredReviewState | null = null;
let cachedHideTests: boolean | null = null;

function notify(): void {
  snapshotVersion += 1;
  for (const listener of listeners) listener();
}

function readStorage(key: string): string | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof window !== "undefined") window.sessionStorage?.setItem(key, value);
  } catch {}
}

function readReviewState(): StoredReviewState {
  if (cachedState !== null) return cachedState;
  const raw = readStorage(VIEWED_STORAGE_KEY);
  if (!raw) {
    cachedState = EMPTY_SCOPES;
    return cachedState;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<StoredReviewState>;
    if (!parsed || typeof parsed !== "object" || typeof parsed.scopes !== "object" || parsed.scopes === null || !Array.isArray(parsed.order)) {
      cachedState = EMPTY_SCOPES;
      return cachedState;
    }
    const scopes: Record<string, Record<string, string>> = {};
    const order: string[] = [];
    for (const key of parsed.order) {
      if (typeof key !== "string") continue;
      const entries = (parsed.scopes as Record<string, unknown>)[key];
      if (!entries || typeof entries !== "object" || Array.isArray(entries)) continue;
      const clean: Record<string, string> = {};
      for (const [path, sig] of Object.entries(entries)) {
        if (typeof sig === "string") clean[path] = sig;
      }
      if (Object.keys(clean).length > 0) {
        scopes[key] = clean;
        order.push(key);
      }
    }
    cachedState = { scopes, order: order.slice(-MAX_VIEWED_SCOPES) };
  } catch {
    cachedState = EMPTY_SCOPES;
  }
  return cachedState;
}

function saveReviewState(next: StoredReviewState): void {
  cachedState = next;
  writeStorage(VIEWED_STORAGE_KEY, JSON.stringify(next));
  notify();
}

function readHideTests(): boolean {
  if (cachedHideTests !== null) return cachedHideTests;
  cachedHideTests = readStorage(HIDE_TESTS_STORAGE_KEY) === "1";
  return cachedHideTests;
}

export function setHideTestDiffFiles(hide: boolean): void {
  if (readHideTests() === hide) return;
  cachedHideTests = hide;
  writeStorage(HIDE_TESTS_STORAGE_KEY, hide ? "1" : "0");
  notify();
}

export function isDiffFileViewed(scopeKey: string, path: string, signature: string): boolean {
  return readReviewState().scopes[scopeKey]?.[path] === signature;
}

export function setDiffFileViewed(scopeKey: string, path: string, signature: string, viewed: boolean): void {
  const current = readReviewState();
  const prevScope = current.scopes[scopeKey] ?? {};
  const already = prevScope[path] === signature;
  if (already === viewed) return;

  const nextScope: Record<string, string> = { ...prevScope };
  if (viewed) nextScope[path] = signature;
  else delete nextScope[path];

  const nextScopes: Record<string, Readonly<Record<string, string>>> = { ...current.scopes };
  const nextOrder = current.order.filter((key) => key !== scopeKey);
  if (Object.keys(nextScope).length > 0) {
    nextScopes[scopeKey] = nextScope;
    nextOrder.push(scopeKey);
    while (nextOrder.length > MAX_VIEWED_SCOPES) {
      const oldest = nextOrder.shift();
      if (oldest !== undefined) delete nextScopes[oldest];
    }
  } else {
    delete nextScopes[scopeKey];
  }
  saveReviewState({ scopes: nextScopes, order: nextOrder });
}

export function toggleDiffFileViewed(scopeKey: string, path: string, signature: string): boolean {
  const next = !isDiffFileViewed(scopeKey, path, signature);
  setDiffFileViewed(scopeKey, path, signature, next);
  return next;
}

export function resetDiffReviewStateForTests(): void {
  cachedState = null;
  cachedHideTests = null;
  try {
    if (typeof window !== "undefined") {
      window.sessionStorage?.removeItem(VIEWED_STORAGE_KEY);
      window.sessionStorage?.removeItem(HIDE_TESTS_STORAGE_KEY);
    }
  } catch {}
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function getVersion(): number {
  return snapshotVersion;
}

export function useHideTestDiffFiles(): readonly [boolean, (next: boolean) => void] {
  useSyncExternalStore(subscribe, getVersion, getVersion);
  return [readHideTests(), setHideTestDiffFiles] as const;
}

export function useDiffFileViewed(scopeKey: string | null, path: string | null, file: DiffFileFingerprint | null): readonly [boolean, () => void] {
  useSyncExternalStore(subscribe, getVersion, getVersion);
  if (scopeKey === null || path === null || file === null) return [false, () => {}] as const;
  const signature = diffFileSignature(file);
  return [
    isDiffFileViewed(scopeKey, path, signature),
    () => { toggleDiffFileViewed(scopeKey, path, signature); },
  ] as const;
}

export function useDiffReviewScope(scopeKey: string | null): {
  isViewed: (file: RepoDiffFile) => boolean;
  toggle: (file: RepoDiffFile) => void;
} {
  useSyncExternalStore(subscribe, getVersion, getVersion);
  return {
    isViewed: (file) => scopeKey !== null && isDiffFileViewed(scopeKey, file.path, diffFileSignature(file)),
    toggle: (file) => {
      if (scopeKey !== null) toggleDiffFileViewed(scopeKey, file.path, diffFileSignature(file));
    },
  };
}
