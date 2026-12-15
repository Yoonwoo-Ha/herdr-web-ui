import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUp, Eye, EyeOff, FolderPlus, House } from "lucide-react";

import { FileGlyph } from "./FileGlyph.tsx";
import { cn } from "./ui/cn.ts";

import type { DirectoryListing } from "../../../../packages/protocol/protocol.ts";
import { ApiError } from "@ovis/sdk/host";
import { formatBytes } from "../lib/bridgeProgress.ts";
import { useMachineApi, useMachineId } from "../lib/machineContext.tsx";
import { useT } from "../lib/i18n.ts";
import { resolveWorkspaceRoot, workspaceRelativePath } from "../lib/workspacePath.ts";
import { homeRelative, subscribeFilesFolder, takeFilesFolder } from "../lib/paletteFolders.ts";

export { homeRelative };

export const DIR_BROWSER = {
  root: "dir-browser flex-auto min-h-0 flex flex-col border border-border rounded-md bg-surface-raised overflow-hidden",
  bar: "dir-browser-bar flex items-center flex-wrap gap-[var(--space-1)] p-[var(--space-1)] border-b border-border",
  barButton: "icon-button pointer-coarse:w-[var(--touch-target)] pointer-coarse:h-[var(--touch-target)]",
  path: "dir-browser-path flex-1 basis-0 min-w-0 px-[var(--space-1)] overflow-hidden [direction:rtl] text-left text-ellipsis whitespace-nowrap text-text-strong font-mono text-xs",
  tools: "dir-browser-tools flex items-center gap-[var(--space-2)] p-[var(--space-2)] border-b border-border",
  filter: "dir-browser-filter flex-1 basis-0 min-w-0",
  list: "dir-browser-list flex-auto min-h-0 max-h-[calc(var(--control-h)*7)] [.files-dialog_&]:max-h-[min(60dvh,calc(var(--control-h)*14))] m-0 py-[var(--space-1)] px-0 overflow-y-auto overscroll-contain list-none",
  item: "dir-browser-item w-full min-h-[var(--control-h)] px-[var(--space-3)] py-0 flex items-center gap-[var(--space-2)] border-0 bg-transparent text-text font-[inherit] text-sm text-left cursor-pointer hover:enabled:bg-hover hover:enabled:text-text-strong focus-visible:bg-hover focus-visible:text-text-strong [&_svg]:flex-none [&_svg]:w-[var(--icon-size)] [&_svg]:h-[var(--icon-size)] [&_span]:overflow-hidden [&_span]:text-ellipsis [&_span]:whitespace-nowrap pointer-coarse:min-h-[var(--touch-target)] pointer-coarse:text-dense-row",
  dirItem: "[&_svg]:text-accent",
  fileItem: "is-file [&_svg]:text-text-dim",
  note: "dir-browser-note m-0 py-[var(--space-2)] px-[var(--space-3)] text-text-dim text-sm pointer-coarse:text-dense-row",
  errorNote: "dir-browser-note dir-browser-error m-0 py-[var(--space-2)] px-[var(--space-3)] text-status-blocked text-sm pointer-coarse:text-dense-row",
  hint: "dir-browser-hint block mt-[var(--space-1)]",
} as const;

export interface DirectoryBrowserProps {
  start: string;
  onPick?: (path: string) => void;
  onOpenFile?: (path: string) => void;
  onFolder?: (path: string, home: string) => void;
}

function childPath(parent: string, name: string): string {
  return parent.endsWith("/") ? `${parent}${name}` : `${parent}/${name}`;
}

