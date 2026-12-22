import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { paneStorageId, type Machine } from "../../../../packages/protocol/machines.ts";
import { currentOtherPcs, otherPcServer } from "./relay/otherPcs.ts";
import { fetchSession } from "./api.ts";
import { fileFromLink, noteAfterSelection, resolveLink, type AppLink, type LinkNote } from "./deepLink.ts";
import { linkLanding, machineGone, notificationLanding, notificationTargetFromSearch, sameLink, onNotificationTarget, type NotificationTarget } from "./notificationTarget.ts";
import { pageSearch } from "./pageQuery.ts";
import type { TerminalPeek } from "./terminalPeek.ts";
import { markSelection, type SelectionMark } from "./selectionMark.ts";
import { keyboardAfterClose, paneAfterClose, paneShownFor } from "./paneAfterClose.ts";
import { useRosterSelection, type RosterStore } from "./rosterStore.ts";
import { lastViewedPane, rememberViewedPane } from "./lastViewedPane.ts";
import type { PaneView } from "./actions.ts";
import type { Translate } from "./i18n.ts";
import { storedSelection, storeSelection } from "./useSplitView.ts";
import { usePageVisible } from "./visibility.ts";
import { startPaneTiming } from "./deviceTimings.ts";

/**
 * Allow the device to restore its selected PC while its saved pairings and account directory load.
 * OtherPcs opens the selected PC as soon as it becomes available.
 */
export const WINDOW_PC_BACK_MS = 20_000;

type SelectionHint = { machine: string; pane: string; workspace: string } | null;
/** `keepNote`: a selection the user did not make (a link, a tapped notification, a pane moved, the selection restored on load) leaves the header's note to the landings (the service worker names a tapped pane twice, before and after focus, and the second must not take the first's note away) */
type SelectTarget = (machineId: string, paneId: string | null, view?: PaneView, keepNote?: boolean) => void;

export function linkSelects(initialLink: AppLink | null): boolean {
  return initialLink !== null && Boolean(initialLink.pane || initialLink.workspace || fileFromLink(initialLink) || initialLink.create);
}

export function useSelectedMachine({ initialLink, machines }: { initialLink: AppLink | null; machines: Machine[] }) {
  const [selectedMachineId, setSelectedMachineId] = useState(() => {
    if (linkSelects(initialLink) && initialLink) return initialLink.machine;
    return storedSelection()?.machine_id ?? "local";
  });
  const selectedMachine = machines.find((m) => m.id === selectedMachineId);
  const snapshot = selectedMachine?.snapshot ?? null;
  // this device keeps the other PC whose pane is shown connected, from the sidebar and the Agents list alike
  useEffect(() => { currentOtherPcs()?.setInUse(selectedMachineId); }, [selectedMachineId]);
  return { selectedMachineId, setSelectedMachineId, selectedMachine, snapshot };
}

export function useSelectionState({ initialLink }: { initialLink: AppLink | null }) {
  const [selectedPaneId, setSelectedPaneId] = useState<string | null>(() => {
    if (initialLink?.pane) return initialLink.pane;
    if (initialLink && (initialLink.workspace || fileFromLink(initialLink))) return null;
    const stored = storedSelection();
    if (initialLink?.create && stored?.machine_id !== initialLink.machine) return null;
    return stored?.pane_id ?? null;
  });
  const [notificationViewTarget, setNotificationViewTarget] = useState<NotificationTarget | null>(
    () => notificationTargetFromSearch(pageSearch()),
  );
  const [terminalPeek, setTerminalPeek] = useState<TerminalPeek | null>(null);
  const endPeek = useCallback((peek?: TerminalPeek) => {
    setTerminalPeek((current) => peek === undefined || current === peek ? null : current);
  }, []);
  const pendingLink = useRef<AppLink | null>(initialLink && (initialLink.pane || initialLink.workspace || fileFromLink(initialLink)) ? initialLink : null);
  const [linkLanded, setLinkLanded] = useState(() => pendingLink.current === null);
  const rosterSeq = useRef(0);
  const linkSince = useRef(0);
  const selectionSince = useRef(0);
  const [rosterTick, setRosterTick] = useState(0);
  const [linkTick, setLinkTick] = useState(0);
  return { selectedPaneId, setSelectedPaneId, notificationViewTarget, setNotificationViewTarget, terminalPeek, setTerminalPeek, endPeek, pendingLink, linkLanded, setLinkLanded, rosterSeq, linkSince, selectionSince, rosterTick, setRosterTick, linkTick, setLinkTick };
}

