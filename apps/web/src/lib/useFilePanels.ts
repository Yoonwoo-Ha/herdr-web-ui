import { useCallback, useEffect, useRef, useState } from "react";

import { browserPanelUrl, type BrowserPanel } from "../../../../packages/protocol/browser-panel.ts";
import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { docPanels, sameDocument, type PanelDocument } from "./docPanels.ts";
import { filePresentation, openPresentation, type FilePresentation } from "./filePresentation.ts";
import { sheetStep } from "./historyKeys.ts";
import { backUnderCurrentEntry } from "./historyNavigation.ts";
import type { RepoDiffTarget } from "./repoDiff.ts";
import { useFocusReturn } from "./useFocusTrap.ts";
import { useFileViewer } from "./useFileViewer.ts";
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
  /** a pane of a PC's roster, by its ID: where it is given, Open files > In a split can put a document in that pane's tab */
  findPane?: ((machineId: string, paneId: string) => Pick<HerdrPane, "pane_id" | "tab_id" | "terminal_id"> | undefined) | undefined;
  /** the pane's tab shows one pane alone (herdr's zoom), and so no document panel */
  paneZoomed?: ((machineId: string, paneId: string) => boolean) | undefined;
}

/** The tab Files opens on. */
export type FilesTab = "browse" | "changes";
type Preview = Parameters<ReturnType<typeof useFileViewer>["openFile"]>[0];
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

type ClosedPanel =
  | { readonly kind: "file"; readonly preview: Preview }
  | { readonly kind: "diff"; readonly target: RepoDiffTarget }
  | { readonly kind: "web"; readonly uri: string };

function sameClosedPanel(a: ClosedPanel, b: ClosedPanel): boolean {
  switch (a.kind) {
    case "file": return b.kind === "file" && a.preview === b.preview;
    case "diff": return b.kind === "diff" && a.target === b.target;
    case "web": return b.kind === "web" && a.uri === b.uri;
  }
}

/**
 * The viewer's React key: a path is read from its pane's folder, so two panes' files of the same path
 * are two files, and a switch from one to the other must not keep the first one's loaded content.
 */
