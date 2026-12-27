import { type Dispatch, type RefObject, type SetStateAction, useCallback, useEffect, useRef, useState } from "react";
import type { HerdrPane, HerdrWorkspace } from "../../../../packages/protocol/protocol.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { PaneView } from "./actions.ts";
import { isNavigation, linkSearch, NAV_KEY, readLink, resolveLink, slugOf, type AppLink, type LinkNote } from "../../../../next/bridge/lib/deepLink.ts";
import { silentSheetLandings, withoutFile } from "./historyKeys.ts";
import { pageAddress, pageSearch } from "./pageQuery.ts";
import type { SelectionMark } from "./selectionMark.ts";
import { onSettingsStepOver, settingsEntry, settingsStepPending, settingsSteppedOff } from "./settingsHistory.ts";
import { onHistoryEntryMade, onSheetTraversalOver, sheetHistoryEntryKey, sheetSteppedOff, sheetTraversalPending } from "./sheetHistory.ts";
import type { useFilePanels } from "./useFilePanels.ts";
import type { useNewSessionState } from "./useNewSessionDialog.ts";
import type { usePaneLens } from "./usePaneLens.ts";
import type { useSettingsDialog } from "./useSettingsDialog.ts";

/**
 * Whether a Back or Forward is landing whose entry the address bar's handler has not read: `dispatching`
 * is the event the browser is dispatching (`window.event`, set for each listener and for what runs
 * between two of them, and cleared when the dispatch ends), `read` the popstate the handler last read.
 * It says no by itself once the dispatch is over, whether or not the handler ever heard the event.
 */
export function popUnread(dispatching: Event | undefined, read: Event | null): boolean {
  return dispatching !== undefined && dispatching.type === "popstate" && dispatching !== read;
}

function otherPane(one: Pick<AppLink, "machine" | "pane">, other: Pick<AppLink, "machine" | "pane">): boolean {
  return one.machine !== other.machine || one.pane !== other.pane;
}

/** No key: a browser that tells none (no Navigation API, and no Chromium whose entries lib/sheetHistory.ts counts) has every entry look the same. */
const NO_KEY = "";

function entryNow(): string {
  return sheetHistoryEntryKey() ?? NO_KEY;
}

