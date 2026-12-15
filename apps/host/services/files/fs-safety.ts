/**
 * Shared handle-based file and directory safety verifier for `/api/fs/*` and `/api/workspace/directories`.
 *
 * Every read, stat, edit-read, favicon probe, and directory listing opens once, walks segments
 * without following symlinks or reparse points (`apps/host/platform/held-open.ts`), verifies the
 * opened handle's identity, device, mount table, link count, file type, protected-root overlap, and
 * canonical final path, and serves directly from that verified handle. Any check that cannot be
 * completed fails closed on Linux, macOS, and Windows.
 */
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, posix, win32 } from "node:path";

import { userHome } from "../../../../packages/protocol/user-home.ts";
import { heldOpenPlatform, openHeldDirectory, type Held, type HeldStat } from "../../platform/held-open.ts";
import { scrubAbsolutePaths } from "../../platform/http.ts";
import { defaultStateDir, stateDirNames } from "../../platform/update-state.ts";

export { scrubAbsolutePaths };

const MAX_REL_PATH_BYTES = 4_096;
const MAX_REL_PATH_SEGMENTS = 128;
const MAX_LINK_HOPS = 40;
const DEFAULT_STATE_WALK_MAX_ENTRIES = 16_384;

const CREDENTIAL_SUBDIRS = [".ssh", ".aws", ".gnupg", ".claude", ".codex"] as const;

/** Structured refusal whose message never contains an absolute path. */
export class FileSafetyError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "FileSafetyError";
  }
}

export interface SerializedFileSafetyRefusal {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

export function serializeRefusal(error: FileSafetyError): SerializedFileSafetyRefusal {
  return { status: error.status, code: error.code, message: error.message };
}

export interface StatLike {
  isSymbolicLink(): boolean;
  isDirectory(): boolean;
  isFile(): boolean;
  dev: bigint;
  ino: bigint;
}

export interface FileSafetyPolicy {
  readonly stateDir?: string | undefined;
  readonly extraStateDirs?: readonly (string | null | undefined)[] | undefined;
  readonly homeDir?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly openDirectory?: ((path: string, walk?: boolean) => Held) | undefined;
  readonly readMountInfo?: (() => string) | undefined;
  readonly lstat?: ((path: string) => StatLike | undefined) | undefined;
  readonly readlink?: ((path: string) => string) | undefined;
  readonly realpath?: ((path: string) => string) | undefined;
  readonly readdir?: ((path: string) => { name: string; isSymbolicLink(): boolean; isFile(): boolean }[]) | undefined;
  readonly stateWalkMaxEntries?: number | undefined;
  /**
   * When true, an unscoped directory listing of an ancestor of protected directories (such as `~`
   * for the folder browser) is permitted, while protected directories themselves and everything
   * inside them remain refused. Workspace roots ALWAYS keep this false (Case 6).
   */
  readonly allowProtectedAncestor?: boolean | undefined;
  /** Test seam invoked right before opening each walked segment. */
  readonly beforeSegmentOpen?: ((segment: string, isLeaf: boolean) => void) | undefined;
  /** Test seam invoked right after opening the leaf handle and before post-open verification. */
  readonly afterLeafOpen?: ((handle: Held) => void) | undefined;
}

export interface VerifiedOpenResult {
  readonly handle: Held;
  readonly stat: HeldStat;
  /** Canonical final path reported by the opened handle itself. */
  readonly path: string;
  /** Canonical path of the workspace root when opened under a root, else the parent directory. */
  readonly rootPath: string;
}

interface FsOps {
  readonly openDirectory: (path: string, walk?: boolean) => Held;
  readonly readMountInfo: () => string;
  readonly lstat: (path: string) => StatLike | undefined;
  readonly readlink: (path: string) => string;
  readonly realpath: (path: string) => string;
  readonly readdir: (path: string) => { name: string; isSymbolicLink(): boolean; isFile(): boolean }[];
}

function defaultFsOps(policy: FileSafetyPolicy): FsOps {
  return {
    openDirectory: policy.openDirectory ?? openHeldDirectory,
    readMountInfo: policy.readMountInfo ?? (() => readFileSync("/proc/self/mountinfo", "utf8")),
    lstat: policy.lstat ?? ((target) => lstatSync(target, { bigint: true, throwIfNoEntry: false })),
    readlink: policy.readlink ?? ((target) => readlinkSync(target, "utf8")),
    realpath: policy.realpath ?? ((target) => realpathSync(target)),
    readdir: policy.readdir ?? ((target) => readdirSync(target, { withFileTypes: true })),
  };
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isNotFoundError(error: unknown): boolean {
  const err = error as NodeJS.ErrnoException | undefined;
  if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return true;
  const message = err?.message ?? "";
  return /ENOENT|ENOTDIR|no such file|cannot find the (file|path)|0xc0000034|0xc000003a|0xc0000056/i.test(message);
}

function isSymlinkError(error: unknown): boolean {
  const err = error as NodeJS.ErrnoException | undefined;
  return err?.code === "ELOOP";
}

function isDirectoryError(error: unknown): boolean {
  const err = error as NodeJS.ErrnoException | undefined;
  return err?.code === "EISDIR";
}

function pathOps(platform: NodeJS.Platform) {
  return platform === "win32" ? win32 : posix;
}

function stripWindowsDevicePrefix(value: string): string {
  if (value.startsWith("\\\\?\\UNC\\") || value.startsWith("\\??\\UNC\\")) return `\\\\${value.slice(8)}`;
  if (value.startsWith("\\\\?\\") || value.startsWith("\\??\\")) return value.slice(4);
  return value;
}

export function normalizeForCompare(target: string, platform: NodeJS.Platform): string {
  const cleaned = platform === "win32" ? stripWindowsDevicePrefix(target).replaceAll("/", "\\") : target;
  if (platform === "win32") {
    const trimmed = cleaned.length > 3 ? cleaned.replace(/\\+$/, "") : cleaned;
    return trimmed.toLowerCase();
  }
  return cleaned.length > 1 ? cleaned.replace(/\/+$/, "") : cleaned;
}

export function sameOrInside(candidate: string, ancestor: string, platform: NodeJS.Platform): boolean {
  const a = normalizeForCompare(candidate, platform);
  const b = normalizeForCompare(ancestor, platform);
  if (a === b) return true;
  const sepChar = platform === "win32" ? "\\" : "/";
  const prefix = b.endsWith(sepChar) ? b : `${b}${sepChar}`;
  return a.startsWith(prefix);
}

function isUnlinkedHeldPath(heldPath: string, platform: NodeJS.Platform): boolean {
  if (heldPath.length === 0) return true;
  return platform === "linux" && heldPath.endsWith(" (deleted)");
}

/** Splits an absolute canonical path into path segments (excluding root/drive/UNC server+share prefix). */
export function pathSegments(fullPath: string, platform: NodeJS.Platform): string[] {
  const stripped = platform === "win32" ? stripWindowsDevicePrefix(fullPath).replaceAll("/", "\\") : fullPath;
  if (platform === "win32") {
    const drive = /^[A-Za-z]:\\(.*)$/s.exec(stripped);
    if (drive !== null) return drive[1]!.split("\\").filter(Boolean);
    const unc = /^\\\\[^\\]+\\[^\\]+(?:\\(.*))?$/s.exec(stripped);
    if (unc !== null) return (unc[1] ?? "").split("\\").filter(Boolean);
    return stripped.split("\\").filter(Boolean);
  }
  return stripped.split("/").filter(Boolean);
}

/**
 * Returns true if `segments` (relative or full canonical path segments) name a sensitive credential
 * or configuration file: `.env`, `.env.*`, `*.key`, `devices.json`, or `.git/config`.
 * Because callers pass full canonical segments (and `[basename(root), ...relSegments]`), a workspace
 * root that is itself `.git` still matches `.git/config` when `config` is requested, and Windows
 * 8.3 short-name aliases are caught via the opened handle's canonical final path.
 */
export function isSensitivePathSegments(segments: readonly string[]): boolean {
  for (let i = 0; i < segments.length; i += 1) {
    const lower = segments[i]!.toLowerCase();
    if (lower === ".env" || lower.startsWith(".env.") || lower.endsWith(".key") || lower === "devices.json") {
      return true;
    }
    if (lower === ".git" && segments[i + 1]?.toLowerCase() === "config") {
      return true;
    }
  }
  return false;
}

/**
 * Validates a relative path under a workspace root. Strips benign `.` segments (e.g. `./out/a.svg`),
 * refuses `..` traversal, leading slashes, backslashes on POSIX, colons on Windows (drive/ADS),
 * control characters, and oversized paths.
 */
export function validateRelativeSegments(relPath: string, platform: NodeJS.Platform = process.platform): string[] {
  if (typeof relPath !== "string" || relPath.length === 0) {
    throw new FileSafetyError(400, "invalid_path", "Path must be a non-empty relative path.");
  }
  if (Buffer.byteLength(relPath) > MAX_REL_PATH_BYTES) {
    throw new FileSafetyError(400, "invalid_path", "Path exceeds maximum allowed length.");
  }
  if (hasControlChar(relPath) || relPath.startsWith("/") || relPath.startsWith("\\")) {
    throw new FileSafetyError(400, "invalid_path", "Path must be a clean relative path.");
  }
  if (platform === "win32" && relPath.includes(":")) {
    throw new FileSafetyError(400, "invalid_path", "Path must not contain drive or stream separators.");
  }
  if (platform !== "win32" && relPath.includes("\\")) {
    throw new FileSafetyError(400, "invalid_path", "Path must not contain backslashes.");
  }
  const rawParts = platform === "win32" ? relPath.split(/[\\/]/) : relPath.split("/");
  const segments: string[] = [];
  for (const part of rawParts) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      throw new FileSafetyError(403, "outside_root", "Path cannot escape the workspace root.");
    }
    if (platform === "win32" && part.includes(":")) {
      throw new FileSafetyError(400, "invalid_path", "Path must not contain drive or stream separators.");
    }
    segments.push(part);
  }
  if (segments.length > MAX_REL_PATH_SEGMENTS) {
    throw new FileSafetyError(400, "invalid_path", "Path has too many segments.");
  }
  return segments;
}

