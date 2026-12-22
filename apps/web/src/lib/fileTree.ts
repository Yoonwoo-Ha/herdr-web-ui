/**
 * The rows of a list drawn as a tree (components/FileTree.tsx), as plain data: the folders of a PC read one at a time,
 * and a flat list of paths (files a filter found, documents) put under their folders. Rows are flat and all of one
 * height, so a long list draws only what is in view. A list of changed files is a `pathRows` tree too.
 */
import type { DirectoryListing } from "../../../../packages/protocol/protocol.ts";
import { changeTree, type ChangeTreeEntry } from "./changeTree.ts";

interface RowPlace {
  /** the full path on the PC, unique in the tree */
  id: string;
  name: string;
  depth: number;
  /** its place among its folder's rows, from 1, and how many those are */
  at: number;
  of: number;
}
export interface TreeFolderRow extends RowPlace { kind: "folder"; open: boolean }
export interface TreeFileRow extends RowPlace { kind: "file" }
/** A line that says something of the folder it stands in, and is no entry of it. */
export interface TreeNoteRow { kind: "note"; id: string; depth: number; text: string; tone: "quiet" | "error" }
/** Where a new entry's name is typed, inside the folder it goes to. */
export interface TreeNamingRow { kind: "naming"; id: string; depth: number }
export type TreeRow = TreeFolderRow | TreeFileRow | TreeNoteRow | TreeNamingRow;

/** What is known of one folder. One read again keeps what it held until the new answer is in. */
export type FolderRead = { state: "reading" } | { state: "failed"; why: string } | { state: "read"; listing: DirectoryListing };

export interface FolderRowWords { reading: string; empty: string; cut: (shown: number) => string }

export const childPath = (parent: string, name: string): string => parent.endsWith("/") ? `${parent}${name}` : `${parent}/${name}`;
/** Whether `path` is `folder` or stands somewhere under it. */
export const isUnder = (folder: string, path: string): boolean => path === folder || path.startsWith(folder.endsWith("/") ? folder : `${folder}/`);
/** Text as a filter compares it: Hangul typed whole matches a name stored in parts. */
export const foldText = (text: string): string => text.normalize("NFC").toLowerCase();

const NAMING_ID = "\n:new";

/** The tree under `root`: every folder in `open` with what was read of it, `naming` in the folder a new one is made in. */
export function folderRows(root: string, folders: ReadonlyMap<string, FolderRead>, open: ReadonlySet<string>, words: FolderRowWords, naming: string | null = null): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (asked: string, depth: number): void => {
    const note = (text: string, tone: "quiet" | "error" = "quiet"): void => { rows.push({ kind: "note", id: `${asked}\n${text}`, depth, text, tone }); };
    if (naming === asked) rows.push({ kind: "naming", id: NAMING_ID, depth });
    const read = folders.get(asked);
    if (read === undefined || read.state === "reading") return note(words.reading);
    if (read.state === "failed") return note(read.why, "error");
    const { directories, files = [], truncated } = read.listing;
    // the root may be asked for as `~`; a folder under it is known by the path it was found at
    const parent = depth === 0 ? read.listing.path : asked;
    const of = directories.length + files.length;
    directories.forEach((name, index) => {
      const id = childPath(parent, name);
      rows.push({ kind: "folder", id, name, depth, at: index + 1, of, open: open.has(id) });
      if (open.has(id)) walk(id, depth + 1);
    });
    files.forEach(({ name }, index) => { rows.push({ kind: "file", id: childPath(parent, name), name, depth, at: directories.length + index + 1, of }); });
    if (of === 0 && naming !== asked) note(words.empty);
    if (truncated) note(words.cut(of));
  };
  walk(root, 0);
  return rows;
}

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** By folder, folders before files, names as people order them. */
export function comparePaths(a: string, b: string): number {
  const left = a.split("/"), right = b.split("/");
  for (let index = 0; ; index++) {
    const lastLeft = index === left.length - 1, lastRight = index === right.length - 1;
    if (lastLeft !== lastRight) return lastLeft ? 1 : -1;
    const order = names.compare(left[index]!, right[index]!) || (left[index]! < right[index]! ? -1 : left[index]! > right[index]! ? 1 : 0);
    if (order !== 0 || lastLeft) return order;
  }
}

/** `paths`, relative to `root`, under their folders; every folder stands open but those in `shut`. */
export function pathRows(root: string, paths: readonly string[], shut: ReadonlySet<string>): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (entries: readonly ChangeTreeEntry[]): void => entries.forEach((entry, index) => {
    const id = childPath(root, entry.path);
    const place = { id, name: entry.name, depth: entry.depth, at: index + 1, of: entries.length };
    if (entry.kind === "file") { rows.push({ kind: "file", ...place }); return; }
    rows.push({ kind: "folder", ...place, open: !shut.has(id) });
    if (!shut.has(id)) walk(entry.entries);
  });
  walk(changeTree([...new Set(paths)].sort(comparePaths)));
  return rows;
}

export const isEntry = (row: TreeRow | undefined): row is TreeFolderRow | TreeFileRow => row?.kind === "folder" || row?.kind === "file";

/** The row a key goes to from `at`; `"turn"` where it opens or shuts the folder there; null where the key means nothing. */
export function treeStep(rows: readonly TreeRow[], at: number, key: string, page: number): number | "turn" | null {
  const seek = (from: number, step: 1 | -1): number | null => {
    for (let index = from; index >= 0 && index < rows.length; index += step) if (isEntry(rows[index])) return index;
    return null;
  };
  const row = rows[at];
  switch (key) {
    case "ArrowDown": return seek(at + 1, 1);
    case "ArrowUp": return seek(at - 1, -1);
    case "Home": return seek(0, 1);
    case "End": return seek(rows.length - 1, -1);
    case "PageDown": return seek(Math.min(rows.length - 1, at + page), 1) ?? seek(rows.length - 1, -1);
    case "PageUp": return seek(Math.max(0, at - page), -1) ?? seek(0, 1);
    case "ArrowRight": {
      if (row?.kind !== "folder") return null;
      if (!row.open) return "turn";
      const inside = seek(at + 1, 1);
      return inside !== null && rows[inside]!.depth > row.depth ? inside : null;
    }
    case "ArrowLeft": {
      if (!isEntry(row)) return null;
      if (row.kind === "folder" && row.open) return "turn";
      for (let index = at - 1; index >= 0; index--) if (rows[index]!.kind === "folder" && rows[index]!.depth < row.depth) return index;
      return null;
    }
    default: return null;
  }
}
