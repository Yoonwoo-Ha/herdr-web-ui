/**
 * A read that fails counts as none working: the app must never
 * hold the computer awake on a count nobody can confirm.
 */
import { renameSync, rmSync, writeFileSync } from "node:fs";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";

export const DESKTOP_ACTIVITY_FILE = "desktop-activity.json";

const SETTLE_MS = 1_000;
const REFRESH_MS = 60_000;

export interface DesktopActivityCounts {
  readonly working: number;
  readonly blocked: number;
}

export function blockedPanes(panes: readonly Pick<HerdrPane, "agent_status">[]): number {
  return panes.filter((pane) => pane.agent_status === "blocked").length;
}

export function busyPanes(panes: readonly Pick<HerdrPane, "agent_status" | "background_tasks" | "background_wait">[]): number {
  return panes.filter((pane) => pane.agent_status === "working" || pane.background_wait === true || (pane.background_tasks ?? 0) > 0).length;
}

export function desktopActivityCounts(panes: readonly Pick<HerdrPane, "agent_status" | "background_tasks" | "background_wait">[]): DesktopActivityCounts {
  return { working: busyPanes(panes), blocked: blockedPanes(panes) };
}

export interface DesktopActivity {
  changed(): void;
  refresh(): Promise<void>;
  stop(): void;
}

export function trackDesktopActivity({ path, counts }: { path: string; counts: () => Promise<DesktopActivityCounts> }): DesktopActivity {
  let written: DesktopActivityCounts | null = null;
  let soon: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let reading: Promise<void> | null = null;
  let again = false;
  const remove = (): void => {
    try { rmSync(path, { force: true }); }
    catch (error) { console.warn(`desktop activity: ${path} could not be removed (${error instanceof Error ? error.message : String(error)})`); }
  };
  remove();
  const readOnce = async (): Promise<void> => {
    let next: DesktopActivityCounts;
    try { next = await counts(); }
    catch (error) {
      console.warn(`desktop activity: the panes could not be read (${error instanceof Error ? error.message : String(error)})`);
      next = { working: 0, blocked: 0 };
    }
    if (stopped || (written !== null && next.working === written.working && next.blocked === written.blocked)) return;
    try {
      const temporary = `${path}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify({ working: next.working, blocked: next.blocked }));
      renameSync(temporary, path);
      written = next;
    } catch (error) {
      console.warn(`desktop activity: ${path} could not be written (${error instanceof Error ? error.message : String(error)})`);
    }
  };
  const refresh = (): Promise<void> => {
    if (reading !== null) {
      again = true;
      return reading;
    }
    reading = (async () => {
      do {
        again = false;
        await readOnce();
      } while (again && !stopped);
    })().finally(() => { reading = null; });
    return reading;
  };
  const every = setInterval(() => void refresh(), REFRESH_MS);
  every.unref?.();
  const changed = (): void => {
    if (soon !== null || stopped) return;
    soon = setTimeout(() => { soon = null; void refresh(); }, SETTLE_MS);
    soon.unref?.();
  };
  changed();
  return {
    changed,
    refresh,
    stop() {
      stopped = true;
      clearInterval(every);
      if (soon !== null) clearTimeout(soon);
      remove();
    },
  };
}
