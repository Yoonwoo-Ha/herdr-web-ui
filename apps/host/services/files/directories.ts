import { mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, type PlatformPath, resolve, sep } from "node:path";

import type { DirectoryListing } from "../../../../packages/protocol/protocol.ts";
import { otherHostsShare } from "../../platform/windows-share.ts";
import { type FileSafetyPolicy, openVerifiedAbsolute, openVerifiedUnderRoot, validateRelativeSegments } from "./fs-safety.ts";

export const MAX_DIRECTORY_ENTRIES = 500;

/** A folder name past this many bytes is refused before the filesystem is asked (255 on every common filesystem). */
const MAX_NAME_BYTES = 255;

/**
 * `path` in the dialog's syntax (absolute, `~`, `~/…`, empty for home), resolved against `base` or the server's own
 * folder. null for a network share of another host on a Windows PC (windows-share.ts): the file viewer lists a
 * path it found no file at, which a link can name. `rules`: this system's; a test passes Windows' own.
 */
export function resolveFolder(path: string, home: string, base?: string, rules: Pick<PlatformPath, "resolve" | "sep"> = { resolve, sep }): string | null {
  const trimmed = path.trim();
  const folder = trimmed === "" || trimmed === "~" ? home : trimmed.startsWith("~/") ? rules.resolve(home, trimmed.slice(2)) : base !== undefined ? rules.resolve(base, trimmed) : rules.resolve(trimmed);
  return rules.sep === "\\" && otherHostsShare(folder, [base === undefined ? null : rules.resolve(base), rules.resolve(home), rules.resolve(".")]) ? null : folder;
}

/**
 * `value` as an absolute path (`~` expanded); null for a network share of another host on a Windows PC
 * (windows-share.ts). A folder a route reads can be an address's: the New workspace dialog asks for a folder's
 * skills by itself, with the folder `?new=workspace&cwd=…` named. `own`: the folder of the pane the request names,
 * whose share is the PC's own as the home folder's, the server's own folder's and every pane's is; "chosen" for a
 * folder the user typed or picked and sees before anything is read (a create request), which is how a share
 * becomes a pane's. `rules` and `home`: this system's; a test passes Windows' own.
 */
export function expandedPath(value: string, own: ReadonlyArray<string | null> | "chosen" = [], rules: Pick<PlatformPath, "resolve" | "sep"> = { resolve, sep }, home = homedir()): string | null {
  const expanded = value === "~" ? home : value.startsWith("~/") ? rules.resolve(home, value.slice(2)) : rules.resolve(value);
  return own !== "chosen" && rules.sep === "\\" && otherHostsShare(expanded, [...own, rules.resolve(home), rules.resolve(".")]) ? null : expanded;
}

/** `value` as expandedPath reads it, when it is a directory this user can read; null otherwise, with nothing read of a folder expandedPath refuses. */
export function expandedDirectory(value: string, own: ReadonlyArray<string | null> | "chosen" = [], rules?: Pick<PlatformPath, "resolve" | "sep">, home?: string): string | null {
  const expanded = expandedPath(value, own, rules, home);
  if (expanded === null) return null;
  try {
    return statSync(expanded).isDirectory() ? expanded : null;
  } catch {
    return null;
  }
}

export type CreateDirectoryResult =
  | { path: string }
  | { error: "invalid_cwd" | "invalid_name" | "folder_exists" | "permission_denied" };

/**
 * `name` is one path segment: no separator, not `.` or `..`, so
 * nothing is made anywhere but inside `parent`; nothing is made recursively or overwritten.
 * Verifies the parent directory handle first so nothing is created through a symlink or inside a
 * protected state or credential folder.
 */
export function createDirectory(parent: string, name: string, policy?: FileSafetyPolicy): CreateDirectoryResult {
  const target = resolveFolder(parent, policy?.homeDir ?? homedir());
  if (target === null) return { error: "invalid_cwd" };
  const folder = name.trim();
  if (folder === "" || folder === "." || folder === ".." || /[/\\\0]/.test(folder) || Buffer.byteLength(folder) > MAX_NAME_BYTES) return { error: "invalid_name" };
  const opened = openVerifiedAbsolute(target, "directory", { ...policy, allowProtectedAncestor: true });
  if (opened === null) return { error: "invalid_cwd" };
  const path = join(opened.path, folder);
  try {
    mkdirSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") return { error: "folder_exists" };
    if (code === "EACCES" || code === "EPERM" || code === "EROFS") return { error: "permission_denied" };
    // the parent went away meanwhile; a name Windows will not take (`a:b`, `con`) is EINVAL or ENOENT there
    if (code === "ENOENT" || code === "ENOTDIR") return { error: process.platform === "win32" ? "invalid_name" : "invalid_cwd" };
    if (code === "EINVAL" || code === "ENAMETOOLONG") return { error: "invalid_name" };
    throw error;
  } finally {
    opened.handle.close();
  }
  return { path };
}