export interface LinuxMountInfoEntry {
  readonly mountId: string;
  readonly majorMinor: string;
  readonly mountRoot: string;
  readonly mountPoint: string;
}

function unescapeMountInfoField(field: string): string {
  return field.replace(/\\([0-7]{3})/g, (_, oct: string) => String.fromCharCode(parseInt(oct, 8)));
}

/** Parses Linux `/proc/self/mountinfo` entries (`mountId`, `majorMinor`, `mountRoot`, `mountPoint`). */
export function parseLinuxMountInfo(text: string): LinuxMountInfoEntry[] {
  const out: LinuxMountInfoEntry[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const sepIdx = trimmed.indexOf(" - ");
    const left = sepIdx >= 0 ? trimmed.slice(0, sepIdx) : trimmed;
    const fields = left.split(" ");
    if (fields.length < 5) continue;
    out.push({
      mountId: fields[0]!,
      majorMinor: fields[2]!,
      mountRoot: unescapeMountInfoField(fields[3]!),
      mountPoint: unescapeMountInfoField(fields[4]!),
    });
  }
  return out;
}

function normalizeLinkTarget(linkPath: string, rawTarget: string, platform: NodeJS.Platform): string {
  const ops = pathOps(platform);
  if (platform === "win32") {
    const cleaned = stripWindowsDevicePrefix(rawTarget).replaceAll("/", "\\");
    return ops.isAbsolute(cleaned) ? cleaned : ops.resolve(ops.dirname(linkPath), cleaned);
  }
  return ops.isAbsolute(rawTarget) ? rawTarget : ops.resolve(ops.dirname(linkPath), rawTarget);
}

/**
 * Resolves symlinks and Windows NTFS junctions across every component of `startPath` with bounded
 * hops, without relying on `realpathSync` (which throws `EUNKNOWN` on live Windows NTFS junctions
 * in Bun). Records all intermediate paths encountered and fails closed whenever `lstat` or
 * `readlink` fails with a non-not-found error, or on link loops / excessive hops.
 */
