import type { Host } from "../../../next/server/index.ts";
import { sidebarPinKey } from "../../../packages/protocol/attention.ts";
import { LOCAL_MACHINE } from "../../../packages/protocol/machines.ts";
import { type PreferencesChange, type SharedPreferences, sharedPreferencesBody } from "../../../packages/protocol/preferences.ts";

type Pins = NonNullable<Host["pins"]>;
type Pin = ReturnType<Pins["all"]>[number];
interface Kept { get(): SharedPreferences; set(change: PreferencesChange): unknown }

const WORKSPACE = "workspace:";
/** As today's list names them (apps/web/src/lib/sidebarPins.ts). */
const keyOf = ({ kind, id, pc = LOCAL_MACHINE }: Pin): string => sidebarPinKey(pc, kind === "workspace" ? WORKSPACE + id : id);

function pinOf(key: string): Pin | null {
  const at = key.indexOf(":"), pc = key.slice(0, at), rest = key.slice(at + 1), workspace = rest.startsWith(WORKSPACE), id = workspace ? rest.slice(WORKSPACE.length) : rest;
  return at < 1 || id === "" ? null : { ...pc !== LOCAL_MACHINE && { pc }, kind: workspace ? "workspace" : "pane", id };
}

/** The pins that today's list keeps for all devices, for the new client (next/). */
export function nextPins(kept: Kept): Pins {
  const now = (): readonly string[] => kept.get().pins ?? [];
  const all = (): Pin[] => {
    const { agentLocks, lockedAgents } = kept.get().settings, locked: readonly unknown[] = agentLocks === true && Array.isArray(lockedAgents) ? lockedAgents : [];
    return now().flatMap((key) => { const pin = pinOf(key); /* that of another PC could be ended there all the same, by who opens that one */ return pin ? { ...pin, ...pin.pc === undefined && locked.includes(key) && { locked: true } } : []; });
  };
  return {
    all,
    pin(pin, on, gone, ahead) {
      const key = keyOf(pin), before = now(), stays = (one: string): boolean => { const other = pinOf(one); return one === key || !other || !gone(other); }, others = before.filter(stays);
      // as today's list, which does not offer it: this page had not heard of the lock yet
      if (!on && all().some((one) => one.locked && keyOf(one) === key)) throw new Error("This agent is locked in the list of agents");
      const rest = before.filter((one) => one !== key), at = ahead ? rest.indexOf(keyOf(ahead)) : rest.length;
      // somebody took it, or the one it is to stand before, away meanwhile. One that is only gone keeps the place until here
      if (on && ahead !== undefined && (at < 0 || !before.includes(key))) throw new Error("This is not pinned any more");
      // one that is pinned already keeps its place, but where it is given another
      const pins = !on ? others.filter((one) => one !== key) : ahead !== undefined ? [...rest.slice(0, at), key, ...rest.slice(at)].filter(stays) : others.includes(key) ? others : [...others, key], wanted = sharedPreferencesBody({ settings: {}, pins });
      // what is not read back would leave nothing pinned
      if (!wanted) throw new Error("No more can be pinned");
      if (pins.join("\n") === before.join("\n")) return;
      // a lock goes with its pin, as in today's list: whoever gets the id, or is pinned again, is not locked by it
      const { lockedAgents } = kept.get().settings, locks = Array.isArray(lockedAgents) ? lockedAgents.filter((one) => before.includes(one as string) && pins.includes(one as string)) : [];
      kept.set({ ...wanted, settings: Array.isArray(lockedAgents) && locks.length < lockedAgents.length ? { lockedAgents: locks } : {} });
    },
  };
}

/** An agent keeps its pin, its lock and its group where herdr gives it another id. What was kept under that id was of a pane that is gone. */
export function carryPin(kept: Kept, pc: string, from: string, to: string): void {
  if (from === to) return;
  const before = sidebarPinKey(pc, from), after = sidebarPinKey(pc, to), { pins, settings } = kept.get();
  const carried = (list: unknown): string[] | undefined => Array.isArray(list) && (list.includes(before) || list.includes(after)) ? list.filter((key) => key !== after).map((key) => key === before ? after : key) : undefined;
  const pinned = carried(pins), locked = carried(settings.lockedAgents), groups = settings.agentGroupOf;
  // a page of today's Ovis that is open does that too: then nothing is left under the id before
  const grouped = typeof groups === "object" && groups !== null && Object.hasOwn(groups, before) ? { agentGroupOf: Object.fromEntries(Object.entries(groups).filter(([key]) => key !== after).map(([key, name]: [string, unknown]) => [key === before ? after : key, name])) } : {};
  if (pinned || locked || "agentGroupOf" in grouped) kept.set({ settings: { ...locked && { lockedAgents: locked }, ...grouped }, ...pinned && { pins: pinned } });
}
