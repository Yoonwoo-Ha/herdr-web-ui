import { ChevronDown, Columns2, Ellipsis, Lock, Pencil, Plus, Rows2, SquareTerminal, Terminal, X } from "lucide-react";
import { type ComponentProps, type ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { panesIn } from "../../../../packages/wire/shape.ts";
import type { Change, Cuts, Pane, Pc, Tab, Workspace } from "../../../../packages/wire/v1.ts";
import { useBackMeanwhile } from "../back.ts";
import { tellClosed } from "../closed.ts";
import type { Drafts } from "../drafts.ts";
import { go, isPlain } from "../go.ts";
import { useNeedsList } from "../list-live.ts";
import { composes, press, written } from "../keys.ts";
import { later } from "../later.ts";
import { bringKeys, isPassed, leadTo, letGo, typeAhead } from "../keys-ahead.ts";
import { change as ask, type Outcome } from "../layout.ts";
import type { ScreenProps } from "../main.tsx";
import { type Choice, More, useKept } from "../more.tsx";
import { joins } from "../moves.ts";
import { uuid } from "../outbox.ts";
import { Mark, SMALL, StatusSign, TOOL, useNarrow } from "../parts.tsx";
import { lastAgent } from "../last-agent.ts";
import { isLocked, lock, lockedBy, useLocks } from "../locks.ts";
import type { PcView } from "../pc.ts";
import { agentsFace, beginsIn, linkTo, linkToNew, orderOf, paneOf, pcOf, tabsOf } from "../pcs.ts";
import { place, placings } from "../placing.ts";
import { standOf } from "../read.ts";
import { countOf } from "../run.ts";
import { settings, settingsVersion, subscribeSettings, touch } from "../settings.ts";
import { isPinned, pinsOf, rowOf } from "../tab-pins.ts";
import { used } from "../used.ts";
import { isOwn, screenAt } from "../way.ts";
import { t } from "../words.ts";
import { lastOf, viewed } from "../workspaces.ts";

const useSure = later(() => import("../sure.tsx"));
export function Ask(asked: ComponentProps<NonNullable<ReturnType<typeof useSure>>["Sure"]>) {
  const part = useSure();
  useBackMeanwhile(asked.onClose, !part);
  return part && <part.Sure {...asked} />;
}

/** What went wrong, until somebody has read it. */
export const Failed = ({ why, onClose }: { why: string; onClose: () => void }): ReactNode => <p className="flex flex-none items-center gap-2 border-b border-hair px-safe-3 py-1 text-xs text-blocked" role="alert"><span className="min-w-0 flex-1">{why}</span>
  <button type="button" className="grid size-7 flex-none place-items-center text-dim touch:size-11" aria-label={t.dismiss} onClick={onClose}><X size={14} /></button></p>;

/** What a person does to the tabs of a workspace and to the panes in them, for everybody who looks at that PC. */
export interface Layout {
  /** A device that may only watch changes nothing. */
  may: boolean;
  /** Whether it was done. null: nobody can say. */
  change(what: Change): Promise<boolean | null>;
  /** Starts the agent that was started last on this device in a new tab, or opens the form where that cannot be. */
  begin(): void;
  /** One is on its way since that. */
  begins: boolean;
  /** Puts a tab before another one, or behind them all. */
  place(tab: string, before: string | null): void;
  /** Closes a tab, or one pane of it. Asked first where an agent ends with it, or the workspace. */
  close(tab: Tab, pane?: string): void;
  /** Whether a tab is being closed from here, or somebody is asked about that. */
  ends(tab: string): boolean;
  /** Pins a tab or takes its pin away, for every device; undefined where that cannot be done from here. */
  pin: ((tab: Tab, on: boolean) => void) | undefined;
  /** Locks the agent of a pane for everybody, or lets go of it. */
  lock(pane: Pane, on: boolean): void;
  /** What is to be said before these panes are closed, where something for them is not sent. */
  unsent(panes: readonly string[]): string | false;
  /** The tab or the pane whose name is written now, by its key. */
  naming: string | null;
  name(key: string | null): void;
  /** What went wrong, and what is asked. */
  said: ReactNode;
}

/** `own`: the PC the page belongs to, which keeps the pins of the tabs. */
export function useLayout(own: PcView, pc: PcView | undefined, workspace: Workspace | undefined, shown: Pane | undefined, drafts: Drafts): Layout {
  const [made, setMade] = useState<{ pane: string; from: string; as: string; /** One is started there. */ agent: boolean } | null>(null), [named, setNamed] = useState<{ key: string; count: string } | null>(null);
  /** This PC as it counts now: in its next run its tabs and panes are others. */
  const count = `${pc?.address}|${pc && countOf(pc)}`, naming = named?.count === count ? named.key : null, name = (key: string | null): void => setNamed(key === null ? null : { key, count });
  const [failed, setFailed] = useState<string | null>(null), [asked, setAsked] = useState<{ tab: Tab; pane: string | undefined; ending: string; text: string; /** It says what an agent does there: the PC need not look once more. */ told: boolean; /** What was looked at then. */ on: string | undefined } | null>(null);
  /** What is being closed, tabs and panes, by its PC: it does not count for what is left. */
  const [going, setGoing] = useState<readonly string[]>([]);
  useEffect(bringKeys, []);
  useSyncExternalStore(placings.subscribe, placings.now);
  useSyncExternalStore(subscribeSettings, settingsVersion);
  // the pane it made is opened as soon as the PC tells of it, for somebody who still is where it was asked for
  useEffect(() => {
    if (!made || !pc || (made.from === screenAt(location.href) && !paneOf(pc, made.pane))) return;
    setMade(null);
    if (made.from !== screenAt(location.href)) return letGo(made.as);
    if (isPassed(made.as)) return;
    // not every PC tells at once that an agent runs there
    if (made.agent) beginsIn(pc.address, made.pane);
    const link = linkTo(pc, made.pane, made.agent ? agentsFace() : "terminal");
    go(link, true, leadTo(`${pc.address}/v1/panes/${encodeURIComponent(made.pane)}`, made.as, screenAt(link)) === false);
  });
  // one that ended at once is never told of
  const live = pc?.connection === "live";
  useEffect(() => {
    if (!made || !live) return;
    const timer = setTimeout(() => { setMade(null); letGo(made.as); setFailed(t.startedAndGone); }, 10_000);
    return () => clearTimeout(timer);
  }, [made, live]);
  /** What is looked at: two PCs may count their panes alike, and one that begins anew counts them from the first again. */
  const at = shown && `${count}|${shown.id}`, now = useRef(at), stands = `${count}|${workspace?.id}`, there = useRef(stands), open = useRef(false);
  there.current = stands;
  open.current = asked !== null;
  useEffect(() => { now.current = at; setAsked((asked) => asked?.on === at ? asked : null); }, [at]);

  /** `from`: where it was asked for. Who has left that is not led away from where they are. */
  const send = async (what: Change, from = screenAt(location.href)): Promise<Outcome> => {
    setFailed(null);
    // an agent may ask something first: what is typed meanwhile is not for that
    const as = uuid(), agent = "start" in what && what.start !== undefined, makes = !agent && (what.do === "new_tab" || what.do === "split");
    if (makes) typeAhead(as);
    const outcome = await ask(pc!.address, what);
    if (makes && !("pane" in outcome && outcome.pane)) letGo(as);
    // the answer to an earlier one may come last
    const passed = isPassed(as);
    if ("pane" in outcome && outcome.pane !== null) { const { pane } = outcome; setMade((later) => passed && later ? later : { pane, from, as, agent }); }
    return outcome;
  };
  const change = async (what: Change): Promise<boolean | null> => {
    const outcome = await send(what);
    say(outcome);
    return "unsure" in outcome ? null : "pane" in outcome;
  };
  const say = (outcome: Outcome): void => { if ("unsure" in outcome) setFailed(t.maybeDone); else if ("failed" in outcome) setFailed(`${t.notDone} ${outcome.failed}`); };
  const beginning = useRef(false), [begins, setBegins] = useState(false);
  const begin = async (): Promise<void> => {
    // a second press comes before this is drawn
    if (beginning.current || made?.agent || !pc || !workspace) return;
    beginning.current = true;
    setBegins(true);
    const from = screenAt(location.href);
    try {
      const start = await import("../last-start.ts").then(({ lastStart }) => lastStart(pc.address, pcOf(own)?.settings, pcOf(pc)?.settings), () => null);
      if (start) say(await send({ do: "new_tab", workspace: workspace.id, start }, from));
      else if (screenAt(location.href) === from) go(linkToNew(pc, workspace.id));
    } finally { beginning.current = false; setBegins(false); }
  };
  const looks = (pc?.entities.get("pc") as Pc | undefined)?.looks === true;
  const unsent = (panes: readonly string[]): string | false => panes.some((id) => drafts.holds(`${pc?.address}|${id}`)) && t.losesUnsent;
  /** What closing it does as things are now. null: there is no such tab any more. `text`: what is to be asked first. */
  const closing = (id: string, pane?: string) => {
    const isGoing = (id: string): boolean => going.includes(`${pc?.address}|${id}`);
    const tabs = pc && workspace ? rowOf(pc, workspace).filter((tab) => tab.id === id || !(isGoing(tab.id) || panesIn(tab.shape).every(isGoing))) : [], at = tabs.findIndex((tab) => tab.id === id), tab = tabs[at];
    if (!pc || !workspace || !tab) return null;
    const all = panesIn(tab.shape).filter((id) => id === pane || !isGoing(id)), whole = pane === undefined || all.length === 1, ending = whole ? all : [pane], last = whole && tabs.length === 1;
    const agents = ending.flatMap((id) => paneOf(pc, id) ?? []).filter(({ agent }) => agent), are = (status: Pane["status"]): boolean => agents.some((one) => one.status === status && !one.background);
    // whether one that rests can be closed the PC says, if it is not too old for that
    const asks = are("working") ? t.cuts.works : are("blocked") ? t.cuts.asks : agents.some(({ background, backgroundCount }) => background || backgroundCount) ? t.cuts.goes_on
      : are("unknown") || (agents.length > 0 && !looks) ? t.cuts.unknown : null;
    // what somebody pinned is closed by no stray press
    const pinned = whole && isPinned(pc, tab) && t.closesPinned(pane !== undefined);
    const beside = whole ? tabs[at + 1] ?? tabs[at - 1] : tab;
    // the one whose name the tab has in the row
    const ids = panesIn(tab.shape), front = paneOf(pc, shown && ids.includes(shown.id) ? shown.id : lastOf(pc.address, ids)!);
    return {
      tab, last, told: asks !== null, ending, title: t.closeWhat(pane === undefined ? nameOfTab(pc, tab, tabsOf(pc, workspace).indexOf(tab), front?.agent ? front : undefined) : paneOf(pc, pane)?.title ?? "", pane === undefined ? "tab" : "pane"), text: [pinned, last && t.closesWorkspace(workspace.name), asks, unsent(ending)].filter(Boolean).join(" ") || null,
      next: beside && lastOf(pc.address, panesIn(beside.shape).filter((id) => !ending.includes(id) && !isGoing(id))), // one beside it that is on its way out may stay after all, if the PC sees that something goes on there
      what: (pane === undefined || panesIn(tab.shape).length === 1 ? { do: "close_tab", tab: id } : { do: "close", pane }) satisfies Change,
    };
  };
  /** `resting`: nobody was told what an agent does there, so the PC does it only where nothing is cut off. */
  const end = async (id: string, pane?: string, resting = false): Promise<void> => {
    const { tab, last, ending, next, what } = closing(id, pane)!, here = shown !== undefined && ending.includes(shown.id), back = screenAt(location.href), gone = [...ending, ...what.do === "close_tab" ? [id] : []].map((id) => `${pc!.address}|${id}`), pins = what.do === "close_tab" && isPinned(pc!, tab) ? pinsOf(pc!, tab) : [];
    setAsked(null);
    setGoing((all) => [...all, ...gone]);
    // a phone's own back is not to lead to what is closed. Where nothing is left to go to, that waits: here it is said why it was not closed
    const to = next && linkTo(pc!, next);
    if (here && to) go(to, true);
    const outcome = await send(resting && looks ? { ...what, resting } : what), done = "unsure" in outcome ? null : "pane" in outcome, cuts = "failed" in outcome && outcome.code !== undefined && outcome.code in t.cuts ? t.cuts[outcome.code as Cuts] : undefined, stays = screenAt(location.href) === (to ? screenAt(to) : back);
    if (done) tellClosed(pc!.address, ending, what.do === "close_tab" ? [id] : []);
    // a pin that is left over is none of any other tab: nobody need hear of it
    if (done && pins.length > 0) void import("../tab-pins-edit.ts").then(({ forget }) => forget(own, pins), () => {});
    // from now on what goes by these names is another one
    setGoing((all) => all.filter((one) => !gone.includes(one)));
    // where nobody can say, the neighbour stays: going back could lead to what is gone
    if (here && stays && done === false && to) go(back, true);
    if (!cuts) return say(outcome);
    // whoever has gone elsewhere, or reads another question, is not asked this one in its place
    if (there.current !== stands || open.current) setFailed(`${t.notDone} ${cuts}`);
    else setAsked({ tab, pane, ending: ending.join(), text: [last && t.closesWorkspace(workspace!.name), cuts].filter(Boolean).join(" "), told: true, on: here && stays ? at : now.current });
  };
  const close = (tab: Tab, pane?: string): void => {
    // what is shown of a PC that is away may be long gone, and an agent run where a shell was
    if (pc?.connection !== "live") return setFailed(`${t.notDone} ${t.connection.lost}`);
    const it = closing(tab.id, pane), locked = it && lockedBy(pc.address, it.what);
    if (locked) return setFailed(t.isLocked(locked.title));
    if (it?.text) setAsked({ tab, pane, ending: it.ending.join(), text: it.text, told: it.told, on: at }); else if (it) void end(tab.id, pane, true);
  };
  const sureOf = asked && closing(asked.tab.id, asked.pane);
  // another pane or agent came to it while it was asked: that is another question
  const stale = asked !== null && sureOf?.ending.join() !== asked.ending;
  useEffect(() => { if (stale) setAsked(null); }, [stale]);
  // also until it is known whether one closes: what is asked then is asked where somebody is by now
  useNeedsList(asked !== null || going.length > 0);
  const move = (tab: string, before: string | null): void => {
    setFailed(null);
    void place(pc!.address, orderOf(pc!, workspace!), tabsOf(pc!, workspace!), tab, before).then((outcome) => { if (outcome) say(outcome); });
  };
  const pin = async (tab: Tab, on: boolean): Promise<void> => {
    setFailed(null);
    const why = await import("../tab-pins-edit.ts").then(({ pinTab }) => pinTab(own, pc!, tab, on), () => t.notDone);
    if (why !== null) setFailed(why); else if (isOwn(pc!.address)) used("tab_pin");
  };
  return { may: pc?.watch === false, change, begin: () => void begin(), begins: begins || made?.agent === true, place: move, close, ends: (tab) => asked?.tab.id === tab || going.includes(`${pc?.address}|${tab}`), pin: pc && !own.watch ? (tab, on) => void pin(tab, on) : undefined, lock: (pane, on) => { setFailed(null); void lock(pc!, pane, on).then(setFailed); }, unsent, naming, name, said: <>
    {failed !== null && <Failed why={failed} onClose={() => setFailed(null)} />}
    {/* before it is taken away the other PC is drawn, whose tab may have the same number */ asked?.on === at && asked && sureOf && !stale && <Ask title={sureOf.title} text={/* one that came to rest meanwhile leaves the question to whoever reads it */ sureOf.told ? sureOf.text! : asked.text} yes={asked.pane === undefined ? t.closeTab : t.closePane} act={() => void end(asked.tab.id, asked.pane, !asked.told && !sureOf.told)} onClose={() => setAsked(null)} />}
  </> };
}

/** The new name of something, written where the old one stands. Escape leaves the old one. Who typed before goes on there, and who came from the row that this stands in for is at that again. */
export function Naming({ label, name, most = 200, onName }: { label: string; name: string; /** So many letters it takes. */ most?: number; onName: (name: string | null) => void }) {
  const over = useRef(false), before = useRef(document.activeElement), /** By its menu: the row itself is made anew. */ of = useRef(before.current?.closest<HTMLElement>("[data-menu]")?.dataset["menu"]), goesBack = useRef(false);
  useEffect(() => () => {
    if (!goesBack.current || document.activeElement !== document.body || of.current === undefined) return;
    const row = document.querySelector<HTMLElement>(`[data-menu="${CSS.escape(of.current)}"]`);
    (row?.matches("a, button") ? row : row?.querySelector<HTMLElement>("a, button"))?.focus();
  }, []);
  const done = (given: string | null, left = false): void => {
    if (over.current) return;
    over.current = true;
    goesBack.current = !left;
    onName(given === name ? null : given);
    if (!left) (before.current as HTMLElement | null)?.focus();
  };
  return (
    <form className="contents" onSubmit={(event) => { event.preventDefault(); done(event.currentTarget.querySelector("input")!.value.trim()); }}>
      <input autoFocus defaultValue={name} aria-label={label} maxLength={most} onFocus={(event) => event.target.select()} onBlur={(event) => done(event.target.value.trim(), true)} onKeyDown={(event) => { if (event.key === "Escape" && !composes(event.nativeEvent)) done(null); }}
        className="min-w-0 flex-1 rounded-xs border border-line-strong bg-input px-1 text-xs text-strong outline-none focus:border-accent touch:h-9 touch:text-[16px]" />
    </form>
  );
}

/** What a tab is called, by itself after the agent in it. */
export const nameOfTab = (pc: PcView, tab: Tab, place: number, agent = panesIn(tab.shape).map((id) => paneOf(pc, id)).find((pane) => pane?.agent)): string => tab.name ?? agent?.title ?? t.tab(place + 1);

/** So long after a change beside the row a browser may tell that it moved it, and longer where it is busy: it tells before it draws. */
const BESIDE_MS = 150;
/** Whether something was a short while ago: until that time is over and two frames were drawn since. */
function lately(): { now: () => void; is: () => boolean; over: () => void } {
  let last: object | null = null;
  return {
    now: () => { const mine = last = {}; setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => { if (last === mine) last = null; })), BESIDE_MS); },
    is: () => last !== null,
    over: () => { last = null; },
  };
}