/**
 * Hidden folders (a leading dot) are left out unless asked for. Null when `path` is not
 * a directory this user can read. Opens the directory once without following symlinks or reparse
 * points, verifies the opened handle, and lists and stats entries directly from that handle.
 * Throws `FileSafetyError` when refused by safety rules (protected dir, symlink, bind mount, escape).
 */
export function listDirectories(path: string, hidden = false, withFiles = false, base?: string, policy?: FileSafetyPolicy): DirectoryListing | null {
  const home = policy?.homeDir ?? homedir();
  const trimmed = path.trim();
  const platform = policy?.platform ?? process.platform;
  const isRelativeToBase = base !== undefined && trimmed !== "" && trimmed !== "~" && !trimmed.startsWith("~/") && !isAbsolute(trimmed);

  let opened;
  if (isRelativeToBase) {
    const segments = validateRelativeSegments(trimmed, platform);
    opened = openVerifiedUnderRoot(base, segments, "directory", policy);
  } else {
    const target = resolveFolder(path, home, base);
    if (target === null) return null;
    opened = openVerifiedAbsolute(target, "directory", { ...policy, allowProtectedAncestor: true });
  }
  if (opened === null) return null;

  try {
    let names: string[];
    try {
      names = opened.handle.listEntries();
    } catch {
      return null;
    }
    const directories: string[] = [];
    // of a long folder only the first names are held while it is read, one more than a listing takes so that it says it
    // was cut: sorting 100,000 names at the end would hold the server up. `last`: the last of them, once there are more
    const files: ListedFile[] = [];
    let last: string | null = null;
    for (const name of names) {
      if (!hidden && name.startsWith(".")) continue;
      let entry;
      try {
        entry = opened.handle.statEntry(name);
      } catch {
        continue;
      }
      if (entry === null) continue;
      if (entry.directory) {
        directories.push(name);
      } else if (withFiles && entry.file && (last === null || compareNames(name, last) < 0)) {
        files.push({ name, size: entry.size });
        if (files.length <= 4 * MAX_DIRECTORY_ENTRIES) continue;
        files.sort(compareFiles);
        files.length = MAX_DIRECTORY_ENTRIES + 1;
        last = files[MAX_DIRECTORY_ENTRIES]!.name;
      }
    }
    return directoryListing(opened.path, home, directories, withFiles ? files : null);
  } finally {
    opened.handle.close();
  }
}

interface ListedFile { name: string; size: number }
const NAMES = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
/** As people order names; two the collator calls equal (`a` and `A`) keep one order, whatever the disk's. */
const compareNames = (left: string, right: string): number => NAMES.compare(left, right) || (left < right ? -1 : left > right ? 1 : 0);
const compareFiles = (left: ListedFile, right: ListedFile): number => compareNames(left.name, right.name);

/**
 * The answer for the folder `target`: its folders and, when asked for, its files (`files`, null when not), sorted
 * and cut at `MAX_DIRECTORY_ENTRIES` each; `cut` when they were read only in part. `parentOf`: this system's dirname,
 * or another machine's (herdr-core/machine-files.ts).
 */
export function directoryListing(target: string, home: string, directories: string[], files: ListedFile[] | null, cut = false, parentOf: (path: string) => string = dirname): DirectoryListing {
  directories.sort(compareNames);
  files?.sort(compareFiles);
  const parent = parentOf(target);
  return {
    path: target,
    parent: parent === target ? null : parent,
    home,
    directories: directories.slice(0, MAX_DIRECTORY_ENTRIES),
    truncated: cut || directories.length > MAX_DIRECTORY_ENTRIES || (files?.length ?? 0) > MAX_DIRECTORY_ENTRIES,
    ...(files !== null ? { files: files.slice(0, MAX_DIRECTORY_ENTRIES) } : {}),
  };
}