function resolveLinkChain(
  startPath: string,
  platform: NodeJS.Platform,
  ops: FsOps,
  failError: () => FileSafetyError,
): { resolved: string; exists: boolean; isDirectory: boolean; seenPaths: string[] } {
  const p = pathOps(platform);
  let current = platform === "win32" ? stripWindowsDevicePrefix(startPath).replaceAll("/", "\\") : startPath;
  const seenPaths: string[] = [current];
  let hops = 0;

  for (;;) {
    const parsed = p.parse(current);
    const rootPrefix = parsed.root;
    const rest = current.slice(rootPrefix.length).split(platform === "win32" ? "\\" : "/").filter(Boolean);
    if (rest.length === 0) {
      let rootEntry: StatLike | undefined;
      try {
        rootEntry = ops.lstat(current);
      } catch (error) {
        if (isNotFoundError(error)) return { resolved: current, exists: false, isDirectory: false, seenPaths };
        throw failError();
      }
      if (rootEntry === undefined) return { resolved: current, exists: false, isDirectory: false, seenPaths };
      return { resolved: current, exists: true, isDirectory: rootEntry.isDirectory(), seenPaths };
    }

    let cursor = rootPrefix;
    let expanded = false;
    let lastEntry: StatLike | undefined;

    for (let i = 0; i < rest.length; i += 1) {
      cursor = i === 0 ? `${rootPrefix}${rest[i]!}` : p.join(cursor, rest[i]!);
      let entry: StatLike | undefined;
      try {
        entry = ops.lstat(cursor);
      } catch (error) {
        if (isNotFoundError(error)) {
          return { resolved: current, exists: false, isDirectory: false, seenPaths };
        }
        throw failError();
      }
      if (entry === undefined) {
        return { resolved: current, exists: false, isDirectory: false, seenPaths };
      }
      if (entry.isSymbolicLink()) {
        hops += 1;
        if (hops > MAX_LINK_HOPS) throw failError();
        let rawTarget: string;
        try {
          rawTarget = ops.readlink(cursor);
        } catch {
          // Fail closed whenever a symlink or Windows NTFS junction cannot be resolved.
          throw failError();
        }
        const resolvedLink = normalizeLinkTarget(cursor, rawTarget, platform);
        const tail = rest.slice(i + 1);
        const nextFull = tail.length === 0 ? resolvedLink : p.join(resolvedLink, ...tail);
        if (seenPaths.some((prev) => normalizeForCompare(prev, platform) === normalizeForCompare(nextFull, platform))) {
          throw failError();
        }
        seenPaths.push(resolvedLink);
        if (nextFull !== resolvedLink) seenPaths.push(nextFull);
        current = nextFull;
        expanded = true;
        break;
      }
      lastEntry = entry;
    }

    if (!expanded) {
      return {
        resolved: current,
        exists: lastEntry !== undefined,
        isDirectory: lastEntry?.isDirectory() ?? false,
        seenPaths,
      };
    }
  }
}

/** Canonicalizes a path if it exists, otherwise canonicalizes its nearest existing ancestor. */
function canonicalizeExistingOrNearest(target: string, platform: NodeJS.Platform, ops: FsOps): string {
  const p = pathOps(platform);
  const absolute = p.resolve(target);
  const tail: string[] = [];
  let cursor = absolute;
  for (;;) {
    try {
      const real = ops.realpath(cursor);
      return tail.length === 0 ? real : p.join(real, ...tail.reverse());
    } catch {
      const parent = p.dirname(cursor);
      if (parent === cursor) return absolute;
      const base = cursor.slice(parent.length + (parent.endsWith(p.sep) ? 0 : 1));
      tail.push(base);
      cursor = parent;
    }
  }
}

export interface ProtectedEntry {
  readonly paths: readonly string[];
  readonly identity: string | null;
  readonly ancestorIdentities: readonly string[];
}

function collectStateDirs(policy: FileSafetyPolicy, platform: NodeJS.Platform): string[] {
  const env = policy.env ?? process.env;
  const { legacy, next } = stateDirNames(env);
  const candidates: string[] = [];
  if (policy.stateDir) candidates.push(policy.stateDir);
  else candidates.push(defaultStateDir(env));
  candidates.push(next, legacy);
  if (policy.extraStateDirs) {
    for (const extra of policy.extraStateDirs) {
      if (extra) candidates.push(extra);
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const dir of candidates) {
    if (!dir) continue;
    const norm = normalizeForCompare(dir, platform);
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push(dir);
  }
  return out;
}

function collectProtectedRawPaths(policy: FileSafetyPolicy, platform: NodeJS.Platform): { stateDirs: string[]; allDirs: string[] } {
  const env = policy.env ?? process.env;
  const stateDirs = collectStateDirs(policy, platform);
  const homes = new Set<string>();
  if (policy.homeDir) homes.add(policy.homeDir);
  const resolvedUserHome = userHome(env, platform);
  if (resolvedUserHome) homes.add(resolvedUserHome);
  if (policy.homeDir === undefined && policy.env === undefined) {
    const osHome = homedir();
    if (osHome) homes.add(osHome);
  }
  const p = pathOps(platform);
  const allDirs = [...stateDirs];
  for (const home of homes) {
    for (const sub of CREDENTIAL_SUBDIRS) {
      allDirs.push(p.join(home, sub));
    }
  }
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const dir of allDirs) {
    const key = normalizeForCompare(dir, platform);
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(dir);
  }
  return { stateDirs, allDirs: deduped };
}

function readDirectoryIdentity(
  dirPath: string,
  platform: NodeJS.Platform,
  ops: FsOps,
  failError: () => FileSafetyError,
): { identity: string | null; canonicalPath: string | null } {
  if (platform === "win32") {
    let held: Held | null = null;
    try {
      held = ops.openDirectory(dirPath, false);
      return { identity: held.stat().identity, canonicalPath: held.path() };
    } catch (error) {
      if (isNotFoundError(error)) return { identity: null, canonicalPath: null };
      throw failError();
    } finally {
      held?.close();
    }
  }
  try {
    const stat = ops.lstat(dirPath);
    if (stat === undefined) return { identity: null, canonicalPath: null };
    return { identity: `${stat.dev}:${stat.ino}`, canonicalPath: null };
  } catch (error) {
    if (isNotFoundError(error)) return { identity: null, canonicalPath: null };
    throw failError();
  }
}

function collectAncestorIdentities(
  dirPath: string,
  platform: NodeJS.Platform,
  ops: FsOps,
): string[] {
  const p = pathOps(platform);
  const ids: string[] = [];
  let cursor = p.dirname(dirPath);
  for (let depth = 0; depth < MAX_REL_PATH_SEGMENTS; depth += 1) {
    const parent = p.dirname(cursor);
    if (platform === "win32") {
      let held: Held | null = null;
      try {
        held = ops.openDirectory(cursor, false);
        ids.push(held.stat().identity);
      } catch {
        // Ancestor may be inaccessible or non-existent.
      } finally {
        held?.close();
      }
    } else {
      try {
        const st = ops.lstat(cursor);
        if (st !== undefined && st.isDirectory()) ids.push(`${st.dev}:${st.ino}`);
      } catch {
        // Ignore unreadable ancestor outside target.
      }
    }
    if (parent === cursor) break;
    cursor = parent;
  }
  return ids;
}