export function useAddressBar({ newSessionOpen, selectedPane, selectedPaneId, selectedWorkspace, viewing, selectedMachineId, leaveFile, restoreFile, fileFromPop, forgetLeftFiles, locked, machines, snapshot, linkLanded, view, settingsOpen, settingsPage, settingsLinkPage, settingsLinkSection, wideScreen, sidebarCollapsed, newTab, newFields, autoSelected, pendingFile, selectedMachine, openFile, machinesRef, selectTargetRef, pendingLink, setLinkLanded, linkSince, rosterSeq, setNewSessionOpen, pendingCreate, setHeaderNote, selectionRef, onPopSearch }: {
  newSessionOpen: boolean;
  selectedPane: HerdrPane | null;
  selectedPaneId: string | null;
  selectedWorkspace: HerdrWorkspace | null;
  viewing: ReturnType<typeof useFilePanels>["viewing"];
  selectedMachineId: string;
  leaveFile: ReturnType<typeof useFilePanels>["leaveFile"];
  restoreFile: ReturnType<typeof useFilePanels>["restoreFile"];
  fileFromPop: ReturnType<typeof useFilePanels>["fileFromPop"];
  forgetLeftFiles: ReturnType<typeof useFilePanels>["forgetLeftFiles"];
  locked: boolean | null;
  machines: Machine[];
  snapshot: Machine["snapshot"];
  linkLanded: boolean;
  view: ReturnType<typeof usePaneLens>["view"];
  settingsOpen: ReturnType<typeof useSettingsDialog>["settingsOpen"];
  settingsPage: ReturnType<typeof useSettingsDialog>["settingsPage"];
  settingsLinkPage: ReturnType<typeof useSettingsDialog>["settingsLinkPage"];
  settingsLinkSection: ReturnType<typeof useSettingsDialog>["settingsLinkSection"];
  wideScreen: boolean;
  sidebarCollapsed: boolean;
  newTab: ReturnType<typeof useNewSessionState>["newTab"];
  newFields: ReturnType<typeof useNewSessionState>["newFields"];
  autoSelected: boolean;
  pendingFile: RefObject<string | null>;
  selectedMachine: Machine | undefined;
  openFile: ReturnType<typeof useFilePanels>["openFile"];
  machinesRef: RefObject<Machine[]>;
  selectTargetRef: RefObject<(machineId: string, paneId: string | null, view?: PaneView) => void>;
  pendingLink: RefObject<AppLink | null>;
  setLinkLanded: Dispatch<SetStateAction<boolean>>;
  linkSince: RefObject<number>;
  rosterSeq: RefObject<number>;
  setNewSessionOpen: ReturnType<typeof useNewSessionState>["setNewSessionOpen"];
  pendingCreate: ReturnType<typeof useNewSessionState>["pendingCreate"];
  setHeaderNote: Dispatch<SetStateAction<LinkNote | "copied" | null>>;
  selectionRef: RefObject<SelectionMark>;
  onPopSearch?: (search: string) => void;
}): void {
  const onPopSearchRef = useRef(onPopSearch);
  onPopSearchRef.current = onPopSearch;
  // Nothing is written while locked or before the roster is in, so a
  // link survives the access gate and a slow first read.
  const writtenLink = useRef<AppLink | null>(null);
  const poppedTo = useRef(false);
  const newSessionOpenRef = useRef(newSessionOpen); newSessionOpenRef.current = newSessionOpen;
  const linkWorkspaceId = selectedPane?.workspace_id ?? (selectedPaneId === null ? null : undefined);
  const linkSlug = slugOf(selectedWorkspace?.label) || null;
  const linkFile = viewing && viewing.machineId === selectedMachineId && (viewing.paneId === null || viewing.paneId === selectedPaneId) ? viewing.path : null;
  // a file opened over another pane than its own (Reopen, a diff's Open file) is not left while that pane is the one shown
  const fileOver = viewing?.over !== undefined && viewing.over.machineId === selectedMachineId && viewing.over.paneId === selectedPaneId;
  const fileLeft = viewing !== null && linkFile === null && !fileOver;
  const shownSelection = useRef({ machineId: selectedMachineId, paneId: selectedPaneId });
  const popMoving = useRef(false);
  const popStill = useRef(0);
  const [, setPopSettled] = useState(0);
  // The popstate the handler last read. Back and Forward land on an entry before any listener hears
  // of it, and React draws between two listeners: what an earlier one set (Settings closing, the file
  // viewer's file) and any update still waiting (a roster, the New workspace dialog's fields). The
  // place shown must not be written over that entry before the handler has read where it leads, so
  // the write is held back until then (heldWrite) and made right after (released).
  const readPop = useRef<Event | null>(null);
  const heldWrite = useRef(false);
  // The history entry of the place shown, by its key: the one its address was last written on, one a
  // Back or Forward landed on that the app or Settings followed, or one the page made since (a
  // sheet's, a Settings page's, a file's: each made for what is shown). The address goes onto that
  // entry, or onto one that already names the pane shown, and never onto another pane's: a traversal
  // of the sheets' own (a Back one refused, a way back the browser dropped), or one that landed
  // unheard, can leave the history on such an entry with this pane still shown. It is none (null)
  // once such a traversal landed on another pane's entry where the browser tells no key: nothing
  // tells that entry from the place's then.
  const ownEntry = useRef<string | null>(entryNow());
  /** Takes the entry the history is on for the place shown, and says no where it is another pane's. */
  const takeEntry = (shown: Pick<AppLink, "machine" | "pane">): boolean => {
    const entry = entryNow();
    if (entry !== ownEntry.current && otherPane(readLink(pageSearch()), shown)) return false;
    ownEntry.current = entry;
    return true;
  };
  // The entry Settings was opened over while the history had strayed onto it, another pane's.
  // Settings steps back onto the entry it was opened over as it closes, and the pane shown is said
  // there (it may have changed under Settings): on this one it is not.
  const strayOpener = useRef<string | null>(null);
  const [released, setReleased] = useState(0);
  const filePop = fileFromPop();
  const entryLink = fileLeft && filePop !== 0 && popStill.current !== filePop ? readLink(pageSearch()) : null;
  const fileLanding = entryLink !== null && viewing !== null && entryLink.machine === viewing.machineId && entryLink.pane === viewing.paneId &&
    shownSelection.current.machineId === selectedMachineId && shownSelection.current.paneId === selectedPaneId;
  const fileFromPopRef = useRef(fileFromPop); fileFromPopRef.current = fileFromPop;
  const fileKept = useRef(false);
  const restoreFileRef = useRef(restoreFile); restoreFileRef.current = restoreFile;
  const paneLive = useCallback((machineId: string, paneId: string) => {
    const panes = machinesRef.current.find((machine) => machine.id === machineId)?.snapshot?.panes;
    return panes === undefined || panes.some((pane) => pane.pane_id === paneId);
  }, [machinesRef]);
  useEffect(() => {
    if (!fileLeft || fileLanding || viewing === null) return;
    const shown = shownSelection.current;
    fileKept.current = leaveFile(paneLive, shown.machineId === viewing.machineId && shown.paneId === viewing.paneId);
  }, [fileLeft, fileLanding, viewing, leaveFile, paneLive]);
  useEffect(() => { forgetLeftFiles(paneLive); }, [machines, forgetLeftFiles, paneLive]);
  useEffect(() => {
    if (locked !== false || machines.length === 0 || snapshot === null || !linkLanded) return;
    // A sheet's own traversal (its step off its entry, or its way back onto the entry a Back left) or
    // Settings' step back has the history on another entry until it lands; release the write when its
    // popstate lands, or when the sheets say it is over with none (a way back dropped, then the entry
    // made by a tap) or Settings waits for it no longer.
    if (sheetTraversalPending() || settingsStepPending()) { heldWrite.current = true; return; }
    if (linkWorkspaceId === undefined) return;
    if (poppedTo.current && selectedPaneId === null && snapshot.panes.length > 0 && selectedMachine?.state === "connected") return;
    if (fileLanding) return;
    if (popUnread(window.event, readPop.current)) { heldWrite.current = true; return; }
    heldWrite.current = false;
    const link: AppLink = {
      machine: selectedMachineId, workspace: linkWorkspaceId, workspaceSlug: linkSlug, pane: selectedPaneId, view: selectedPaneId ? view : null, file: linkFile,
      settings: settingsOpen ? settingsPage : null, section: settingsOpen && settingsPage === settingsLinkPage ? settingsLinkSection : null,
      sidebar: wideScreen && sidebarCollapsed ? "hidden" : null,
      // a link opens the ordinary dialog, which would start no Collie
      create: newSessionOpen && !newTab?.collie ? { kind: newTab ? "tab" : "workspace", cwd: newFields?.cwd ?? null, name: newFields?.name ?? null, agent: newFields?.agent ?? null } : null,
    };
    const previous = writtenLink.current;
    const search = linkSearch(link, pageSearch());
    const popped = poppedTo.current;
    const kept = fileKept.current;
    const moved = previous !== null && !autoSelected && isNavigation(previous, link);
    const navigate = !popped && !settingsOpen && !newSessionOpen && moved;
    const replaces = !navigate || (fileLeft && !kept);
    if (replaces && !takeEntry(link)) { heldWrite.current = true; return; }
    writtenLink.current = link;
    poppedTo.current = false;
    // a kept file is this run's alone, written or not: left set, a later replace would take the file off another entry
    fileKept.current = false;
    if (search === pageSearch()) return;
    const url = pageAddress(window.location.pathname, search, window.location.hash);
    if (navigate) {
      const state = { [NAV_KEY]: true };
      if (fileLeft && !kept) window.history.replaceState(state, "", url);
      else window.history.pushState(state, "", url);
      if (selectedPaneId !== null) restoreFileRef.current(selectedMachineId, selectedPaneId);
    } else window.history.replaceState(kept && !popped ? withoutFile(window.history.state) : window.history.state, "", url);
  }, [locked, machines.length, snapshot, linkLanded, selectedMachine?.state, selectedMachineId, selectedPaneId, linkWorkspaceId, linkSlug, linkFile, fileLeft, view, settingsOpen, settingsPage, settingsLinkPage, settingsLinkSection, newSessionOpen, newTab, newFields, wideScreen, sidebarCollapsed, autoSelected, released]);
  useEffect(() => {
    shownSelection.current = { machineId: selectedMachineId, paneId: selectedPaneId };
  }, [selectedMachineId, selectedPaneId]);


  useEffect(() => {
    const path = pendingFile.current;
    // a viewer already up (a reload restores it from its history entry) is the file the address names:
    // the link has nothing left to open, and a Back that closes the viewer must not bring it back
    if (viewing) { pendingFile.current = null; return; }
    if (path === null || !linkLanded || locked !== false || selectedMachine?.state !== "connected" || snapshot === null) return;
    pendingFile.current = null;
    openFile({ path, paneId: selectedPane?.pane_id ?? null, machineId: selectedMachineId });
  }, [linkLanded, locked, selectedMachine?.state, snapshot, selectedPane, selectedMachineId, viewing, openFile]);

  useEffect(() => {
    // A step that landed after the first draw and before this listener is unheard (Settings' step out of
    // the entries a reload left, on a slow device): the place's entry is the one the history is on now.
    ownEntry.current = entryNow();
    // The entry the history is on is not the place's: its key says so, and where the browser tells none, no entry is the place's until one is taken.
    const strayed = (): void => { if (entryNow() === NO_KEY) ownEntry.current = null; };
    // A traversal of the sheets' own landed: on the place's entry where that names the pane written
    // and still selected (the one under a sheet that closed, a sheet's own after a Back it refused), and
    // on another pane's otherwise.
    const sheetLanded = (): void => {
      const at = readLink(pageSearch()), shown = writtenLink.current, selected = selectionRef.current;
      if (shown !== null && !otherPane(at, shown) && !otherPane(at, { machine: selected.machineId, pane: selected.paneId })) ownEntry.current = entryNow();
      else strayed();
    };
    const onPop = (event: PopStateEvent): void => {
      if (sheetSteppedOff()) { sheetLanded(); return; }
      // Any other Back or Forward is followed, by Settings or by the app, and the place is on the entry it
      // landed on: all but Settings' step back onto an entry the history had strayed onto (strayOpener).
      const rewound = settingsEntry(event.state) === null && settingsSteppedOff();
      if (rewound) { steppedBack(); return; }
      ownEntry.current = entryNow();
      if (settingsEntry(event.state) !== null) return;
      strayOpener.current = null;
      const search = pageSearch();
      onPopSearchRef.current?.(search);
      const link = readLink(search);
      if (machinesRef.current.length === 0) {
        if (!link.pane && !link.workspace && !link.create) {
          pendingCreate.current = null;
          return;
        }
        if (!link.create) setNewSessionOpen(false);
        pendingCreate.current = link.create ?? null;
        selectTargetRef.current(link.machine, link.pane, link.view ?? undefined);
        poppedTo.current = true;
        popMoving.current = true;
        if (!link.pane && !link.workspace) return;
        pendingLink.current = link; pendingFile.current = null; setLinkLanded(false);
        linkSince.current = rosterSeq.current;
        return;
      }
      const machine = machinesRef.current.find((candidate) => candidate.id === link.machine);
      const missing = !machine && machinesRef.current.length > 0;
      if (!link.create) { setNewSessionOpen(false); pendingCreate.current = null; }
      else if (!missing && (!newSessionOpenRef.current || link.machine !== selectionRef.current.machineId)) { setNewSessionOpen(false); pendingCreate.current = link.create; }
      if (missing) setHeaderNote("machine-missing");
      else {
        const pane = machine?.snapshot ? resolveLink(machine.snapshot, link).pane : link.pane;
        if (pane === null) {
          if (link.create && selectionRef.current.machineId !== link.machine) { poppedTo.current = true; popMoving.current = true; selectTargetRef.current(link.machine, null); }
          return;
        }
        const current = selectionRef.current;
        if (current.machineId !== link.machine || current.paneId !== pane) { poppedTo.current = true; popMoving.current = true; selectTargetRef.current(link.machine, pane, link.pane === pane ? link.view ?? undefined : undefined); return; }
      }
      sayShown();
    };
    // Settings' step is over: the place shown is said on the entry it left the history on, unless that is another pane's (strayOpener).
    const steppedBack = (): void => {
      const { machineId, paneId } = selectionRef.current;
      if (entryNow() === strayOpener.current && otherPane(readLink(pageSearch()), { machine: machineId, pane: paneId })) { strayed(); heldWrite.current = true; return; }
      ownEntry.current = entryNow();
      sayShown();
    };
    const sayShown = (): void => {
      if (heldWrite.current) { poppedTo.current = true; return; }
      const shown = writtenLink.current;
      if (shown !== null && !takeEntry(shown)) { heldWrite.current = true; return; }
      const search = shown ? linkSearch(shown, pageSearch()) : pageSearch();
      if (search !== pageSearch()) window.history.replaceState(window.history.state, "", pageAddress(window.location.pathname, search, window.location.hash));
    };
    const release = (): void => {
      if (heldWrite.current && !settingsStepPending()) { heldWrite.current = false; setReleased((count) => count + 1); }
    };
    const decidePop = (event: PopStateEvent): void => {
      popMoving.current = false;
      readPop.current = event;
      onPop(event);
      release();
      const pop = fileFromPopRef.current();
      if (pop !== 0 && !popMoving.current) { popStill.current = pop; setPopSettled((count) => count + 1); }
    };
    window.addEventListener("popstate", decidePop);
    // the sheets say the history is on the entry of what is shown, with no landing to tell it
    const leaveTraversal = onSheetTraversalOver(() => { ownEntry.current = entryNow(); release(); });
    // A landing still to come says the place again on the entry under Settings, instead of leading back to the place
    // before; one being heard is read, and the write released, by decidePop.
    const leaveStep = onSettingsStepOver(() => {
      if (heldWrite.current && !popUnread(window.event, readPop.current)) { steppedBack(); release(); }
    });
    // An entry the page makes is made for what is shown. Settings' first one is made over the entry
    // Settings steps back onto: the place's own, or one that names the pane shown, unless the history had strayed.
    const leaveEntries = onHistoryEntryMade((over = NO_KEY) => {
      const shown = writtenLink.current;
      if (settingsEntry(window.history.state)?.depth === 1) {
        strayOpener.current = over !== ownEntry.current && shown !== null && otherPane(readLink(pageSearch()), shown) ? over : null;
      }
      ownEntry.current = entryNow();
      release();
    });
    // a closed sheet's own Back that landed with no popstate
    const landedUnheard = (): void => { sheetLanded(); release(); };
    silentSheetLandings.add(landedUnheard);
    return () => { window.removeEventListener("popstate", decidePop); leaveTraversal(); leaveStep(); leaveEntries(); silentSheetLandings.delete(landedUnheard); };
  }, []);
}
