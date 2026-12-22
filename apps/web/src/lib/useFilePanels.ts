import { useCallback, useEffect, useRef, useState } from "react";

import { browserPanelUrl, type BrowserPanel } from "../../../../packages/protocol/browser-panel.ts";
import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { docPanels, sameDocument, type PanelDocument } from "./docPanels.ts";
import { namesFile, type ViewedKind } from "./filePresentation.ts";
import { focusPaneInput } from "./paneCanvas.ts";
import type { RepoDiffTarget } from "./repoDiff.ts";
import { useFileViewer, type FilePreview } from "./useFileViewer.ts";
import { useRepoDiffViewer } from "./useRepoDiffViewer.ts";
import { useWebPanel } from "./useWebPanel.ts";
import { browserPanels } from "./browserPanels.ts";
import { keptPage, pageAddress, pcPageOf, wantsPanel, webPage as pageFor } from "./webPanel.ts";
import type { Settings } from "./settings-model.ts";

export interface FilePanelsParams {
  settings: Settings;
  filePanelAvailable: boolean;
  selectedPaneId: string | null;
  selectedMachineId: string;
  /** a pane of a PC's roster, by its ID: where it is given, a document can stand in the panel beside that pane */
  findPane?: ((machineId: string, paneId: string) => Pick<HerdrPane, "pane_id" | "tab_id" | "terminal_id"> | undefined) | undefined;
  /** the pane's tab shows one pane alone (herdr's zoom), and so no document panel */
  paneZoomed?: ((machineId: string, paneId: string) => boolean) | undefined;
}

/** The tab Files opens on. */
export type FilesTab = "browse" | "changes";
const LEFT_FILES_KEPT = 10;
const CLOSED_PANELS_KEPT = 10;
const paneKey = (machineId: string, paneId: string): string => `${machineId}\n${paneId}`;
/** A page of another PC shows only as that PC's panel, opened from one of its panes (lib/browserPanels.ts). */
const keptFor = (machineId: string, front: { selectedPaneId: string | null; selectedMachineId: string }): boolean =>
  machineId !== LOCAL_MACHINE && machineId === front.selectedMachineId && front.selectedPaneId !== null && browserPanels.offered() !== false;
/**
 * The address a page stands in a pane's own panel by (lib/docPanels.ts). Null for no page, and for one whose address
 * the record would not read back: it would stand there until the next reload and be gone after it.
 */
const placedAddress = (page: string | null): string | null => page === null ? null : browserPanelUrl(pageAddress(page));

/** `tab`: a document closed beside a pane; the others were closed as popups. */
type ClosedPanel =
  | { readonly kind: "file"; readonly preview: FilePreview }
  | { readonly kind: "diff"; readonly target: RepoDiffTarget }
  | { readonly kind: "web"; readonly uri: string }
  | { readonly kind: "tab"; readonly machineId: string; readonly paneId: string; readonly doc: PanelDocument };

function sameClosedPanel(a: ClosedPanel, b: ClosedPanel): boolean {
  switch (a.kind) {
    case "file": return b.kind === "file" && a.preview === b.preview;
    case "diff": return b.kind === "diff" && a.target === b.target;
    case "web": return b.kind === "web" && a.uri === b.uri;
    case "tab": return b.kind === "tab" && a.machineId === b.machineId && a.paneId === b.paneId && sameDocument(a.doc, b.doc);
  }
}

/**
 * The viewer's React key: a path is read from its pane's folder, so two panes' files of the same path
 * are two files, and a switch from one to the other must not keep the first one's loaded content.
 */
export const fileViewerKey = (preview: { machineId: string; paneId: string | null; path: string }): string =>
  `${preview.machineId}\n${preview.paneId ?? ""}\n${preview.path}`;

/**
 * What the app shows of files, repository diffs, pages and Files. A document stands as a tab of the panel beside a pane
 * (lib/docPanels.ts) wherever it can: on a window with room for panels, beside a pane the roster shows, in a tab herdr
 * does not show one pane of. Anywhere else, and with Open files set to a popup, it is a dialog over the app with a
 * history entry of its own. A page follows Web links alone, whatever Open files says.
 */
