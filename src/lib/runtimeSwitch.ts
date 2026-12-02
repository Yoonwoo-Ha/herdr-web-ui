/**
 * Each ask is bounded too, so one request that never settles cannot hold the deadline off.
 */
import type { RuntimeName } from "../../shared/machines.ts";

export interface FollowRestartOptions {
  from: string | null;
  boot: () => Promise<{ id: string | null; accepted: boolean } | null>;
  onBack: () => void;
  onTimeout: (reachable: boolean) => void;
  pollMs?: number;
  waitMs?: number;
  askMs?: number;
  now?: () => number;
  schedule?: (run: () => void, ms: number) => void;
  limit?: (ms: number) => Promise<null>;
}

export const RESTART_POLL_MS = 1000;
export const RESTART_WAIT_MS = 90_000;
const RESTART_ASK_MS = 5000;

export function followRestart(options: FollowRestartOptions): void {
  const now = options.now ?? Date.now;
  const schedule = options.schedule ?? ((run, ms) => { setTimeout(run, ms); });
  const limit = options.limit ?? ((ms) => new Promise<null>((resolve) => { setTimeout(() => resolve(null), ms); }));
  const deadline = now() + (options.waitMs ?? RESTART_WAIT_MS);
  let reachable = false;
  const ask = async (): Promise<void> => {
    const remaining = deadline - now();
    // A zero-timeout probe at the deadline would report an outage even if every real probe answered.
    if (remaining <= 0) { options.onTimeout(reachable); return; }
    const askMs = options.askMs ?? RESTART_ASK_MS;
    const bound = Math.min(askMs, remaining);
    const answer = await Promise.race([options.boot().then((boot) => ({ boot }), () => ({ boot: null })), limit(bound)]);
    const boot = answer?.boot ?? null;
    if (boot !== null && boot.id !== null && boot.id !== options.from && boot.accepted) { options.onBack(); return; }
    // an ask the deadline cut short of its own time tells nothing: the last whole one stands
    if (answer !== null || bound === askMs) reachable = boot !== null;
    const left = deadline - now();
    if (left <= 0) { options.onTimeout(reachable); return; }
    schedule(() => void ask(), Math.min(options.pollMs ?? RESTART_POLL_MS, left));
  };
  void ask();
}

export type RestartState = { to: RuntimeName; phase: "waiting" | "not-confirmed" | "unreachable" } | null;

let state: RestartState = null;
const listeners = new Set<() => void>();
const set = (next: RestartState) => { state = next; for (const listener of listeners) listener(); };

export function restartState(): RestartState {
  return state;
}

export function subscribeRestart(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function awaitRestart(to: RuntimeName, options: Omit<FollowRestartOptions, "onTimeout">): void {
  set({ to, phase: "waiting" });
  followRestart({
    ...options,
    onBack: () => { set(null); options.onBack(); },
    onTimeout: (reachable) => set({ to, phase: reachable ? "not-confirmed" : "unreachable" }),
  });
}
