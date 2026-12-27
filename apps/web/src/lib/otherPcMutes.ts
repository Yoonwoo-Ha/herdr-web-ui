/**
 * The mutes of the account's other PCs (lib/relay/otherPcs.ts). Each such PC sends the alerts of its own panes, so a
 * mute of one of them is saved in that PC's list, not in the page PC's (lib/paneMutes.ts). Each list is known as that PC
 * last told it; from a PC too old to keep one there is none, and its rows offer no mute.
 */
import { machinePath, paneStorageId, type Machine } from "../../../../packages/protocol/machines.ts";
import { parsePreferencesConflict, type PreferencesPut, type SharedPreferences } from "../../../../packages/protocol/preferences.ts";
import { apiFetch } from "../../../../next/bridge/lib/host.ts";
import { currentPaneMutes, prunePaneMutes, setPaneMutes, subscribePaneMutes, togglePaneMute } from "./paneMutes.ts";
import { otherPcServer } from "./relay/otherPcs.ts";

type Told = Pick<SharedPreferences, "revision" | "muted_panes">;
const told = new Map<string, Told>();
const listeners = new Set<() => void>();
/** each PC's changes go one after another: the next starts from the list the one before it left */
const changing = new Map<string, Promise<void>>();
let shown: { readonly own: readonly string[] | null; readonly all: readonly string[] } | null = null;

/** What the PC of the row `machineId` says of its shared preferences now. */
export function otherPcMutesTold(machineId: string, preferences: Told): void {
  told.set(machineId, { revision: preferences.revision, muted_panes: preferences.muted_panes });
  shown = null;
  for (const listener of [...listeners]) listener();
}

const listOf = (machineId: string): readonly string[] | null => (otherPcServer(machineId) === null ? currentPaneMutes() : told.get(machineId)?.muted_panes) ?? null;
/** a mute of another PC's pane that an earlier page saved on its own PC, where it kept nothing quiet */
const misplaced = (key: string): boolean => key.startsWith("remote:shell-pc-");

/** Every muted pane in sight, keyed as this page names them (paneStorageId). */
export function shownPaneMutes(): readonly string[] {
  const own = currentPaneMutes();
  if (shown?.own !== own || shown === null) {
    const others = [...told].flatMap(([id, { muted_panes }]) => (muted_panes ?? []).filter((key) => !key.startsWith("remote:")).map((paneId) => paneStorageId(id, paneId)));
    shown = { own, all: [...(own ?? []).filter((key) => !misplaced(key)), ...others] };
  }
  return shown.all;
}

export function subscribeShownPaneMutes(listener: () => void): () => void {
  const stop = subscribePaneMutes(listener);
  listeners.add(listener);
  return () => { stop(); listeners.delete(listener); };
}

/** Whether a mute of a pane on `machine` can be saved: `null` where its PC keeps none, false while it takes no change from here. */
export function muteOffered(machine: Pick<Machine, "id" | "state" | "view_only">, watching: boolean): boolean | null {
  if (listOf(machine.id) === null) return null;
  return otherPcServer(machine.id) === null ? !watching : machine.view_only !== true && machine.state === "connected";
}

/** Mutes the pane, or takes its mute off, on the PC that sends its alerts. */
export function togglePaneAlerts(machineId: string, paneId: string, machines: readonly Machine[]): Promise<void> {
  const muted = listOf(machineId);
  if (muted === null) return Promise.resolve();
  if (otherPcServer(machineId) === null) {
    setPaneMutes(togglePaneMute(prunePaneMutes(muted.filter((key) => !misplaced(key)), machines), paneStorageId(machineId, paneId)));
    return Promise.resolve();
  }
  const mute = !muted.includes(paneId);
  const next = (changing.get(machineId) ?? Promise.resolve()).then(() => save(machineId, (keys) => {
    // nothing else leaves the list: that PC keeps it in step with its panes, and this page's roster can be older than it
    const kept = keys.filter((key) => key !== paneId);
    return mute ? [...kept, paneId] : kept;
  })).catch((error: unknown) => { console.warn("Ovis: the other PC did not save the mute", error instanceof Error ? error.message : error); });
  changing.set(machineId, next);
  return next;
}

async function save(machineId: string, change: (keys: readonly string[]) => string[]): Promise<void> {
  const url = machinePath(machineId, "preferences");
  for (let tries = 0; tries < 3; tries += 1) {
    const from = told.get(machineId);
    if (from?.muted_panes === undefined) return;
    const body: PreferencesPut = { settings: {}, muted_panes: change(from.muted_panes), expected_revision: from.revision };
    const response = await apiFetch(url, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (response.ok) {
      const saved = (await response.json()) as SharedPreferences;
      // its event of a later change can be here before this answer
      if (saved.revision > (told.get(machineId)?.revision ?? -1)) otherPcMutesTold(machineId, saved);
      return;
    }
    const conflict = response.status === 409 ? parsePreferencesConflict(await response.json().catch(() => null)) : null;
    if (conflict === null) throw new Error(`${url} failed (${response.status})`);
    otherPcMutesTold(machineId, conflict.current);
  }
  throw new Error(`${url} kept changing`);
}

/** For a PC whose roster is read, not streamed: its events, which tell the list, do not come. */
export async function readOtherPcMutes(machineId: string): Promise<void> {
  const before = told.get(machineId);
  try {
    const response = await apiFetch(machinePath(machineId, "preferences"));
    if (!response.ok) return;
    const read = (await response.json()) as SharedPreferences;
    // what was told while the read was out is newer
    if (told.get(machineId) === before && read.revision !== before?.revision) otherPcMutesTold(machineId, read);
  } catch { /* its rows offer no mute until it answers */ }
}
