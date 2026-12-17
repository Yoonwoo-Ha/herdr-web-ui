import { useCallback, useEffect, useRef, useState } from "react";

import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import { openPresentation, type FilePresentation } from "./filePresentation.ts";
import { sheetStep } from "./historyKeys.ts";
import { backUnderCurrentEntry } from "./historyNavigation.ts";
import type { RepoDiffTarget } from "./repoDiff.ts";
import { useFocusReturn } from "./useFocusTrap.ts";
import { useFileViewer } from "./useFileViewer.ts";
import { useRepoDiffViewer } from "./useRepoDiffViewer.ts";
import { useWebPanel } from "./useWebPanel.ts";
import { browserPanels } from "./browserPanels.ts";
import { pcPageOf, webPage as pageFor } from "./webPanel.ts";
import type { Settings } from "./settings-model.ts";

export interface FilePanelsParams {
  settings: Settings;
  filePanelAvailable: boolean;
  selectedPaneId: string | null;
  selectedMachineId: string;
}

type Preview = Parameters<ReturnType<typeof useFileViewer>["openFile"]>[0];
const LEFT_FILES_KEPT = 10;
const CLOSED_PANELS_KEPT = 10;
const paneKey = (machineId: string, paneId: string): string => `${machineId}\n${paneId}`;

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

export function useFilePanels({ settings, filePanelAvailable, selectedPaneId, selectedMachineId }: FilePanelsParams) {
  const [filesOpen, setFilesOpen] = useState(false);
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
  const { viewing: diffViewing, openDiff, closeDiff: closeRepoDiff, releaseDiff } = useRepoDiffViewer();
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
  const openWebPage = useCallback((uri: string, shiftKey: boolean, machineId: string, reopening = false) => {
    // a page of another PC shows only as that PC's panel, opened from one of its panes (lib/browserPanels.ts)
    const kept = machineId !== LOCAL_MACHINE && machineId === selected.current.selectedMachineId && selected.current.selectedPaneId !== null && browserPanels.offered() !== false;
    if (!openWebPanel(uri, shiftKey, machineId, viewing !== null && fileDocked ? releaseFile : undefined, reopening, kept)) return false;
    const held = browserPanels.shown();
    if (held !== null && held.page !== pageFor(uri, machineId, window.location, kept)) browserPanels.letGoShown(held.page);
    return true;
  }, [openWebPanel, viewing, fileDocked, releaseFile]);
  const openFile = useCallback((preview: Parameters<typeof openPreview>[0], replace = false) => {
    const docks = filePanelAvailable && (preview.presentation ?? openPresentation(preview.path, settings.fileOpen)) === "panel";
    openPreview(preview, (docks && webPage !== null && yieldEntry()) || replace);
  }, [openPreview, filePanelAvailable, settings.fileOpen, webPage, yieldEntry]);
  useEffect(() => {
    if (viewing !== null && fileDocked && webPage !== null) closeWebPage(true);
  }, [viewing, fileDocked, webPage, closeWebPage]);
  const filesCovered = (viewing !== null && fileDocked) || webPage !== null;
  const revealFiles = useCallback(() => {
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
    const wanted = settings.fileOpen === "panel" ? kind : "popup";
    if (viewing !== null && viewing.presentation === undefined && wanted !== openPresentation(viewing.path, settings.fileOpen)) presentFile(wanted);
  }, [viewing, presentFile, settings.fileOpen]);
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
    ? () => presentFile(fileDocked ? "popup" : "panel")
    : undefined;
  const viewFile = useCallback((path: string) => {
    if (!filesDocked && filePanelAvailable && openPresentation(path, settings.fileOpen) === "panel") setFilesOpen(false);
    openFile({ path, paneId: selectedPaneId, machineId: selectedMachineId });
  }, [openFile, selectedPaneId, selectedMachineId, filePanelAvailable, settings.fileOpen, filesDocked]);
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
  return { filesOpen, setFilesOpen, filesDocked, filesCovered, revealFiles, viewing, openFile, closeFile, setPresentation, releaseFile, hideFile, leaveFile, restoreFile, fileFromPop, forgetLeftFiles, diffViewing, openDiff, closeDiff, releaseDiff, presentation, fileDocked, webPage, closeWebPage, openWebPage, collapsing, presentFile, openDiffFile, reportFileKind, toggleFilePresentation, viewFile, canReopenPanel, reopenClosedPanel };
}
