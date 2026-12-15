import { useEffect, useState } from "react";
import type { OwnJoinRequest } from "../../../../packages/protocol/machines.ts";
import { ApiError } from "@ovis/sdk/host";
import { fetchOwnJoins } from "../lib/api.ts";
import type { MachineSessionRegistry } from "../lib/machineSession.ts";
import { ADDED_POLL_MS } from "../lib/useRelay.ts";

/**
 * Local pairing requests with digits for this PC's own window (/api/relay/joins), read every
 * ADDED_POLL_MS while `enabled` and visible. Also read when the page becomes visible, the local
 * socket opens, or `again` changes. A current 404, 405 or 403 other than `locked` stops further reads.
 */
export function useOwnJoins(enabled: boolean, again = 0, machineSessions?: MachineSessionRegistry): readonly OwnJoinRequest[] {
  const [joins, setJoins] = useState<readonly OwnJoinRequest[]>([]);
  useEffect(() => {
    if (!enabled) { setJoins([]); return; }
    let live = true;
    let refused = false;
    let issued = 0;
    let applied = 0;
    const read = (): void => {
      if (refused || document.hidden) return;
      const seq = ++issued;
      fetchOwnJoins().then((next) => {
        if (!live || refused || seq < applied) return;
        applied = seq;
        setJoins(next.filter((join) => join.digits !== undefined));
      }, (error: unknown) => {
        // An older refusal must not shut out a newer read that is still in flight.
        if (!live || seq !== issued) return;
        if (error instanceof ApiError) {
          if (error.status === 403 && error.code === "locked") return;
          if (error.status === 403 || error.status === 404 || error.status === 405) { refused = true; return; }
        }
        console.warn("Ovis: local pairing requests could not be read", error instanceof Error ? error.name : error);
      });
    };
    read();
    const timer = setInterval(read, ADDED_POLL_MS);
    const offOpen = machineSessions?.get("local").socket.onBeforeReplay(read);
    document.addEventListener("visibilitychange", read);
    return () => {
      live = false;
      clearInterval(timer);
      offOpen?.();
      document.removeEventListener("visibilitychange", read);
    };
  }, [enabled, again, machineSessions]);
  return joins;
}