/**
 * Resolves all protected directories (Ovis state dirs and `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.claude`,
 * `~/.codex`), including Windows NTFS junctions and POSIX symlinks on BOTH the entry itself AND its
 * ancestor components. Fails closed if any protected symlink/junction cannot be resolved.
 */
export function resolveProtectedEntries(policy: FileSafetyPolicy): { stateDirs: string[]; entries: ProtectedEntry[] } {
  const platform = policy.platform ?? process.platform;
  const ops = defaultFsOps(policy);
  const failUnverifiable = () => new FileSafetyError(403, "protected_path_unverifiable", "A protected directory could not be verified.");
  const { stateDirs, allDirs } = collectProtectedRawPaths(policy, platform);
  const entries: ProtectedEntry[] = [];

  for (const rawDir of allDirs) {
    const paths = new Set<string>();
    const p = pathOps(platform);
    const absolute = p.resolve(rawDir);
    paths.add(absolute);

    // Resolve any link/junction on the protected path itself (critical for Windows NTFS junctions
    // where realpathSync fails with EUNKNOWN while readlinkSync succeeds, and fails closed if
    // resolving the junction fails).
    const chain = resolveLinkChain(absolute, platform, ops, failUnverifiable);
    for (const seen of chain.seenPaths) paths.add(seen);
    const canonical = canonicalizeExistingOrNearest(chain.resolved, platform, ops);
    paths.add(canonical);

    // Also resolve ancestor links on Windows (e.g., a junction at ~/.config or user home).
    let identity: string | null = null;
    let ancestorIdentities: string[] = [];
    if (chain.exists && chain.isDirectory) {
      const targetToInspect = platform === "win32" ? chain.resolved : canonical;
      const probed = readDirectoryIdentity(targetToInspect, platform, ops, failUnverifiable);
      identity = probed.identity;
      if (probed.canonicalPath) paths.add(probed.canonicalPath);
      ancestorIdentities = collectAncestorIdentities(probed.canonicalPath ?? targetToInspect, platform, ops);
    }

    entries.push({
      paths: [...paths],
      identity,
      ancestorIdentities,
    });
  }

  return { stateDirs, entries };
}

function checkProtectedOverlap(
  candidatePath: string,
  candidateIdentity: string | null,
  protectedEntries: readonly ProtectedEntry[],
  platform: NodeJS.Platform,
  ops: FsOps,
  includeAncestors: boolean,
  code: "forbidden_root" | "bind_mount_refused",
): void {
  const message = code === "bind_mount_refused"
    ? "Mount overlaps a protected state or credential directory."
    : "Target overlaps a protected state or credential directory.";

  for (const entry of protectedEntries) {
    for (const protectedPath of entry.paths) {
      if (sameOrInside(candidatePath, protectedPath, platform)) {
        throw new FileSafetyError(403, code, message);
      }
      if (includeAncestors && sameOrInside(protectedPath, candidatePath, platform)) {
        throw new FileSafetyError(403, code, message);
      }
    }
    if (candidateIdentity !== null) {
      if (entry.identity !== null && entry.identity === candidateIdentity) {
        throw new FileSafetyError(403, code, message);
      }
      if (includeAncestors && entry.ancestorIdentities.includes(candidateIdentity)) {
        throw new FileSafetyError(403, code, message);
      }
    }
  }

  // Also walk up candidate's existing ancestors by identity to catch symlink/bind aliases.
  if (candidateIdentity !== null) {
    const protectedIds = new Set(protectedEntries.map((e) => e.identity).filter((id): id is string => id !== null));
    if (protectedIds.size > 0) {
      for (const ancestorId of collectAncestorIdentities(candidatePath, platform, ops)) {
        if (protectedIds.has(ancestorId)) {
          throw new FileSafetyError(403, code, message);
        }
      }
    }
  }
}

/**
 * Verifies mount identity and Linux `/proc/self/mountinfo` peers for an opened handle:
 * - All platforms require `stat.mountId !== null` (fail closed `403 mount_unverifiable`).
 * - Linux inspects ALL mountinfo entries sharing `majorMinor` — including `mountRoot === "/"`
 *   (Case 5: a separate filesystem mounted under a protected folder and also bind-mounted at a
 *   workspace) AND subtree bind mounts `mountRoot !== "/"` (Case 4).
 */
export function verifyMountForHandle(
  stat: HeldStat,
  heldPath: string,
  protectedEntries: readonly ProtectedEntry[],
  platform: NodeJS.Platform,
  ops: FsOps,
  includeAncestors: boolean,
): void {
  if (stat.mountId === null) {
    throw new FileSafetyError(403, "mount_unverifiable", "Mount identity could not be verified.");
  }
  if (platform !== "linux") return;

  let mountInfoText: string;
  try {
    mountInfoText = ops.readMountInfo();
  } catch {
    throw new FileSafetyError(403, "mount_unverifiable", "Linux mount table could not be read.");
  }

  const entries = parseLinuxMountInfo(mountInfoText);
  const entry = entries.find((candidate) => candidate.mountId === stat.mountId);
  if (entry === undefined) {
    throw new FileSafetyError(403, "mount_unverifiable", "Handle mount entry was not found in mount table.");
  }

  if (!sameOrInside(heldPath, entry.mountPoint, "linux")) {
    throw new FileSafetyError(403, "bind_mount_refused", "Handle path does not match its mount point.");
  }

  const relUnderEntry = posix.relative(entry.mountPoint, heldPath);
  if (relUnderEntry === ".." || relUnderEntry.startsWith("../") || relUnderEntry.startsWith("/")) {
    throw new FileSafetyError(403, "bind_mount_refused", "Handle relative mount path could not be verified.");
  }
  const fsPath = posix.join(entry.mountRoot, relUnderEntry);
  const peers = entries.filter((candidate) => candidate.majorMinor === entry.majorMinor);

  // Also check `fsPath` directly when `entry.mountRoot !== "/"` in case a bind mount's raw root
  // itself names a protected directory without an in-namespace "/" mount.
  if (entry.mountRoot !== "/") {
    checkProtectedOverlap(fsPath, null, protectedEntries, "linux", ops, includeAncestors, "bind_mount_refused");
  }

  for (const peer of peers) {
    if (sameOrInside(fsPath, peer.mountRoot, "linux")) {
      const relUnderPeer = posix.relative(peer.mountRoot, fsPath);
      const aliasPath = posix.join(peer.mountPoint, relUnderPeer);
      checkProtectedOverlap(aliasPath, null, protectedEntries, "linux", ops, includeAncestors, "bind_mount_refused");
    }
    // If checking a workspace root and a subtree of this filesystem is mounted under a protected
    // directory, refuse because the workspace root is an ancestor of that protected subtree.
    if (includeAncestors && sameOrInside(peer.mountRoot, fsPath, "linux")) {
      checkProtectedOverlap(peer.mountPoint, null, protectedEntries, "linux", ops, false, "bind_mount_refused");
    }
  }
}

