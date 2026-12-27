import { type Dispatch, type DragEvent, type RefObject, type SetStateAction, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { HerdrPane, HerdrWorkspace, PaneDirection } from "../../../../packages/protocol/protocol.ts";
import { LOCAL_MACHINE, paneStorageId, type HerdrIdentity, type Machine } from "../../../../packages/protocol/machines.ts";
import { fetchSession } from "./api.ts";
import type { HealthInfo } from "@ovis/sdk/host";
import { activateSlot as activatedSlot, besideSide, MAX_SPLIT_SLOTS, closeSlots, dockPane, draggedPane, dropZone, pickInSlot, PANE_DRAG_TYPE, replaceSlotPane, resizeSplit, sameTarget, sideZone, slotRects, slotsOf, splitDividers, storedSplit, storeSplit, withoutSlots, zoneRect, type DropZone, type SplitChange, type SplitRect, type SplitSide, type SplitSlot, type SplitState, type SplitTarget } from "./split.ts";
import { paneDrag, type PaneDrag } from "./paneDrag.ts";
import { noteAfterSelection, type LinkNote } from "../../../../next/bridge/lib/deepLink.ts";
import { otherPcServer } from "./relay/otherPcs.ts";
import { serverIdOfPath, shellMode } from "../../../../next/bridge/lib/shellMode.ts";
import { startPaneTiming } from "./deviceTimings.ts";
import { tally, usageCounters, useShownCount } from "./usageCounters.ts";

const SELECTION_KEY = "ovis:selection";
const EMPTY_OTHERS = new Map<SplitSlot, SlotView>();
const EMPTY_DIVIDERS: ReturnType<typeof splitDividers> = [];
const FULL_SLOT_RECTS: readonly SplitRect[] = [{ x: 0, y: 0, w: 1, h: 1 }];
/** `page`: the PC whose page of the hosted app kept it, which every PC's page shares */
type StoredSelection = { machine_id?: string; pane_id?: string | null; page?: string };

/** The PC whose page of the hosted app this is, or null anywhere else. */
function pageServer(): string | null {
  return shellMode() === "relay" ? serverIdOfPath(window.location.pathname) : null;
}

/**
 * The pane to open: this window's own (sessionStorage is per window and survives
 * its reloads), else the last one any window showed, for a newly opened window.
 */
export function storedSelection(): StoredSelection | null {
  for (const storage of ["sessionStorage", "localStorage"] as const) {
    try {
      const value: unknown = JSON.parse(window[storage].getItem(SELECTION_KEY) ?? "null");
      if (value !== null && typeof value === "object") return selectionHere(value as StoredSelection, pageServer());
    } catch {
    }
  }
  return null;
}

/**
 * A selection kept on the page of one PC of the hosted app, as the page of PC `here` names the same PC: each page's own PC
 * is its `local`, every other PC its row `shell-pc-<id>` (relay/otherPcs.ts). A page opens on the PC its address names:
 * a selection another page kept is restored here only where it is this PC's own (that page's row of it), never another
 * PC's pane in place of this one's.
 */
export function selectionHere(stored: StoredSelection, here: string | null): StoredSelection | null {
  if (here === null || stored.page === undefined || stored.page === here) return stored;
  const machine = stored.machine_id ?? "local";
  return machine !== "local" && otherPcServer(machine) === here ? { ...stored, machine_id: "local", page: here } : null;
}

export function storeSelection(machineId: string, paneId: string | null): void {
  const page = pageServer();
  for (const storage of ["sessionStorage", "localStorage"] as const) {
    try { window[storage].setItem(SELECTION_KEY, JSON.stringify({ machine_id: machineId, pane_id: paneId, ...(page === null ? {} : { page }) })); } catch {}
  }
}

/** Whether a pane of this PC is one of those beside each other, the one in use (`active`, which `split` does not name) or another: only then it is counted here. */
const withOwn = (split: SplitState | null, active: string): boolean => split !== null && [active, ...Object.values(split.panes).map(({ machineId }) => machineId)].includes(LOCAL_MACHINE);

export function useSplitRecheck() {
  const otherRecheck = useRef(false);
  const [otherRosterTick, setOtherRosterTick] = useState(0);
  return { otherRecheck, otherRosterTick, setOtherRosterTick };
}

export function useSplitState() {
  const [split, setSplitState] = useState<SplitState | null>(storedSplit);
  const setSplit = useCallback((next: SplitState | null) => {
    setSplitState(next);
    storeSplit(next);
  }, []);
  const [soloSlot, setSoloSlot] = useState<SplitSlot>(() => storedSplit()?.active ?? "a");
  const endSplit = useCallback((remaining: SplitSlot) => {
    setSplit(null);
    setSoloSlot(remaining);
  }, [setSplit]);
  const splitRef = useRef(split); splitRef.current = split;
  const splitShownRef = useRef(false);
  const lastKeyAtRef = useRef(0);
  useEffect(() => {
    const onKey = (): void => { lastKeyAtRef.current = Date.now(); };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  const [paneDragging, setPaneDragging] = useState(false);
  const [gridDrop, setGridDrop] = useState<DropZone | null>(null);
  const gridDropRef = useRef<DropZone | null>(null);
  const showGridDrop = useCallback((zone: DropZone | null): void => {
    gridDropRef.current = zone;
    setGridDrop((shown) => (shown?.slot === zone?.slot && shown?.edge === zone?.edge ? shown : zone));
  }, []);
  const hideDropTarget = useCallback((): void => showGridDrop(null), [showGridDrop]);
  // the pane being dragged, read at dragstart (a dragover cannot read the drag's data), the title it
  // would trade places with if dropped now, and the pane it would go beside, its frame showing the
  // side (PaneCanvas.css).
  const draggedPaneRef = useRef<SplitTarget | null>(null);
  const swapHeadRef = useRef<HTMLElement | null>(null);
  const markSwap = useCallback((head: HTMLElement | null): void => {
    if (swapHeadRef.current === head) return;
    swapHeadRef.current?.classList.remove("is-swap-target");
    head?.classList.add("is-swap-target");
    swapHeadRef.current = head;
  }, []);
  const moveFrameRef = useRef<HTMLElement | null>(null);
  const markMove = useCallback((frame: HTMLElement | null, side: PaneDirection | null = null): void => {
    if (moveFrameRef.current !== frame) moveFrameRef.current?.removeAttribute("data-move-side");
    if (frame && side) frame.setAttribute("data-move-side", side);
    moveFrameRef.current = frame;
  }, []);
  const clearDropPreview = useCallback((): void => {
    setPaneDragging(false);
    hideDropTarget();
    markSwap(null);
    markMove(null);
    draggedPaneRef.current = null;
  }, [hideDropTarget, markSwap, markMove]);
  const paneAreaRef = useRef<HTMLDivElement>(null);
  const tabDrag = useSyncExternalStore(paneDrag.subscribe, paneDrag.snapshot);
  return { split, setSplit, soloSlot, endSplit, splitRef, splitShownRef, lastKeyAtRef, paneDragging, setPaneDragging, gridDrop, gridDropRef, showGridDrop, hideDropTarget, clearDropPreview, paneAreaRef, tabDrag, draggedPaneRef, markSwap, markMove };
}

export interface SlotView {
  target: SplitTarget;
  machine: Machine | undefined;
  pane: HerdrPane | null;
  workspace: HerdrWorkspace | null;
  herdr: HerdrIdentity | undefined;
  attach: boolean;
}

export function useSplitLayout({ machines, split, wideScreen, selectedPaneId, selectedPane, selectedMachineId, splitShownRef, health, machineRosterLoaded, endSplit, otherRecheck, otherRosterTick, setSplit, placeSplit, soloSlot, setConnected, setConnectedBefore, setSelectedMachineId, setSelectedPaneId, setAutoSelected, setOutputStopped, setHeaderNote, splitRef, selectPane, paneAreaRef, gridDrop, gridDropRef, clearDropPreview, tabDrag, showGridDrop, hideDropTarget, setPaneDragging, movingPanes, draggedPaneRef, markSwap, markMove, swapPanes, movePanes, arrangeRefused, followPaneMove }: {
  machines: Machine[];
  split: SplitState | null;
  wideScreen: boolean;
  selectedPaneId: string | null;
  selectedPane: HerdrPane | null;
  selectedMachineId: string;
  splitShownRef: RefObject<boolean>;
  health: HealthInfo | null;
  machineRosterLoaded: boolean;
  endSplit: (remaining: SplitSlot) => void;
  otherRecheck: RefObject<boolean>;
  otherRosterTick: number;
  setSplit: (next: SplitState | null) => void;
  /** a change the person made, with the pane it selects. `docked`: they put a pane into the view (lib/useCollieBeside.ts) */
  placeSplit: (change: SplitChange, docked: boolean) => void;
  soloSlot: SplitSlot;
  setConnected: Dispatch<SetStateAction<boolean>>;
  setConnectedBefore: Dispatch<SetStateAction<boolean>>;
  setSelectedMachineId: Dispatch<SetStateAction<string>>;
  setSelectedPaneId: Dispatch<SetStateAction<string | null>>;
  setAutoSelected: Dispatch<SetStateAction<boolean>>;
  setOutputStopped: Dispatch<SetStateAction<boolean>>;
  setHeaderNote: Dispatch<SetStateAction<LinkNote | "copied" | null>>;
  splitRef: RefObject<SplitState | null>;
  selectPane: (paneId: string, focusInput?: boolean) => void;
  paneAreaRef: RefObject<HTMLDivElement | null>;
  gridDrop: DropZone | null;
  gridDropRef: RefObject<DropZone | null>;
  clearDropPreview: () => void;
  tabDrag: PaneDrag | null;
  showGridDrop: (zone: DropZone | null) => void;
  hideDropTarget: () => void;
  setPaneDragging: Dispatch<SetStateAction<boolean>>;
  movingPanes: RefObject<Set<string>>;
  draggedPaneRef: RefObject<SplitTarget | null>;
  markSwap: (head: HTMLElement | null) => void;
  markMove: (frame: HTMLElement | null, side?: PaneDirection | null) => void;
  swapPanes: (dragged: SplitTarget, targetPaneId: string) => void;
  movePanes: (dragged: SplitTarget, targetPaneId: string, side: PaneDirection) => void;
  /** a PC whose panes cannot be arranged (herdr-core: the Herdr app owns its splits): its pane docks in a slot instead */
  arrangeRefused: (machineId: string) => boolean;
  /** herdr moved a pane under a new ID: what is kept under the old one, and every view of it, goes to the new one (App's followPaneMove) */
  followPaneMove: (machineId: string, from: string, to: string) => void;
}) {
  const splitOn = split !== null && wideScreen && selectedPaneId !== null;
  splitShownRef.current = splitOn;
  useShownCount("beside", splitOn && withOwn(split, selectedMachineId), LOCAL_MACHINE);
  const current: SplitTarget | null = selectedPaneId === null ? null : { machineId: selectedMachineId, paneId: selectedPaneId };
  const others = useMemo(() => {
    if (!split) return EMPTY_OTHERS;
    const map = new Map<SplitSlot, SlotView>();
    for (const [slot, target] of Object.entries(split.panes)) {
      const machine = machines.find((m) => m.id === target.machineId);
      const pane = machine?.snapshot?.panes.find((item) => item.pane_id === target.paneId) ?? null;
      const workspace = pane ? machine?.snapshot?.workspaces.find((item) => item.workspace_id === pane.workspace_id) ?? null : null;
      const herdr = target.machineId === "local" ? health?.herdr : machine?.herdr;
      map.set(slot, { target, machine, pane, workspace, herdr, attach: herdr?.terminal_attach !== false || herdr?.terminal_mirror === true });
    }
    return map;
  }, [split, machines, health?.herdr]);
  const singleSlot = split ? split.active : soloSlot;
  const shownSlots: SplitSlot[] = useMemo(
    () => (splitOn ? [...slotsOf(split.root)].sort() : [singleSlot]),
    [splitOn, split, singleSlot],
  );
  const rects: Map<SplitSlot, SplitRect> | null = useMemo(
    () => (splitOn ? slotRects(split.root) : null),
    [splitOn, split],
  );
  const follows = useMemo(() => {
    if (!splitOn) return (_slot: SplitSlot): boolean => false;
    const tabOf = (slot: SplitSlot): string | null => {
      if (slot === split.active) return selectedPane ? `${selectedMachineId}\n${selectedPane.tab_id}` : null;
      const view = others.get(slot);
      return view?.pane ? `${view.target.machineId}\n${view.pane.tab_id}` : null;
    };
    const leaders = new Map<string, SplitSlot>();
    for (const slot of [split.active, ...slotsOf(split.root)]) {
      const tab = tabOf(slot);
      if (tab !== null && !leaders.has(tab)) leaders.set(tab, slot);
    }
    return (slot: SplitSlot): boolean => {
      const tab = tabOf(slot);
      return tab !== null && leaders.get(tab) !== slot;
    };
  }, [splitOn, split, selectedMachineId, selectedPane, others]);

  // a slot's pane closed: another pane of its tab takes its place, else the slot closes. An offline
  // PC's cached roster cannot say so, as for the selection itself
  const slotTabsRef = useRef(new Map<string, Pick<HerdrPane, "tab_id" | "terminal_id">>());
  const slotKeys = new Set<string>();
  for (const view of others.values()) {
    const key = paneStorageId(view.target.machineId, view.target.paneId);
    slotKeys.add(key);
    if (view.pane) slotTabsRef.current.set(key, { tab_id: view.pane.tab_id, terminal_id: view.pane.terminal_id });
  }
  for (const key of [...slotTabsRef.current.keys()]) if (!slotKeys.has(key)) slotTabsRef.current.delete(key);
  const applyLayout = useCallback((next: { split: SplitState | null; solo: SplitSlot }): void => {
    if (next.split === null) endSplit(next.solo); else setSplit(next.split);
  }, [endSplit, setSplit]);
  useEffect(() => {
    if (!split || !machineRosterLoaded) return;
    const moving = (target: SplitTarget): boolean => movingPanes.current.has(paneStorageId(target.machineId, target.paneId));
    const closed = new Set<SplitSlot>();
    const asks: [SplitSlot, SplitTarget][] = [];
    const moved: [SplitTarget, string][] = [];
    let next = split;
    for (const [slot, target] of Object.entries(split.panes)) {
      const machine = machines.find((m) => m.id === target.machineId);
      if (!machine) { closed.add(slot); continue; }
      if (!machine.snapshot || machine.state !== "connected") continue;
      const panes = machine.snapshot.panes;
      if (panes.some((pane) => pane.pane_id === target.paneId) || moving(target)) continue;
      const seen = slotTabsRef.current.get(paneStorageId(target.machineId, target.paneId));
      // herdr moved the pane under a new ID (pane.move keeps its terminal): a roster read after the move can come
      // before the server's pane-moved, which then finds no slot showing the old ID. The slot follows it here
      const movedTo = seen?.terminal_id ? panes.find((pane) => pane.terminal_id === seen.terminal_id) : undefined;
      if (movedTo) { moved.push([target, movedTo.pane_id]); continue; }
      const tabId = seen?.tab_id ?? null;
      // a pane this page has not seen in the roster yet (a saved split, a pane made just before the page
      // loaded) may be newer than the cached roster: ask the PC before the slot closes, as the selection does
      if (tabId === null) { asks.push([slot, target]); continue; }
      const focused = machine.snapshot.layouts.find((layout) => layout.tab_id === tabId)?.focused_pane_id;
      const heir = panes.find((pane) => pane.tab_id === tabId && pane.pane_id === focused) ?? panes.find((pane) => pane.tab_id === tabId);
      if (heir) next = replaceSlotPane(next, slot, { machineId: target.machineId, paneId: heir.pane_id });
      else closed.add(slot);
    }
    if (moved.length > 0) { for (const [target, to] of moved) followPaneMove(target.machineId, target.paneId, to); return; }
    if (closed.size > 0) { applyLayout(withoutSlots(next, closed)); return; }
    if (next !== split) { setSplit(next); return; }
    if (asks.length === 0) return;
    let cancelled = false;
    void Promise.allSettled(asks.map(([, target]) => fetchSession(target.machineId))).then((answers) => {
      if (cancelled) return;
      const now = splitRef.current;
      const gone = new Set<SplitSlot>();
      answers.forEach((answer, index) => {
        const [slot, target] = asks[index]!;
        // a failed read is not evidence that the pane closed: ask again on the next roster
        if (answer.status === "rejected") { otherRecheck.current = true; return; }
        if (!moving(target) && !answer.value.panes.some((pane) => pane.pane_id === target.paneId) && now && sameTarget(now.panes[slot], target)) gone.add(slot);
      });
      if (now && gone.size > 0) applyLayout(withoutSlots(now, gone));
    });
    return () => { cancelled = true; };
  }, [split, machineRosterLoaded, machines, otherRosterTick, applyLayout, setSplit]);

  const applySplit = (change: SplitChange, keepFocus = false, docked = false): void => {
    const was = splitOn ? split : null;
    const after = change.split ? change.split.active : change.solo;
    const before = was ? (was.active === after ? current : was.panes[after] ?? null) : after === soloSlot ? current : null;
    if (before === null || before.machineId !== change.select.machineId) { setConnected(false); setConnectedBefore(false); }
    placeSplit(change, docked);
    if (docked && withOwn(change.split, change.select.machineId)) tally(() => usageCounters.count("beside_open"));
    setSelectedMachineId(change.select.machineId); setSelectedPaneId(change.select.paneId); setAutoSelected(keepFocus); setOutputStopped(false);
    // a layout change that keeps the pane shown keeps its note
    if (current === null || current.machineId !== change.select.machineId || current.paneId !== change.select.paneId) setHeaderNote(noteAfterSelection);
    storeSelection(change.select.machineId, change.select.paneId);
  };
  const activateSlot = (slot: SplitSlot, keepFocus = false): void => {
    if (!splitOn || current === null) return;
    const change = activatedSlot(split, current, slot);
    if (change) applySplit(change, keepFocus);
  };
  const activateSlotOf = (target: SplitTarget): void => {
    if (split === null || current === null) return;
    const slot = Object.entries(split.panes).find(([, pane]) => sameTarget(pane, target))?.[0];
    const change = slot === undefined ? null : activatedSlot(split, current, slot);
    if (change?.split) setSplit(change.split);
  };
  const closeSlot = (slot: SplitSlot): void => {
    if (!splitOn || current === null) return;
    if (slot !== split.active) { applyLayout(withoutSlots(split, new Set([slot]))); return; }
    const change = closeSlots(split, current, new Set([slot]));
    if (change) applySplit(change);
  };
  const selectInSlot = (slot: SplitSlot, machineId: string, paneId: string, focusInput = true): void => {
    const open = splitRef.current;
    if (!open || !splitOn || open.active === slot) { selectPane(paneId, focusInput); return; }
    if (current === null) return;
    // The press's own activation and this pick both read the state from before the event: as two steps the
    // second would undo the first
    const target = { machineId, paneId };
    const change = pickInSlot(open, current, slot, target);
    if (change) {
      if (focusInput && !sameTarget(open.panes[slot], target)) startPaneTiming(paneStorageId(machineId, paneId));
      applySplit(change, !focusInput);
    }
  };
  const dockSide = (dragged: SplitTarget, side: SplitSide): void => {
    if (!wideScreen || current === null) return;
    const room = !splitOn || slotsOf(split.root).length < MAX_SPLIT_SLOTS;
    const zone = room ? { slot: splitOn ? split.active : soloSlot, edge: side } : sideZone(splitOn ? split : null, soloSlot, side);
    const change = zone ? dockPane(splitOn ? split : null, current, dragged, zone, soloSlot) : null;
    if (change) applySplit(change, false, true);
  };
  const zoneAt = (x: number, y: number): DropZone | null => {
    const box = paneAreaRef.current?.getBoundingClientRect();
    if (!box || x < box.left || x >= box.right || y < box.top || y >= box.bottom) return null;
    return dropZone(x, y, box, splitOn ? split : null, soloSlot, gridDropRef.current);
  };
  const showZoneAt = (x: number, y: number): void => showGridDrop(zoneAt(x, y));
  const dockAt = (dragged: SplitTarget, x: number, y: number): void => {
    const zone = zoneAt(x, y);
    clearDropPreview();
    if (zone === null || !wideScreen || current === null) return;
    const change = dockPane(splitOn ? split : null, current, dragged, zone, soloSlot);
    if (change) applySplit(change, false, true);
  };
  const dockAtRef = useRef(dockAt); dockAtRef.current = dockAt;
  useEffect(() => {
    paneDrag.onDrop((target, x, y) => dockAtRef.current(target, x, y));
    return () => paneDrag.onDrop(null);
  }, []);
  const splitDragOn = wideScreen && selectedPaneId !== null;
  const showZoneAtRef = useRef(showZoneAt); showZoneAtRef.current = showZoneAt;
  useEffect(() => {
    if (!tabDrag || !splitDragOn) { if (!tabDrag) hideDropTarget(); return; }
    const point = tabDrag.point;
    if (point && !tabDrag.workspaceTarget) showZoneAtRef.current(point.x, point.y); else hideDropTarget();
  }, [tabDrag, splitDragOn, hideDropTarget]);
  const dividers = useMemo(() => (splitOn ? splitDividers(split.root) : EMPTY_DIVIDERS), [splitOn, split]);
  const resizeDivider = useCallback((path: string, ratio: number): void => {
    const open = splitRef.current;
    if (!open) return;
    const next = resizeSplit(open, path, ratio);
    if (next !== open) setSplit(next);
  }, [setSplit]);
  const gridPreview = useMemo(() => ({
    zone: gridDrop,
    slots: rects ? [...rects.values()] : [...FULL_SLOT_RECTS],
    target: gridDrop ? zoneRect(gridDrop, splitOn ? split : null, soloSlot) : null,
  }), [gridDrop, rects, splitOn, split, soloSlot]);
  // dragenter too: a drop hit-tests once more, and when the node under the pointer was replaced since
  // the last dragover (xterm redraws its rows, a transcript renders again) the new node gets a
  // dragenter instead. Chromium refuses a drop whose last drag event nobody accepted.
  const swapHead = (target: EventTarget | null): HTMLElement | null => {
    const dragged = draggedPaneRef.current;
    const head = target instanceof Element ? target.closest<HTMLElement>(".pane-frame-head") : null;
    const slot = head?.closest<HTMLElement>(".pane-slot");
    const paneId = head?.parentElement?.getAttribute("data-layout-pane");
    if (!dragged || !head || !slot || !paneId || paneId === dragged.paneId || slot.dataset.machine !== dragged.machineId) return null;
    // the dragged pane drawn in the same canvas is in the same tab, the only place herdr swaps in
    return slot.querySelector(`.pane-frame:not(.is-hidden)[data-layout-pane="${CSS.escape(dragged.paneId)}"]`) ? head : null;
  };
  const besideAt = (target: EventTarget | null, x: number, y: number): { frame: HTMLElement; paneId: string; side: PaneDirection } | "none" | null => {
    const dragged = draggedPaneRef.current;
    const canvas = target instanceof Element ? target.closest<HTMLElement>(".pane-canvas") : null;
    if (!dragged || !canvas || canvas.closest<HTMLElement>(".pane-slot")?.dataset.machine !== dragged.machineId) return null;
    const shown = [...canvas.querySelectorAll<HTMLElement>(".pane-frame:not(.is-hidden)")];
    if (shown.length < 2 || !shown.some((frame) => frame.dataset.layoutPane === dragged.paneId)) return null;
    const frame = (target as Element).closest<HTMLElement>(".pane-frame:not(.is-hidden)");
    const paneId = frame?.dataset.layoutPane;
    if (!frame || !paneId || paneId === dragged.paneId) return "none";
    return { frame, paneId, side: besideSide(x, y, frame.getBoundingClientRect(), frame.getAttribute("data-move-side") as PaneDirection | null) };
  };
  const paneDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (!splitDragOn || !event.dataTransfer.types.includes(PANE_DRAG_TYPE)) return;
    event.preventDefault();
    const dragging = draggedPaneRef.current;
    const refused = dragging !== null && arrangeRefused(dragging.machineId);
    const head = refused ? null : swapHead(event.target);
    const beside = refused || head ? null : besideAt(event.target, event.clientX, event.clientY);
    event.dataTransfer.dropEffect = beside === "none" ? "none" : "move";
    markSwap(head);
    if (beside && beside !== "none") markMove(beside.frame, beside.side); else markMove(null);
    setPaneDragging(head === null && beside === null);
    if (head || beside) { hideDropTarget(); return; }
    showZoneAt(event.clientX, event.clientY);
  };
  const paneDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    // Some browsers omit relatedTarget when crossing a child. The pointer still being inside
    // the area must not clear the preview (or its stable side at the centre).
    const box = event.currentTarget.getBoundingClientRect();
    if (event.relatedTarget === null && event.clientX >= box.left && event.clientX < box.right && event.clientY >= box.top && event.clientY < box.bottom) return;
    hideDropTarget();
    markSwap(null);
    markMove(null);
  };
  const paneDrop = (event: DragEvent<HTMLDivElement>): void => {
    if (!event.dataTransfer.types.includes(PANE_DRAG_TYPE)) return;
    event.preventDefault();
    event.stopPropagation();
    const dragged = draggedPane(event.dataTransfer.getData(PANE_DRAG_TYPE));
    const refused = !dragged || arrangeRefused(dragged.machineId);
    const target = refused ? null : swapHead(event.target)?.parentElement?.getAttribute("data-layout-pane");
    const beside = refused || target ? null : besideAt(event.target, event.clientX, event.clientY);
    if (dragged && target) {
      clearDropPreview();
      swapPanes(dragged, target);
    } else if (dragged && beside) {
      clearDropPreview();
      if (beside !== "none") movePanes(dragged, beside.paneId, beside.side);
    } else if (dragged) dockAt(dragged, event.clientX, event.clientY);
    else clearDropPreview();
  };
  useEffect(() => {
    if (!splitDragOn) { clearDropPreview(); return; }
    const start = (event: globalThis.DragEvent): void => {
      if (event.dataTransfer?.types.includes(PANE_DRAG_TYPE)) {
        const fromTitle = event.target instanceof Element && event.target.closest(".pane-frame-head") !== null;
        draggedPaneRef.current = fromTitle ? draggedPane(event.dataTransfer.getData(PANE_DRAG_TYPE)) : null;
        hideDropTarget();
        setPaneDragging(!fromTitle);
      }
    };
    const cancel = (event: KeyboardEvent): void => { if (event.key === "Escape") clearDropPreview(); };
    window.addEventListener("dragstart", start);
    window.addEventListener("dragend", clearDropPreview);
    window.addEventListener("drop", clearDropPreview);
    window.addEventListener("blur", clearDropPreview);
    window.addEventListener("keydown", cancel, true);
    return () => {
      window.removeEventListener("dragstart", start);
      window.removeEventListener("dragend", clearDropPreview);
      window.removeEventListener("drop", clearDropPreview);
      window.removeEventListener("blur", clearDropPreview);
      window.removeEventListener("keydown", cancel, true);
    };
  }, [splitDragOn, clearDropPreview, hideDropTarget]);
  const stableRef = useRef({ activateSlot, activateSlotOf, closeSlot, selectInSlot, dockSide, paneDragOver, paneDragLeave, paneDrop });
  stableRef.current = { activateSlot, activateSlotOf, closeSlot, selectInSlot, dockSide, paneDragOver, paneDragLeave, paneDrop };
  const stableActivateSlot = useCallback((slot: SplitSlot, keepFocus?: boolean) => stableRef.current.activateSlot(slot, keepFocus), []);
  const stableActivateSlotOf = useCallback((target: SplitTarget) => stableRef.current.activateSlotOf(target), []);
  const stableCloseSlot = useCallback((slot: SplitSlot) => stableRef.current.closeSlot(slot), []);
  const stableSelectInSlot = useCallback((slot: SplitSlot, machineId: string, paneId: string, focusInput?: boolean) => stableRef.current.selectInSlot(slot, machineId, paneId, focusInput), []);
  const stableDockSide = useCallback((dragged: SplitTarget, side: SplitSide) => stableRef.current.dockSide(dragged, side), []);
  const stablePaneDragOver = useCallback((event: DragEvent<HTMLDivElement>) => stableRef.current.paneDragOver(event), []);
  const stablePaneDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => stableRef.current.paneDragLeave(event), []);
  const stablePaneDrop = useCallback((event: DragEvent<HTMLDivElement>) => stableRef.current.paneDrop(event), []);
  return {
    splitOn, others, shownSlots, rects, follows,
    activateSlot: stableActivateSlot, activateSlotOf: stableActivateSlotOf, closeSlot: stableCloseSlot,
    selectInSlot: stableSelectInSlot, dockSide: stableDockSide, splitDragOn,
    paneDragOver: stablePaneDragOver, paneDragLeave: stablePaneDragLeave, paneDrop: stablePaneDrop,
    dividers, resizeDivider, gridPreview,
  };
}