export function useLinkLanding({ initialLink, otherRecheck, setOtherRosterTick, pendingLink, rosterSeq, setRosterTick, linkLanded, t }: {
  initialLink: AppLink | null;
  otherRecheck: RefObject<boolean>;
  setOtherRosterTick: Dispatch<SetStateAction<number>>;
  pendingLink: RefObject<AppLink | null>;
  rosterSeq: RefObject<number>;
  setRosterTick: Dispatch<SetStateAction<number>>;
  linkLanded: boolean;
  t: Translate;
}) {
  const rosterIn = useCallback((): void => {
    rosterSeq.current += 1;
    if (pendingLink.current !== null) setRosterTick(rosterSeq.current);
    if (otherRecheck.current) { otherRecheck.current = false; setOtherRosterTick(rosterSeq.current); }
  }, []);
  const pendingFile = useRef<string | null>(initialLink ? fileFromLink(initialLink) : null);
  const selectionHint = useRef<{ machine: string; pane: string; workspace: string } | null>(null);
  const [headerNote, setHeaderNote] = useState<LinkNote | "copied" | null>(null);
  useEffect(() => {
    if (headerNote === null) return;
    const timer = window.setTimeout(() => setHeaderNote(null), headerNote === "copied" ? 1600 : 8000);
    return () => window.clearTimeout(timer);
  }, [headerNote]);
  const note = headerNote
    ? t(headerNote === "copied" ? "Link copied" : headerNote === "pane-closed" ? "That agent has closed: its workspace is open" : headerNote === "machine-missing" ? "That link's PC is not set up here" : "That link's workspace is closed")
    : !linkLanded ? t("Opening link…") : null;
  const [autoSelected, setAutoSelected] = useState(false);
  return { rosterIn, pendingFile, selectionHint, headerNote, setHeaderNote, note, autoSelected, setAutoSelected };
}

export function useSelectionMark({ selectedMachineId, selectedPaneId }: { selectedMachineId: string; selectedPaneId: string | null }) {
  // Marked at commit, not in render: a render React throws away (Strict Mode, a replay) must not move the
  // generation on, and every reader runs from an event or a reply, after the commit
  const selectionRef = useRef<SelectionMark>({ machineId: selectedMachineId, paneId: selectedPaneId, generation: 0 });
  useLayoutEffect(() => {
    selectionRef.current = markSelection(selectionRef.current, selectedMachineId, selectedPaneId);
  }, [selectedMachineId, selectedPaneId]);
  // panes a tab move has on its way to another workspace (paneStorageId): herdr can drop the old ID
  // from a roster before the move answers with the new one, and until it does neither the selection
  // nor the split's other half falls back from it
  const movingPanes = useRef(new Set<string>());
  return { selectionRef, movingPanes };
}