/**
 * Defense-in-depth top-level Ovis state-file identity guard. Fails closed (`503 state_guard_unavailable`)
 * if an existing state directory cannot be inspected completely or exceeds `maxEntries`.
 */
export function collectStateFileIdentities(
  stateDirs: readonly string[],
  platform: NodeJS.Platform,
  maxEntries: number,
  ops: FsOps,
): Set<string> {
  const ids = new Set<string>();
  const visitedDirs = new Set<string>();
  let seen = 0;
  const failGuard = (reason: string) => new FileSafetyError(503, "state_guard_unavailable", reason);

  for (const rawStateDir of stateDirs) {
    if (!rawStateDir) continue;
    const chain = resolveLinkChain(
      pathOps(platform).resolve(rawStateDir),
      platform,
      ops,
      () => failGuard("Protected Ovis state directory link could not be resolved."),
    );
    if (!chain.exists || !chain.isDirectory) continue;
    const realState = platform === "win32" ? chain.resolved : canonicalizeExistingOrNearest(chain.resolved, platform, ops);

    if (platform === "win32") {
      let held: Held | null = null;
      try {
        held = ops.openDirectory(realState, false);
        const dirId = held.stat().identity;
        if (visitedDirs.has(dirId)) continue;
        visitedDirs.add(dirId);
        const entries = ops.readdir(held.path() ?? realState);
        for (const entry of entries) {
          seen += 1;
          if (seen > maxEntries) throw failGuard("Protected Ovis state directory exceeded verification limit.");
          if (entry.isSymbolicLink() || !entry.isFile()) continue;
          try {
            const st = held.statEntry(entry.name);
            if (st !== null && st.file) ids.add(st.identity);
          } catch (error) {
            if (isNotFoundError(error) || isSymlinkError(error)) continue;
            throw failGuard("Protected Ovis state file could not be verified.");
          }
        }
      } catch (error) {
        if (error instanceof FileSafetyError) throw error;
        if (isNotFoundError(error)) continue;
        throw failGuard("Protected Ovis state directory could not be inspected.");
      } finally {
        held?.close();
      }
      continue;
    }

    let dirStat: StatLike | undefined;
    try {
      dirStat = ops.lstat(realState);
    } catch (error) {
      if (isNotFoundError(error)) continue;
      throw failGuard("Protected Ovis state directory could not be inspected.");
    }
    if (dirStat === undefined) continue;
    if (!dirStat.isDirectory()) throw failGuard("Protected Ovis state path is not a directory.");
    const dirId = `${dirStat.dev}:${dirStat.ino}`;
    if (visitedDirs.has(dirId)) continue;
    visitedDirs.add(dirId);

    let entries;
    try {
      entries = ops.readdir(realState);
    } catch {
      throw failGuard("Protected Ovis state directory could not be read completely.");
    }
    for (const entry of entries) {
      seen += 1;
      if (seen > maxEntries) throw failGuard("Protected Ovis state directory exceeded verification limit.");
      if (entry.isSymbolicLink() || !entry.isFile()) continue;
      try {
        const st = ops.lstat(posix.join(realState, entry.name));
        if (st !== undefined && st.isFile()) ids.add(`${st.dev}:${st.ino}`);
      } catch (error) {
        if (isNotFoundError(error)) continue;
        throw failGuard("Protected Ovis state file could not be verified.");
      }
    }
  }

  return ids;
}

