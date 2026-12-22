/**
 * What the list of files in a pane's document panel shows (components/PanelFiles.tsx): the pane's folder as a tree,
 * read one folder at a time as each is opened, or, with something typed or "Documents only" on, the files that match
 * under their folders. Nothing is watched: open folders are read again when the list comes back, when the window or
 * the PC does, and when the pane's agent starts or stops working.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ApiError } from "@ovis/sdk/host";
import type { PaneDocuments } from "../../../../packages/protocol/files.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { childPath, foldText, folderRows, isUnder, pathRows, type FolderRead, type TreeRow } from "./fileTree.ts";
import { useLocale, useT } from "./i18n.ts";
import { useMachineApi } from "./machineContext.tsx";

/** `new`: git does not know the file yet, or it was added since the last commit. */
export type FileMark = "changed" | "new";
/** The most the PC answers one search with (GET /api/pane/files). */
const MATCHES = 100;
const SEARCH_DELAY_MS = 150;

const hiddenPath = (path: string): boolean => path.split("/").some((part) => part.startsWith("."));
const under = (root: string, path: string): string => path.slice(root.endsWith("/") ? root.length : root.length + 1);
const parentOf = (path: string): string => path.slice(0, Math.max(1, path.lastIndexOf("/")));

export interface PanelFilesParams { pane: HerdrPane; /** in view: a list kept behind another tab asks for nothing */ shown: boolean; reachable: boolean }

interface Naming { parent: string; why: string | null; busy: boolean }

