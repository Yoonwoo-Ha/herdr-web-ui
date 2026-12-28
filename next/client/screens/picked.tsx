import { PanelRight, X } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { isCovered } from "../back.ts";
import { agentAt, change as changeBoxes } from "../box/open.ts";
import { withAgent } from "../box/with-agent.ts";
import { tellClosed } from "../closed.ts";
import type { Drafts } from "../drafts.ts";
import { go } from "../go.ts";
import { useKey } from "../keys.ts";
import { change } from "../layout.ts";
import { useNeedsList } from "../list-live.ts";
import { isLocked } from "../locks.ts";
import type { Choice } from "../more.tsx";
import type { PcView } from "../pc.ts";
import { halts, isOn, linkTo, ownOf, paneOf, panesOf, pinsIn, todays, workspacesOf } from "../pcs.ts";
import { countOf, isAnother, runOf } from "../run.ts";
import { Sure } from "../sure.tsx";
import { HOME } from "../way.ts";
import { t } from "../words.ts";
import { lastOf } from "../workspaces.ts";
import { draw } from "./draw.ts";
import { words } from "./menu-words.ts";
import { asks, drop, isBeside, isPicked, keep, pick, pickTo, usePicks } from "./picks.ts";
import { keyOf, type Place } from "./rows.tsx";
import { Failed } from "./tabs.tsx";

/** So many of them the question names. */
const NAMED = 5;
const keyIn = (row: Element | null | undefined): string | undefined => row?.closest<HTMLElement>("[data-row]")?.dataset["row"];
/** Keys with a name that write something. An input method calls its own `Process`. */
const TYPES = new Set(["Enter", "Backspace", "Delete", "Tab", "Process", "Unidentified"]);
/** The pane beside which the agent `key` can be opened: `pane`, or the one in use of `all` that are shown; none where it is one of them. */
const besideWhat = (key: string, all: HTMLElement | null | undefined, pane?: HTMLElement): HTMLElement | undefined =>
  !all || all.dataset["panes"]!.split("\n").includes(key) ? undefined : pane ?? all.querySelector<HTMLElement>("[data-pane][data-in-use]") ?? undefined;
/** The agent of a row, by its key. */
function placeOf(pcs: readonly PcView[], key: string): Place | undefined {
  const pc = pcs.find(({ address }) => key.startsWith(`${address}|`)), pane = pc && paneOf(pc, key.slice(pc.address.length + 1)), workspace = pane && workspacesOf(pc).find(({ panes }) => panes.includes(pane.id));
  return workspace && pane.agent ? { pc, workspace, pane } : undefined;
}

/**
 * Agents of the list are picked with Ctrl, Cmd or Shift held, and closed together; a plain press, Escape and the end of
 * the list let go of them. And one that a mouse draws over the pane opens beside it.
 */