export function useSelectTarget({ selectedMachineId, setConnected, setConnectedBefore, setSelectedMachineId, setSelectedPaneId, setAutoSelected, setDrawerOpen, setOutputStopped, setNotificationViewTarget, setTerminalPeek, pendingLink, pendingFile, setLinkLanded, selectionHint, selectionSince, rosterSeq, snapshot, selectedMachine, selectedPaneId, setHeaderNote, linkTick, movingPanes, onPick, onLinkMiss }: {
  selectedMachineId: string;
  setConnected: Dispatch<SetStateAction<boolean>>;
  setConnectedBefore: Dispatch<SetStateAction<boolean>>;
  setSelectedMachineId: Dispatch<SetStateAction<string>>;
  setSelectedPaneId: Dispatch<SetStateAction<string | null>>;
  setAutoSelected: Dispatch<SetStateAction<boolean>>;
  setDrawerOpen: Dispatch<SetStateAction<boolean>>;
  setOutputStopped: Dispatch<SetStateAction<boolean>>;
  setNotificationViewTarget: Dispatch<SetStateAction<NotificationTarget | null>>;
  setTerminalPeek: Dispatch<SetStateAction<TerminalPeek | null>>;
  pendingLink: RefObject<AppLink | null>;
  pendingFile: RefObject<string | null>;
  setLinkLanded: Dispatch<SetStateAction<boolean>>;
  selectionHint: RefObject<SelectionHint>;
  selectionSince: RefObject<number>;
  rosterSeq: RefObject<number>;
  snapshot: Machine["snapshot"];
  selectedMachine: Machine | undefined;
  selectedPaneId: string | null;
  setHeaderNote: Dispatch<SetStateAction<LinkNote | "copied" | null>>;
  linkTick: number;
  movingPanes: RefObject<Set<string>>;
  onPick?: (paneId: string | null) => void;
  onLinkMiss?: () => void;
}) {
  const onPickRef = useRef(onPick); onPickRef.current = onPick;
  const onLinkMissRef = useRef(onLinkMiss); onLinkMissRef.current = onLinkMiss;
  const selectedMachineRef = useRef(selectedMachineId);
  selectedMachineRef.current = selectedMachineId;
  const picks = useRef(0);
  const selectedPaneRef = useRef(selectedPaneId);
  selectedPaneRef.current = selectedPaneId;
  const lastStoredSelection = useRef<{ machineId: string; paneId: string | null } | null>(null);
  const persistSelection = useCallback((machineId: string, paneId: string | null): void => {
    if (lastStoredSelection.current?.machineId === machineId && lastStoredSelection.current.paneId === paneId) return;
    lastStoredSelection.current = { machineId, paneId };
    storeSelection(machineId, paneId);
  }, []);
  // A link that names only a pane this PC does not have selects no pane: what is typed next would go to another one.
  // State, not a ref: it is set with the selection it holds empty, so no render sees one without the other
  const [missedLink, setMissedLink] = useState(false);
  const selectTarget = useCallback((machineId: string, paneId: string | null, view?: PaneView, keepNote = false, focusInput = true) => {
    const samePane = machineId === selectedMachineRef.current && paneId === selectedPaneRef.current;
    if (!samePane) startPaneTiming(keepNote || !focusInput || paneId === null ? null : paneStorageId(machineId, paneId));
    if (focusInput) {
      picks.current += 1;
      onPickRef.current?.(paneId);
    }
    // Only another PC mounts a new terminal (and socket), which reports its own state. A pane
    // on the same PC keeps the connected socket, which never reports again: resetting here
    // left the header on "reconnecting" after every pane switch.
    if (machineId !== selectedMachineRef.current) { setConnected(false); setConnectedBefore(false); }
    setMissedLink(false);
    setSelectedMachineId(machineId); setSelectedPaneId(paneId); setAutoSelected(!focusInput);
    if (focusInput) setDrawerOpen(false);
    setOutputStopped(false);
    setNotificationViewTarget(view && paneId !== null ? { machine_id: machineId, pane_id: paneId, view } : null);
    setTerminalPeek(null);
    // the user's own pick leaves behind the pane an earlier landing's note speaks of
    if (!keepNote && !samePane) setHeaderNote(noteAfterSelection);
    // this browser's choice only: herdr's focus, its TUI and every other device stay where they are
    persistSelection(machineId, paneId);
    pendingLink.current = null; pendingFile.current = null; setLinkLanded(true);
    selectionHint.current = null;
    selectionSince.current = rosterSeq.current;
  }, [persistSelection]);
  const selectTargetRef = useRef(selectTarget); selectTargetRef.current = selectTarget;
  // The pane that actually held keyboard focus in this browser. Only a close that displaces this pane hands
  // the keyboard on, so closing a background tab while following herdr focus never steals focus or breaks follow mode.
  const keyboardOwner = useRef<{ machine: string; pane: string } | null>(null);
  useEffect(() => {
    const onFocusIn = (event: FocusEvent): void => {
      const target = event.target instanceof Element ? event.target : null;
      const frame = target?.closest<HTMLElement>(".pane-frame[data-layout-pane]");
      const paneId = frame?.getAttribute("data-layout-pane");
      if (paneId) {
        keyboardOwner.current = { machine: selectedMachineRef.current, pane: paneId };
      } else if (target && !target.closest('[role="dialog"]')) {
        keyboardOwner.current = null;
      }
    };
    document.addEventListener("focusin", onFocusIn, true);
    return () => document.removeEventListener("focusin", onFocusIn, true);
  }, [selectedMachineRef]);
  const displacedKeyboard = (machine: string, pane: string): boolean => (
    keyboardAfterClose() && keyboardOwner.current?.machine === machine && keyboardOwner.current.pane === pane
  );
  // The pane shown in place of one that closed with the keyboard in it. It stays an automatic pick for the
  // address bar, which makes no Back entry that would lead to the closed pane
  const [closeHeir, setCloseHeir] = useState<{ machine: string; pane: string } | null>(null);
  const takesKeyboard = closeHeir !== null && closeHeir.machine === selectedMachineId && closeHeir.pane === selectedPaneId;
  useEffect(() => {
    if (closeHeir === null) return;
    if (!takesKeyboard) { setCloseHeir(null); return; }
    // One handoff: over once the focus goes anywhere. A terminal that attaches or refits later would else
    // take the keyboard back from a field the person has moved to since
    const spent = (): void => setCloseHeir(null);
    document.addEventListener("focusin", spent, true);
    return () => document.removeEventListener("focusin", spent, true);
  }, [closeHeir, takesKeyboard]);
  const lastSeen = useRef<{ machine: string; pane: string; roster: NonNullable<typeof snapshot>; previous: string | null } | null>(null);
  useEffect(() => {
    // An offline PC's cached roster cannot invalidate a selection.
    if (!snapshot || selectedMachine?.state !== "connected") return;
    if (missedLink && selectedPaneId !== null) setMissedLink(false);
    const seen = lastSeen.current?.machine === selectedMachineId && lastSeen.current.pane === selectedPaneId ? lastSeen.current : null;
    const fallback = (current: typeof snapshot) => ((seen && paneAfterClose(seen.roster, current, seen.pane, seen.previous, (scope, id) => lastViewedPane(scope, selectedMachineId, id)))
      ?? current.panes.find((pane) => pane.pane_id === current.focused_pane_id)?.pane_id ?? current.panes[0]?.pane_id ?? null);
    if (selectedPaneId !== null && snapshot.panes.some((pane) => pane.pane_id === selectedPaneId)) {
      const last = lastSeen.current?.machine === selectedMachineId ? lastSeen.current : null;
      const previous = last && last.pane !== selectedPaneId ? last.pane : (last?.previous ?? null);
      // herdr's focus was followed off the pane before the roster dropped it: only hand the keyboard on if that
      // closed pane actually owned the keyboard (never when a background tab closes while following focus).
      const gone = (id: string): boolean => last!.roster.panes.some((pane) => pane.pane_id === id) && !snapshot.panes.some((pane) => pane.pane_id === id);
      if (previous !== null && gone(previous)) {
        if (displacedKeyboard(selectedMachineId, previous)) {
          keyboardOwner.current = null;
          setCloseHeir({ machine: selectedMachineId, pane: selectedPaneId });
        }
      } else if (last !== null && last.pane === selectedPaneId && previous !== null && keyboardOwner.current?.machine === selectedMachineId && keyboardOwner.current.pane === previous) {
        // A full roster arrived while `previous` is still alive in the background: it is not a closing-in-flight pane.
        keyboardOwner.current = null;
      }
      lastSeen.current = { machine: selectedMachineId, pane: selectedPaneId, roster: snapshot, previous };
    }
    const linked = pendingLink.current;
    if (linked && linked.machine === selectedMachineId) {
      const land = (landed: ReturnType<typeof resolveLink>): boolean => {
        pendingLink.current = null;
        setLinkLanded(true);
        if (landed.note) { setHeaderNote(landed.note); onLinkMissRef.current?.(); }
        if (landed.pane) {
          if (landed.pane !== selectedPaneId) {
            setSelectedPaneId(landed.pane);
            setNotificationViewTarget(landed.pane === linked.pane && linked.view ? { machine_id: linked.machine, pane_id: landed.pane, view: linked.view } : null);
          }
          if (landed.pane !== linked.pane) pendingFile.current = null;
          return true;
        }
        if (linked.pane || linked.workspace) pendingFile.current = null;
        return false;
      };
      const landed = resolveLink(snapshot, linked);
      if (!landed.note) {
        if (land(landed)) return;
      } else {
        // The combined roster is cached: a pane made just before the link opened can be missing
        // from it. Ask this PC before saying the link's place has closed.
        let cancelled = false;
        void fetchSession(selectedMachineId).then((current) => ({ current, confirmed: resolveLink(current, linked) }), () => null).then((read) => {
          if (cancelled || pendingLink.current !== linked) return;
          // A failed read is not evidence that anything closed: a pane still selected stays, and the
          // link settles without a word.
          if (read === null) {
            if (selectedPaneId !== null) { land({ pane: null, workspace: null, note: null }); return; }
            if (!land({ ...landed, note: null })) setSelectedPaneId(fallback(snapshot));
            return;
          }
          const { current, confirmed } = read;
          if (land(confirmed)) return;
          if (current.panes.some((pane) => pane.pane_id === selectedPaneId)) return;
          if (linked.pane && !linked.workspace) { setMissedLink(true); setSelectedPaneId(null); return; }
          setSelectedPaneId(fallback(current));
          if (selectedPaneId !== null) setAutoSelected(true);
        });
        return () => { cancelled = true; };
      }
    }
    if (snapshot.panes.some((pane) => pane.pane_id === selectedPaneId)) return;
    if (selectedPaneId === null) { if (!missedLink) setSelectedPaneId(fallback(snapshot)); return; }
    const moving = (): boolean => movingPanes.current.has(paneStorageId(selectedMachineId, selectedPaneId));
    if (moving()) return;
    // The combined roster is cached: a newly created pane can be selected before it
    // appears there. Confirm absence against this PC before discarding the selection.
    let cancelled = false;
    void fetchSession(selectedMachineId).then((current) => {
      if (cancelled || moving() || current.panes.some((pane) => pane.pane_id === selectedPaneId)) return;
      const hint = selectionHint.current;
      selectionHint.current = null;
      let heir: string | null;
      if (hint && hint.machine === selectedMachineId && hint.pane === selectedPaneId) {
        const landed = resolveLink(current, { workspace: hint.workspace, workspaceSlug: null, pane: hint.pane });
        if (landed.note) { setHeaderNote(landed.note); onLinkMissRef.current?.(); }
        setNotificationViewTarget(null); setTerminalPeek(null);
        heir = landed.pane ?? fallback(current);
      } else heir = fallback(current);
      // a zoomed tab shows its zoomed pane alone, and the selection is sent on to it (useSelectedLayout): the
      // keyboard is for the pane shown, only if the closed pane actually owned the keyboard
      const typed = heir !== null && displacedKeyboard(selectedMachineId, selectedPaneId) ? paneShownFor(current, heir) : null;
      setSelectedPaneId(typed ?? heir);
      setAutoSelected(true);
      if (typed !== null) {
        keyboardOwner.current = null;
        setCloseHeir({ machine: selectedMachineId, pane: typed });
      }
    }).catch(() => { /* a failed read is not evidence that the pane disappeared */ });
    return () => { cancelled = true; };
  }, [snapshot, selectedPaneId, selectedMachineId, selectedMachine?.state, linkTick, missedLink]);
  useEffect(() => {
    persistSelection(selectedMachineId, selectedPaneId);
    if (selectedPaneId !== null) rememberViewedPane("pc", selectedMachineId, selectedMachineId, selectedPaneId);
  }, [selectedMachineId, selectedPaneId, persistSelection]);
  return { selectedMachineRef, selectTarget, selectTargetRef, picks, takesKeyboard, noPane: missedLink && selectedPaneId === null };
}

