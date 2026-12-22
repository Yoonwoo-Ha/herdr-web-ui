import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { FolderSearch, RotateCcw, X } from "lucide-react";

import { DirectoryBrowser } from "./DirectoryBrowser.tsx";
import { FileViewer, RepoDiffViewer } from "./lazyViewers.ts";
import { MarkdownDocuments } from "./MarkdownDocuments.tsx";
import { PullRequestPanel } from "./PullRequestPanel.tsx";
import { RepoChanges } from "./RepoChanges.tsx";
import { UiDialog } from "./ui/Dialog.tsx";
import { cn } from "./ui/cn.ts";
import { segmentedClasses } from "./ui/segmented.ts";
import type { RepoDiffFile } from "../../../../packages/protocol/protocol.ts";
import { useT } from "../lib/i18n.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { subscribeFilesFolder } from "../lib/paletteFolders.ts";
import type { RepoComparison } from "../lib/repoDiff.ts";
import type { FilesTab } from "../lib/useFilePanels.ts";
import { focusInOtherModal, nativeModalOver } from "../lib/useFocusTrap.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";

export interface FilesDialogProps {
  start: string;
  paneId: string;
  /** the tab it opens on */
  first?: FilesTab;
  /** counts the times `first` was asked for: one more shows that tab again, whatever was picked since */
  asked?: number;
  viewing: boolean;
  onOpenFile: (path: string) => void;
  onOpenDiff: (comparison: RepoComparison, file: RepoDiffFile) => void;
  onBrowseFolders: (path: string) => void;
  onReopenPanel?: (() => void) | null | undefined;
  onClose: () => void;
  docked?: boolean;
  panelStart?: ReactNode;
  covered?: boolean;
  machineName?: string | undefined;
  phoneBackOwned?: boolean;
  /** Settings → GitHub → Show pull requests: without it the Pull request tab is not offered */
  pullRequestTab?: boolean;
}

type Tab = "browse" | "changes" | "pr" | "docs";

