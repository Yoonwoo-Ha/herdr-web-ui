import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode, type SetStateAction } from "react";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { AgentInfo, HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { isDagViewerPane } from "./dagPane.ts";

/**
 * Structural equality for JSON-shaped roster/health records (plain objects, arrays, primitives,
 * treating omitted and `undefined` object fields as equal without allocating `JSON.stringify`).
 */
export function sameData(a: unknown, b: unknown, except?: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    return typeof a === "number" && typeof b === "number" && Number.isNaN(a) && Number.isNaN(b);
  }
  const aIsArray = Array.isArray(a);
  if (aIsArray !== Array.isArray(b)) return false;
  if (aIsArray) {
    const arrA = a as readonly unknown[];
    const arrB = b as readonly unknown[];
    if (arrA.length !== arrB.length) return false;
    for (let i = 0; i < arrA.length; i += 1) {
      if (!sameData(arrA[i], arrB[i])) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  let countA = 0;
  for (const key in objA) {
    if (except?.has(key) || !Object.prototype.hasOwnProperty.call(objA, key)) continue;
    const valA = objA[key];
    if (valA === undefined) continue;
    countA += 1;
    if (!Object.prototype.hasOwnProperty.call(objB, key) || !Object.prototype.propertyIsEnumerable.call(objB, key)) return false;
    if (!sameData(valA, objB[key])) return false;
  }
  let countB = 0;
  for (const key in objB) {
    if (except?.has(key) || !Object.prototype.hasOwnProperty.call(objB, key)) continue;
    if (objB[key] !== undefined) countB += 1;
  }
  return countA === countB;
}

const MACHINE_CONTENT = new Set(["snapshot"]);
const SNAPSHOT_CONTENT = new Set(["panes", "agents", "tabs", "workspaces"]);
const ROLLUP = new Set(["agent_status"]);
const DETAILS = new Set([
  "agent_status", "title", "terminal_title", "terminal_title_stripped", "revision",
  "changed_at", "replied_at", "core_status_time", "finish_id", "background_tasks", "background_wait", "turn_failed",
  "plan", "context", "copilot_processing", "agent_progress", "agent_kind", "agent_message", "state_change_seq",
]);
/** Per-pane display fields that never affect activity/waiting/badge state across the roster. */
const VOLATILE_DETAILS = new Set([
  "terminal_title", "terminal_title_stripped", "revision",
  "background_tasks", "plan", "context", "agent_progress", "agent_kind", "agent_message",
]);

function sameRollups<T>(before: T[], after: T[]): boolean {
  return before === after || (before.length === after.length && before.every((row, i) => sameData(row, after[i], ROLLUP)));
}

type Listener = () => void;
const NOOP_SUBSCRIBE = (_listener: Listener) => () => {};
const ZERO = () => 0;
const address = (machine: string, pane: string) => JSON.stringify([machine, pane]);

/** One authoritative roster for event replay, with separate subscriptions to layout and pane details. */
export class RosterStore {
  roster: Machine[] = [];
  others: readonly Machine[] = [];
  private readonly listeners = new Set<Listener>();
  private readonly attentionListeners = new Set<Listener>();
  private readonly watching = new Map<string, Set<Listener>>();
  private readonly snapshots = new Map<string, SessionSnapshot>();
  private readonly panes = new Map<string, HerdrPane>();
  private readonly agents = new Map<string, AgentInfo>();
  private readonly changed = new Map<string, number>();
  private shape = 0;
  private attention = 0;
  private revision = 0;

  constructor(others?: readonly Machine[]) {
    if (others) this.setOthers(others);
  }

  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  subscribeAttention = (listener: Listener) => {
    this.attentionListeners.add(listener);
    return () => { this.attentionListeners.delete(listener); };
  };
  structure = () => this.shape;
  attentionVersion = () => this.attention;
  version = () => this.revision;

  watchKey(key: string, listener: Listener) {
    const set = this.watching.get(key) ?? new Set();
    set.add(listener);
    this.watching.set(key, set);
    return () => {
      const current = this.watching.get(key);
      current?.delete(listener);
      if (!current?.size) this.watching.delete(key);
    };
  }

  watch(keys: readonly string[], listener: Listener) {
    for (const key of keys) {
      const set = this.watching.get(key) ?? new Set();
      set.add(listener);
      this.watching.set(key, set);
    }
    return () => {
      for (const key of keys) {
        const set = this.watching.get(key);
        set?.delete(listener);
        if (!set?.size) this.watching.delete(key);
      }
    };
  }

  lastChangeKey(key: string): number {
    return Math.max(this.changed.get(key) ?? 0, this.shape);
  }

  lastChange(keys: readonly string[]): number {
    return keys.reduce((latest, key) => Math.max(latest, this.changed.get(key) ?? 0), this.shape);
  }

  pane(id: string, pane: HerdrPane): HerdrPane { return this.panes.get(address(id, pane.pane_id)) ?? pane; }
  agent(id: string, agent: AgentInfo): AgentInfo { return this.agents.get(address(id, agent.pane_id)) ?? agent; }
  snapshot(id: string) { return this.snapshots.get(id); }

  machines(list: readonly Machine[]): Machine[] {
    return list.map((m) => {
      const snapshot = this.snapshot(m.id);
      return !snapshot || snapshot === m.snapshot ? m : { ...m, snapshot };
    });
  }

  setMachines = (action: SetStateAction<Machine[]>) => {
    const next = typeof action === "function" ? action(this.roster) : action;
    if (next !== this.roster) this.publish("roster", next);
  };

  setOthers(next: readonly Machine[]) {
    if (next !== this.others) this.publish("others", [...next]);
  }

  private publish(source: "roster" | "others", next: Machine[]) {
    const before = this[source];
    let structural = before.length !== next.length;
    let attentionChanged = structural;
    const updates = new Set<string>();
    const rows = next.map((machine, i) => {
      const previous = before[i];
      if (machine === previous || (previous?.snapshot === null && sameData(previous, machine))) return previous;
      const old = previous?.snapshot;
      const snapshot = machine.snapshot;
      if (!old || !snapshot || !sameData(previous, machine, MACHINE_CONTENT)
        || !sameData(old, snapshot, SNAPSHOT_CONTENT) || !sameRollups(old.tabs, snapshot.tabs)
        || !sameRollups(old.workspaces, snapshot.workspaces) || old.panes.length !== snapshot.panes.length
        || old.agents.length !== snapshot.agents.length) {
        structural = true;
        return machine;
      }
      function share<T extends HerdrPane | AgentInfo>(was: T[], now: T[]): T[] {
        if (was === now) return was;
        return now.map((row, index) => {
          const prior = was[index]!;
          if (sameData(prior, row)) return prior;
          if (!sameData(prior, row, DETAILS) || isDagViewerPane(prior) !== isDagViewerPane(row)) structural = true;
          if (!sameData(prior, row, VOLATILE_DETAILS)) attentionChanged = true;
          updates.add(address(machine.id, row.pane_id));
          return row;
        });
      }
      const panes = share(old.panes, snapshot.panes);
      const agents = share(old.agents, snapshot.agents);
      return { ...machine, snapshot: { ...snapshot, panes, agents } };
    });
    this[source] = rows;
    this.revision++;
    if (structural) {
      attentionChanged = true;
      this.shape = this.revision;
      this.changed.clear();
      this.snapshots.clear();
      this.panes.clear();
      this.agents.clear();
    }
    if (attentionChanged) this.attention = this.revision;
    for (const { id, snapshot } of structural ? [...this.roster, ...this.others] : rows) {
      if (!snapshot || this.snapshots.get(id) === snapshot) continue;
      this.snapshots.set(id, snapshot);
      for (const pane of snapshot.panes) this.panes.set(address(id, pane.pane_id), pane);
      for (const agent of snapshot.agents) this.agents.set(address(id, agent.pane_id), agent);
    }
    for (const key of updates) this.changed.set(key, this.revision);
    for (const listener of this.listeners) listener();
    if (attentionChanged) for (const listener of this.attentionListeners) listener();
    for (const key of updates) for (const listener of this.watching.get(key) ?? []) listener();
  }
}

export const RosterContext = createContext(new RosterStore());
export const useRosterStore = () => useContext(RosterContext);

export function useRosterPanes(id: string, panes: readonly HerdrPane[]): readonly HerdrPane[] {
  const store = useRosterStore();
  const source = useMemo(() => {
    const keys = panes.map((pane) => address(id, pane.pane_id));
    return {
      subscribe: (listener: Listener) => store.watch(keys, listener),
      read: () => store.lastChange(keys),
    };
  }, [store, id, panes]);
  useSyncExternalStore(source.subscribe, source.read, source.read);
  return panes.map((pane) => store.pane(id, pane));
}

export function useRosterPane(id: string, pane: HerdrPane, watching = true): HerdrPane {
  const store = useRosterStore();
  const paneId = pane.pane_id;
  const source = useMemo(() => {
    if (!watching) return { subscribe: NOOP_SUBSCRIBE, read: ZERO };
    const key = address(id, paneId);
    return {
      subscribe: (listener: Listener) => store.watchKey(key, listener),
      read: () => store.lastChangeKey(key),
    };
  }, [store, id, paneId, watching]);
  useSyncExternalStore(source.subscribe, source.read, source.read);
  return store.pane(id, pane);
}

export function useRosterOptionalPane(id: string, pane: HerdrPane | null, watching = true): HerdrPane | null {
  const store = useRosterStore();
  const paneId = pane?.pane_id ?? null;
  const source = useMemo(() => {
    if (!watching || paneId === null) return { subscribe: NOOP_SUBSCRIBE, read: ZERO };
    const key = address(id, paneId);
    return {
      subscribe: (listener: Listener) => store.watchKey(key, listener),
      read: () => store.lastChangeKey(key),
    };
  }, [store, id, paneId, watching]);
  useSyncExternalStore(source.subscribe, source.read, source.read);
  return pane === null ? null : store.pane(id, pane);
}

/** App's content key must follow the displayed finish, not every title or status change. */
export function useRosterSelection(store: RosterStore, id: string, pane: HerdrPane | null) {
  const paneId = pane?.pane_id ?? null;
  const subscribe = useMemo(() => {
    if (paneId === null) return NOOP_SUBSCRIBE;
    const key = address(id, paneId);
    return (listener: Listener) => store.watchKey(key, listener);
  }, [store, id, paneId]);
  const current = () => pane && store.pane(id, pane);
  const finish = () => current()?.finish_id;
  useSyncExternalStore(subscribe, finish, finish);
  return current();
}

export function RosterPane({ machineId, pane, watching = true, children }: { machineId: string; pane: HerdrPane; watching?: boolean; children: (pane: HerdrPane) => ReactNode }) {
  return children(useRosterPane(machineId, pane, watching));
}

export function RosterPanes({ machineId, panes, children }: { machineId: string; panes: readonly HerdrPane[]; children: (panes: readonly HerdrPane[]) => ReactNode }) {
  return children(useRosterPanes(machineId, panes));
}

export function useRosterMachines(list: readonly Machine[], enabled = true, mode: "all" | "attention" = "all"): Machine[] {
  const store = useRosterStore();
  const subscribe = !enabled ? NOOP_SUBSCRIBE : mode === "attention" ? store.subscribeAttention : store.subscribe;
  const read = !enabled ? ZERO : mode === "attention" ? store.attentionVersion : store.version;
  const version = useSyncExternalStore(subscribe, read, read);
  return useMemo(() => store.machines(list), [store, list, version]);
}

export function useRosterSnapshot<T extends SessionSnapshot | null>(id: string, snapshot: T, enabled: boolean): T {
  const store = useRosterStore();
  const subscribe = enabled ? store.subscribe : NOOP_SUBSCRIBE;
  const read = () => enabled && snapshot ? store.snapshot(id) ?? snapshot : snapshot;
  return useSyncExternalStore(subscribe, read, read) as T;
}