export function useSelectPane({ pendingLink, pendingFile, setLinkLanded, selectionHint, selectedPaneId, setSelectedPaneId, setNotificationViewTarget, setTerminalPeek, setAutoSelected, setDrawerOpen, setHeaderNote, onPick }: {
  pendingLink: RefObject<AppLink | null>;
  pendingFile: RefObject<string | null>;
  setLinkLanded: Dispatch<SetStateAction<boolean>>;
  selectionHint: RefObject<SelectionHint>;
  selectedPaneId: string | null;
  setSelectedPaneId: Dispatch<SetStateAction<string | null>>;
  setNotificationViewTarget: Dispatch<SetStateAction<NotificationTarget | null>>;
  setTerminalPeek: Dispatch<SetStateAction<TerminalPeek | null>>;
  setAutoSelected: Dispatch<SetStateAction<boolean>>;
  setDrawerOpen: Dispatch<SetStateAction<boolean>>;
  setHeaderNote: Dispatch<SetStateAction<LinkNote | "copied" | null>>;
  onPick?: (paneId: string, leaves: boolean) => void;
}) {
  const onPickRef = useRef(onPick); onPickRef.current = onPick;
  const shownPane = useRef(selectedPaneId); shownPane.current = selectedPaneId;
  const selectPane = useCallback((paneId: string, focusInput = true) => {
    // as selectTarget: a pick of another pane takes an earlier landing's note away, the pane shown keeps it
    const leaves = paneId !== shownPane.current;
    shownPane.current = paneId;
    if (focusInput) onPickRef.current?.(paneId, leaves);
    else if (leaves) startPaneTiming(null);
    pendingLink.current = null; pendingFile.current = null; setLinkLanded(true);
    selectionHint.current = null;
    setSelectedPaneId(paneId);
    setNotificationViewTarget(null); setTerminalPeek(null);
    if (leaves) setHeaderNote(noteAfterSelection);
    setAutoSelected(!focusInput);
    if (focusInput) setDrawerOpen(false);
  }, []);
  return { selectPane };
}

