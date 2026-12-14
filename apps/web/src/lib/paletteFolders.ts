/**
 * Folder browsing inside the command palette (adapted from T3 Code's palette browse mode): a query
 * that starts as a path does (`~`, `/`, `C:\`) lists the folders of the PC instead of panes.
 */

import { sidebarPinKey } from "./sidebarPins.ts";

export interface FolderQuery {
  directory: string;
  filter: string;
}

const PATH_START = /^(?:~(?:[\\/]|$)|\/|[A-Za-z]:[\\/])/u;

export function folderQuery(query: string): FolderQuery | null {
  if (!PATH_START.test(query)) return null;
  const path = query.replace(/\\/g, "/");
  const cut = path.lastIndexOf("/");
  if (cut < 0) return { directory: path, filter: "" };
  let directory = path.slice(0, cut + 1);
  // `~/` is home and `C:/` a drive's root: only a deeper folder loses its trailing slash
  if (directory === "~/") directory = "~";
  else if (directory !== "/" && !/^[A-Za-z]:\/$/u.test(directory)) directory = directory.replace(/\/+$/u, "") || "/";
  return { directory, filter: path.slice(cut + 1) };
}

export function homeRelative(path: string, home: string): string {
  if (path === home) return "~";
  return path.startsWith(`${home}/`) ? `~/${path.slice(home.length + 1)}` : path;
}

export function folderQueryFor(path: string, home: string | null): string {
  const shown = home === null ? path : homeRelative(path, home);
  return shown.endsWith("/") ? shown : `${shown}/`;
}

// Normalize to NFD only for comparison so equivalent spellings match and prefixes before combining marks still match, while keeping the PC's original path.
const searchSpelling = (value: string): string => value.toLowerCase().normalize("NFD");

export function browseEntries(directories: readonly string[], filter: string): string[] {
  const lower = searchSpelling(filter);
  const showHidden = filter.startsWith(".");
  const visible = directories.filter((name) => searchSpelling(name).startsWith(lower) && (showHidden || !name.startsWith(".")));
  if (filter === "") return visible;
  const literal = visible.indexOf(filter);
  const exact = literal >= 0 ? literal : visible.findIndex((name) => searchSpelling(name) === lower);
  return exact <= 0 ? visible : [visible[exact]!, ...visible.slice(0, exact), ...visible.slice(exact + 1)];
}

interface PinnedPane { pane_id: string; cwd?: string | null; foreground_cwd?: string | null }

export function pinnedFolders(pins: readonly string[], machineId: string, panes: readonly PinnedPane[]): string[] {
  const byKey = new Map(panes.map((pane) => [sidebarPinKey(machineId, pane.pane_id), pane]));
  const folders = pins.flatMap((key) => {
    const pane = byKey.get(key);
    const path = pane?.foreground_cwd ?? pane?.cwd;
    return path ? [path] : [];
  });
  return [...new Set(folders)];
}

export function matchFolders(paths: readonly string[], query: string, home: string | null, limit: number): string[] {
  const typed = searchSpelling(query.replace(/\\/g, "/"));
  const forms = (path: string): string[] => [folderQueryFor(path, null), ...(home === null ? [] : [folderQueryFor(path, home)])].map(searchSpelling);
  return paths.filter((path) => forms(path).some((form) => form !== typed && form.startsWith(typed))).slice(0, limit);
}

let requestedFolder: { path: string; machineId?: string } | null = null;
const folderListeners = new Set<() => void>();

export function requestFilesFolder(path: string, machineId?: string): void {
  requestedFolder = machineId === undefined ? { path } : { path, machineId };
  for (const listener of [...folderListeners]) listener();
}

export function takeFilesFolder(machineId?: string): string | null {
  if (requestedFolder === null) return null;
  if (machineId !== undefined && requestedFolder.machineId !== undefined && requestedFolder.machineId !== machineId) return null;
  const path = requestedFolder.path;
  requestedFolder = null;
  return path;
}

export function clearFilesFolder(): void {
  requestedFolder = null;
}

export function subscribeFilesFolder(listener: () => void): () => void {
  folderListeners.add(listener);
  return () => { folderListeners.delete(listener); };
}