export function DirectoryBrowser({ start, onPick, onOpenFile, onFolder }: DirectoryBrowserProps) {
  const t = useT();
  const machineId = useMachineId();
  const { fetchDirectories, createDirectory } = useMachineApi();
  const [listing, setListing] = useState<DirectoryListing | null>(null);
  const [query, setQuery] = useState("");
  const [hidden, setHidden] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  const [namingError, setNamingError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const request = useRef(0);
  const listRef = useRef<HTMLUListElement>(null);
  const shownPath = listing?.path;
  const fellBack = useRef(false);
  const moves = useRef(0);
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;
  const shownByFallback = useRef(false);
  useEffect(() => { if (listing && !shownByFallback.current) onFolder?.(listing.path, listing.home); }, [shownPath]);

  const open = useCallback(async (path: string, showHidden: boolean, fallbackHome: boolean) => {
    const id = ++request.current;
    if (path !== listing?.path) moves.current++;
    const fallback = fellBack.current;
    fellBack.current = false;
    setLoading(true);
    try {
      const next = await fetchDirectories(path, showHidden, onOpenFile !== undefined);
      if (id !== request.current) return;
      if (listing !== null && next.path !== listing.path) setQuery("");
      shownByFallback.current = fallback;
      setListing(next);
      setError(null);
      listRef.current?.scrollTo({ top: 0 });
    } catch (reason: unknown) {
      if (id !== request.current) return;
      if (fallbackHome && reason instanceof ApiError && reason.code === "invalid_cwd") {
        fellBack.current = true;
        return void open("", showHidden, false);
      }
      setError(reason instanceof ApiError && reason.status === 404
        ? t("This PC's bridge cannot browse folders yet. Type the path instead.")
        : reason instanceof ApiError && reason.code === "invalid_cwd" ? t("This folder cannot be opened.") : t("Folders could not be loaded."));
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [fetchDirectories, listing, onOpenFile, t]);

  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    const requested = onOpenFile ? takeFilesFolder(machineId) : null;
    void open(requested ?? start, false, requested === null);
    if (!onOpenFile) return;
    return subscribeFilesFolder(() => {
      const next = takeFilesFolder(machineId);
      if (next === null) return;
      setHidden(false);
      void openRef.current(next, false, false);
    });
  }, []);

  const makeFolder = async () => {
    if (listing === null || naming === null || naming.trim() === "" || creating) return;
    setCreating(true);
    const asked = moves.current;
    try {
      const made = await createDirectory(listing.path, naming);
      setNaming(null);
      setNamingError(null);
      if (moves.current === asked) void open(made.path, hiddenRef.current, false);
    } catch (reason: unknown) {
      const code = reason instanceof ApiError ? reason.code : null;
      setNamingError(code === "folder_exists" ? t("Something with that name is already here.")
        : code === "invalid_name" ? t("That name cannot be a folder name.")
        : code === "permission_denied" ? t("No permission to make a folder here.")
        : code === "method_not_allowed" || (reason instanceof ApiError && reason.status === 404) ? t("This PC's bridge cannot make folders yet.")
        : t("The folder could not be made."));
    } finally {
      setCreating(false);
    }
  };

  const path = listing?.path ?? "";
  const homeShown = listing ? homeRelative(listing.path, listing.home) : start || "~";
  const shown = listing && onPick === undefined ? workspaceRelativePath(listing.path, resolveWorkspaceRoot(start, listing.home), homeShown) : homeShown;
  const normalizedQuery = query.trim().toLowerCase();
  const directories = listing === null || onPick === undefined || normalizedQuery === ""
    ? listing?.directories
    : listing.directories.filter((name) => name.toLowerCase().includes(normalizedQuery));
  // A listing in flight owns the next answer: a toggle that opened the old path would discard it.
  const toggleHidden = (): void => {
    if (loading || listing === null) return;
    const next = !hidden;
    setHidden(next);
    void open(listing.path, next, false);
  };
  const footer = <div className="dir-browser-footer flex items-center justify-between gap-[var(--space-2)] p-[var(--space-2)] border-t border-border">
    <label className="dir-browser-hidden inline-flex items-center gap-[var(--space-1)] min-h-[var(--pointer-target)] pointer-coarse:min-h-[var(--touch-target)] text-text-dim text-sm cursor-pointer">
      <input type="checkbox" checked={hidden} disabled={loading || listing === null} onChange={toggleHidden} />
      {t("Show hidden")}
    </label>
  </div>;

  return (
    <div className={DIR_BROWSER.root} role="group" aria-label={t("Choose a folder")} aria-busy={loading}>
      <div className={DIR_BROWSER.bar}>
        <button type="button" className={DIR_BROWSER.barButton} aria-label={t("Parent folder")} title={t("Parent folder")} disabled={!listing?.parent || loading} onClick={() => listing?.parent && void open(listing.parent, hidden, false)}>
          <ArrowUp aria-hidden="true" />
        </button>
        <button type="button" className={DIR_BROWSER.barButton} aria-label={t("Home folder")} title={t("Home folder")} disabled={loading || (listing !== null && listing.path === listing.home)} onClick={() => void open("", hidden, false)}>
          <House aria-hidden="true" />
        </button>
        <span className={DIR_BROWSER.path} title={path}><span dir="ltr">{shown}</span></span>
        {onPick !== undefined && (
          <button type="button" className={cn(DIR_BROWSER.barButton, "aria-pressed:text-accent")} aria-label={t("Show hidden")} title={t("Show hidden")} aria-pressed={hidden} disabled={loading || listing === null} onClick={toggleHidden}>
            {hidden ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
          </button>
        )}
        {onPick !== undefined && (
          <button type="button" className={DIR_BROWSER.barButton} aria-label={t("New folder")} title={t("New folder")} aria-expanded={naming !== null} disabled={listing === null || loading || error !== null} onClick={() => setNaming((current) => current ?? "")}>
            <FolderPlus aria-hidden="true" />
          </button>
        )}
      </div>
      {onPick !== undefined && <div className={DIR_BROWSER.tools}>
        <div className={DIR_BROWSER.filter}>
          {/* a touch screen would raise its keyboard over the list just opened; Escape clears the
              filter before it reaches the dialog's own Escape, which closes the dialog */}
          <input type="search" className="input w-full" aria-label={t("Filter folders")} placeholder={t("Filter folders")} value={query} autoFocus={window.matchMedia?.("(pointer: coarse)").matches !== true}
            autoComplete="off" spellCheck={false}
            onChange={(event) => { setQuery(event.target.value); listRef.current?.scrollTo({ top: 0 }); }}
            onKeyDown={(event) => {
              // Enter confirms an IME candidate; Escape dismisses it, not this dialog.
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
                event.stopPropagation();
                return;
              }
              if (event.key === "Enter") event.preventDefault();
              if (event.key === "Escape" && query !== "") {
                event.preventDefault();
                event.stopPropagation();
                setQuery("");
              }
            }} />
        </div>
        <button type="button" className="btn btn-primary flex-none" disabled={listing === null || loading} onClick={() => listing && onPick(homeRelative(listing.path, listing.home))}>
          {t("Use this folder")}
        </button>
      </div>}
      {naming !== null && (
        <div className="dir-browser-new flex flex-col gap-[var(--space-1)] p-[var(--space-2)] border-b border-border">
          <input className="input" aria-label={t("New folder name")} placeholder={t("New folder name")} autoFocus value={naming} readOnly={creating}
            autoComplete="off" autoCapitalize="off" spellCheck={false} enterKeyHint="done" aria-invalid={namingError !== null}
            onChange={(event) => { setNaming(event.target.value); setNamingError(null); }}
            onBlur={() => { if (naming.trim() === "") setNaming(null); }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
                event.stopPropagation();
                return;
              }
              if (event.key === "Enter") {
                event.preventDefault();
                void makeFolder();
              }
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setNaming(null);
                setNamingError(null);
              }
            }} />
          {namingError !== null && <p className="dir-browser-note dir-browser-error m-0 p-0 text-status-blocked text-sm pointer-coarse:text-dense-row" role="alert">{namingError}</p>}
        </div>
      )}
      {error !== null ? <p className={DIR_BROWSER.errorNote} role="alert">{error}</p> : (
        <ul className={DIR_BROWSER.list} ref={listRef}>
          {listing === null && <li className={DIR_BROWSER.note} role="status">{t("Loading…")}</li>}
          {directories?.map((name) => (
            <li key={name}>
              <button type="button" className={cn(DIR_BROWSER.item, DIR_BROWSER.dirItem)} disabled={loading} onClick={() => void open(childPath(path, name), hidden, false)}>
                <FileGlyph name={name} kind="directory" />
                <span>{name}</span>
              </button>
            </li>
          ))}
          {onOpenFile !== undefined && listing?.files?.map((file) => (
            <li key={`file:${file.name}`}>
              <button type="button" className={cn(DIR_BROWSER.item, DIR_BROWSER.fileItem)} disabled={loading} onClick={() => onOpenFile(childPath(path, file.name))}>
                <FileGlyph name={file.name} />
                <span>{file.name}</span>
                <span className="dir-browser-size flex-none ml-auto text-text-dim text-meta [font-variant-numeric:var(--font-numeric)]">{formatBytes(file.size)}</span>
              </button>
            </li>
          ))}
          {listing !== null && onPick !== undefined && normalizedQuery !== "" && directories?.length === 0 && <li className={DIR_BROWSER.note} role="status">{t("No matching folders")}</li>}
          {listing !== null && normalizedQuery === "" && listing.directories.length === 0 && (listing.files ?? []).length === 0 && (
            <li className={DIR_BROWSER.note}>
              {t(onOpenFile ? "Nothing here" : "No folders here")}
              {onOpenFile && <span className={DIR_BROWSER.hint}>{t(hidden ? "Go to the parent or home folder." : "Turn on Show hidden or go to the parent folder.")}</span>}
            </li>
          )}
          {listing?.truncated && <li className={DIR_BROWSER.note}>{t("Showing the first {n} folders; type the rest of the path to go further.", { n: listing.directories.length })}</li>}
          {listing?.truncated && onPick !== undefined && <li className={DIR_BROWSER.note}>{t("Search is limited to the {n} loaded folders.", { n: listing.directories.length })}</li>}
        </ul>
      )}
      {onPick === undefined && footer}
    </div>
  );
}