const PRESSING = ["blocked", "working", "done"] as const;

/** What puts the tabs in another order, with a mouse and by the keys: it comes with the first of them that is near. */
export const useOrder = later(() => import("./order.ts"));

/** Whether a button opens the menu of a right click, once that is here (`asks`). The first menu it had is not taken away while it is open, nor while a press waits for it (more.tsx). */
export function useWhole(asks: boolean): boolean {
  const whole = useRef(asks), kept = useKept();
  if (asks && !whole.current && !kept && !document.querySelector("[aria-haspopup][aria-expanded=true]")) whole.current = true;
  return whole.current;
}

/** Linux pastes with the middle button as it is let go of. Here it closes, and nobody hears of a paste. */
function pastesNot(): void {
  const none = (event: Event): void => { event.preventDefault(); event.stopPropagation(); };
  addEventListener("paste", none, true);
  addEventListener("mouseup", () => setTimeout(() => removeEventListener("paste", none, true)), { once: true, capture: true });
}

/** What the plus of the tabs makes. Where no agent was started here yet there is none to start: the form is opened then. */
export const plusMakes = () => settings.newTab === "agent" && lastAgent() === "" ? "choose" : settings.newTab;

/** The tabs of a workspace, one tap apart. A tab shows the pane of it that was looked at last. */
export function Strip({ pcs, pc, away, workspace, pane, read, layout, asks }: { pcs: readonly PcView[]; pc: PcView; away: boolean; workspace: Workspace; pane: Pane; read: ScreenProps["read"]; layout: Layout; /** The menu of a tab is here, with all that can be done with it. */ asks: boolean }) {
  useLocks();
  const whole = useWhole(asks), seen = useSyncExternalStore(read.subscribe, read.panes), narrow = useNarrow(), row = useRef<HTMLDivElement>(null), were = viewed(), part = useOrder(false);
  const counted = tabsOf(pc, workspace), tabs = rowOf(pc, workspace).flatMap((tab) => {
    const ids = panesIn(tab.shape), on = ids.includes(pane.id), panes = ids.flatMap((id) => paneOf(pc, id) ?? []), front = on ? pane : paneOf(pc, lastOf(pc.address, ids, were)!);
    if (!front) return [];
    const states = panes.filter(({ agent }) => agent).map((one) => standOf(seen, `${pc.address}|${one.id}`, one));
    // a phone shows but the open pane of it, and calls it by that one
    const agent = front.agent || (narrow && on && ids.length > 1) ? front : panes.find((one) => one.agent), background = panes.every((one) => one.status !== "working" || one.background);
    return [{ tab, ids, on, panes, front, agent, pinned: isPinned(pc, tab), label: nameOfTab(pc, tab, counted.indexOf(tab), agent), sign: away || states.length === 0 ? null : <StatusSign {...panes.find((one) => one.backgroundCount)} status={PRESSING.find((state) => states.includes(state)) ?? (states.includes("idle") ? "idle" : "unknown")} failed={panes.some((one) => one.failed)} background={background} /> }];
  });
  /** On a phone, the pane in which somebody wrote as they pressed a tab, for as long as they press nothing but what that lists. */
  const wrote = useRef<string>(undefined);
  useEffect(() => {
    if (!narrow) return;
    const over = new AbortController();
    addEventListener("pointerdown", ({ target }) => {
      const isHere = row.current?.contains(target as Node);
      // the list of a phone is a dialog too
      if (isHere || !(target as Element).closest("[role=menu], [role=dialog]:not(:has(.list))")) wrote.current = isHere && document.activeElement?.matches("[data-pane] :is(textarea, input)") ? pane.id : undefined;
    }, { capture: true, signal: over.signal });
    return () => over.abort();
  }, [narrow, pane.id]);
  useLayoutEffect(() => {
    // whoever chooses another pane of the tab from there goes on writing in that one
    const goesOn = wrote.current !== pane.id && tabs.some(({ on, ids }) => on && ids.includes(wrote.current!));
    wrote.current = undefined;
    if (!goesOn) return;
    const over = new AbortController(), { signal } = over, had = document.activeElement;
    // it may have no place to write yet, and by the time it has one something else may have the keyboard, as what a key has opened: that keeps it then
    const goOn = (): boolean => press("write", () => !signal.aborted && [document.body, had].includes(document.activeElement));
    // as it comes, for a moment later the phone has taken its keyboard away
    goOn();
    // what it was chosen in may still hand the keyboard back to its button, late on a slow phone, and the next space would press that
    row.current!.addEventListener("focusin", ({ target }) => { if ((target as Element).matches("button") && !goOn()) (target as HTMLElement).blur(); }, { signal });
    // whoever goes on to something else is not brought back, and whoever types there has arrived
    window.addEventListener("pointerdown", () => over.abort(), { capture: true, signal });
    window.addEventListener("keydown", ({ key, target }) => { if (key === "Tab" || target !== document.body) over.abort(); }, { capture: true, signal });
    return () => over.abort();
  }, [pane.id]);
  /** The tab that the middle button closes, which took the focus, and those beside it, the next one first: that has it once this one is gone. */
  const leaves = useRef<{ tab: string; to: readonly string[] } | null>(null);
  useLayoutEffect(() => {
    if (!leaves.current) return;
    // it stays after all: whoever closes it later is somebody else
    if (tabs.some(({ tab }) => tab.id === leaves.current!.tab)) { if (!layout.ends(leaves.current.tab)) leaves.current = null; return; }
    const next = leaves.current.to.find((id) => tabs.some(({ tab }) => tab.id === id));
    leaves.current = null;
    if (next !== undefined && document.activeElement === document.body) row.current!.querySelector<HTMLElement>(`[data-tab="${CSS.escape(next)}"] a`)?.focus();
  });
  useEffect(() => {
    // whoever does something else meanwhile, but to answer what is asked, is not brought back
    const over = ({ target }: Event): void => { if (!(target as Element | null)?.closest?.("[role=alertdialog]")) leaves.current = null; }, stop = new AbortController();
    for (const kind of ["pointerdown", "keydown"]) addEventListener(kind, over, { signal: stop.signal, capture: true });
    return () => stop.abort();
  }, []);
  /** The tabs that are out of sight, or stand there only in part. */
  const [out, setOut] = useState(""), rest = narrow ? [] : tabs.filter(({ tab }) => out.split("\n").includes(tab.id));
  const measure = (): void => {
    const on = row.current!, { left, right } = on.getBoundingClientRect(), button = on.parentElement!.querySelector<HTMLElement>("[data-rest]")?.offsetWidth ?? 0;
    // with room for all, but for the button that lists them, none is missing
    setOut(on.scrollWidth <= on.clientWidth + button ? "" : [...on.children].filter((tab) => { const at = tab.getBoundingClientRect(); return at.left < left - 2 || at.right > right + 2; }).map((tab) => (tab as HTMLElement).dataset["tab"]).join("\n"));
  };
  // a narrow window has no button that lists them, and to measure lays the page out
  useEffect(() => { if (!narrow) measure(); });
  /** Somebody has moved the row away from the open tab. Until then that stays in sight, also when the row gets less room or another order. */
  const looks = useRef(false), /** How far the row was scrolled last. */ at = useRef(0), /** The tab that has the focus was given another place by the keys, and is followed there. */ byKeys = useRef(false), order = tabs.map(({ tab }) => tab.id).join();
  const bring = (tab = row.current!.querySelector("[data-on]")): void => { tab?.scrollIntoView({ block: "nearest", inline: "nearest" }); at.current = row.current!.scrollLeft; };
  useEffect(() => { looks.current = false; bring(); }, [pane.id]);
  useEffect(() => { bring((byKeys.current ? row.current!.querySelector("[data-tab]:focus-within") : null) ?? (looks.current ? null : undefined)); byKeys.current = false; }, [order]);
  useEffect(() => {
    const on = row.current!, stop = new AbortController(), { signal } = stop;
    let width = 0;
    const sizes = new ResizeObserver(() => {
      const { left, right } = on.getBoundingClientRect(), before = left + width + 1;
      width = on.clientWidth;
      // what stands beside the row takes room of it, be it for a longer number: where somebody has moved it, the last tab that was in sight is not cut
      if (on.scrollLeft > 0) bring([...on.children].findLast((tab) => { const at = tab.getBoundingClientRect(); return at.right > right + 1 && at.right <= before; }) ?? null);
      if (!looks.current) bring();
      measure();
    });
    sizes.observe(on);
    // where what stands beside the row is made anew, Safari lays the row out once without it, which moves it back by as much: nobody did that
    const made = lately(), moved = lately();
    const beside = new MutationObserver((changes) => { if (changes.some(({ target }) => !on.contains(target))) made.now(); });
    beside.observe(on.parentElement!, { childList: true, subtree: true });
    for (const kind of ["wheel", "touchmove", "pointerdown", "keydown"]) on.addEventListener(kind, moved.now, { signal, passive: true });
    // a page that is put away draws nothing: what somebody did before that is long ago once it is back
    document.addEventListener("visibilitychange", moved.over, { signal });
    on.addEventListener("scroll", () => {
      if (on.scrollLeft < at.current && made.is() && !moved.is() && !on.querySelector("[data-drawn]")) on.scrollLeft = at.current;
      at.current = on.scrollLeft;
      const open = on.querySelector("[data-on]")?.getBoundingClientRect(), { left, right } = on.getBoundingClientRect();
      if (open && on.clientWidth === width) looks.current = open.left < left - 2 || open.right > right + 2;
      measure();
    }, { signal, passive: true });
    // a mouse has a wheel that goes up and down. What goes sideways too comes from a trackpad, and the browser follows that by itself
    on.addEventListener("wheel", (event) => {
      if (event.ctrlKey || event.deltaX !== 0 || on.scrollWidth <= on.clientWidth) return;
      event.preventDefault();
      on.scrollLeft += event.deltaY * [1, 20, on.clientWidth][event.deltaMode]!;
    }, { signal, passive: false });
    return () => { stop.abort(); sizes.disconnect(); beside.disconnect(); };
  }, []);
  /** The row was used by a finger last, which has no right button: that opens the menu for a mouse, and the menu key or Shift+F10 for the keys. */
  const [finger, setFinger] = useState(touch), byFinger = useRef(touch);
  const all = useRef(pcs);
  all.current = pcs;
  const put = useRef<(tab: string, before: string | null, keys: boolean) => void>(undefined);
  put.current = (tab, before, keys) => { byKeys.current = keys; layout.place(tab, before); };
  const of = useRef<Parameters<NonNullable<typeof part>["orders"]>[2]>(undefined);
  of.current = (id) => { const it = tabs.find(({ tab }) => tab.id === id); return it && { pcs: () => all.current, pc, workspace, layout, ...it }; };
  useEffect(() => part?.orders(row.current!, layout.may && ((...given) => put.current!(...given)), (id) => of.current!(id)), /* a tab that is held is another one in the next run */ [part, layout.may, countOf(pc)]);
  const plus = plusMakes(), makes = { terminal: t.newTab, choose: t.newAgentTab, agent: t.lastAgentTab }[plus];
  return (
    <nav className="flex bg-chrome max-wide:flex-none max-wide:border-b max-wide:border-line wide:items-center" aria-label={workspace.name}>
      <div ref={row} onPointerEnter={useOrder.want} onFocus={useOrder.want}
        // the menu of a tab is drawn elsewhere. A finger is told only once it has pressed: what comes for it would move the tabs from under it
        onPointerOver={({ pointerType, currentTarget, target }) => { if (!currentTarget.contains(target as Node)) return; byFinger.current = pointerType !== "mouse"; if (!byFinger.current) setFinger(false); }}
        onClickCapture={() => setFinger(byFinger.current)} className="flex min-w-0 gap-1 overflow-x-auto [scrollbar-width:none] max-wide:px-safe-3">
        {tabs.map(({ tab, ids, on, panes, front, agent, pinned, label, sign }, index) => {
          const key = `tab:${tab.id}`, named = layout.naming === key, /** Its sign and how it stands, and no more. */ small = pinned && !named, locked = panes.find((one) => isLocked(pc, one));
          const choices: Choice[] = [
            ...narrow && panes.length > 1 ? panes.map((one, at): Choice => ({ id: one.id, icon: SquareTerminal, label: one.title, hint: `${at + 1}/${panes.length}`, href: linkTo(pc, one.id), replace: true })) : [],
            ...layout.may ? [
              { icon: Pencil, label: t.renameTab, act: () => layout.name(key) },
              ...narrow || tab.fixed ? [] : splits(front.id, layout),
              ...narrow && panes.length > 1 ? [{ icon: X, label: t.closePane, ends: true as const, act: () => layout.close(tab, front.id) }] : [],
              { icon: X, label: t.closeTab, ends: true as const, act: () => layout.close(tab) },
            ] : [],
          ], dots = narrow || finger;
          return (
            <div key={`${pc.address} ${tab.id}`} ref={joins} data-on={on || undefined} data-tab={tab.id} data-fixed={tab.fixed} data-pinned={pinned || undefined}
              data-menu={choices.length > 0 ? key : undefined}
              onMouseDown={layout.may && !named ? (event) => { if (event.button !== 1 || !event.currentTarget.contains(event.target as Node)) return; event.preventDefault(); pastesNot(); event.currentTarget.querySelector("a")!.focus({ preventScroll: true }); } : undefined}
              // the second press of a double one could close the next tab
              onAuxClick={layout.may && !named ? (event) => { if (event.button !== 1 || /* its menu is drawn elsewhere */ !event.currentTarget.contains(event.target as Node)) return; event.preventDefault(); if (event.detail < 2) { leaves.current = { tab: tab.id, to: [...tabs.slice(index + 1), ...tabs.slice(0, index).reverse()].map(({ tab }) => tab.id) }; layout.close(tab); } } : undefined}
              className={`group relative flex h-11 max-w-56 flex-none items-center text-sm text-dim data-drawn:opacity-55 data-on:bg-tab data-on:font-semibold data-on:text-strong data-line:before:absolute data-line:before:inset-y-1 data-line:before:w-0.5 data-line:before:bg-accent data-[line=after]:before:right-0 data-[line=before]:before:left-0 wide:h-7.25 wide:rounded-sm wide:border wide:border-transparent wide:tracking-tight wide:hover:bg-row-hover wide:data-on:border-hair-strong wide:data-on:shadow-edge ${small ? "min-w-11" : `wide:min-w-30 ${named ? "" : "wide:shrink"}`}`}>
              {named ? <span className="flex w-40 px-1.5"><Naming label={t.renameTab} name={label} onName={(name) => { layout.name(null); if (name) void layout.change({ do: "name_tab", tab: tab.id, name }); }} /></span> : <>
                <a href={linkTo(pc, front.id)} data-replace title={narrow ? undefined : label} aria-description={pinned ? t.pinned : undefined} aria-current={on ? "page" : undefined} aria-keyshortcuts={!dots && choices.length > 0 ? "Shift+F10" : undefined} onMouseDown={(event) => { if (event.button !== 1) event.preventDefault(); }} onDoubleClick={layout.may ? () => layout.name(key) : undefined}
                  // on a phone a tap on it lists its panes, as the dots beside it do. Those keep a press for which the menu is not here yet
                  onClick={narrow && on && panes.length > 1 ? (event) => { if (!isPlain(event)) return; event.preventDefault(); event.currentTarget.nextElementSibling!.firstElementChild!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); } : undefined} className={`flex h-full min-w-0 flex-1 items-center gap-1 wide:gap-1.5 ${small ? "justify-center px-2" : "pl-2"}`}>
                  {agent ? <Mark agent={agent.agent} size={14} /> : (!narrow || small) && <Terminal size={14} className="flex-none" aria-hidden />}<span className={small ? "sr-only" : "truncate"}>{label}</span>
                  {panes.length > 1 && !small && <small className="flex-none text-xs font-normal text-dim tabular-nums">{ids.indexOf(front.id) + 1}/{ids.length}</small>}
                  <span className={`grid flex-none place-items-center empty:hidden ${small ? "" : "wide:ml-auto"}`}>{sign}</span>
                </a>
                {choices.length > 0 && (!(narrow || small) || on) && (dots || !on) && <span className={`flex-none ${small ? "" : /* over the end of the name: a tab that got wider under the mouse would push the next one from under it */ `wide:absolute wide:inset-y-0 wide:flex wide:w-0 wide:items-center wide:overflow-hidden wide:group-hover:w-auto wide:focus-within:w-auto wide:has-aria-expanded:w-auto ${on ? "wide:right-6.5 wide:bg-tab" : "wide:right-0 wide:rounded-sm wide:bg-chrome wide:bg-linear-to-r wide:from-row-hover wide:to-row-hover"}`}`}>{dots && (whole && layout.may ? <button type="button" data-asks className={SMALL} aria-label={t.tabActions(label)} aria-haspopup="menu" onMouseDown={(event) => event.preventDefault()}><Ellipsis size={14} /></button> : <More label={t.tabActions(label)} head={narrow ? label : undefined} choices={choices} trigger={<Ellipsis size={14} />} look={SMALL} />)}
                  {/* the second press of a double one could close the next tab */ locked ? !on && <Locked name={locked.title} /> : layout.may && !narrow && !on && /* for a mouse alone: for the keys and who hears the page it is in the menu */ <button type="button" aria-hidden tabIndex={-1} className={SMALL} title={t.closeTab} onMouseDown={(event) => event.preventDefault()} onClick={(event) => { if (event.detail < 2) layout.close(tab); }}><X size={14} /></button>}</span>}
                {locked && !narrow && on && !small && <Locked name={locked.title} />}
                {layout.may && !narrow && on && !small && !locked && <button type="button" className={SMALL} aria-label={t.closeTab} title={t.closeTab} onClick={(event) => { if (event.detail < 2) layout.close(tab); }}><X size={14} /></button>}
                {!(on && layout.may) && !small && <span className="w-2 flex-none" />}
              </>}
            </div>
          );
        })}
      </div>
      {layout.may && <button type="button" className={`${TOOL} disabled:opacity-50 wide:ml-1 wide:size-7.25`} disabled={plus === "agent" && layout.begins} aria-label={makes} title={/* its keys open a terminal */ plus === "terminal" ? written("newTab", makes) : makes} onMouseDown={(event) => event.preventDefault()}
        onClick={() => { if (plus === "terminal") void layout.change({ do: "new_tab", workspace: workspace.id }); else if (plus === "agent") layout.begin(); else go(linkToNew(pc, workspace.id)); }}><Plus size={16} /></button>}
      {rest.length > 0 && <span data-rest className="flex-none"><More label={t.moreTabs(rest.length)} look="flex h-7.25 flex-none items-center gap-0.5 rounded-sm px-1.5 text-xs text-dim tabular-nums hover:bg-hover hover:text-strong aria-expanded:bg-hover touch:h-11" trigger={<><ChevronDown size={14} />{rest.length}</>}
        choices={rest.map(({ tab, front, agent, pinned, label, sign, on }): Choice => ({ id: tab.id, icon: agent ? () => <Mark agent={agent.agent} size={16} /> : Terminal, label, sign, ...pinned && { hint: t.pinned }, ...on ? { on, act: () => bring() } : { href: linkTo(pc, front.id), replace: true } }))} /></span>}
    </nav>
  );
}

/** Stands where the cross would. */
export const Locked = ({ name }: { name: string }): ReactNode => <span role="img" aria-label={t.isLocked(name)} title={t.isLocked(name)} className="grid size-6.5 flex-none place-items-center text-dim"><Lock size={12} /></span>;

export const splits = (pane: string, layout: Layout): Choice[] => [
  { icon: Columns2, label: t.splitRight, act: () => void layout.change({ do: "split", pane, to: "right" }) },
  { icon: Rows2, label: t.splitDown, act: () => void layout.change({ do: "split", pane, to: "down" }) },
];
