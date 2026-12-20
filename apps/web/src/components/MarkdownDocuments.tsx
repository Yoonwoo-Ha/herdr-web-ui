import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";

import { DIR_BROWSER } from "./DirectoryBrowser.tsx";
import { FileGlyph } from "./FileGlyph.tsx";
import { Skeleton } from "./Skeleton.tsx";
import { cn } from "./ui/cn.ts";
import { UiFramePanel } from "./ui/Frame.tsx";

import type { PaneDocuments } from "../../../../packages/protocol/files.ts";
import { ApiError } from "@ovis/sdk/host";
import { useLocale, useT } from "../lib/i18n.ts";
import { lastSeen } from "../lib/lastSeen.ts";
import { useMachineApi } from "../lib/machineContext.tsx";
import { skeletonRows } from "../lib/skeleton.ts";

export interface MarkdownDocumentsProps {
  paneId: string;
  onOpenFile: (path: string) => void;
}

type Load = { status: "pending" } | { status: "done"; listing: PaneDocuments } | { status: "error"; oldBridge: boolean };

const folded = (text: string): string => text.normalize("NFC").toLowerCase();

export function MarkdownDocuments({ paneId, onOpenFile }: MarkdownDocumentsProps) {
  const t = useT();
  const locale = useLocale();
  const { fetchPaneDocuments } = useMachineApi();
  const [load, setLoad] = useState<Load>({ status: "pending" });
  const [last, setLast] = useState<PaneDocuments | null>(null);
  const [query, setQuery] = useState("");
  const asking = useRef<AbortController | null>(null);

  const read = useCallback(() => {
    asking.current?.abort();
    const controller = new AbortController();
    asking.current = controller;
    setLoad({ status: "pending" });
    fetchPaneDocuments(paneId, controller.signal).then((listing) => {
      if (!controller.signal.aborted) {
        setLoad({ status: "done", listing });
        setLast(listing);
      }
    }, (reason: unknown) => {
      if (controller.signal.aborted) return;
      // an older PC answers the route it does not know with its generic 404; a missing pane has its own code
      setLoad({ status: "error", oldBridge: reason instanceof ApiError && reason.status === 404 && reason.code === "not_found" });
    });
  }, [fetchPaneDocuments, paneId]);
  useEffect(() => {
    setLast(null);
    read();
    return () => asking.current?.abort();
  }, [read]);

  const listing = load.status === "done" ? load.listing : null;
  const shownRoot = listing?.root ?? last?.root;
  const wanted = folded(query.trim());
  const matching = (list: PaneDocuments): PaneDocuments["documents"] => wanted === "" ? list.documents : list.documents.filter((document) => folded(document.path).includes(wanted));
  const documents = listing === null ? [] : matching(listing);
  const shownBefore = last === null ? 0 : matching(last).length;
  const open = (path: string): void => {
    if (listing === null) return;
    onOpenFile(listing.root.endsWith("/") ? `${listing.root}${path}` : `${listing.root}/${path}`);
  };
  const loadingWords = t("Loading documents…");

  return (
    <div className={cn(DIR_BROWSER.root, "md-docs")} role="group" aria-label={t("Documents")} aria-busy={load.status === "pending"}>
      <div className={DIR_BROWSER.bar}>
        {query.trim() !== "" && <span className="md-docs-filter-label flex-none ps-[var(--space-1)] text-text-dim text-meta whitespace-nowrap">{t("Filter documents")}:</span>}
        <span className={DIR_BROWSER.path} title={shownRoot}><span dir="ltr">{shownRoot ?? ""}</span></span>
        <button type="button" className={DIR_BROWSER.barButton} aria-label={t("Refresh documents")} title={t("Refresh documents")} disabled={load.status === "pending"} onClick={read}>
          <RefreshCw aria-hidden="true" />
        </button>
      </div>
      <div className={DIR_BROWSER.tools}>
        <div className={DIR_BROWSER.filter}>
          <input type="search" className="input w-full" aria-label={t("Filter documents")} title={t("Filter documents")} placeholder={t("Filter documents")} value={query} autoFocus={window.matchMedia?.("(pointer: coarse)").matches !== true}
            autoComplete="off" spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              // Enter confirms an IME candidate; Escape dismisses it, not this dialog.
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
                event.stopPropagation();
                return;
              }
              if (event.key === "Escape" && query !== "") {
                event.preventDefault();
                event.stopPropagation();
                setQuery("");
              }
            }} />
        </div>
      </div>
      <UiFramePanel className="flex-auto min-h-0 flex flex-col overflow-hidden">
        {load.status === "error" ? <p className={DIR_BROWSER.errorNote} role="alert">{load.oldBridge ? t("This PC's bridge cannot list documents yet.") : t("Documents could not be loaded.")}</p> : (
          <ul className={DIR_BROWSER.list} aria-label={t("Markdown files")}>
            {load.status === "pending" && (
              <li className="md-docs-loading flex flex-col" role="status">
                <span className="dir-browser-note md-docs-loading-note m-0 px-[var(--space-3)] py-0 flex items-center min-h-[var(--control-h)] pointer-coarse:min-h-[var(--touch-target)] text-text-dim text-sm pointer-coarse:text-dense-row">{loadingWords}</span>
                {shownBefore > 1 && skeletonRows(shownBefore - 1).map((width, index) => (
                  <span key={index} className="md-docs-skeleton flex items-center gap-[var(--space-2)] min-h-[var(--control-h)] pointer-coarse:min-h-[var(--touch-target)] px-[var(--space-3)] py-0" aria-hidden="true">
                    <Skeleton className="md-docs-skeleton-glyph w-[var(--icon-size)] h-[var(--icon-size)] rounded-sm" />
                    <Skeleton width={width} />
                    <Skeleton className="md-docs-skeleton-time w-[3em] ml-auto" />
                  </span>
                ))}
              </li>
            )}
            {documents.map((document) => {
              const slash = document.path.lastIndexOf("/");
              const name = document.path.slice(slash + 1);
              return (
                <li key={document.path}>
                  <button type="button" className={cn(DIR_BROWSER.item, DIR_BROWSER.fileItem, "md-docs-item")} title={document.path} onClick={() => open(document.path)}>
                    <FileGlyph name={name} />
                    <span className="md-docs-name flex-initial min-w-0">{name}</span>
                    {slash > 0 && <span className="md-docs-folder flex-1 basis-0 min-w-0 [direction:rtl] text-left text-text-dim font-mono text-meta"><span dir="ltr">{document.path.slice(0, slash)}</span></span>}
                    <time className="md-docs-time flex-none ml-auto text-text-dim text-meta [font-variant-numeric:var(--font-numeric)] whitespace-nowrap" dateTime={document.modified} title={new Date(document.modified).toLocaleString(locale)}>{lastSeen(document.modified)}</time>
                  </button>
                </li>
              );
            })}
            {listing !== null && listing.documents.length === 0 && !listing.truncated && (
              <li className={DIR_BROWSER.note}>
                {t("No Markdown files in this folder")}
                <span className={DIR_BROWSER.hint}>{t("See every file in Browse or refresh the list.")}</span>
              </li>
            )}
            {listing !== null && listing.documents.length > 0 && documents.length === 0 && (
              <li className={DIR_BROWSER.note} role="status">
                {t("No matching documents")}
                <span className={DIR_BROWSER.hint}>{t("Clear or change the filter.")}</span>
              </li>
            )}
            {listing?.truncated && <li className={DIR_BROWSER.note}>{t("Some Markdown files here are not listed.")}</li>}
          </ul>
        )}
      </UiFramePanel>
    </div>
  );
}