export function useFilePanels({ settings, filePanelAvailable, selectedPaneId, selectedMachineId, findPane, paneZoomed }: FilePanelsParams) {
  const [filesOpen, setFilesOpen] = useState(false);
  const [filesTab, setFilesTab] = useState<FilesTab>("browse");
  const [filesAsked, setFilesAsked] = useState(0);
  const [canReopenPanel, setCanReopenPanel] = useState(false);
  const closedPanels = useRef<ClosedPanel[]>([]);
  const rememberClosedPanel = useCallback((panel: ClosedPanel) => {
    const stack = closedPanels.current;
    const last = stack.at(-1);
    if (last !== undefined && sameClosedPanel(last, panel)) return;
    stack.push(panel);
    if (stack.length > CLOSED_PANELS_KEPT) stack.shift();
    setCanReopenPanel(true);
  }, []);
  // a paired PC's own page is kept by that PC's Ovis, which this window never asks to open one (lib/browserPanels.ts)
  useEffect(() => docPanels.onLeft((machineId, pane, doc) => {
    if (doc.kind !== "web" || !browserPanels.keptByPc(machineId)) rememberClosedPanel({ kind: "tab", machineId, paneId: pane.pane_id, doc });
  }), [rememberClosedPanel]);
  const { viewing, openFile: openPreview, closeFile: closePreview, releaseFile, hideFile, fileFromPop } = useFileViewer();
  const { viewing: diffViewing, openDiff: openDiffDialog, closeDiff: closeRepoDiff } = useRepoDiffViewer();
  const panelsOn = filePanelAvailable && findPane !== undefined;
  /** Files, diffs and lists open beside their pane on their own. */
  const splitOn = panelsOn && settings.fileOpen === "split";
  /** The pane a document can stand beside now, or undefined. */
  const paneBeside = useCallback((machineId: string, paneId: string | null) =>
    !panelsOn || paneId === null || paneZoomed?.(machineId, paneId) === true ? undefined : findPane(machineId, paneId), [panelsOn, findPane, paneZoomed]);
  /** The document put beside the pane, or false where it cannot stand there. */
  const openBeside = useCallback((machineId: string, paneId: string | null, doc: PanelDocument): boolean => {
    const pane = paneBeside(machineId, paneId);
    return pane !== undefined && docPanels.open(machineId, pane, doc);
  }, [paneBeside]);
  /** Whether a document beside the pane would be in view: its tab is the one in front. */
  const inFront = useCallback((machineId: string, paneId: string | null): boolean =>
    machineId === selectedMachineId && selectedPaneId !== null && paneBeside(machineId, paneId)?.tab_id === (findPane?.(selectedMachineId, selectedPaneId)?.tab_id ?? null),
  [selectedMachineId, selectedPaneId, paneBeside, findPane]);
  const splitsFile = useCallback((path: string): boolean => splitOn && namesFile(path), [splitOn]);
  // the popup's file, once its viewer found one (`path`: the one chosen where several have the name): a folder never stands beside a pane
  const [viewedFile, setViewedFile] = useState<{ viewer: string; path: string } | null>(null);
  const closeFile = useCallback(() => {
    if (viewing !== null) rememberClosedPanel({ kind: "file", preview: viewing });
    closePreview();
  }, [viewing, rememberClosedPanel, closePreview]);
  const closeDiff = useCallback(() => {
    if (diffViewing !== null) rememberClosedPanel({ kind: "diff", target: diffViewing });
    closeRepoDiff();
  }, [diffViewing, rememberClosedPanel, closeRepoDiff]);
  const { webPage, openWebPage: openWebPopup, closeWebPage: closeWebPopup } = useWebPanel(settings.webLinks);
  const closeWebPage = useCallback((replace = false) => {
    if (!replace && webPage !== null) rememberClosedPanel({ kind: "web", uri: webPage });
    // where the page was its tab's panel on the PC, the tab lets go of it; a page that only left this window was
    // forgotten first (lib/useBrowserPanel.ts)
    browserPanels.letGoShown(webPage);
    closeWebPopup(replace);
  }, [webPage, rememberClosedPanel, closeWebPopup]);
  const selected = useRef({ selectedPaneId, selectedMachineId });
  selected.current = { selectedPaneId, selectedMachineId };
  const openPagePopup = useCallback((uri: string, shiftKey: boolean, machineId: string, reopening: boolean, kept: boolean): boolean => {
    if (!openWebPopup(uri, shiftKey, machineId, reopening, kept)) return false;
    const held = browserPanels.shown();
    if (held !== null && held.page !== pageFor(uri, machineId, window.location, kept)) browserPanels.letGoShown(held.page);
    return true;
  }, [openWebPopup]);
  /**
   * A page asked for from a pane, the palette or Reopen: beside the pane in front when that pane is of the PC that
   * serves the page, else a popup. A page shown again (`reopening`) is one the server keeps, or kept: a site among them.
   */
  const openWebPage = useCallback((uri: string, shiftKey: boolean, machineId: string, reopening = false) => {
    const kept = keptFor(machineId, selected.current) || (reopening && machineId === LOCAL_MACHINE);
    if (machineId === selected.current.selectedMachineId && (reopening || wantsPanel(settings.webLinks, shiftKey))) {
      const url = placedAddress(pageFor(uri, machineId, window.location, kept));
      if (url !== null && openBeside(machineId, selected.current.selectedPaneId, { kind: "web", url })) {
        // a popup that was up would cover it; the tab lets go of the popup's page unless it is the one asked for
        if (webPage !== null) {
          if (webPage !== pageFor(uri, machineId, window.location, kept)) browserPanels.letGoShown(webPage);
          closeWebPopup();
        }
        return true;
      }
    }
    return openPagePopup(uri, shiftKey, machineId, reopening, kept);
  }, [settings.webLinks, openBeside, webPage, closeWebPopup, openPagePopup]);
  /**
   * The panel the server keeps for `tabId`, put beside the pane the server names as its owner there (`place`,
   * lib/useBrowserPanel.ts). A page that stood there with no panel known of it is that panel from now on.
   */
  const placeBrowserPanel = useCallback((panel: BrowserPanel, tabId: string): void => {
    if (!panelsOn) return;
    const owner = panel.owners.find((held) => held.tab_id === tabId);
    const pane = owner === undefined ? undefined : findPane(panel.machine_id, owner.pane_id);
    const url = placedAddress(keptPage(panel.url, panel.machine_id, window.location));
    if (pane?.tab_id === tabId && url !== null) docPanels.add(panel.machine_id, pane, { kind: "web", url, panelId: panel.id });
  }, [panelsOn, findPane]);
  /** A popup that goes beside its pane once its viewer found a file: only where files go there, and for a name that does not say it is one. */
  const openUntilKnown = useCallback((file: FilePreview) => {
    openPreview(splitOn && !namesFile(file.path) && paneBeside(file.machineId, file.paneId) !== undefined ? { ...file, asking: true } : file);
  }, [splitOn, paneBeside, openPreview]);
  /** A popup of any pane's file, over whatever is shown now: it is sent nowhere, and stays until that is left. */
  const openFilePopup = useCallback(({ path, paneId, machineId }: FilePreview) => {
    const shown = machineId === selectedMachineId && (paneId === null || paneId === selectedPaneId);
    openPreview({ path, paneId, machineId, ...(shown ? {} : { over: { machineId: selectedMachineId, paneId: selectedPaneId } }) });
  }, [selectedMachineId, selectedPaneId, openPreview]);
  /**
   * A file asked for from a pane, its document panel or the address. `presentation: "popup"`: its tab found a folder
   * named like a file, which is shown as a popup and not sent beside the pane again. `"split"`: the PC listed it as a
   * file, though its name does not say so.
   */
  const openFile = useCallback(({ presentation, ...file }: { path: string; paneId: string | null; machineId: string; presentation?: "popup" | "split" }) => {
    if (presentation !== "popup" && (splitsFile(file.path) || (splitOn && presentation === "split")) && openBeside(file.machineId, file.paneId, { kind: "file", path: file.path })) return;
    if (presentation === "popup") openPreview(file);
    else openUntilKnown(file);
  }, [splitOn, splitsFile, openBeside, openPreview, openUntilKnown]);
  /** the pane a file was just moved beside */
  const movedTo = useRef<string | null>(null);
  /** The popup's file moved beside its pane, and what stood over the app closed with it, a diff the popup was opened from too; false where it cannot stand there, or would not be in view. */
  const moveBeside = useCallback((preview: FilePreview): boolean => {
    if (!inFront(preview.machineId, preview.paneId) || !openBeside(preview.machineId, preview.paneId, { kind: "file", path: preview.path })) return false;
    movedTo.current = preview.paneId;
    closePreview(diffViewing === null ? 0 : 1);
    setFilesOpen(false);
    return true;
  }, [inFront, openBeside, closePreview, diffViewing]);
  // The dialogs closed at once for a file moved beside its pane, so none could give the keyboard back to the one under
  // it: where that leaves it on the page, it goes to the pane.
  useEffect(() => {
    const paneId = movedTo.current;
    if (paneId === null || viewing !== null || diffViewing !== null || filesOpen) return;
    movedTo.current = null;
    const frame = requestAnimationFrame(() => { if (document.activeElement === null || document.activeElement === document.body) focusPaneInput(document, paneId); });
    return () => cancelAnimationFrame(frame);
  }, [viewing, diffViewing, filesOpen]);
  /** What a popup's own content names (a folder's entry, a link of a page): a file goes beside the pane as any other, anything else takes the popup over. */
  const openFromPopup = useCallback((path: string) => {
    if (viewing === null) return;
    const next = { path, paneId: viewing.paneId, machineId: viewing.machineId };
    if (splitsFile(path) && moveBeside(next)) return;
    if (viewing.over === undefined) openUntilKnown(next);
    else openFilePopup(next);
  }, [viewing, splitsFile, moveBeside, openUntilKnown, openFilePopup]);
  const openDiff = useCallback((target: RepoDiffTarget) => {
    const { machineId, paneId, ...compared } = target;
    if (splitOn && openBeside(machineId, paneId, { kind: "diff", ...compared })) setFilesOpen(false);
    else openDiffDialog(target);
  }, [splitOn, openBeside, openDiffDialog]);
  const revealFiles = useCallback((tab: FilesTab = "browse") => {
    setFilesTab(tab);
    if (tab === "changes") setFilesAsked((times) => times + 1);
    setFilesOpen(true);
  }, []);
  const reportFileKind = useCallback((kind: ViewedKind, path: string) => {
    const file = kind !== "folder" && viewing !== null;
    setViewedFile(file ? { viewer: fileViewerKey(viewing), path } : null);
    if (file && splitOn && viewing.asking) moveBeside({ ...viewing, path });
  }, [viewing, splitOn, moveBeside]);
  const leftFiles = useRef(new Map<string, FilePreview>());
  useEffect(() => {
    if (viewing?.paneId) leftFiles.current.delete(paneKey(viewing.machineId, viewing.paneId));
  }, [viewing]);
  const forgetLeftFiles = useCallback((paneLive: (machineId: string, paneId: string) => boolean) => {
    const left = leftFiles.current;
    for (const [key, file] of left) if (file.paneId !== null && !paneLive(file.machineId, file.paneId)) left.delete(key);
  }, []);
  const leaveFile = useCallback((paneLive: (machineId: string, paneId: string) => boolean = () => true, wasShown = true) => {
    if (!settings.reopenFileOnReturn || viewing?.paneId == null || !wasShown || !paneLive(viewing.machineId, viewing.paneId)) {
      releaseFile();
      return false;
    }
    const left = leftFiles.current;
    forgetLeftFiles(paneLive);
    const key = paneKey(viewing.machineId, viewing.paneId);
    // the oldest left beyond the cap is forgotten (a Map keeps insertion order)
    left.delete(key);
    left.set(key, viewing);
    for (const oldest of left.keys()) if (left.size > LEFT_FILES_KEPT) left.delete(oldest);
    hideFile();
    return true;
  }, [settings.reopenFileOnReturn, viewing, releaseFile, hideFile, forgetLeftFiles]);
  const restoreFile = useCallback((machineId: string, paneId: string) => {
    if (!settings.reopenFileOnReturn) return;
    const key = paneKey(machineId, paneId);
    const left = leftFiles.current.get(key);
    if (left === undefined) return;
    leftFiles.current.delete(key);
    openPreview(left);
  }, [settings.reopenFileOnReturn, openPreview]);
  // offered whatever Open files says, for a file its viewer found, where it can stand beside its pane
  const showFileBeside = viewing !== null && viewedFile?.viewer === fileViewerKey(viewing) && inFront(viewing.machineId, viewing.paneId)
    ? () => { moveBeside({ ...viewing, path: viewedFile.path }); }
    : undefined;
  const viewFile = useCallback((path: string) => {
    if (splitsFile(path) && openBeside(selectedMachineId, selectedPaneId, { kind: "file", path })) setFilesOpen(false);
    else openUntilKnown({ path, paneId: selectedPaneId, machineId: selectedMachineId });
  }, [selectedPaneId, selectedMachineId, splitsFile, openBeside, openUntilKnown]);
  /** What was closed, shown again: beside its pane where that would be in view, else as a popup. False where nothing can show it now. */
  const reopen = useCallback((entry: ClosedPanel): boolean => {
    switch (entry.kind) {
      case "file":
        openFilePopup(entry.preview);
        return true;
      case "diff":
        if (inFront(entry.target.machineId, entry.target.paneId)) openDiff(entry.target);
        else openDiffDialog(entry.target);
        return true;
      case "web":
        // Restore a page even if the original click had to override the normal tab preference.
        return openWebPage(pageAddress(entry.uri), false, pcPageOf(entry.uri)?.machineId ?? LOCAL_MACHINE, true);
      case "tab": {
        const { machineId, paneId, doc } = entry;
        const front = inFront(machineId, paneId);
        switch (doc.kind) {
          case "file":
            if (!front || !openBeside(machineId, paneId, doc)) openFilePopup({ path: doc.path, paneId, machineId });
            return true;
          case "diff": {
            if (front && openBeside(machineId, paneId, doc)) return true;
            const { kind: _kind, terminal: _terminal, origin, ...compared } = doc;
            openDiffDialog({ ...compared, machineId, paneId: origin ?? paneId });
            return true;
          }
          // the panel the server kept it as was let go of: the page is asked for anew
          case "web":
            if (front && openBeside(machineId, paneId, { kind: "web", url: doc.url })) return true;
            return openPagePopup(doc.url, false, machineId, true, machineId === LOCAL_MACHINE || keptFor(machineId, selected.current));
        }
      }
    }
  }, [inFront, openBeside, openFilePopup, openDiff, openDiffDialog, openWebPage, openPagePopup]);
  // a popup is up: another over it would share its history entry
  const popupUp = viewing !== null || diffViewing !== null || webPage !== null;
  const reopenClosedPanel = useCallback(() => {
    if (popupUp) return;
    const stack = closedPanels.current;
    // the last closed that can be shown: a page of a PC that is not in front waits until it is
    for (let at = stack.length - 1; at >= 0; at--) {
      if (!reopen(stack[at]!)) continue;
      stack.splice(at, 1);
      setFilesOpen(false);
      setCanReopenPanel(stack.length > 0);
      return;
    }
  }, [popupUp, reopen]);
  return { filesOpen, setFilesOpen, revealFiles, filesTab, filesAsked, listsOn: splitOn, viewing, openFile, openFilePopup, openFromPopup, closeFile, leaveFile, restoreFile, fileFromPop, forgetLeftFiles, diffViewing, openDiff, closeDiff, webPage, closeWebPage, openWebPage, placeBrowserPanel, reportFileKind, showFileBeside, viewFile, canReopenPanel: canReopenPanel && !popupUp, reopenClosedPanel };
}