function splitAbsolutePath(
  absPath: string,
  platform: NodeJS.Platform,
  ops: FsOps,
): { fsRoot: string; segments: string[] } | null {
  if (hasControlChar(absPath)) return null;
  if (platform === "win32") {
    const cleaned = stripWindowsDevicePrefix(absPath).replaceAll("/", "\\");
    const drive = /^([A-Za-z]:\\)(.*)$/s.exec(cleaned);
    if (drive !== null) {
      const rest = drive[2]!.split("\\").filter(Boolean);
      if (rest.some((part) => part === "." || part === ".." || part.includes(":"))) return null;
      return { fsRoot: drive[1]!, segments: rest };
    }
    const unc = /^(\\\\[^\\:*?"<>|.][^\\:*?"<>|]*\\[^\\:*?"<>|]+\\?)(.*)$/s.exec(cleaned);
    if (unc !== null) {
      const root = unc[1]!.endsWith("\\") ? unc[1]! : `${unc[1]!}\\`;
      const rest = unc[2]!.split("\\").filter(Boolean);
      if (rest.some((part) => part === "." || part === ".." || part.includes(":"))) return null;
      return { fsRoot: root, segments: rest };
    }
    return null;
  }

  if (!absPath.startsWith("/")) return null;
  // On macOS, `/tmp`, `/var`, and `/etc` are root-owned system symlinks into `/private/*`.
  let normalized = absPath;
  if (platform === "darwin") {
    for (const prefix of ["/tmp", "/var", "/etc"] as const) {
      if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
        try {
          const entry = ops.lstat(prefix);
          if (entry?.isSymbolicLink()) {
            normalized = `/private${normalized}`;
          }
        } catch {
          // Leave unchanged; open will fail closed if inaccessible.
        }
        break;
      }
    }
  }
  const segments = normalized.split("/").filter(Boolean);
  if (segments.some((part) => part === "." || part === "..")) return null;
  return { fsRoot: "/", segments };
}

function openSegmentSafely(
  parent: Held,
  segment: string,
  as: "directory" | "file",
  walkDir: boolean,
): Held | null {
  try {
    return parent.open(segment, as, walkDir);
  } catch (error) {
    if (isSymlinkError(error)) {
      throw new FileSafetyError(403, "symlink_refused", "Symbolic links and reparse points are not allowed.");
    }
    if (as === "file" && isDirectoryError(error)) {
      return null;
    }
    if (isNotFoundError(error)) {
      // On POSIX/macOS, O_DIRECTORY | O_NOFOLLOW on a symlink to a file can return ENOTDIR.
      // Check via descriptor-relative no-follow statEntry whether the entry is actually a symlink.
      try {
        const entryStat = parent.statEntry(segment);
        if (entryStat !== null && !entryStat.file && !entryStat.directory) {
          throw new FileSafetyError(403, "symlink_refused", "Symbolic links and reparse points are not allowed.");
        }
      } catch (statError) {
        if (statError instanceof FileSafetyError) throw statError;
      }
      return null;
    }
    throw new FileSafetyError(403, "open_refused", "Target could not be opened safely.");
  }
}

function walkDirectoryFromFsRoot(
  canonicalTarget: string,
  platform: NodeJS.Platform,
  ops: FsOps,
  forRead: boolean,
): Held | null {
  const p = pathOps(platform);
  const parsed = p.parse(canonicalTarget);
  const fsRoot = parsed.root;
  if (!fsRoot) {
    throw new FileSafetyError(403, "forbidden_root", "Workspace root could not be opened safely.");
  }
  const rest = canonicalTarget.slice(fsRoot.length).split(platform === "win32" ? "\\" : "/").filter(Boolean);
  let current: Held;
  try {
    current = ops.openDirectory(fsRoot, rest.length > 0 || !forRead);
  } catch (error) {
    if (isNotFoundError(error)) return null;
    throw new FileSafetyError(403, "forbidden_root", "Workspace root could not be opened safely.");
  }
  try {
    for (let i = 0; i < rest.length; i += 1) {
      const seg = rest[i]!;
      const walkThis = i < rest.length - 1 || !forRead;
      const next = openSegmentSafely(current, seg, "directory", walkThis);
      if (next === null) {
        current.close();
        return null;
      }
      current.close();
      current = next;
    }
    return current;
  } catch (error) {
    try { current.close(); } catch { }
    throw error;
  }
}

/**
 * Opens `rootDir` as a verified workspace root (never following a symlink/junction at `rootDir` to a
 * protected target, refusing roots that are a protected directory, its ancestor, or inside it, and
 * verifying Linux mountinfo peers and cross-platform mountId).
 */
function openVerifiedRoot(
  rootDir: string,
  protectedEntries: readonly ProtectedEntry[],
  platform: NodeJS.Platform,
  ops: FsOps,
  includeAncestors: boolean,
  forRead: boolean,
  walkFromRoot: boolean,
): { held: Held; stat: HeldStat; path: string } | null {
  const p = pathOps(platform);
  const absoluteRoot = p.resolve(rootDir);

  // Check for symlinks/junctions at rootDir itself first: fail closed if resolution fails (Case 7)
  // and refuse if the link or its target overlaps a protected folder.
  const failRootLink = () => new FileSafetyError(403, "protected_path_unverifiable", "Workspace root link could not be resolved.");
  const chain = resolveLinkChain(absoluteRoot, platform, ops, failRootLink);
  if (!chain.exists) return null;
  if (!chain.isDirectory) return null;
  for (const seen of chain.seenPaths) {
    checkProtectedOverlap(seen, null, protectedEntries, platform, ops, includeAncestors, "forbidden_root");
  }
  let canonicalTarget = platform === "win32" ? chain.resolved : canonicalizeExistingOrNearest(chain.resolved, platform, ops);
  if (platform === "win32" && walkFromRoot) {
    try { canonicalTarget = stripWindowsDevicePrefix(ops.realpath(chain.resolved)); } catch { }
  }
  checkProtectedOverlap(canonicalTarget, null, protectedEntries, platform, ops, includeAncestors, "forbidden_root");

  let held: Held | null;
  if (walkFromRoot) {
    held = walkDirectoryFromFsRoot(canonicalTarget, platform, ops, forRead);
    if (held === null) return null;
  } else {
    try {
      held = ops.openDirectory(canonicalTarget, !forRead);
    } catch (error) {
      if (isSymlinkError(error)) {
        throw new FileSafetyError(403, "symlink_refused", "Workspace root cannot be a symbolic link or reparse point.");
      }
      if (isNotFoundError(error)) return null;
      throw new FileSafetyError(403, "forbidden_root", "Workspace root could not be opened safely.");
    }
  }

  try {
    const stat = held.stat();
    if (!stat.directory) {
      held.close();
      return null;
    }
    const heldPath = held.path();
    if (heldPath === null || isUnlinkedHeldPath(heldPath, platform)) {
      throw new FileSafetyError(403, "path_unverifiable", "Workspace root path could not be verified.");
    }
    if (normalizeForCompare(heldPath, platform) !== normalizeForCompare(canonicalTarget, platform)) {
      throw new FileSafetyError(403, "forbidden_root", "Workspace root moved while being opened.");
    }
    checkProtectedOverlap(heldPath, stat.identity, protectedEntries, platform, ops, includeAncestors, "forbidden_root");
    verifyMountForHandle(stat, heldPath, protectedEntries, platform, ops, includeAncestors);
    return { held, stat, path: heldPath };
  } catch (error) {
    held.close();
    throw error;
  }
}

/**
 * Opens a file or directory at `relSegments` inside `rootDir`, walking segment-by-segment without
 * following symlinks or reparse points, and enforcing all root, mount, device, hardlink, sensitive-name,
 * non-regular-file, and state-folder invariants directly on the opened handle(s).
 * Returns `null` when the target does not exist (or is a directory when `as === "file"`).
 */
export function openVerifiedUnderRoot(
  rootDir: string,
  relSegments: readonly string[],
  as: "file" | "directory",
  policy: FileSafetyPolicy = {},
): VerifiedOpenResult | null {
  const platform = policy.platform ?? process.platform;
  if (!heldOpenPlatform(platform)) {
    throw new FileSafetyError(501, "unsupported_platform", "Verified file access is not supported on this platform.");
  }
  if (as === "file" && relSegments.length === 0) return null;
  if (relSegments.length > MAX_REL_PATH_SEGMENTS) {
    throw new FileSafetyError(400, "invalid_path", "Path has too many segments.");
  }
  for (const seg of relSegments) {
    if (seg === "" || seg === "." || seg === ".." || hasControlChar(seg) || seg.includes("/") || (platform === "win32" && (seg.includes("\\") || seg.includes(":")))) {
      throw new FileSafetyError(400, "invalid_path", "Path segment is invalid.");
    }
  }

  const ops = defaultFsOps(policy);
  const { stateDirs, entries: protectedEntries } = resolveProtectedEntries(policy);
  const includeAncestors = policy.allowProtectedAncestor !== true;

  // Check sensitive names upfront including the root folder's own name (Case 9: root is `.git`, rel is `config`).
  const rootName = pathSegments(pathOps(platform).resolve(rootDir), platform).at(-1);
  if (isSensitivePathSegments(rootName ? [rootName, ...relSegments] : relSegments)) {
    throw new FileSafetyError(403, "sensitive_file", "Access to sensitive credential or configuration files is refused.");
  }

  const openedRoot = openVerifiedRoot(
    rootDir,
    protectedEntries,
    platform,
    ops,
    includeAncestors,
    as === "directory" && relSegments.length === 0,
    policy.openDirectory === undefined,
  );
  if (openedRoot === null) return null;

  const { held: rootHeld, stat: rootStat } = openedRoot;
  let rootPathNow = openedRoot.path;

  // Re-check sensitive names using the root's canonical basename after opening.
  const canonicalRootName = pathSegments(rootPathNow, platform).at(-1);
  if (isSensitivePathSegments(canonicalRootName ? [canonicalRootName, ...relSegments] : relSegments)) {
    rootHeld.close();
    throw new FileSafetyError(403, "sensitive_file", "Access to sensitive credential or configuration files is refused.");
  }

  if (as === "directory" && relSegments.length === 0) {
    return { handle: rootHeld, stat: rootStat, path: rootPathNow, rootPath: rootPathNow };
  }

  let current: Held = rootHeld;
  const closeCurrentIfNotRoot = () => {
    if (current !== rootHeld) {
      try { current.close(); } catch { }
    }
  };

  try {
    for (let i = 0; i < relSegments.length - 1; i += 1) {
      const seg = relSegments[i]!;
      policy.beforeSegmentOpen?.(seg, false);
      const next = openSegmentSafely(current, seg, "directory", true);
      if (next === null) return null;
      closeCurrentIfNotRoot();
      current = next;

      const segStat = current.stat();
      if (!segStat.directory) return null;
      if (segStat.device !== rootStat.device) {
        throw new FileSafetyError(403, "cross_device_refused", "Path cannot cross filesystem boundaries.");
      }
      if (segStat.mountId === null || segStat.mountId !== rootStat.mountId) {
        throw new FileSafetyError(403, "cross_mount_refused", "Path cannot cross mount boundaries.");
      }
      const segPath = current.path();
      if (segPath === null || isUnlinkedHeldPath(segPath, platform)) {
        throw new FileSafetyError(403, "path_unverifiable", "Directory path could not be verified.");
      }
      if (!sameOrInside(segPath, rootPathNow, platform)) {
        throw new FileSafetyError(403, "outside_root", "Path escaped the workspace root.");
      }
      checkProtectedOverlap(segPath, segStat.identity, protectedEntries, platform, ops, false, "forbidden_root");
      if (isSensitivePathSegments(pathSegments(segPath, platform))) {
        throw new FileSafetyError(403, "sensitive_file", "Access to sensitive credential or configuration files is refused.");
      }
    }

    const leafName = relSegments[relSegments.length - 1]!;
    policy.beforeSegmentOpen?.(leafName, true);
    const leaf = openSegmentSafely(current, leafName, as, false);
    if (leaf === null) return null;

    try {
      policy.afterLeafOpen?.(leaf);
      const leafStat = leaf.stat();
      if (as === "file") {
        if (leafStat.directory) {
          leaf.close();
          return null;
        }
        if (!leafStat.file) {
          throw new FileSafetyError(403, "not_regular_file", "Only regular files can be read.");
        }
        if (leafStat.links > 1) {
          throw new FileSafetyError(403, "hardlink_refused", "Files with multiple hard links cannot be served.");
        }
      } else if (!leafStat.directory) {
        leaf.close();
        return null;
      }

      if (leafStat.device !== rootStat.device) {
        throw new FileSafetyError(403, "cross_device_refused", "Path cannot cross filesystem boundaries.");
      }
      if (leafStat.mountId === null || leafStat.mountId !== rootStat.mountId) {
        throw new FileSafetyError(403, "cross_mount_refused", "Path cannot cross mount boundaries.");
      }

      const checkedRootPath = rootHeld.path();
      if (checkedRootPath === null || isUnlinkedHeldPath(checkedRootPath, platform)) {
        throw new FileSafetyError(403, "path_unverifiable", "Workspace root path could not be verified.");
      }
      rootPathNow = checkedRootPath;

      const leafPath = leaf.path();
      if (leafPath === null || isUnlinkedHeldPath(leafPath, platform)) {
        throw new FileSafetyError(403, "path_unverifiable", "Target path could not be verified.");
      }
      if (!sameOrInside(leafPath, rootPathNow, platform)) {
        throw new FileSafetyError(403, "outside_root", "Path escaped the workspace root.");
      }
      // Check sensitive rules on the opened handle's canonical final path (closes Windows 8.3 short
      // names and `.git` workspace root + `config`).
      if (isSensitivePathSegments(pathSegments(leafPath, platform))) {
        throw new FileSafetyError(403, "sensitive_file", "Access to sensitive credential or configuration files is refused.");
      }
      checkProtectedOverlap(leafPath, leafStat.identity, protectedEntries, platform, ops, false, "forbidden_root");

      if (as === "file") {
        const stateIds = collectStateFileIdentities(
          stateDirs,
          platform,
          policy.stateWalkMaxEntries ?? DEFAULT_STATE_WALK_MAX_ENTRIES,
          ops,
        );
        if (stateIds.has(leafStat.identity)) {
          throw new FileSafetyError(403, "state_file_refused", "Target matches a protected Ovis state file.");
        }
      }

      return { handle: leaf, stat: leafStat, path: leafPath, rootPath: rootPathNow };
    } catch (error) {
      try { leaf.close(); } catch { }
      throw error;
    }
  } finally {
    closeCurrentIfNotRoot();
    try { rootHeld.close(); } catch { }
  }
}

/**
 * Opens an unscoped absolute file or directory by walking from the filesystem root without
 * following symlinks or reparse points, verifying mount-table aliases, protected directories,
 * hardlinks, file type, and canonical final path directly on the opened handle(s).
 */
export function openVerifiedAbsolute(
  absPath: string,
  as: "file" | "directory",
  policy: FileSafetyPolicy = {},
): VerifiedOpenResult | null {
  const platform = policy.platform ?? process.platform;
  if (!heldOpenPlatform(platform)) {
    throw new FileSafetyError(501, "unsupported_platform", "Verified file access is not supported on this platform.");
  }
  const ops = defaultFsOps(policy);
  const split = splitAbsolutePath(absPath, platform, ops);
  if (split === null) {
    throw new FileSafetyError(400, "invalid_path", "Path must be a clean absolute path.");
  }
  const { fsRoot, segments } = split;
  if (as === "file" && segments.length === 0) return null;

  const { stateDirs, entries: protectedEntries } = resolveProtectedEntries(policy);
  const includeAncestors = as === "directory" && policy.allowProtectedAncestor !== true;

  if (isSensitivePathSegments(segments)) {
    throw new FileSafetyError(403, "sensitive_file", "Access to sensitive credential or configuration files is refused.");
  }

  let current: Held;
  try {
    current = ops.openDirectory(fsRoot, !(as === "directory" && segments.length === 0));
  } catch (error) {
    if (isNotFoundError(error)) return null;
    throw new FileSafetyError(403, "open_refused", "Filesystem root could not be opened safely.");
  }

  if (as === "directory" && segments.length === 0) {
    try {
      const stat = current.stat();
      const heldPath = current.path();
      if (heldPath === null || isUnlinkedHeldPath(heldPath, platform)) {
        throw new FileSafetyError(403, "path_unverifiable", "Directory path could not be verified.");
      }
      checkProtectedOverlap(heldPath, stat.identity, protectedEntries, platform, ops, includeAncestors, "forbidden_root");
      verifyMountForHandle(stat, heldPath, protectedEntries, platform, ops, includeAncestors);
      return { handle: current, stat, path: heldPath, rootPath: heldPath };
    } catch (error) {
      current.close();
      throw error;
    }
  }

  try {
    for (let i = 0; i < segments.length - 1; i += 1) {
      const seg = segments[i]!;
      policy.beforeSegmentOpen?.(seg, false);
      const next = openSegmentSafely(current, seg, "directory", true);
      if (next === null) return null;
      current.close();
      current = next;

      const segStat = current.stat();
      if (!segStat.directory) return null;
      const segPath = current.path();
      if (segPath === null || isUnlinkedHeldPath(segPath, platform)) {
        throw new FileSafetyError(403, "path_unverifiable", "Directory path could not be verified.");
      }
      checkProtectedOverlap(segPath, segStat.identity, protectedEntries, platform, ops, false, "forbidden_root");
      if (isSensitivePathSegments(pathSegments(segPath, platform))) {
        throw new FileSafetyError(403, "sensitive_file", "Access to sensitive credential or configuration files is refused.");
      }
    }

    const parentStat = current.stat();
    const parentPath = current.path();
    if (parentPath === null || isUnlinkedHeldPath(parentPath, platform)) {
      throw new FileSafetyError(403, "path_unverifiable", "Parent directory path could not be verified.");
    }
    if (as === "file") {
      // Verify the parent directory's mount too so a bind-mounted protected folder is caught even
      // for an unscoped absolute path.
      verifyMountForHandle(parentStat, parentPath, protectedEntries, platform, ops, false);
    }

    const leafName = segments[segments.length - 1]!;
    policy.beforeSegmentOpen?.(leafName, true);
    const leaf = openSegmentSafely(current, leafName, as, false);
    if (leaf === null) return null;

    try {
      policy.afterLeafOpen?.(leaf);
      const leafStat = leaf.stat();
      if (as === "file") {
        if (leafStat.directory) {
          leaf.close();
          return null;
        }
        if (!leafStat.file) {
          throw new FileSafetyError(403, "not_regular_file", "Only regular files can be read.");
        }
        if (leafStat.links > 1) {
          throw new FileSafetyError(403, "hardlink_refused", "Files with multiple hard links cannot be served.");
        }
        // Single-file bind mount onto another file changes device or mountId relative to its parent.
        if (leafStat.device !== parentStat.device) {
          throw new FileSafetyError(403, "cross_device_refused", "File cannot cross filesystem boundaries.");
        }
        if (leafStat.mountId === null || leafStat.mountId !== parentStat.mountId) {
          throw new FileSafetyError(403, "cross_mount_refused", "File cannot cross mount boundaries.");
        }
      } else if (!leafStat.directory) {
        leaf.close();
        return null;
      }

      const leafPath = leaf.path();
      if (leafPath === null || isUnlinkedHeldPath(leafPath, platform)) {
        throw new FileSafetyError(403, "path_unverifiable", "Target path could not be verified.");
      }
      if (isSensitivePathSegments(pathSegments(leafPath, platform))) {
        throw new FileSafetyError(403, "sensitive_file", "Access to sensitive credential or configuration files is refused.");
      }
      checkProtectedOverlap(leafPath, leafStat.identity, protectedEntries, platform, ops, includeAncestors, "forbidden_root");
      verifyMountForHandle(leafStat, leafPath, protectedEntries, platform, ops, includeAncestors);

      if (as === "file") {
        const stateIds = collectStateFileIdentities(
          stateDirs,
          platform,
          policy.stateWalkMaxEntries ?? DEFAULT_STATE_WALK_MAX_ENTRIES,
          ops,
        );
        if (stateIds.has(leafStat.identity)) {
          throw new FileSafetyError(403, "state_file_refused", "Target matches a protected Ovis state file.");
        }
      }

      return { handle: leaf, stat: leafStat, path: leafPath, rootPath: parentPath };
    } catch (error) {
      try { leaf.close(); } catch { }
      throw error;
    }
  } finally {
    try { current.close(); } catch { }
  }
}

/**
 * Convenience helper: opens `targetPath` under `rootDir` when `rootDir` is provided and `targetPath`
 * is relative or lies inside `rootDir`, otherwise opens `targetPath` as an unscoped absolute path.
 */
export function openVerifiedPath(
  targetPath: string,
  rootDir: string | null,
  as: "file" | "directory",
  policy: FileSafetyPolicy = {},
): VerifiedOpenResult | null {
  const platform = policy.platform ?? process.platform;
  const p = pathOps(platform);
  if (rootDir !== null) {
    const absTarget = p.isAbsolute(targetPath) ? p.resolve(targetPath) : p.resolve(rootDir, targetPath);
    const absRoot = p.resolve(rootDir);
    if (!p.isAbsolute(targetPath)) {
      const segments = validateRelativeSegments(targetPath, platform);
      return openVerifiedUnderRoot(rootDir, segments, as, policy);
    }
    if (sameOrInside(absTarget, absRoot, platform)) {
      const rel = p.relative(absRoot, absTarget);
      const segments = rel === "" ? [] : validateRelativeSegments(rel, platform);
      return openVerifiedUnderRoot(rootDir, segments, as, policy);
    }
  }
  if (!isAbsolute(targetPath) && !(platform === "win32" && win32.isAbsolute(targetPath))) {
    throw new FileSafetyError(400, "invalid_path", "Path must be absolute when no workspace root is given.");
  }
  return openVerifiedAbsolute(targetPath, as, policy);
}