export function useNotificationTargets({ machinesRef, selectTargetRef, selectionHint, pendingLink, pendingFile, setLinkLanded, linkSince, rosterSeq, setLinkTick, load, onLinkWait, onLanding }: {
  machinesRef: RefObject<Machine[]>;
  selectTargetRef: RefObject<SelectTarget>;
  selectionHint: RefObject<SelectionHint>;
  pendingLink: RefObject<AppLink | null>;
  pendingFile: RefObject<string | null>;
  setLinkLanded: Dispatch<SetStateAction<boolean>>;
  linkSince: RefObject<number>;
  rosterSeq: RefObject<number>;
  setLinkTick: Dispatch<SetStateAction<number>>;
  load: () => Promise<void>;
  onLinkWait?: () => void;
  /** a link or a tapped alert is about to show its place: what lies over the pane gives way to it */
  onLanding?: () => void;
}) {
  const onLinkWaitRef = useRef(onLinkWait); onLinkWaitRef.current = onLinkWait;
  const onLandingRef = useRef(onLanding); onLandingRef.current = onLanding;
  const takeNotificationTarget = useCallback((target: NotificationTarget): void => {
    const show = (machineId: string, paneId: string | null, view?: PaneView): void => {
      onLandingRef.current?.();
      selectTargetRef.current(machineId, paneId, view, true);
    };
    const wait = (link: AppLink, stale: boolean): void => {
      pendingLink.current = link; pendingFile.current = null; setLinkLanded(false);
      linkSince.current = rosterSeq.current;
      setLinkTick((tick) => tick + 1);
      if (stale) void load();
    };
    // a desktop link lands as the address's own link does: its pane once the roster says it is the
    // link's, and until then no pane at all, only its PC, so nothing draws or attaches a pane it may not mean
    if (target.link) {
      const link = target.link;
      const landing = linkLanding(machinesRef.current, link);
      if (landing.kind === "select") { show(link.machine, landing.pane, link.view ?? undefined); return; }
      if (sameLink(pendingLink.current, link)) return;
      show(link.machine, null);
      onLinkWaitRef.current?.();
      wait(link, landing.stale);
      return;
    }
    const landing = notificationLanding(machinesRef.current, target);
    if (landing.kind === "select") {
      show(target.machine_id, target.pane_id, target.view);
      if (target.workspace_id) selectionHint.current = { machine: target.machine_id, pane: target.pane_id, workspace: target.workspace_id };
      return;
    }
    if (sameLink(pendingLink.current, landing.link)) return;
    show(target.machine_id, target.pane_id, target.view);
    wait(landing.link, landing.stale);
  }, [load]);
  const takeNotificationTargetRef = useRef(takeNotificationTarget); takeNotificationTargetRef.current = takeNotificationTarget;
  useEffect(() => onNotificationTarget(takeNotificationTarget), [takeNotificationTarget]);
  return { takeNotificationTarget, takeNotificationTargetRef };
}

