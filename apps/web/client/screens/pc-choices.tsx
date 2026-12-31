import { ArrowDown, ArrowDownAZ, ArrowUp, EyeOff, Pencil, Plug, Plus, Trash2, Unplug } from "lucide-react";
import { type ReactNode, useState } from "react";
import { mayOrder, orderAll } from "../arranged.ts";
import { go, removed } from "../go.ts";
import type { Choice } from "../more.tsx";
import type { PcView } from "../pc.ts";
import { canBegin, isOn, ownOf, pcOf, shownOf, workspacesOf } from "../pcs.ts";
import { refused } from "../refused.ts";
import { LAST, recall, remember } from "../remember.ts";
import { Rename } from "../rename.tsx";
import { hidePc, orderPcs, settings } from "../settings.ts";
import { Sure } from "../sure.tsx";
import { fetch, HOME, isReached, screenAt } from "../way.ts";
import { t } from "../words.ts";
import { nameOf, treeOf } from "../workspaces.ts";
import { words } from "./menu-words.ts";
import type { Written } from "./list-menu.tsx";
import { Failed, type Layout } from "./tabs.tsx";

/** The order of all PCs once `pc` stands on the other side of the one before it (-1) or after it (1) in the list; null at that end. One that is not here now, or hidden, keeps its place in it. */
function movedPc(pcs: readonly PcView[], pc: PcView, by: -1 | 1): string[] | null {
  const named = ({ id }: PcView): string => id ?? "local", shown = shownOf(pcs), at = shown.indexOf(pc), next = at < 0 ? undefined : shown[at + by];
  if (!next) return null;
  const rest = [...new Set([...settings.pcOrder, ...pcs.map(named)])].filter((one) => one !== named(pc)), to = rest.indexOf(named(next)) + (by > 0 ? 1 : 0);
  return [...rest.slice(0, to), named(pc), ...rest.slice(to)];
}
/** So many letters the name of a PC can have. */
const MOST = 100;

/** Nobody stays at a screen of the other PC at `address`, which is hidden, nor comes back to it from the list of a phone. */
function leave(address: string): void {
  if (recall(LAST)?.startsWith(`${address}/`)) remember(LAST, null);
  if (screenAt(location.href).startsWith(`${HOME}${address}/`)) go(`${HOME}/`, true);
}

/** What can be done with a PC, and what that asks. The PC the page belongs to keeps those behind it, and is told by today's address for it; one that this device reaches by itself is not among them. `write` has its name written in its row, where there is room for that; and while somebody is `searching`, not all of them are to be seen, and none goes to another place. */
export function usePcChoices(pcs: readonly PcView[], layout: Layout, write: ((name: Written | null) => void) | undefined): [choices: (pc: PcView, searching: boolean) => Choice[], tell: (path: string, method: string, what?: object) => Promise<boolean>, asks: ReactNode] {
  const [asks, ask] = useState<{ pc: PcView; name?: string } | null>(null), [failed, setFailed] = useState<string | null>(null);
  /** Tells a PC something, and says why where it did not do so. */
  const tell = async (path: string, method: string, what?: object): Promise<boolean> => {
    setFailed(null);
    try {
      const answer = await fetch(path, { method, headers: { "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" }, ...what && { body: JSON.stringify(what) } });
      if (answer.ok) return true;
      setFailed(`${t.notDone} ${(await refused(await answer.json())).message}`);
    } catch { setFailed(t.maybeDone); }
    return false;
  };

  /** What went wrong with it the layout says. A move before it that is not done takes along what went on from there, but this is an order of its own. */
  const sort = (pc: PcView, workspaces: string[], again = true): void => void orderAll(pc, workspaces, async () => { const done = await layout.change({ do: "order_workspaces", workspaces }); return done ? { pane: null } : done === null ? { unsure: true } : { failed: "" }; }).then((outcome) => { if (outcome === null && again) sort(pc, workspaces, false); });
  const pathOf = ({ id }: PcView): string => `/api/machines/${encodeURIComponent(id!)}`;
  const rename = (pc: PcView, name: string): void => void tell(pathOf(pc), "PATCH", { name });
  const renames = (pc: PcView): void => {
    const name = pcOf(ownOf(pcs))?.others?.find(({ id }) => id === pc.id)?.name ?? pc.name;
    if (write) write({ at: `${pc.address}|`, label: words.pcName, name, most: MOST, onName: (name) => { write(null); if (name) rename(pc, name); } }); else ask({ pc, name });
  };
  const choices = (pc: PcView, searching: boolean): Choice[] => {
    const own = workspacesOf(pc), byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }), shown = shownOf(pcs), begins = isOn(pc) && canBegin(pcs, pc), kept = !isReached(pc.address) && pc.way !== "hc" && !ownOf(pcs).watch;
    const inOrder = treeOf(own).map(({ workspace, under }) => [workspace, ...[...under].sort((a, b) => byName.compare(nameOf(a), nameOf(b)))]).sort(([a], [b]) => byName.compare(nameOf(a!), nameOf(b!))).flat();
    const moves = searching ? [] : ([[-1, ArrowUp, words.moveUp], [1, ArrowDown, words.moveDown]] as const).flatMap(([by, icon, label]): Choice[] => { const order = movedPc(pcs, pc, by); return order ? [{ icon, label, uses: "pc_move", act: () => orderPcs(order) }] : []; });
    const onDevice: Choice[] = [...moves, ...pc.id !== null && shown.includes(pc) && shown.length > 1 ? [{ icon: EyeOff, label: words.hidePc, uses: "devices_show_pc" as const, act: () => { leave(pc.address); hidePc(pc.id!, shown.map(({ id }) => id ?? "local")); } }] : []];
    return [
      ...begins ? [
        { icon: Plus, label: words.newWorkspace, uses: "list_new" as const, href: `${HOME}${pc.address}/new` },
        ...own.length > 1 && mayOrder(pcs, pc) ? [{ icon: ArrowDownAZ, label: words.sortWorkspaces, uses: "pc_sort" as const, act: () => sort(pc, inOrder.map(({ id }) => id)) }] : [],
      ] : [],
      ...kept ? [
        { ...begins && { part: "" }, icon: Pencil, label: words.rename, uses: "pc_rename" as const, act: () => renames(pc) },
        { id: "cut", icon: pc.cut ? Plug : Unplug, label: pc.cut ? words.connect : words.disconnect, uses: "pc_disconnect" as const, act: () => void tell(pathOf(pc), "PATCH", { enabled: pc.cut === true }) },
      ] : [],
      ...onDevice.map((choice, i) => i === 0 && (begins || kept) ? { ...choice, part: "" } : choice),
      ...kept ? [{ part: "", icon: Trash2, label: `${words.removePc}…`, uses: "pc_remove" as const, ends: true as const, act: () => ask({ pc }) }] : [],
    ];
  };
  return [choices, tell, <>
    {failed !== null && <Failed why={failed} onClose={() => setFailed(null)} />}
    {asks?.name !== undefined && <Rename title={words.renamePc} label={words.pcName} save={words.save} name={asks.name} most={MOST} onName={(name) => rename(asks.pc, name)} onClose={() => ask(null)} />}
    {asks && asks.name === undefined && <Sure title={words.removeWhat(asks.pc.name)} text={words.removes} yes={words.removePc} act={() => { ask(null); removed.add(asks.pc.address); void tell(pathOf(asks.pc), "DELETE"); }} onClose={() => ask(null)} />}
  </>];
}
