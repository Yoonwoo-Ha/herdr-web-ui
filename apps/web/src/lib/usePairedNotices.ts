import { useCallback, useState } from "react";
import { markJoinSeen } from "./api.ts";
import { browserStorage } from "../../../../next/bridge/lib/firstHints.ts";
import { hiddenJoins, hideJoin } from "./pairedNotices.ts";
import type { DevicePairedEvent, DeviceRemovedEvent } from "../../../../packages/protocol/machines.ts";

/** `watching`: this window may only watch, so it hides a join for itself instead of marking it seen on the PC. */
export function usePairedNotices(watching = false) {
  const [pairedNotices, setPairedNotices] = useState<readonly DevicePairedEvent[]>([]);
  const [hiddenHere, setHiddenHere] = useState(() => hiddenJoins(browserStorage()));
  const [removedNotices, setRemovedNotices] = useState<readonly DeviceRemovedEvent[]>([]);
  const dismissRemovedNotice = useCallback((event: DeviceRemovedEvent) => setRemovedNotices((list) => list.filter((item) => item.event_id !== event.event_id)), []);
  // seen here is seen in every window of the PC; a watching window may not mark it, so it hides it for itself, for good
  const dismissPairedNotice = useCallback((event: DevicePairedEvent) => {
    setPairedNotices((list) => list.filter((item) => item.event_id !== event.event_id));
    if (watching) { setHiddenHere(hideJoin(browserStorage(), event.event_id)); return; }
    markJoinSeen(event.event_id).catch((error: unknown) => console.warn("Ovis: the join could not be marked seen on the PC", error instanceof Error ? error.message : error));
  }, [watching]);
  return {
    pairedNotices: pairedNotices.filter((event) => !hiddenHere.has(event.event_id)),
    setPairedNotices,
    dismissPairedNotice,
    removedNotices,
    setRemovedNotices,
    dismissRemovedNotice,
  };
}
