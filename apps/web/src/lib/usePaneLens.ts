import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type Dispatch, type SetStateAction } from "react";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import { loadChatView } from "../components/chatViewLoader.ts";
import { prefetchPaneConversation } from "./api.ts";
import { PaneLenses } from "./paneLens.ts";
import { paneLifetimes } from "./paneLifetime.ts";
import { clearViewStorageCache, readStoredView, writeStoredView } from "./viewStorageCache.ts";
import type { PaneView } from "./actions.ts";
import { notificationViewForPane, type NotificationTarget } from "../../../../next/bridge/lib/notificationTarget.ts";
import type { TerminalPeek } from "./terminalPeek.ts";
import { HISTORY_PROMPTS } from "./settings.ts";
import type { Settings } from "./settings-model.ts";
import type { TelemetryViewSource } from "../../../../packages/protocol/telemetry.ts";
import { tally, usageCounters, type UsageCounters } from "./usageCounters.ts";

/**
 * The lens a pane opens in: the one picked for it by hand, remembered per pane, else its default
 * (lib/paneLens.ts), kept for the page once the pane is known so an agent starting or exiting in
 * it does not switch the lens under the user. A PC whose herdr has no terminal attach and no
 * mirror either (an older Windows bridge) always opens its chat: its terminal lens is only a
 * notice, so a remembered choice there is not worth keeping. A mirrored PC counts as having a
 * terminal.
 */
/**
 * Whose a lens is in this page: the pane under the herdr its PC is drawn under (lib/paneLifetime.ts),
 * so a pane ID a new herdr gave out again keeps no lens picked or settled for the last one's pane.
 */
export function lensOwner(machineId: string, paneId: string): string {
  const lifetime = paneLifetimes.generation(machineId);
  const pane = paneStorageId(machineId, paneId);
  return typeof lifetime === "string" ? `${lifetime}\u0000${pane}` : pane;
}

/** `hasAgent`: herdr leaves `agent` out for a shell, so callers compare with `!= null`; `keep` false only asks (a press, not a pick); `chat`: a Collie, which opens in Chat until a view is picked for it */
export function storedView(lenses: PaneLenses, picks: ReadonlyMap<string, PaneView>, paneId: string, machineId: string, hasAgent: boolean | null, terminalAttach: boolean, chat = false, keep = true): PaneView {
  if (!terminalAttach) return "chat";
  const key = lensOwner(machineId, paneId);
  const picked = picks.get(key);
  if (picked !== undefined) return picked;
  const stored = readStoredView(machineId, paneId);
  if (stored !== null) return stored;
  const coarse = window.matchMedia?.("(pointer: coarse)").matches === true;
  return keep ? lenses.of(key, hasAgent, coarse, chat) : lenses.peek(key, hasAgent, coarse, chat);
}

export function usePaneLensState() {
  const [lens, setLens] = useState<{ key: string; view: PaneView }>({ key: "", view: "terminal" });
  const [viewPicks, setViewPicks] = useState<ReadonlyMap<string, PaneView>>(() => new Map());
  return { lens, setLens, viewPicks, setViewPicks };
}