export function usePanelFiles({ pane, shown, reachable }: PanelFilesParams) {
  const t = useT();
  const locale = useLocale();
  const { fetchDirectories, createDirectory, fetchPaneFiles, fetchPaneDocuments, fetchRepoDiffFiles } = useMachineApi();
  const paneId = pane.pane_id;
  const folder = pane.foreground_cwd || pane.cwd || "~";
  // the tree stays where it is while the pane goes deeper into it, and follows it elsewhere
  const [root, setRoot] = useState(folder);
  if (folder !== root && !isUnder(root, folder)) setRoot(folder);
  const [folders, setFolders] = useState<ReadonlyMap<string, FolderRead>>(() => new Map());
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [shut, setShut] = useState<ReadonlySet<string>>(() => new Set());
  const [hidden, setHidden] = useState(false);
  const [documentsOnly, setDocumentsOnly] = useState(false);
  const [query, setQueryText] = useState("");
  const [found, setFound] = useState<{ query: string; paths: readonly string[] } | null>(null);
  const [documents, setDocuments] = useState<{ listing: PaneDocuments } | { why: string } | null>(null);
  const [marks, setMarks] = useState<ReadonlyMap<string, FileMark>>(() => new Map());
  const [naming, showNaming] = useState<Naming | null>(null);
  // the name asked for now: a folder still being made answers only to the one it was asked with
  const namingNow = useRef<Naming | null>(null);
  const setNaming = useCallback((next: Naming | null): void => { namingNow.current = next; showNaming(next); }, []);
  const [active, setActive] = useState<string | null>(null);

  const asked = useRef(new Map<string, number>());
  const readFolder = useCallback((path: string, withHidden: boolean): void => {
    const turn = (asked.current.get(path) ?? 0) + 1;
    asked.current.set(path, turn);
    const answer = (read: FolderRead): void => {
      if (asked.current.get(path) === turn) setFolders((was) => new Map(was).set(path, read));
    };
    setFolders((was) => was.get(path)?.state === "read" ? was : new Map(was).set(path, { state: "reading" }));
    fetchDirectories(path, withHidden, true).then((listing) => answer({ state: "read", listing }), (reason: unknown) => answer({ state: "failed", why:
      reason instanceof ApiError && reason.code === "invalid_cwd" ? t("This folder cannot be opened.")
        : reason instanceof ApiError && reason.status === 404 ? t("This PC's bridge does not offer this yet") : t("Folders could not be loaded.") }));
  }, [fetchDirectories, t]);

  const documentsAsked = useRef<AbortController | null>(null);
  const readDocuments = useCallback((): void => {
    documentsAsked.current?.abort();
    const controller = new AbortController();
    documentsAsked.current = controller;
    fetchPaneDocuments(paneId, controller.signal).then((listing) => { if (!controller.signal.aborted) setDocuments({ listing }); }, (reason: unknown) => {
      if (!controller.signal.aborted) setDocuments({ why: reason instanceof ApiError && reason.status === 404 && reason.code === "not_found" ? t("This PC's bridge cannot list documents yet.") : t("Documents could not be loaded.") });
    });
  }, [fetchPaneDocuments, paneId, t]);
  useEffect(() => () => documentsAsked.current?.abort(), []);

  const marksAsked = useRef(0);
  /** Outside a repository, and where git or the PC refuses, no file is marked: the list is one of files first. */
  const readMarks = useCallback((directory: string): void => {
    const turn = ++marksAsked.current;
    fetchRepoDiffFiles({ paneId, directory, scope: "workspace", base: null, head: null, comparison: null }).then(({ repository, files }) => {
      if (turn !== marksAsked.current) return;
      setMarks(new Map(files.filter((file) => file.status !== "deleted").map((file) => [childPath(repository.root, file.path), file.status === "added" || file.status === "untracked" ? "new" : "changed"])));
    }, () => { if (turn === marksAsked.current) setMarks(new Map()); });
  }, [fetchRepoDiffFiles, paneId]);

  const [searches, setSearches] = useState(0);
  const top = topOf(root, folders);
  const latest = useRef({ root, top, open, hidden, documentsOnly });
  latest.current = { root, top, open, hidden, documentsOnly };
  const refresh = useCallback((): void => {
    const now = latest.current;
    readFolder(now.root, now.hidden);
    // a folder inside one that is shut is read when it comes back into view
    for (const path of inView(now.top, now.open)) readFolder(path, now.hidden);
    setSearches((times) => times + 1);
    if (now.documentsOnly) readDocuments();
    readMarks(now.root);
  }, [readFolder, readDocuments, readMarks]);
  const live = shown && reachable;
  useEffect(() => { if (live) refresh(); }, [live, root, hidden, pane.agent_status, refresh]);
  useEffect(() => {
    if (!live) return;
    const again = (): void => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [live, refresh]);

  const wanted = foldText(query.trim());
  useEffect(() => {
    if (wanted === "" || documentsOnly || !live) return;
    let current = true;
    const wait = setTimeout(() => {
      // a device that only watches may not search the pane's files: it finds what the open folders hold
      fetchPaneFiles(paneId, query.trim(), MATCHES).then((paths) => { if (current) setFound({ query: wanted, paths: paths.map((path) => childPath(folder, path)) }); }, () => { if (current) setFound((was) => was?.query === wanted ? was : { query: wanted, paths: [] }); });
    }, SEARCH_DELAY_MS);
    return () => { current = false; clearTimeout(wait); };
  }, [wanted, query, documentsOnly, live, fetchPaneFiles, paneId, folder, searches]);

  const listing = documents !== null && "listing" in documents ? documents.listing : null;
  const filtering = wanted !== "" || documentsOnly;
  const searching = documentsOnly ? documents === null : wanted !== "" && found?.query !== wanted;
  const rows = useMemo((): TreeRow[] => {
    const note = (text: string, tone: "quiet" | "error" = "quiet"): TreeRow => ({ kind: "note", id: `\n${text}`, depth: 0, text, tone });
    const cut = (n: number): string => t("Only the first {n} are shown; type a name to find the rest.", { n: n.toLocaleString(locale) });
    if (!filtering) return folderRows(root, folders, open, { reading: t("Loading…"), empty: t("Nothing here"), cut }, naming?.parent ?? null);
    const fits = (path: string): boolean => (wanted === "" || foldText(path).includes(wanted)) && (hidden || !hiddenPath(path));
    if (documentsOnly) {
      if (documents === null) return [note(t("Loading documents…"))];
      if ("why" in documents) return [note(documents.why, "error")];
      const paths = documents.listing.documents.map((document) => document.path).filter(fits);
      return [...pathRows(documents.listing.root, paths, shut),
        ...(paths.length > 0 ? [] : [note(t(wanted === "" ? "No Markdown files in this folder" : "No matching documents"))]),
        ...(documents.listing.truncated ? [note(t("Some Markdown files here are not listed."))] : [])];
    }
    const held = [...folders].flatMap(([asked, read]) => read.state !== "read" ? [] : (read.listing.files ?? []).map((file) => childPath(asked === root ? top : asked, file.name)));
    const answered = found?.query === wanted ? found.paths : [];
    const paths = [...held, ...answered].filter((path) => isUnder(top, path)).map((path) => under(top, path)).filter(fits);
    return [...pathRows(top, paths, shut),
      ...(paths.length > 0 ? [] : [note(searching ? t("Loading…") : t("No matching files"))]),
      ...(answered.length >= MATCHES ? [note(t("Only the best {n} matches are shown.", { n: MATCHES.toLocaleString(locale) }))] : [])];
  }, [filtering, root, top, folders, open, naming?.parent, wanted, hidden, documentsOnly, documents, shut, found, searching, t, locale]);

  const setQuery = useCallback((next: string): void => { setQueryText(next); setShut(new Set()); setNaming(null); }, [setNaming]);
  /** Reads a folder that opens, and those left open inside it: they come back into view with it. */
  const readOpened = useCallback((path: string): void => { for (const each of [path, ...inView(path, open)]) readFolder(each, hidden); }, [open, readFolder, hidden]);
  const turn = useCallback((path: string, isOpen: boolean): void => {
    const flipped = (was: ReadonlySet<string>): ReadonlySet<string> => { const next = new Set(was); if (!next.delete(path)) next.add(path); return next; };
    if (filtering) { setShut(flipped); return; }
    setOpen(flipped);
    if (!isOpen) readOpened(path);
  }, [filtering, readOpened]);
  const toggleDocuments = useCallback((): void => {
    setNaming(null);
    setShut(new Set());
    if (!documentsOnly) readDocuments();
    setDocumentsOnly(!documentsOnly);
  }, [documentsOnly, readDocuments, setNaming]);
  /** A name is asked for in the folder the keys are on, or in the one that holds the file they are on. */
  const nameFolder = useCallback((): void => {
    const row = filtering ? undefined : rows.find((candidate) => candidate.id === active);
    const parent = row?.kind === "folder" ? row.id : row?.kind === "file" ? parentOf(row.id) : top;
    setQueryText("");
    setDocumentsOnly(false);
    setNaming({ parent: parent === top ? root : parent, why: null, busy: false });
    if (parent === top || open.has(parent)) return;
    setOpen((was) => new Set(was).add(parent));
    readOpened(parent);
  }, [root, top, filtering, rows, active, open, readOpened, setNaming]);
  /** True once the folder is made and its name is still the one asked for: it is then open to the keys in its place in the tree. */
  const makeFolder = useCallback(async (name: string): Promise<boolean> => {
    if (naming === null || naming.busy || name.trim() === "") return false;
    const asked: Naming = { ...naming, why: null, busy: true };
    setNaming(asked);
    try {
      await createDirectory(naming.parent, name);
      readFolder(naming.parent, latest.current.hidden);
      if (namingNow.current !== asked) return false;
      setNaming(null);
      // by the name as typed, which the PC trims: the path it answers with is written its own way (`C:\w\new`)
      setActive(childPath(naming.parent === root ? top : naming.parent, name.trim()));
      return true;
    } catch (reason: unknown) {
      if (namingNow.current !== asked) return false;
      const code = reason instanceof ApiError ? reason.code : null;
      setNaming({ ...naming, busy: false, why: code === "folder_exists" ? t("Something with that name is already here.")
        : code === "invalid_name" ? t("That name cannot be a folder name.")
        : code === "permission_denied" ? t("No permission to make a folder here.")
        : code === "method_not_allowed" || (reason instanceof ApiError && reason.status === 404) ? t("This PC's bridge cannot make folders yet.")
        : t("The folder could not be made.") });
      return false;
    }
  }, [naming, setNaming, createDirectory, root, top, readFolder, t]);

  return {
    root: documentsOnly && listing !== null ? listing.root : top, rows, marks, busy: searching || folders.get(root)?.state === "reading",
    query, setQuery, hidden, toggleHidden: useCallback(() => setHidden((was) => !was), []), documentsOnly, toggleDocuments, refresh, turn,
    active, setActive, naming, nameFolder, makeFolder, stopNaming: useCallback(() => setNaming(null), [setNaming]),
  };
}

/** The root by the path the PC found it at, once it did. */
function topOf(root: string, folders: ReadonlyMap<string, FolderRead>): string {
  const read = folders.get(root);
  return read?.state === "read" ? read.listing.path : root;
}

/** The folders between `root` and `path`, neither of them. */
function* ancestors(root: string, path: string): Generator<string> {
  for (let above = parentOf(path); above.length > root.length && isUnder(root, above); above = parentOf(above)) yield above;
}

/** The folders in `open` that are drawn under `root`: none stands in one that is shut. */
function inView(root: string, open: ReadonlySet<string>): string[] {
  return [...open].filter((path) => path !== root && isUnder(root, path) && [...ancestors(root, path)].every((above) => open.has(above)));
}
