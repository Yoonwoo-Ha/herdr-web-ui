/**
 * Pinned tabs: the shared `pinnedTabs` setting (packages/protocol/preferences.ts), so every browser and phone of the
 * server draws the same tabs pinned. A pin is this app's alone: herdr's own tab row and order know nothing of it.
 *
 * A key names the PC and a terminal the tab held when it was pinned (`tabPinKey`), one key per pane, and a tab is
 * pinned while it holds such a terminal. A terminal keeps its id for as long as it runs and herdr gives that id to no
 * other, so the pin stays with the tab wherever it goes, whoever moves it (another workspace gives the tab and its pane
 * new ids), and a new tab that takes a closed tab's id shows no pin. A pane that names no terminal is keyed by its tab
 * instead. Keys of closed tabs leave with a change of the user's (`toggleTabPin`), never by themselves: the list is
 * shared, and reading a page writes nothing. Only a key whose pane this page has had in its roster, and has no more,
 * is known to be of a closed tab: another device's pin of a tab this page has not been told of yet is not.
 */
export const MAX_TAB_PINS = 100;

/** a pane as a pin reads it: an older bridge names no terminal */
interface TabPane { tab_id: string; terminal_id?: string | undefined }

const SEPARATOR = "|";

/** the key of one pane of a pinned tab: its PC and its terminal, or its PC and its tab where it names no terminal */
export function tabPinKey(machineId: string, pane: TabPane): string {
  const terminal = pane.terminal_id ?? "";
  return [machineId, terminal === "" ? pane.tab_id : "", terminal].map(encodeURIComponent).join(SEPARATOR);
}

const machinePrefix = (machineId: string): string => `${encodeURIComponent(machineId)}${SEPARATOR}`;
const keysOf = (machineId: string, panes: readonly TabPane[]): Set<string> => new Set(panes.map((pane) => tabPinKey(machineId, pane)));

export function sanitizeTabPins(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const keys = value.filter((key): key is string => {
    if (typeof key !== "string") return false;
    const parts = key.split(SEPARATOR);
    // a PC, and a tab or a terminal: never both, never neither
    return parts.length === 3 && parts[0] !== "" && (parts[1] === "") !== (parts[2] === "");
  });
  return [...new Set(keys)].slice(-MAX_TAB_PINS);
}

export function pinnedTabIds(keys: readonly string[], machineId: string, panes: readonly TabPane[]): ReadonlySet<string> {
  const pinned = new Set<string>();
  if (keys.length === 0) return pinned;
  const held = new Set(keys);
  for (const pane of panes) if (held.has(tabPinKey(machineId, pane))) pinned.add(pane.tab_id);
  return pinned;
}

/**
 * The keys after the user pins or unpins `tabId`: a pin is one key per pane of the tab, an unpin takes the keys of
 * every pane it holds. Either way the keys of this PC's panes that this page has seen (`seen`, by key) and that
 * `panes` holds no more leave too. Every other key stays: another PC's, and one this page never saw a pane for.
 */
export function toggleTabPin(keys: readonly string[], machineId: string, tabId: string, panes: readonly TabPane[], seen: ReadonlySet<string> = new Set()): string[] {
  const live = keysOf(machineId, panes);
  const kept = keys.filter((key) => !key.startsWith(machinePrefix(machineId)) || live.has(key) || !seen.has(key));
  const own = keysOf(machineId, panes.filter((pane) => pane.tab_id === tabId));
  const others = kept.filter((key) => !own.has(key));
  if (others.length < kept.length) return others;
  const next = [...others, ...own];
  // past the limit, this PC's keys that no pane here answers to go first, oldest first: a closed tab's key this page
  // never saw closing must not push a tab still pinned out of the list
  const spare = new Set(next.filter((key) => key.startsWith(machinePrefix(machineId)) && !live.has(key)).slice(0, Math.max(0, next.length - MAX_TAB_PINS)));
  return next.filter((key) => !spare.has(key)).slice(-MAX_TAB_PINS);
}

export function withoutTabPins(keys: readonly string[], machineId: string, panes: readonly TabPane[]): string[] {
  const gone = keysOf(machineId, panes);
  return keys.filter((key) => !gone.has(key));
}

/** The row as it is drawn: `lead` (a Collie's tab, lib/collie.ts), then the pinned tabs, then the rest. */
export function pinnedFirst<T extends { tab_id: string }>(tabs: readonly T[], pinned: ReadonlySet<string>, lead: ReadonlySet<string> = new Set()): T[] {
  const place = (tab: T): number => lead.has(tab.tab_id) ? 0 : pinned.has(tab.tab_id) ? 1 : 2;
  return pinned.size + lead.size === 0 ? [...tabs] : [0, 1, 2].flatMap((group) => tabs.filter((tab) => place(tab) === group));
}