export function FilesDialog({ start, paneId, first = "browse", asked = 0, viewing, onOpenFile, onOpenDiff, onBrowseFolders, onReopenPanel, onClose, docked = false, panelStart, covered = false, machineName, phoneBackOwned = false, pullRequestTab = true }: FilesDialogProps) {
  const t = useT();
  const machineId = useMachineId();
  const phone = useMediaQuery("(max-width: 480px)");
  const dockedSurface = useRef<HTMLElement>(null);
  const [chosenTab, setTab] = useState<Tab>(first);
  // the tab goes when Show pull requests is turned off, on this device or another, while it is open
  const tab: Tab = chosenTab === "pr" && !pullRequestTab ? "browse" : chosenTab;
  const [changesVisited, setChangesVisited] = useState(first === "changes");
  const [prVisited, setPrVisited] = useState(false);
  const [docsVisited, setDocsVisited] = useState(false);
  usePhoneSheetBack(onClose, !phoneBackOwned && !viewing && !docked, false, true);
  // the listener stays put across renders: an earlier listener of the same key that re-renders the app (the split
  // guide Escape puts away) would otherwise swap it out mid-dispatch, and a listener removed then never runs (#2631)
  const onKey = useEffectEvent((event: KeyboardEvent): void => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (focusInOtherModal(dockedSurface.current)) return;
    if (!dockedSurface.current?.contains(document.activeElement)) return;
    if (nativeModalOver(dockedSurface.current)) return;
    event.preventDefault();
    onClose();
  });
  useEffect(() => {
    if (!docked || viewing) return;
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [docked, viewing]);
  useEffect(() => subscribeFilesFolder(() => setTab("browse")), []);
  useEffect(() => {
    void FileViewer.preload().catch(() => undefined);
    void RepoDiffViewer.preload().catch(() => undefined);
  }, []);
  const show = (next: Tab): void => {
    setTab(next);
    if (next === "changes") setChangesVisited(true);
    if (next === "pr") setPrVisited(true);
    if (next === "docs") setDocsVisited(true);
  };
  const [answered, setAnswered] = useState(asked);
  if (answered !== asked) { setAnswered(asked); show(first); }
  const tabRefs = useRef<Record<Tab, HTMLButtonElement | null>>({ browse: null, changes: null, pr: null, docs: null });
  const tabs: readonly { id: Tab; label: string }[] = [
    { id: "browse", label: t("Browse") },
    { id: "changes", label: t("Changes") },
    ...(pullRequestTab ? [{ id: "pr" as const, label: t("Pull request") }] : []),
    { id: "docs", label: t("Documents") },
  ];
  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number): void => {
    // Alt+Left and the like are the browser's (Back); only the bare keys move between the tabs
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const count = tabs.length;
    const nextIndex = event.key === "ArrowRight" ? (index + 1) % count
      : event.key === "ArrowLeft" ? (index - 1 + count) % count
      : event.key === "Home" ? 0
      : event.key === "End" ? count - 1
      : null;
    if (nextIndex === null) return;
    event.preventDefault();
    const next = tabs[nextIndex]!.id;
    show(next);
    tabRefs.current[next]?.focus();
  };
  const folder = useRef<{ pane: string; path: string } | null>(null);
  const browseFolders = (): void => onBrowseFolders(folder.current?.pane === paneId ? folder.current.path : (start || "~"));
  const panelClass = (active: boolean): string =>
    active
      ? "files-dialog-panel flex-auto min-h-0 flex flex-col overflow-y-auto overscroll-contain"
      : "files-dialog-panel hidden";
  const tabButtonClass = docked
    ? "[@container_file-panel_(max-width:480px)]:flex-auto [@container_file-panel_(max-width:480px)]:min-w-0 [@container_file-panel_(max-width:480px)]:px-[var(--space-1)]"
    : "[@media(max-width:480px)]:flex-auto [@media(max-width:480px)]:min-w-0 [@media(max-width:480px)]:px-[var(--space-1)]";
  const content = <>
    <header className={docked
      ? "modal-header flex items-center gap-[var(--space-2)] border-b border-border-hairline bg-surface-chrome min-h-[calc(var(--control-h)+var(--space-2))] pr-[var(--space-2)] pl-[var(--space-3)] py-0 [@container_file-panel_(max-width:480px)]:flex-wrap [@container_file-panel_(max-width:480px)]:py-[var(--space-1)]"
      : "modal-header flex items-center gap-[var(--space-2)] border-b border-border-hairline px-[var(--space-5)] py-[var(--space-4)] [@media(max-width:480px)]:flex-wrap"}>
      <h2 className={docked
        ? "modal-title m-0 flex-1 text-sm font-medium text-text-strong [@container_file-panel_(max-width:360px)]:hidden"
        : "modal-title m-0 flex-1 text-lg font-semibold leading-[var(--lh-tight)] tracking-[var(--tracking-tight)] text-text-strong"} id="files-dialog-title">{t("Files")}</h2>
      <div className={segmentedClasses(docked
        ? "files-dialog-tabs flex-none [@container_file-panel_(max-width:480px)]:order-1 [@container_file-panel_(max-width:480px)]:flex-[1_1_100%] [@container_file-panel_(max-width:480px)]:flex"
        : "files-dialog-tabs flex-none [@media(max-width:480px)]:order-1 [@media(max-width:480px)]:flex-[1_1_100%] [@media(max-width:480px)]:flex")} role="group" aria-label={t("Show")}>
        {tabs.map((item, index) => {
          const selected = tab === item.id;
          const mounted = item.id === "browse" || (item.id === "changes" ? changesVisited : item.id === "pr" ? prVisited : docsVisited);
          return (
            <button
              key={item.id}
              ref={(node) => { tabRefs.current[item.id] = node; }}
              id={`files-dialog-tab-${item.id}`}
              type="button"
              className={tabButtonClass}
              aria-pressed={selected}
              aria-controls={mounted ? `files-dialog-panel-${item.id}` : undefined}
              onClick={() => show(item.id)}
              onKeyDown={(event) => onTabKeyDown(event, index)}
            >
              <span className="files-dialog-tab-label min-w-0 overflow-hidden text-ellipsis">{item.label}</span>
            </button>
          );
        })}
      </div>
      {!phone && <button type="button" className={cn("icon-button", docked && "[@container_file-panel_(max-width:360px)]:hidden")} aria-label={t("Browse folders in the palette")} title={t("Browse folders in the palette")} onClick={browseFolders}><FolderSearch aria-hidden="true" /></button>}
      {onReopenPanel && <button type="button" className={cn("icon-button", docked && phone && "[@container_file-panel_(max-width:360px)]:hidden")} aria-label={t("Reopen closed panel")} title={t("Reopen closed panel")} onClick={onReopenPanel}><RotateCcw aria-hidden="true" /></button>}
      <button type="button" className={cn("icon-button", docked && "[@container_file-panel_(max-width:480px)]:ml-auto")} aria-label={t("Close files")} title={t("Close files")} onClick={onClose}><X aria-hidden="true" /></button>
    </header>
    <div className={docked
      ? "modal-body min-h-0 flex-1 p-[var(--space-3)] flex flex-col overflow-y-hidden"
      : "modal-body min-h-[calc(var(--control-h)*8)] flex-1 px-[var(--space-5)] py-[var(--space-4)] flex flex-col overflow-y-hidden"}>
      <div id="files-dialog-panel-browse" className={panelClass(tab === "browse")} role="region" aria-labelledby="files-dialog-tab-browse" hidden={tab !== "browse"}><DirectoryBrowser key={`${machineId}:${paneId}`} start={start} onOpenFile={onOpenFile} onFolder={(path) => { folder.current = { pane: paneId, path }; }} /></div>
      {changesVisited && <div id="files-dialog-panel-changes" className={panelClass(tab === "changes")} role="region" aria-labelledby="files-dialog-tab-changes" hidden={tab !== "changes"}><RepoChanges paneId={paneId} directory={start} onOpenDiff={onOpenDiff} /></div>}
      {prVisited && pullRequestTab && <div id="files-dialog-panel-pr" className={panelClass(tab === "pr")} role="region" aria-labelledby="files-dialog-tab-pr" hidden={tab !== "pr"}><PullRequestPanel key={`${machineId}:${paneId}`} paneId={paneId} directory={start} machineName={machineName} /></div>}
      {docsVisited && <div id="files-dialog-panel-docs" className={panelClass(tab === "docs")} role="region" aria-labelledby="files-dialog-tab-docs" hidden={tab !== "docs"}><MarkdownDocuments key={`${machineId}:${paneId}`} paneId={paneId} onOpenFile={onOpenFile} /></div>}
    </div>
  </>;
  if (docked) return (
    <aside
      ref={dockedSurface}
      className={cn(
        "file-panel files-panel relative flex flex-col w-[var(--file-panel-shown-w,min(42vw,var(--dialog-w)))] flex-[0_0_var(--file-panel-shown-w,min(42vw,var(--dialog-w)))] min-w-0 min-h-0 border-l border-border-hairline bg-surface-canvas @container/file-panel",
        covered && "hidden",
      )}
      aria-labelledby="files-dialog-title"
      tabIndex={-1}
      hidden={covered}
    >
      {panelStart}
      <section className="files-dialog files-dialog-docked flex-auto flex flex-col min-h-0">{content}</section>
    </aside>
  );
  return (
    <UiDialog
      open
      onClose={onClose}
      paused={viewing}
      manageBack={false}
      render={<section />}
      aria-labelledby="files-dialog-title"
      tabIndex={-1}
      className="files-dialog w-[min(100%,var(--dialog-w))]"
    >
      {content}
    </UiDialog>
  );
}