export function usePicked(pcs: readonly PcView[], list: RefObject<HTMLElement | null>, chosen: string | undefined, drafts: Drafts) {
  const picks = usePicks(), [asked, setAsked] = useState(false), [busy, setBusy] = useState(false);
  const pins = pinsIn(pcs).filter(({ kind }) => kind === "pane"), pinOf = ({ pc, pane }: Place) => pins.find(({ on, id }) => on === pc && id === todays(pane));
  const can = (key: string): Place | undefined => { const place = placeOf(pcs, key); return place && isOn(place.pc) && !place.pc.watch && !isLocked(place.pc, place.pane) ? place : undefined; };
  const all = [...picks].flatMap(([key, run]) => { const place = can(key); return place && (countOf(place.pc) === "herdr-core" || runOf(place.pc) === run) ? [place] : []; }), any = all.length > 0;
  // one that cannot be closed from here any more is not picked any more, for everybody to see
  useEffect(() => { if (all.length < picks.size) keep(all.map(keyOf)); });
  /** A PC that is away says nothing of its agents. */
  const isGone = ({ address, pane }: { address: string; pane: string }, run: string | undefined): boolean => {
    const pc = pcs.find((one) => one.address === address);
    return pc ? isOn(pc) && (!paneOf(pc, pane) || isAnother(pc, run)) : isOn(ownOf(pcs));
  };
  const runAt = (key: string): string | undefined => { const place = placeOf(pcs, key); return place && runOf(place.pc); };
  const lockedAt = (key: string): Place["pane"] | undefined => { const place = placeOf(pcs, key); return place && isLocked(place.pc, place.pane) ? place.pane : undefined; };
  /** Why one is not picked. */
  const [said, setSaid] = useState<string | null>(null);
  /** Opens it beside `pane`. */
  const opens = (key: string, pane: HTMLElement): void => {
    let full = false;
    changeBoxes(pane.closest<HTMLElement>("[data-beside]")!.dataset["beside"]!, (boxes) => {
      const stay = boxes.filter(({ at, run }) => { const it = agentAt(at); return !it || !isGone(it, run); }), next = withAgent(stay, key, pane.dataset["pane"]!, runAt(key));
      full = next === stay;
      return next;
    });
    setSaid(full ? words.besideFull : null);
  };
  const now = useRef({ can, pinOf, chosen, isGone, runAt, lockedAt, opens });
  now.current = { can, pinOf, chosen, isGone, runAt, lockedAt, opens };
  /** Those whose rows somebody can see: a search or a folded group may have taken others away. */
  const inSight = (): Place[] => { const rows = new Set([...list.current?.querySelectorAll<HTMLElement>("[data-row]") ?? []].filter((row) => row.getClientRects().length > 0).map((row) => row.dataset["row"])); return all.filter((place) => rows.has(keyOf(place))); };
  const ask = (): boolean => { const those = inSight(); keep(those.map(keyOf)); if (those.length > 0) setAsked(true); return those.length > 0; };
  useNeedsList(asked);
  const were = useRef(chosen), /** Where the end of those that were closed leads by itself. */ leads = useRef<string | null>(null);
  // whoever goes on to another pane, or works in one, has done with what was picked before: a key that closes means that pane again
  useEffect(() => {
    if (were.current === chosen) return;
    if (!busy && leads.current !== (chosen ?? "")) drop();
    were.current = chosen;
    leads.current = null;
  }, [chosen, busy]);
  useEffect(() => {
    if (!any) return;
    const stop = new AbortController(), works = (event: Event): void => {
      const { target } = event;
      if (event instanceof KeyboardEvent && (event.ctrlKey || event.metaKey || event.altKey || (event.key.length > 1 && !TYPES.has(event.key)))) return;
      if (target instanceof Element && target.closest("[data-pane], [data-box]") && !target.closest("[role=dialog], [role=alertdialog], [role=menu]")) drop();
    };
    for (const kind of ["pointerdown", "keydown"]) addEventListener(kind, works, { signal: stop.signal, capture: true });
    return () => stop.abort();
  }, [any]);

  useEffect(() => {
    const on = list.current!, stop = new AbortController(), { signal } = stop;
    let ends = (): void => {};
    on.addEventListener("click", (event) => {
      const key = keyIn((event.target as Element).closest("a"));
      if (event.altKey) return;
      if (!event.ctrlKey && !event.metaKey && !event.shiftKey) { if ((event.target as Element).closest("a")) drop(); return; }
      if (key === undefined) return;
      const locked = now.current.lockedAt(key);
      if (locked) { event.preventDefault(); return setSaid(t.isLocked(locked.title)); }
      if (!now.current.can(key)) return;
      event.preventDefault();
      setSaid(null);
      if (!event.shiftKey) return pick(key, now.current.runAt(key));
      // only those of the same part of the list, each once; a pin keeps one out of a sweep
      const own = (event.target as Element).closest(".agents"), drawn = [...on.querySelectorAll<HTMLElement>("[data-row]")].filter((row) => row.closest(".agents") === own).map((row) => row.dataset["row"]!);
      pickTo(key, [...new Set(drawn)], (one) => { const place = now.current.can(one); return place !== undefined && !now.current.pinOf(place); }, now.current.runAt);
    }, { signal });
    on.addEventListener("pointerdown", (press) => {
      const row = (press.target as Element).closest("a")?.closest<HTMLElement>("[data-row]"), key = keyIn(row), held = press.ctrlKey || press.metaKey || press.shiftKey;
      if (!row || key === undefined || press.pointerType !== "mouse" || press.button !== 0) return;
      // with Shift the browser would mark the words between
      if (held) {
        const over = new AbortController(), until = { signal: over.signal };
        addEventListener("selectstart", (event) => event.preventDefault(), until);
        for (const end of ["pointerup", "pointercancel", "blur"]) addEventListener(end, () => over.abort(), until);
        return;
      }
      ends();
      const over = new AbortController();
      // the browser would draw the link itself
      row.addEventListener("dragstart", (event) => event.preventDefault(), { signal: over.signal });
      const drawn = draw(press, row, { way: "y", scrolls: row, room: row, peers: () => ({ peers: [], last: undefined }), put: () => {}, onto: {
        // over a box beside it, or a pane that is not to be changed, it is the one that is shown
        at: (x, y) => {
          const under = document.elementsFromPoint(x, y) as HTMLElement[];
          return besideWhat(key, under.find((one) => one.matches("[data-beside]")), under.find((one) => one.matches("[data-pane]")));
        },
        put: (pane) => {
          // the row of a worktree is drawn in the list as well, which ends there without a change
          dispatchEvent(new PointerEvent("pointercancel"));
          now.current.opens(key, pane);
        },
      } });
      ends = () => { over.abort(); drawn(); };
      addEventListener("pointerup", () => setTimeout(() => over.abort()), { signal: over.signal, once: true });
    }, { signal });
    // a terminal and a field elsewhere keep their own Escape
    window.addEventListener("keydown", (event) => {
      const { activeElement: at } = document;
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented || isCovered() || !(at === null || at === document.body || on.contains(at)) || at?.matches("input")) return;
      drop();
    }, { signal });
    return () => { stop.abort(); ends(); drop(); };
  }, [list]);
  useEffect(() => {
    if (!any) return;
    asks.now = ask;
    return () => { if (asks.now === ask) asks.now = undefined; };
  });
  // also where no pane is open that has the key
  useKey("closePane", any ? () => { if (!isBeside()) ask(); } : undefined);
  useEffect(() => { if (asked && !any) setAsked(false); }, [asked, any]);

  const works = all.filter(({ pane }) => pane.status === "working" || halts(pane) || pane.background).length;
  const spaces = new Set(all.filter(({ pc, workspace }) => panesOf(pc, workspace).every(({ id }) => picks.has(`${pc.address}|${id}`))).map(({ pc, workspace }) => `${pc.address}|${workspace.id}`));
  const close = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    const before = now.current.chosen, here = all.find((place) => keyOf(place) === before), left: string[] = [], runs = new Map(picks);
    let why: string | null = null;
    // one that others hang on is kept by its PC until those are closed: so it is asked again for as long as that helps
    for (let rest = all, had = Infinity; rest.length > 0 && rest.length < had;) {
      const again: Place[] = [];
      had = rest.length;
      // each by itself: a tab may have got another pane since, that nobody was asked about
      for (const place of rest) {
        const key = keyOf(place);
        // it ended meanwhile, and its pane may be another's by now; or somebody locked it
        if (now.current.isGone({ address: place.pc.address, pane: place.pane.id }, runs.get(key))) continue;
        // or it is not picked any more, as one is not whose agent ended: another may run there now
        if (!isPicked(key) || !now.current.can(key)) { const locked = now.current.lockedAt(key); left.push(key); why = locked ? t.isLocked(locked.title) : why ?? t.notDone; continue; }
        const outcome = await change(place.pc.address, { do: "close", pane: place.pane.id });
        if ("pane" in outcome) tellClosed(place.pc.address, [place.pane.id], []);
        else if ("failed" in outcome) { again.push(place); why = outcome.failed; }
        else { left.push(key); why = t.maybeDone; }
      }
      rest = again;
      if (rest.length === had) left.push(...rest.map(keyOf));
    }
    setBusy(false);
    keep(left);
    setAsked(false);
    if (left.length === 0) drop(); else setSaid([words.notAllClosed, why].filter(Boolean).join(" "));
    // whoever looked at one of them goes to what is left beside it
    if (!here || left.includes(keyOf(here)) || now.current.chosen !== before) return;
    const gone = new Set(all.map(keyOf).filter((key) => !left.includes(key))), stays = (workspace: Place["workspace"]): string | undefined => lastOf(here.pc.address, workspace.panes.filter((id) => paneOf(here.pc, id) && !gone.has(`${here.pc.address}|${id}`)));
    const next = [here.workspace, ...workspacesOf(here.pc)].map(stays).find((id) => id !== undefined);
    leads.current = next === undefined ? "" : `${here.pc.address}|${next}`;
    go(next === undefined ? `${HOME}/` : linkTo(here.pc, next), true);
  };
  /** First in the menu of one that is picked. */
  const choices = (key: string): Choice[] => any && picks.has(key) ? [{ id: "close picked", icon: X, label: words.closeAgents(inSight().length), ends: true, act: () => void ask() }] : [];
  /** For who draws nothing with a mouse. */
  const beside = (key: string): Choice[] => {
    const pane = besideWhat(key, document.querySelector<HTMLElement>("[data-beside]"));
    return pane ? [{ icon: PanelRight, label: words.openBeside, act: () => opens(key, pane) }] : [];
  };
  return { choices, beside, said: <>
    {said !== null && <Failed why={said} onClose={() => setSaid(null)} />}
    <p className="sr-only" role="status">{any && words.pickedNow(all.length)}</p>
    {asked && any && <Sure title={all.length === 1 ? t.closeWhat(all[0]!.pane.title, "pane") : words.closeAgentsNow(all.length)} text={[all.length > 1 && words.theNames(all.slice(0, NAMED).map(({ pane }) => pane.title), all.length - NAMED), words.closesAgents, works > 0 && words.workNow(works), spaces.size > 0 && words.closesSpaces(spaces.size), all.some((place) => drafts.holds(keyOf(place))) && t.losesUnsent].filter(Boolean).join(" ")}
      yes={busy ? words.closing : words.closeAgents(all.length)} busy={busy} act={() => void close()} onClose={() => setAsked(false)} />}
  </> };
}