export function useSelectedPane({ store, selectedMachineId, snapshot, selectedPaneId }: {
  store: RosterStore;
  selectedMachineId: string;
  snapshot: Machine["snapshot"];
  selectedPaneId: string | null;
}) {
  const pane = snapshot?.panes.find((pane) => pane.pane_id === selectedPaneId) ?? null;
  return { selectedPane: useRosterSelection(store, selectedMachineId, pane) };
}

export function useSelectedLayout({ selectedPane, snapshot, drawerOpen, selectedMachineId, selectedPaneId, setSelectedPaneId, setAutoSelected }: {
  selectedPane: ReturnType<typeof useSelectedPane>["selectedPane"];
  snapshot: Machine["snapshot"];
  drawerOpen: boolean;
  selectedMachineId: string;
  selectedPaneId: string | null;
  setSelectedPaneId: Dispatch<SetStateAction<string | null>>;
  setAutoSelected: Dispatch<SetStateAction<boolean>>;
}) {
  const selectedWorkspace = selectedPane
    ? (snapshot?.workspaces.find((workspace) => workspace.workspace_id === selectedPane.workspace_id) ?? null)
    : null;
  const selectedLayout = snapshot?.layouts.find((layout) => layout.tab_id === selectedPane?.tab_id);
  const presentedPaneId = !drawerOpen && selectedPane && !selectedPane.restore_error
    && (!selectedLayout?.panes.length || selectedLayout.panes.some((pane) => pane.pane_id === selectedPane.pane_id))
    && (!selectedLayout?.zoomed || selectedLayout.focused_pane_id === selectedPane.pane_id)
    ? selectedPane.pane_id : null;
  useLayoutEffect(() => {
    if (selectedLayout?.zoomed && selectedLayout.focused_pane_id !== selectedPaneId
      && snapshot?.panes.some((pane) => pane.pane_id === selectedLayout.focused_pane_id)) {
      setSelectedPaneId(selectedLayout.focused_pane_id);
      setAutoSelected(true);
    }
    // a pick of another pane of a zoomed tab lands on herdr's zoomed one too: herdr shows only it
  }, [selectedMachineId, selectedPaneId, selectedLayout?.zoomed, selectedLayout?.focused_pane_id]);
  return { selectedWorkspace, selectedLayout, presentedPaneId };
}