export const fileViewerKey = (preview: { machineId: string; paneId: string | null; path: string }): string =>
  `${preview.machineId}\n${preview.paneId ?? ""}\n${preview.path}`;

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
  const { viewing, openFile: openPreview, closeFile: closePreview, setPresentation, releaseFile, hideFile, fileFromPop } = useFileViewer();
  const { viewing: diffViewing, openDiff: openDiffDialog, closeDiff: closeRepoDiff, releaseDiff } = useRepoDiffViewer();
  const splitOn = filePanelAvailable && settings.fileOpen === "split" && findPane !== undefined;
  /**
   * The document put in the pane's own tab (lib/docPanels.ts), or false where it cannot go there: Open files is not In a
   * split, the window is too narrow, the pane is not in a roster, or its tab is zoomed and draws no panel.
   */
  const openInSplit = useCallback((machineId: string, paneId: string | null, doc: PanelDocument): boolean => {
    if (!splitOn || paneId === null || paneZoomed?.(machineId, paneId) === true) return false;
    const pane = findPane(machineId, paneId);
    return pane !== undefined && docPanels.open(machineId, pane, doc);
  }, [splitOn, findPane, paneZoomed]);
  const splitsFile = useCallback((path: string): boolean => splitOn && filePresentation(path) === "panel", [splitOn]);
  // the popup's file, once its viewer said it is text: only such a file is offered the split
  const [textFile, setTextFile] = useState<string | null>(null);
  const closeFile = useCallback(() => {
    if (viewing !== null) rememberClosedPanel({ kind: "file", preview: viewing });
    closePreview();
  }, [viewing, rememberClosedPanel, closePreview]);
  const closeDiff = useCallback(() => {
    if (diffViewing !== null) rememberClosedPanel({ kind: "diff", target: diffViewing });
    closeRepoDiff();
  }, [diffViewing, rememberClosedPanel, closeRepoDiff]);
  const presentation = viewing?.presentation ?? openPresentation(viewing?.path ?? "", settings.fileOpen);
  const fileDocked = filePanelAvailable && presentation === "panel";
  const filesDocked = filePanelAvailable && settings.filesPanel;
  useEffect(() => {
    if (viewing !== null && fileDocked && !filesDocked) setFilesOpen(false);
  }, [viewing, fileDocked, filesDocked]);
  const { webPage, openWebPage: openWebPanel, closeWebPage: closeWebPanel, yieldEntry, holdsEntry } = useWebPanel({ settings, filePanelAvailable });
  const closeWebPage = useCallback((replace = false) => {
    if (!replace && webPage !== null) rememberClosedPanel({ kind: "web", uri: webPage });
    // where the page was its tab's panel on the PC, the tab lets go of it, also when a docked file takes its place
    // (as it always closed the page); a page that only left this window was forgotten first (lib/useBrowserPanel.ts)
    browserPanels.letGoShown(webPage);
    closeWebPanel(replace);
  }, [webPage, rememberClosedPanel, closeWebPanel]);
  const selected = useRef({ selectedPaneId, selectedMachineId });
  selected.current = { selectedPaneId, selectedMachineId };
  /**
   * The page shown in the window's own place: the panel beside the pane column, or a popup on a narrow window. A page
   * shown again (`reopening`) is one the server keeps, or kept: a site among them.
   */
  const showWebPage = useCallback((uri: string, shiftKey: boolean, machineId: string, reopening = false) => {
    const kept = keptFor(machineId, selected.current) || (reopening && machineId === LOCAL_MACHINE);
    if (!openWebPanel(uri, shiftKey, machineId, viewing !== null && fileDocked ? releaseFile : undefined, reopening, kept)) return false;
    const held = browserPanels.shown();
    if (held !== null && held.page !== pageFor(uri, machineId, window.location, kept)) browserPanels.letGoShown(held.page);
    return true;
  }, [openWebPanel, viewing, fileDocked, releaseFile]);
  /**
   * A page asked for from a pane, the palette or Reopen. Where Open files is In a split it stands in the tab of the
   * pane in front, as a tab of its own in that pane's panel (lib/docPanels.ts), when that pane is of the PC that
   * serves the page. Any other page takes the window's own place.
   */
  const openWebPage = useCallback((uri: string, shiftKey: boolean, machineId: string, reopening = false) => {
    if (machineId === selected.current.selectedMachineId && (reopening || wantsPanel(settings.webLinks, shiftKey))) {
      const url = placedAddress(pageFor(uri, machineId, window.location, keptFor(machineId, selected.current)));
      if (url !== null && openInSplit(machineId, selected.current.selectedPaneId, { kind: "web", url })) return true;
    }
    return showWebPage(uri, shiftKey, machineId, reopening);
  }, [settings.webLinks, openInSplit, showWebPage]);
  /**
   * The panel the server keeps for `tabId`, put where this window's layout places pages (`place`, lib/useBrowserPanel.ts).
   * True where it stands in the panel of the pane the server names as its owner: it does already, or from now on where
   * Open files is In a split or an agent placed it there (`placement`). A page that stood there with no panel known of
   * it is that panel from now on.
   */
  const placeBrowserPanel = useCallback((panel: BrowserPanel, tabId: string): boolean => {
    if (!filePanelAvailable || findPane === undefined) return false;
    const owner = panel.owners.find((held) => held.tab_id === tabId);
    const pane = owner === undefined ? undefined : findPane(panel.machine_id, owner.pane_id);
    const url = placedAddress(keptPage(panel.url, panel.machine_id, window.location));
    if (pane === undefined || pane.tab_id !== tabId || url === null) return false;
    const doc: PanelDocument = { kind: "web", url, panelId: panel.id };
    const stands = docPanels.of(panel.machine_id, pane)?.tabs.some((tab) => sameDocument(tab.doc, doc)) === true;
    return (stands || splitOn || owner?.placement === "pane") && docPanels.add(panel.machine_id, pane, doc);
  }, [filePanelAvailable, findPane, splitOn]);
  const openFile = useCallback((preview: Parameters<typeof openPreview>[0], replace = false) => {
    const docks = filePanelAvailable && (preview.presentation ?? openPresentation(preview.path, settings.fileOpen)) === "panel";
    openPreview(preview, (docks && webPage !== null && yieldEntry()) || replace);
  }, [openPreview, filePanelAvailable, settings.fileOpen, webPage, yieldEntry]);
  /**
   * A file asked for from a pane or from its document panel. `presentation: "popup"`: its tab found it is no text after
   * all (a picture, a folder named like a text file), so it is shown as a popup and not sent to the split again.
   * `"split"`: the PC said it is text, though its name does not.
   */
  const openPaneFile = useCallback(({ presentation, ...file }: { path: string; paneId: string; machineId: string; presentation?: "popup" | "split" }) => {
    if (presentation !== "popup" && (presentation === "split" || splitsFile(file.path)) && openInSplit(file.machineId, file.paneId, { kind: "file", path: file.path })) return;
    openFile(presentation === "popup" ? { ...file, presentation } : file);
  }, [splitsFile, openInSplit, openFile]);
  /** The popup's file moved into the split, and the popup and a Files dialog over the app closed with it; false where the split cannot take it. */
  const moveToSplit = useCallback((preview: Preview): boolean => {
    if (!openInSplit(preview.machineId, preview.paneId, { kind: "file", path: preview.path })) return false;
    closePreview();
    if (!filesDocked) setFilesOpen(false);
    return true;
  }, [openInSplit, closePreview, filesDocked]);
  const openDiff = useCallback((target: RepoDiffTarget) => {
    const { machineId, paneId, ...compared } = target;
    if (openInSplit(machineId, paneId, { kind: "diff", ...compared })) {
      if (!filesDocked) setFilesOpen(false);
      return;
    }
    openDiffDialog(target);
  }, [openInSplit, openDiffDialog, filesDocked]);
  useEffect(() => {
    if (viewing !== null && fileDocked && webPage !== null) closeWebPage(true);
  }, [viewing, fileDocked, webPage, closeWebPage]);
  const filesCovered = (viewing !== null && fileDocked) || webPage !== null;
  const revealFiles = useCallback((tab: FilesTab = "browse") => {
    setFilesTab(tab);
    if (tab === "changes") setFilesAsked((times) => times + 1);
    setFilesOpen(true);
    if (!filesDocked) return;
    if (viewing !== null && fileDocked) closeFile();
    else if (webPage !== null) closeWebPage();
  }, [filesDocked, viewing, fileDocked, closeFile, webPage, closeWebPage]);
  useFocusReturn(filesOpen && filesDocked);
  // Files closes with the dock it lived in when the window narrows: a dialog mounted then would come up
  // under a popup file or web page already open and take their focus and Escape
  const wasDocked = useRef(filesDocked);
  useEffect(() => {
    if (wasDocked.current && !filesDocked) setFilesOpen(false);
    wasDocked.current = filesDocked;
  }, [filesDocked]);
  useFocusReturn(viewing !== null && fileDocked);
  // a collapse (below) whose two steps back have not landed: a second click on Show beside the
  // pane, or the kind correction in the same moment, must not queue two steps more and the file twice
  const collapsing = useRef(false);
  useEffect(() => { if (viewing === null && diffViewing === null) collapsing.current = false; }, [viewing, diffViewing]);
  const presentFile = useCallback((next: FilePresentation) => {
    if (collapsing.current) return;
    if (next === "panel" && filePanelAvailable && diffViewing !== null && viewing !== null) {
      // Collapse the stacked diff and popup to one panel entry. Pushing from their opener
      // also discards the old forward entries, so Forward cannot resurrect the popup or diff.
      const preview = { ...viewing, presentation: next };
      collapsing.current = true;
      window.addEventListener("popstate", () => {
        collapsing.current = false;
        releaseDiff();
        openFile(preview);
      }, { once: true });
      window.history.go(-2 - (sheetStep.goingBack(window.history.state) ? 1 : 0));
    } else if (next === "panel" && filePanelAvailable && viewing !== null && webPage !== null && holdsEntry()) {
      const preview = { ...viewing, presentation: next };
      collapsing.current = true;
      const land = (): void => {
        collapsing.current = false;
        openFile(preview);
      };
      window.addEventListener("popstate", land, { once: true });
      // a step back the browser refuses lands nowhere: the file stays a popup and the toggle is free again
      backUnderCurrentEntry(2)?.catch(() => { window.removeEventListener("popstate", land); collapsing.current = false; });
    } else setPresentation(next);
  }, [filePanelAvailable, diffViewing, viewing, releaseDiff, openFile, setPresentation, webPage, holdsEntry]);
  const openDiffFile = useCallback(async (preview: Parameters<typeof openPreview>[0]) => {
    const docks = filePanelAvailable && openPresentation(preview.path, settings.fileOpen) === "panel";
    if (!docks || webPage === null || !holdsEntry()) return false;
    if (collapsing.current) return true;
    collapsing.current = true;
    const land = (): void => {
      collapsing.current = false;
      openFile(preview);
    };
    window.addEventListener("popstate", land, { once: true });
    try {
      await backUnderCurrentEntry(2);
    } catch (error) {
      window.removeEventListener("popstate", land);
      collapsing.current = false;
      throw error;
    }
    return true;
  }, [filePanelAvailable, settings.fileOpen, webPage, holdsEntry, openFile]);
  const reportFileKind = useCallback((kind: FilePresentation) => {
    setTextFile(kind === "panel" && viewing !== null ? fileViewerKey(viewing) : null);
    // a file whose name did not say it is text opened as a popup: once it has said so, it goes to the split it was meant for
    if (kind === "panel" && viewing !== null && viewing.presentation === undefined && moveToSplit(viewing)) return;
    const wanted = settings.fileOpen === "panel" ? kind : "popup";
    if (viewing !== null && viewing.presentation === undefined && wanted !== openPresentation(viewing.path, settings.fileOpen)) presentFile(wanted);
  }, [viewing, presentFile, settings.fileOpen, moveToSplit]);
  const leftFiles = useRef(new Map<string, Preview>());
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
    openFile(left);
  }, [settings.reopenFileOnReturn, openFile]);
  const toggleFilePresentation = filePanelAvailable && viewing !== null
    ? splitOn
      ? textFile === fileViewerKey(viewing) && !(viewing.paneId !== null && paneZoomed?.(viewing.machineId, viewing.paneId)) ? () => { moveToSplit(viewing); } : undefined
      : () => presentFile(fileDocked ? "popup" : "panel")
    : undefined;
  const viewFile = useCallback((path: string) => {
    if (splitsFile(path) && openInSplit(selectedMachineId, selectedPaneId, { kind: "file", path })) {
      if (!filesDocked) setFilesOpen(false);
      return;
    }
    if (!filesDocked && filePanelAvailable && openPresentation(path, settings.fileOpen) === "panel") setFilesOpen(false);
    openFile({ path, paneId: selectedPaneId, machineId: selectedMachineId });
  }, [openFile, selectedPaneId, selectedMachineId, filePanelAvailable, settings.fileOpen, filesDocked, splitsFile, openInSplit]);
  const reopenClosedPanel = useCallback(() => {
    const stack = closedPanels.current;
    const entry = stack.at(-1);
    if (entry === undefined) return;
    switch (entry.kind) {
      case "file":
        openFile(entry.preview);
        break;
      case "diff":
        openDiff(entry.target);
        break;
      case "web": {
        const pc = pcPageOf(entry.uri);
        // Restore a panel even if the original click had to override the normal tab preference.
        if (!openWebPage(pc?.address ?? entry.uri, false, pc?.machineId ?? LOCAL_MACHINE, true)) return;
        // The web popup cannot take focus while the Files dialog is also open.
        if (!filesDocked) setFilesOpen(false);
        break;
      }
    }
    stack.pop();
    setCanReopenPanel(stack.length > 0);
  }, [openFile, openDiff, openWebPage, filesDocked]);
  return { filesOpen, setFilesOpen, filesDocked, filesCovered, revealFiles, filesTab, filesAsked, listsOn: splitOn, viewing, openFile, openPaneFile, closeFile, setPresentation, releaseFile, hideFile, leaveFile, restoreFile, fileFromPop, forgetLeftFiles, diffViewing, openDiff, closeDiff, releaseDiff, presentation, fileDocked, webPage, closeWebPage, openWebPage, showWebPage, placeBrowserPanel, collapsing, presentFile, openDiffFile, reportFileKind, toggleFilePresentation, viewFile, canReopenPanel, reopenClosedPanel };
}