export function usePaneLens({ settings, selectedPaneId, selectedMachineId, selectedPane, selectedAgent, terminalAttach, attachOn, collieAt, notificationViewTarget, setNotificationViewTarget, lens, setLens, viewPicks, terminalPeek, setTerminalPeek }: {
  settings: Settings;
  selectedPaneId: string | null;
  selectedMachineId: string;
  selectedPane: HerdrPane | null;
  selectedAgent: HerdrPane["agent"] | null;
  terminalAttach: boolean;
  attachOn: (machineId: string) => boolean;
  collieAt: (machineId: string, paneId: string) => boolean;
  notificationViewTarget: NotificationTarget | null;
  setNotificationViewTarget: Dispatch<SetStateAction<NotificationTarget | null>>;
  lens: { key: string; view: PaneView };
  setLens: Dispatch<SetStateAction<{ key: string; view: PaneView }>>;
  viewPicks: ReadonlyMap<string, PaneView>;
  terminalPeek: TerminalPeek | null;
  setTerminalPeek: Dispatch<SetStateAction<TerminalPeek | null>>;
}) {
  // the lens follows the selected pane: each pane remembers its own. It is derived directly in
  // the render that selects the pane, not in an effect or via setState-during-render: the pane's
  // terminal attaches in that render's layout effect, and deriving avoids a discarded double render.
  const prevDefaultView = useRef(settings.defaultView);
  const lenses = useMemo(() => {
    if (prevDefaultView.current !== settings.defaultView) {
      prevDefaultView.current = settings.defaultView;
      clearViewStorageCache();
    }
    return new PaneLenses(settings.defaultView);
  }, [settings.defaultView]);
  const lifetime = useSyncExternalStore(paneLifetimes.subscribe, () => paneLifetimes.generation(selectedMachineId));
  const lensKey = JSON.stringify([selectedPaneId, selectedMachineId, lifetime ?? null, selectedPane !== null, selectedAgent !== null, terminalAttach, settings.defaultView]);
  // a link's or an alert's lens was for the pane it named under the herdr then: a pane ID another
  // herdr gave out again is not that pane, so the lens it named goes with that herdr
  const drawnUnder = useRef({ machineId: selectedMachineId, lifetime });
  const replaced = drawnUnder.current.machineId === selectedMachineId && typeof drawnUnder.current.lifetime === "string"
    && typeof lifetime === "string" && drawnUnder.current.lifetime !== lifetime;
  useEffect(() => {
    if (replaced) setNotificationViewTarget(null);
    if (drawnUnder.current.machineId !== selectedMachineId || typeof lifetime === "string") drawnUnder.current = { machineId: selectedMachineId, lifetime };
  }, [replaced, selectedMachineId, lifetime, setNotificationViewTarget]);
  const notificationView = replaced ? null : notificationViewForPane(notificationViewTarget, selectedMachineId, selectedPaneId);
  let view = lens.view;
  if (lens.key !== lensKey) {
    if (selectedPaneId !== null) view = storedView(lenses, viewPicks, selectedPaneId, selectedMachineId, selectedPane ? selectedAgent !== null : null, terminalAttach, collieAt(selectedMachineId, selectedPaneId));
    setLens({ key: lensKey, view });
    if (terminalPeek !== null) setTerminalPeek(null);
  }
  // the link or the alert whose view this pane has been drawn in: its chat stays while the pane reads no agent (one read
  // can miss it, as while Codex starts a turn), as a chat picked by hand does (#755). A link to a shell opens its terminal,
  // and so does the shell of another terminal that was given the pane's ID
  const followed = useRef<{ target: NotificationTarget | null; terminalId: string } | null>(null);
  if (notificationView !== null && (notificationView !== "chat" || selectedPane === null || selectedAgent !== null
    || (followed.current?.target === notificationViewTarget && followed.current.terminalId === selectedPane.terminal_id))) {
    view = notificationView;
    if (selectedPane !== null) followed.current = { target: notificationViewTarget, terminalId: selectedPane.terminal_id };
  }
  const pressDepsRef = useRef({ lenses, viewPicks, attachOn, collieAt });
  pressDepsRef.current = { lenses, viewPicks, attachOn, collieAt };
  const pressPane = useCallback((machineId: string, paneId: string): void => {
    const { lenses: currentLenses, viewPicks: currentPicks, attachOn: currentAttachOn, collieAt: currentCollieAt } = pressDepsRef.current;
    if (storedView(currentLenses, currentPicks, paneId, machineId, true, currentAttachOn(machineId), currentCollieAt(machineId, paneId), false) === "chat") {
      prefetchPaneConversation(paneId, machineId, HISTORY_PROMPTS);
    }
  }, []);
  return { lenses, view, pressPane };
}

export function usePaneViewPicks({ setViewPicks, setNotificationViewTarget, setTerminalPeek, setLens, setAutoSelected, selectedPaneId, selectedMachineId, view, agentOf, onPicked, counters = usageCounters }: {
  setViewPicks: Dispatch<SetStateAction<ReadonlyMap<string, PaneView>>>;
  setNotificationViewTarget: Dispatch<SetStateAction<NotificationTarget | null>>;
  setTerminalPeek: Dispatch<SetStateAction<TerminalPeek | null>>;
  setLens: Dispatch<SetStateAction<{ key: string; view: PaneView }>>;
  setAutoSelected: Dispatch<SetStateAction<boolean>>;
  selectedPaneId: string | null;
  selectedMachineId: string;
  view: PaneView;
  agentOf: (machineId: string, paneId: string) => string | null | undefined;
  onPicked?: (machineId: string, paneId: string) => void;
  counters?: Pick<UsageCounters, "viewSwitch">;
}) {
  const agentOfRef = useRef(agentOf);
  agentOfRef.current = agentOf;
  const onPickedRef = useRef(onPicked);
  onPickedRef.current = onPicked;
  const remember = useCallback((machineId: string, paneId: string, next: PaneView) => {
    const key = lensOwner(machineId, paneId);
    setViewPicks((current) => current.get(key) === next ? current : new Map(current).set(key, next));
    writeStoredView(machineId, paneId, next);
    onPickedRef.current?.(machineId, paneId);
  }, []);

  const pickView = useCallback((machineId: string, paneId: string, next: PaneView, source: TelemetryViewSource | null) => {
    if (next === "chat" && source !== null) {
      loadChatView();
      prefetchPaneConversation(paneId, machineId, HISTORY_PROMPTS);
    }
    tally(() => counters.viewSwitch(next, agentOfRef.current(machineId, paneId), source, machineId));
    remember(machineId, paneId, next);
  }, [counters, remember]);

  const setView = useCallback(
    (next: PaneView, source: TelemetryViewSource | null) => {
      setNotificationViewTarget(null); setTerminalPeek(null);
      setLens((current) => ({ ...current, view: next }));
      setAutoSelected(false);
      if (selectedPaneId === null) return;
      if (next === view) remember(selectedMachineId, selectedPaneId, next);
      else pickView(selectedMachineId, selectedPaneId, next, source);
    },
    [pickView, selectedPaneId, selectedMachineId, remember, view],
  );
  return { pickView, setView };
}
