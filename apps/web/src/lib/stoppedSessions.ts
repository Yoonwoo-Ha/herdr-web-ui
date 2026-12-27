/**
 * The agents a restart of a PC's runtime stopped (GET /api/sessions/stopped, apps/host/core/stopped-sessions.ts), read
 * again whenever a PC's roster names another runtime (`herdr_lifetime`), and the person's Restore or Not now. Only a PC
 * this device drives is asked: a watching device could not act on the answer. A PC that predates the route offers
 * nothing; one whose read failed offers nothing until it is asked again on its next connection. What is shown is filtered by the roster now: a pane that is gone or has an agent again
 * is not offered, whatever the last answer said; the PC checks again before it starts anything.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { LOCAL_MACHINE, type Machine } from "../../../../packages/protocol/machines.ts";
import type { StoppedSession, StoppedSessionsOutcome, StoppedSessionsRequest } from "../../../../packages/protocol/stopped-sessions.ts";
import { routeMissing } from "@ovis/sdk/host";
import { host } from "../../../../next/bridge/lib/host.ts";
import { tally, usageCounters, useShownCount } from "./usageCounters.ts";

export interface StoppedOnPc {
  machineId: string;
  restart: string;
  sessions: StoppedSession[];
}

type Read = { lifetime: string; restart: string | null; sessions: StoppedSession[] };

/** The PCs asked, each by the runtime its roster names now: a key that changes asks that PC again. */
export function stoppedKeys(machines: readonly Pick<Machine, "id" | "state" | "snapshot">[], drives: (machineId: string) => boolean): Map<string, string> {
  const keys = new Map<string, string>();
  for (const machine of machines) {
    const lifetime = machine.snapshot?.herdr_lifetime;
    if (machine.state === "connected" && lifetime && drives(machine.id)) keys.set(machine.id, lifetime);
  }
  return keys;
}

/** What each PC's answer offers now: under the runtime its roster names, each pane still there with no agent in it. */
export function shownStopped(found: Readonly<Record<string, Read>>, machines: readonly Pick<Machine, "id" | "snapshot">[]): StoppedOnPc[] {
  const shown: StoppedOnPc[] = [];
  for (const machine of machines) {
    const read = found[machine.id];
    const snapshot = machine.snapshot;
    if (read?.restart == null || snapshot == null || snapshot.herdr_lifetime !== read.lifetime) continue;
    const sessions = read.sessions.filter((session) => snapshot.panes.some((pane) => pane.pane_id === session.pane_id && !pane.agent));
    if (sessions.length > 0) shown.push({ machineId: machine.id, restart: read.restart, sessions });
  }
  return shown;
}

export interface StoppedSessionsApi {
  readonly pcs: StoppedOnPc[];
  entry(machineId: string, paneId: string): StoppedSession | null;
  act(machineId: string, action: StoppedSessionsRequest["action"], paneIds: readonly string[]): Promise<StoppedSessionsOutcome>;
  /** opens Earlier sessions for the pane's folder, where the person picks the conversation to reopen */
  openHistory?(machineId: string, paneId: string, agent: string): void;
}

export const StoppedSessionsContext = createContext<StoppedSessionsApi | null>(null);
export const useStoppedSessionsApi = () => useContext(StoppedSessionsContext);

export function useStoppedSessions(machines: readonly Machine[], drives: (machineId: string) => boolean): StoppedSessionsApi {
  const [found, setFound] = useState<Record<string, Read>>({});
  const asked = [...stoppedKeys(machines, drives)].map(([id, lifetime]) => `${id}\u0000${lifetime}`).join("\n");
  // the read under way for each PC, by the runtime it was asked under
  const live = useRef(new Map<string, { lifetime: string; reading: AbortController }>());

  const read = useCallback((machineId: string, lifetime: string) => {
    live.current.get(machineId)?.reading.abort();
    const reading = new AbortController();
    live.current.set(machineId, { lifetime, reading });
    const settle = (answer: Omit<Read, "lifetime">) => {
      if (reading.signal.aborted) return;
      live.current.delete(machineId);
      setFound((before) => ({ ...before, [machineId]: { lifetime, ...answer } }));
    };
    host.workspaces.fetchStoppedSessions(machineId, reading.signal).then(
      (answer) => {
        settle({ restart: answer.restart, sessions: answer.sessions });
        // the PC found the restart a moment ago and waits for its runtime's own resume: asked again once that is over
        if (!reading.signal.aborted && typeof answer.ready_in_ms === "number" && answer.ready_in_ms > 0) {
          const again = window.setTimeout(() => read(machineId, lifetime), Math.min(answer.ready_in_ms, 60_000));
          reading.signal.addEventListener("abort", () => window.clearTimeout(again), { once: true });
          live.current.set(machineId, { lifetime, reading });
        }
      },
      (error: unknown) => {
        // a PC from before the route offers nothing for this runtime; any other failure is asked again on its next connection
        if (routeMissing(error)) settle({ restart: null, sessions: [] });
        else if (!reading.signal.aborted) live.current.delete(machineId);
      },
    );
  }, []);

  useEffect(() => {
    for (const pair of asked === "" ? [] : asked.split("\n")) {
      const [machineId, lifetime] = pair.split("\u0000") as [string, string];
      if (found[machineId]?.lifetime !== lifetime && live.current.get(machineId)?.lifetime !== lifetime) read(machineId, lifetime);
    }
  }, [asked, found, read]);
  useEffect(() => () => {
    for (const { reading } of live.current.values()) reading.abort();
    live.current.clear();
  }, []);

  const pcs = useMemo(() => shownStopped(found, machines), [found, machines]);
  useShownCount("stopped_sessions", pcs.some((pc) => pc.machineId === LOCAL_MACHINE), LOCAL_MACHINE);
  const entry = useCallback((machineId: string, paneId: string) => pcs.find((pc) => pc.machineId === machineId)?.sessions.find((session) => session.pane_id === paneId) ?? null, [pcs]);
  const act = useCallback(async (machineId: string, action: StoppedSessionsRequest["action"], paneIds: readonly string[]) => {
    const pc = pcs.find((candidate) => candidate.machineId === machineId);
    if (pc === undefined) return { results: [] };
    try {
      const outcome = await host.workspaces.restoreStoppedSessions({ restart: pc.restart, action, pane_ids: [...paneIds] }, machineId);
      if (outcome.results.some((result) => result.outcome === "started")) tally(() => usageCounters.paneUse("stopped_restore", machineId));
      return outcome;
    } finally {
      const lifetime = found[machineId]?.lifetime;
      if (lifetime !== undefined) read(machineId, lifetime);
    }
  }, [pcs, found, read]);
  return useMemo(() => ({ pcs, entry, act }), [pcs, entry, act]);
}