export function useMachineGone({ machines, pendingLink, pendingFile, pendingCreate, selectedMachineRef, linkSince, selectionSince, rosterSeq, setLinkLanded, setHeaderNote, selectTargetRef, rosterTick, linkTick }: {
  machines: Machine[];
  pendingLink: RefObject<AppLink | null>;
  pendingFile: RefObject<string | null>;
  pendingCreate: RefObject<import("./deepLink.ts").CreateDraft | null>;
  selectedMachineRef: RefObject<string>;
  linkSince: RefObject<number>;
  selectionSince: RefObject<number>;
  rosterSeq: RefObject<number>;
  setLinkLanded: Dispatch<SetStateAction<boolean>>;
  setHeaderNote: Dispatch<SetStateAction<LinkNote | "copied" | null>>;
  selectTargetRef: RefObject<SelectTarget>;
  rosterTick: number;
  linkTick: number;
}) {
  const shown = usePageVisible();
  // when the window's PC shown here, out of the roster, must be back by: counted from the first time the page shows,
  // and not given again by hiding and showing it
  const backBy = useRef<{ machine: string; at: number | null } | null>(null);
  const [giveUp, setGiveUp] = useState(0);
  useEffect(() => {
    const linked = pendingLink.current;
    const machineId = linked ? linked.machine : selectedMachineRef.current;
    const since = linked ? linkSince.current : selectionSince.current;
    if (!machineGone(machines, rosterSeq.current, since, machineId)) { backBy.current = null; return; }
    // A PC the app opens itself (relay/otherPcs.ts) is listed once pairings or the directory are read after a load
    // or visibility return: wait briefly before moving selection back to this PC.
    if (otherPcServer(machineId) !== null) {
      if (backBy.current?.machine !== machineId) backBy.current = { machine: machineId, at: null };
      if (!shown) return;
      backBy.current.at ??= Date.now() + WINDOW_PC_BACK_MS;
      const left = backBy.current.at - Date.now();
      if (left > 0) {
        const timer = setTimeout(() => setGiveUp((count) => count + 1), left);
        return () => clearTimeout(timer);
      }
    }
    backBy.current = null;
    pendingLink.current = null; pendingFile.current = null; pendingCreate.current = null;
    setLinkLanded(true);
    selectTargetRef.current("local", null, undefined, true);
    setHeaderNote("machine-missing");
  }, [machines, rosterTick, linkTick, shown, giveUp]);
}
