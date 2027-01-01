import { ArchiveRestore, Bot, CircleHelp, Ellipsis, FolderOpen, GitBranch, GitCompare, GitPullRequest, Globe, Link, type LucideIcon, Menu, MessageCircle, Monitor, Plus, Search, SquareTerminal } from "lucide-react";
import { type ComponentType, type MouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { panesIn } from "../../../../packages/wire/shape.ts";
import { isCollie, type Pane } from "../../../../packages/wire/v1-first.ts";
import { AlertButton, useAlerts } from "../alert-switch.tsx";
import { linkToFile, nameOf } from "../box/first.ts";
import type { Beside } from "../box/agent.tsx";
import type { Known } from "../box/arrives.ts";
import { agentAt, BROWSER, isPage, type Open, type Place, placeOf, SHOWN, useOpen } from "../box/open.ts";
import { useChanges } from "../box/use-changes.ts";
import { Awaited } from "../awaited.tsx";
import { copyTold } from "../copy.ts";
import { oldName } from "../remember.ts";
import { hasUnsent } from "../whose.ts";
import { ASK_UNSENT, askUnsent, useLeft } from "../drafts.ts";
import { useEarlyMenu } from "../early.ts";
import { go, isOver } from "../go.ts";
import { InTab } from "../handed.ts";
import { Held } from "../held.tsx";
import { inFront, isHere, onUse } from "../here.ts";
import { press, useKey, written } from "../keys.ts";
import { type Later, later } from "../later.ts";
import type { ScreenProps } from "../main.tsx";
import { type Choice, More } from "../more.tsx";
import { stands } from "../moves.ts";
import icon from "../icon.png?no-inline";
import { useAwake } from "../awake.ts";
import { Mark, matching, NoticePlace, type NoticePlaces, SMALL, TO_ACTS, TO_NOTE, TO_TWO, TOOL, useNarrow, useRoomy, useUpdates } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { beginsFor, faceOf, halts, isAway, isHeld, isOn, isShell, lastLooked, linkTo, linkToNew, ownOf, paneOf, placeAt, seenWith, tabsOf, waitingAfter, wasShell, workspacesOf } from "../pcs.ts";
import { type Asked, pullChoices, PullFoot, useOpens } from "../pull.tsx";
import { standOf } from "../read.ts";
import { Restarted } from "../restarted.tsx";
import { settings, settingsVersion, subscribeSettings, touch } from "../settings.ts";
import { countOf, isAnother } from "../run.ts";
import { around } from "../tiles/around.ts";
import { awayAt, shows, use, usedAt, viewed, Whose } from "../used.ts";
import { HOME, screenAt, today } from "../way.ts";
import { None, useAway } from "../why.tsx";
import { t } from "../words.ts";
import { nameOf as spaceOf, onOf } from "../workspaces.ts";
import { useGoesOn } from "./goes-on.ts";
import { Head } from "./head.tsx";
import { Panes } from "./split.tsx";
import { plusMakes, Strip, useLayout } from "./tabs.tsx";
import type { Does } from "./talks.tsx";

/** What a right click has for a tab and a pane; main.tsx fetches it after the first picture. */
export const usePaneMenu = later(() => import("./pane-menu.tsx"));
const useUnsent = later(() => import("../unsent.tsx"));
export const useBoxes = later(() => import("../box/boxes.tsx"));
const useTalks = later(() => import("./talks.tsx"));
const useLoad = later(() => import("../load.tsx"));
const useSteps = later(() => import("../steps.ts"));

/** A window so low has no row for the only tab of a workspace, but while its name is written in it: the menu of the page has what that offers. */
const useLow = matching("(max-width: 768px) and (max-height: 700px)");

/** A phone, also where it is held on its side and is as wide as a tablet. */
export const PHONE = Math.min(screen.width, screen.height) < 500 && matchMedia("(pointer: coarse)").matches;

/** What a face of a pane is given. `front`: it is the one shown of the pane that somebody is in, and so what they type into: that of the address, or one that is only shown around its tab. `behind`: the other face covers it. `offer` puts what else can be done with it into the pane's menu. `ends` is told how to ask whether the end of what its agent said is in sight, anew whenever that may have changed, and null where nothing is there to be read. */
export interface FaceProps extends ScreenProps { pc: PcView; pane: Pane; front: boolean; behind: boolean; terminalStatus?: ((text: string) => void) | undefined; /** Where its terminal says what is wrong: null for nowhere now, and left out where that lies over the terminal. */ noticeAt?: HTMLElement | null | undefined; offer: ((choices: readonly Choice[]) => void) | undefined; ends: ((inSight: (() => boolean) | null) => void) | undefined }

/** The engine that draws a terminal is as large as all the rest: it comes with the first terminal somebody opens. It is asked for with its letters as they begin to press: to read them takes about as long as a press. */
export const useTerminal = later(() => import("../terminal/face.tsx"), "next");
addEventListener("pointerdown", ({ target }) => { if ((target as Element).closest?.("a[href$='/terminal']:not([target])")) useTerminal.get().then(({ fontsReady }) => fontsReady(), () => {}); });
/** What reads and draws a conversation. The list alone does without it; main.tsx fetches it at once where the page opens at a chat, and else after the list. */
export const useChat = later(() => import("../chat/face.tsx"), "next");
/** A face that comes later. What stands there until then is where the chat says that it is read. */
const arriving = <T,>(part: Later<T>, faceIn: (part: T) => ComponentType<FaceProps>, says: () => string) => function Arriving(given: FaceProps) {
  const here = part(), Face = here && faceIn(here);
  return Face ? <Face {...given} /> : <div className="min-h-0 flex-1 px-safe-4 pt-4"><Awaited part={part} says={says()} /></div>;
};

/** The faces of one pane, one tap apart, and what each adds to the pane's address. One that `stays` is as it was left when it is opened again. Files and web pages are boxes of their own, and hang on a pane the same way. */
const FACES: readonly { face: string; icon: LucideIcon; label: string; Face: ComponentType<FaceProps>; stays?: true }[] = [
  { face: "", icon: MessageCircle, get label() { return t.chat; }, Face: arriving(useChat, ({ Chat }) => Chat, () => t.loading), stays: true },
  { face: "terminal", icon: SquareTerminal, get label() { return t.terminal; }, Face: arriving(useTerminal, ({ TerminalFace }) => TerminalFace, () => t.opening) },
];
/** What an address ends with names a face, and any other word the first. */
const named = (word = "") => FACES.find(({ face }) => face === word) ?? FACES[0]!;

const faceIn = (pc: PcView, one: Pane): string => isShell(pc.address, one) ? "terminal" : named(faceOf(pc, one.id)).face;

/** A device that was asleep hears only so long after somebody came what they came to. */
const CAME_MS = 10_000;

/** One pane, as the face its address names. */
export function PaneScreen(props: ScreenProps) {
  const { pcs, read, at, covered, drafts, folded, place } = props;
  const address = at["pc"]!;
  const pc = pcs.find((pc) => pc.address === address), pane = pc && paneOf(pc, at["pane"]!);
  /** Collie has a chat and nothing else: no terminal, no files of a project, and no workspace whose tabs could stand over it. */
  const collie = pane !== undefined && isCollie(pane.id), talks = useTalks(collie && pane.earlier !== undefined), shown = pane && isShell(address, pane) ? "terminal" : named(collie ? "" : at["face"]).face;
  const begins = pane?.agent === null && beginsFor(address, pane.id) > 0, [, look] = useState(0);
  useEffect(() => {
    if (!begins) return;
    const timer = setTimeout(() => look((n) => n + 1), beginsFor(address, at["pane"]!) + 1);
    return () => clearTimeout(timer);
  }, [begins, address, at["pane"]]);
  // an agent that somebody starts there later finds them at the terminal, and leaves them there
  useEffect(() => { if (pc && pane && wasShell(pc, pane) && pc.connection === "live" && !covered && named(at["face"]).face !== shown) go(linkTo(pc, pane.id, shown), true, true); });
  useSyncExternalStore(subscribeSettings, settingsVersion);
  const narrow = useNarrow(), roomy = useRoomy(), load = useLoad(!narrow && settings.pcLoad), updates = useUpdates(!narrow && pcs.some((one) => one.connection === "live" && !one.watch)), why = useAway(), alerts = useAlerts(), seen = useSyncExternalStore(read.subscribe, read.panes);
  const gone = useSyncExternalStore(drafts.subscribe, () => drafts.left(address)), left = useLeft(gone !== false);
  const holdsUnsent = useSyncExternalStore(drafts.subscribe, () => hasUnsent(`${address}|${at["pane"] ?? ""}`, (machine) => pcs.some((one) => oldName(one.address) === machine))), [unsentOf, askFor] = useState<string | null>(null), unsent = useUnsent(unsentOf !== null);
  useEffect(() => { const ask = (event: Event): void => askFor((event as CustomEvent<string>).detail); addEventListener(ASK_UNSENT, ask); return () => removeEventListener(ASK_UNSENT, ask); }, []);
  const [offered, offer] = useState<readonly Choice[]>([]);
  useAwake(settings.staysLit && pane !== undefined && !covered);

  // read is what somebody comes to, or touches the page at, once its end is in sight: one that merely stands open says nothing of a person, and the alert is still to come
  const there = placeAt(pcs, place), /** The pane that somebody is in. */ its = there ? there.pane : pane, itsPc = there ? there.pc : pc, itsPlace = there ? place : `${address}|${at["pane"]}`;
  const came = useRef<{ place: string; at: number }>(undefined), done = its?.status === "done";
  /** The last touch since it finished: what they went on to may come into sight a moment later. */
  const touched = useRef<{ place: string; since: number | undefined; at: number }>(undefined);
  const inSight = useRef<(() => boolean) | null>(null), seesEnd = useRef(() => {});
  const ends = useCallback((ask: (() => boolean) | null): void => { inSight.current = ask; if (ask) seesEnd.current(); }, []);
  useEffect(() => {
    const place = its && itsPlace;
    const add = (): void => { if (place && done && !covered && !isOver() && inSight.current?.()) read.add(place, its); };
    const use = (): void => { if (place && done) touched.current = { place, since: its.since, at: Date.now() }; add(); };
    const look = (): void => {
      if (!place || covered || isOver() || !inFront()) { came.current = undefined; return; }
      if (came.current?.place !== place) came.current = { place, at: Date.now() };
      const { current: last } = touched, at = last && last.place === place && last.since === its.since ? Math.max(last.at, came.current.at) : came.current.at;
      if (isHere() && Date.now() - at < CAME_MS) add();
    };
    seesEnd.current = look;
    look();
    const leave = onUse(use);
    document.addEventListener("visibilitychange", look);
    for (const kind of ["focus", "blur"]) window.addEventListener(kind, look);
    return () => {
      // a face that is drawn with this one tells of itself first, and knows another pane by then
      seesEnd.current = () => {};
      leave();
      document.removeEventListener("visibilitychange", look);
      for (const kind of ["focus", "blur"]) window.removeEventListener(kind, look);
    };
  });

  const last = !pane && isOn(pc ?? ownOf(pcs)) ? lastLooked(pcs, false) : undefined;
  const away = pc !== undefined && isAway(pcs, pc), elsewhere = waitingAfter(pcs, itsPlace, there ? faceIn(there.pc, its!) : shown);
  const waiting = elsewhere.length + (itsPc && its?.agent && !isCollie(its.id) && halts(its) && !isAway(pcs, itsPc) && elsewhere[0] !== linkTo(itsPc, its.id, "") ? 1 : 0);
  /** The PC answers, but not what runs the terminals there: with the list folded away nothing else tells that. */
  const [terminalStatus, tellTerminal] = useState(""), [places, tellPlace] = useState<NoticePlaces>({});
  const stuck = pc && isOn(pc) ? (why?.troubleOf(pc) || (shown === "terminal" && terminalStatus)) : "";
  // the open list and the foot of a wide window say it themselves
  const count = narrow && !covered ? elsewhere.length : 0;
  const workspace = pc && pane && workspacesOf(pc).find(({ panes }) => panes.includes(pane.id)), pulls = workspace?.pulls;
  const tab = pc && workspace && tabsOf(pc, workspace).find(({ shape }) => panesIn(shape).includes(pane!.id)), own = tab ? panesIn(tab.shape) : pane ? [pane.id] : [], /** Those of them in sight: one that has all the room hides the others. */ sight = pane && tab?.alone ? [pane.id] : own;
  useGoesOn(pane && `${address}|${pane.id}`, own.map((id) => `${address}|${id}`), narrow);
  const home = pc && workspace ? `${pc.address}|${workspace.id}` : "", kept = useOpen(home), out = useOpen(SHOWN), busy = useRef(new Set<number>()), loaded = useBoxes(!narrow), boxFailed = useBoxes.useFailed(), noBoxes = useRef(false), latest = useRef<Element>(null), [asked, ask] = useState<string>(), [, turned] = useState(0);
  if (boxFailed) noBoxes.current = true;
  // a device that may only watch is given no files: what it had open comes back once it may, and what somebody writes in one stays. What a helper says is of its own pane alone, and so is a web page, but for one that a person has still
  /** One that is only shown, whichever tab is open, while it is there and not in that itself. */
  const agentIn = ({ at, run }: Pick<Open, "at" | "run">): { pc: PcView; pane: Pane } | undefined => {
    const place = agentAt(at), on = place && pcs.find((one) => one.address === place.address), one = on && paneOf(on, place.pane);
    return one && !isAnother(on, run) && !(on === pc && own.includes(one.id)) ? { pc: on, pane: one } : undefined;
  };
  const open = kept.filter(({ id, at, pane }) => at.startsWith("helper/") ? paneOf(pc!, pane) : isPage({ at }) ? workspace?.panes.includes(pane) || at === BROWSER && isHeld(pc!, pane) : !pc?.watch || !/^(?:file\/|changes$)/.test(at) || busy.current.has(id));
  /** Whether a box stands beside this tab: a web page does beside its own pane, and one whose pane is gone has no other place. */
  const sees = (box: Place): boolean => !isPage(box) || sight.includes(box.pane) || !paneOf(pc!, box.pane);
  /** On a PC a link to a box of this workspace opens it beside, and the address stays, but for the page of another tab. */
  function openBeside(event: MouseEvent): void {
    const link = (event.target as Element).closest<HTMLAnchorElement>(`a[href^='${HOME}/']`), place = link && placeOf(screenAt(link.href)), large = settings.opensLarge && place?.at.startsWith("file/") === true;
    if (narrow || !place || place.pc !== pc?.address || !workspace?.panes.includes(place.pane) || (large && !loaded) || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    // what opens it comes with what draws it: its room is there at once. Where that does not come, the address of what was pressed last says so to whoever has not gone elsewhere
    const { href } = location, isStill = (): boolean => latest.current === link && location.href === href;
    latest.current = link;
    if (!loaded && sees(place)) ask(place.pane);
    void useBoxes.get().then(({ openBy }) => { openBy(link, pc, home, place, busy.current, large, loaded !== null); if (!sees(place) && isStill()) go(linkTo(pc, place.pane)); }, () => { if (isStill()) go(link.href); }).finally(() => ask(undefined));
  }

  /** Each PC as it was last out of sight or without room for a page, or first told of since: its agents may do something there before what tells that is here. */
  const known = useRef<Known>(undefined);
  if (document.hidden || narrow || !known.current) known.current = { pcs: new Map(), panes: new Map() };
  for (const one of pcs) { const run = `${one.address}|${countOf(one)}`; if (one.connection === "live" && !known.current.pcs.has(run)) known.current.pcs.set(run, one); }

  const menu = usePaneMenu(false);
  const asksMenu = useEarlyMenu(menu !== null, usePaneMenu.get, () => `${address}|${pc && countOf(pc)}`, "tab", "pane");
  const unsentPane = pc && unsentOf?.startsWith(`${address}|`) ? paneOf(pc, unsentOf.slice(address.length + 1)) : undefined;

  const changes = useChanges(pc, pc?.watch || covered || collie ? undefined : pane, ""), changed = changes && "files" in changes ? changes.files.length : 0;
  const other = FACES.find(({ face }) => face !== shown)!;
  const hasBoxes = !narrow && (loaded !== null || !noBoxes.current), from = [...open.filter(sees).map(({ pane }) => pane), ...workspace?.panes.filter((id) => id === asked) ?? []], boxed = hasBoxes && (from.length > 0 || open.length > 0);
  const showPulls = useOpens(), openPulls = (asked: Asked): void => { showPulls(asked); usedAt(address, "pull_requests_open"); };
  const layout = useLayout(ownOf(pcs), pc, workspace, pane, drafts);
  const isLone = useLow() && tab !== undefined && tabsOf(pc!, workspace!).length === 1 && layout.naming !== `tab:${tab.id}`;
  const steps = useSteps(), strip = pc && pane && workspace && <Strip pcs={pcs} pc={pc} away={away} workspace={workspace} pane={pane} read={read} layout={layout} asks={menu !== null} />;
  const toOther = pc && pane && !collie && !isShell(address, pane) && linkTo(pc, pane.id, other.face), kind = (face: string) => face === "terminal" ? "terminal" as const : "chat" as const;
  useKey("face", toOther && !covered && !there ? () => { go(toOther, true); usedAt(address, ...viewed(kind(other.face), "shortcut", pane.agent)); } : undefined);
  /** For what opens another face: which one, and whose. */
  const views = (face: string, of = pane) => of && use(...viewed(kind(face), "header", of.agent));
  const faceShown = (one: Pane): string => one === pane ? shown : faceIn(pc!, one);
  /** What a pane shows, or why it shows nothing. `noticeAt`: where its terminal has room for a note; over itself without one, as in a box beside, which has no such head. */
  const drawn = (on: PcView, one: Pane, face: string, front: boolean, noticeAt?: HTMLElement | null): ReactNode => one.unrestored ? why ? <why.Unrestored pane={one} /> : <Awaited part={useAway} /> : <Faces {...props} terminalStatus={one === pane ? tellTerminal : undefined} noticeAt={noticeAt} pc={on} pane={one} shown={face} front={front} offer={one === pane ? offer : undefined} ends={one === its ? ends : undefined} />;
  const agentOf = (box: Open): Beside | undefined => {
    const it = agentIn(box), space = it && workspacesOf(it.pc).find(({ panes }) => panes.includes(it.pane.id));
    return it && { key: `${it.pc.address}|${it.pane.id}`, pane: it.pane, on: it.pane === there?.pane, where: [space && spaceOf(space), it.pc !== pc && it.pc.name].filter(Boolean).join(" · "), shell: isShell(it.pc.address, it.pane), face: faceIn(it.pc, it.pane), turns: (face) => { for (const one of [faceIn(it.pc, it.pane), face]) seenWith(it.pc.address, it.pane.id, one); turned((n) => n + 1); }, draw: (face) => drawn(it.pc, it.pane, face, it.pane === there?.pane) };
  };
  /** What is only shown around the tab, by `address|pane`, and how all of it stands there. */
  const beside = new Map((hasBoxes ? out : []).flatMap((box) => { const it = agentOf(box); return it ? [[it.key, { box, it }] as const] : []; })), keys = [...beside.keys()].join("\n");
  const whole = useMemo(() => around(out.find((box) => box.around)?.around, keys ? keys.split("\n") : []), [out, keys]);
  /** A pane has a head of its own whenever its tab is split (including while zoomed, so unzoom stays reachable) or another pane is shown around it. */
  const headed = !narrow && tab !== undefined && (!("pane" in tab.shape) || !("pane" in whole));
  /** From one face of the pane one is in to the other, also of one that is only shown: that turns where it stands. Where the head is narrow `turnOf` stands for it, and the tabs keep their room. */
  const switchOf = (pc: PcView, one: Pane) => !isShell(pc.address, one) && (
    <nav {...shows("view_switch_header")} className="hidden min-w-0 gap-0.5 rounded-md bg-key p-0.5 @min-[38rem]:flex shadow-[inset_0_0_0_1px_var(--hair)]">{FACES.map(({ face, icon: Icon, label }) => { const on = face === (there ? faceIn(pc, one) : shown); return (
      <a key={face} href={linkTo(pc, one.id, face)} data-replace={there ? undefined : ""} {...!on && !there && views(face, one)} aria-current={on ? "page" : undefined} aria-label={label} title={on ? undefined : written("face", t.toFace[kind(face)])}
        className="flex h-6 min-w-0 items-center justify-center gap-1.5 rounded-sm px-3 text-xs font-semibold tracking-tight text-dim aria-[current]:bg-tab aria-[current]:text-strong aria-[current]:shadow-[inset_0_0_0_1px_var(--hair-strong)]"><Icon size={14} className="flex-none" /><span className="truncate">{label}</span></a>
    ); })}</nav>
  );
  /** The same in the head of each pane: one sign, of where a press leads. It is one link there and back, which keeps its place. */
  const turnOf = (one: Pane, look = SMALL, size = 14) => {
    if (isShell(address, one)) return null;
    const { face, icon: Icon } = FACES.find(({ face }) => face !== faceShown(one))!, label = t.toFace[kind(face)], href = linkTo(pc!, one.id, face);
    const press = (event: MouseEvent): void => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      // who comes by the keyboard stays on it: a second Enter leads back, and does not answer what an agent asks in the terminal
      if (event.detail === 0) { event.preventDefault(); go(href, true, true); }
      // what somebody typed into is covered then, and takes no more of it
      else (document.activeElement as HTMLElement | null)?.blur();
    };
    return <a href={href} onClick={press} data-replace {...shows("view_switch_header")} {...views(face, one)} className={look} aria-label={label} title={look === SMALL ? label : written("face", label)}><Icon size={size} /></a>;
  };
  // a device that may only watch is given no files
  const files = pc && pane && !collie && !pc.watch ? { icon: FolderOpen, label: t.files, href: linkToFile(pc, pane.id, pane.folder || "."), uses: narrow ? "files_by_menu" as const : "files_by_button" as const } : null;
  // with nothing uncommitted as well: from there the whole branch is compared
  const changesOf: Choice[] = pc && pane && !pc.watch && !collie ? [{ id: "changes", icon: GitCompare, label: changed > 0 ? t.changedFiles(changed) : t.changes, uses: "pane_changes", href: linkTo(pc, pane.id, "changes") }] : [];
  /** What somebody does with a Collie, and with which: its window goes over to no other one. */
  const [does, setDoes] = useState<{ of: string; what: Does } | null>(null);
  const more = pc && pane && <More label={t.more} head={collie ? undefined : pane.folder} trigger={<><Ellipsis size={18} />{count > 0 && <b className="absolute top-0.5 right-0.5 min-w-4 rounded-full bg-blocked px-1 text-center text-xs/4 font-semibold text-bg">{count}</b>}</>}
    choices={[
      ...elsewhere[0] ? [{ icon: CircleHelp, label: t.nextWaiting, uses: "pane_next_waiting" as const, hint: String(elsewhere.length), keys: written("waiting"), href: elsewhere[0] }] : [],
      // the list's search field is out of sight
      ...narrow || folded ? [{ icon: Search, label: t.search, uses: "pane_search" as const, keys: written("search"), act: () => { /* the list of a phone may still be on its way */ if (!press("search", narrow ? () => true : undefined) && narrow) go(`${HOME}/`); } }] : [],
      ...offered.filter(({ id }) => id === "find"),
      ...narrow && files ? [files] : [],
      ...narrow ? [] : changesOf,
      ...!collie && settings.pulls && isOn(pc) && !pc.watch ? [{ icon: GitPullRequest, label: t.pullRequests, uses: null, act: () => openPulls({ of: `${pc.address}|` }) }] : [],
      { icon: Link, label: t.copyLink, uses: "pane_copy_link" as const, act: () => void copyTold(location.href, "link") },
      ...collie && talks && isOn(pc) && !pc.watch ? talks.choicesFor(pane, (what) => setDoes({ of: `${address}|${pane.id}`, what })) : [],
      ...!roomy && alerts.can ? [{ icon: alerts.icon, label: t.alerts, uses: "pane_alerts" as const, hint: t.alertsNow(alerts.is), act: alerts.turn }] : [],
      // up to here as in the earlier screens, and then what is new
      ...narrow ? changesOf : [],
      ...offered.filter(({ id }) => id !== "find"),
      ...holdsUnsent ? [{ icon: ArchiveRestore, label: t.recoverUnsent, uses: "unsent_look" as const, act: () => askUnsent(`${address}|${pane.id}`) }] : [],
      ...collie ? [] : [{ icon: Globe, label: t.webPage, uses: "pane_web_page" as const, href: linkTo(pc, pane.id, BROWSER) }],
      ...workspace && !pc.watch ? [{ icon: Bot, label: t.newAgentTab, uses: "tab_new_agent" as const, href: linkToNew(pc, workspace.id) }] : [],
      ...isLone && layout.may && plusMakes() === "agent" ? [{ icon: Bot, label: t.lastAgentTab, uses: "tab_new" as const, off: layout.begins, act: () => layout.begin() }] : [],
      ...isLone && layout.may ? [{ icon: Plus, label: t.newTab, uses: "tab_new" as const, act: () => void layout.change({ do: "new_tab", workspace: workspace!.id }) }] : [],
      ...isLone && (layout.may || own.length > 1) ? [{ icon: SquareTerminal, label: `${t.tab(1)}…`, uses: "tab_menu" as const, act: () => asksMenu(document.querySelector("[data-title]")!) }] : [],
      ...narrow && pulls ? pullChoices(pulls, pc.watch ? undefined : (url) => openPulls({ of: home, url })) : [],
    ]} />;
  return (
    <InTab.Provider value={sight.map((id) => `${address}|${id}`).join("\n")}><Whose address={address}><main {...awayAt(address)} className="pane flex h-full min-w-0 flex-col bg-panel max-wide:has-[.composer.over]:not-has-[.opened]:[--over:2rem]" onClick={openBeside}>
      <header ref={stands} className="group/head relative flex-none border-hair bg-chrome pt-safe max-wide:border-b">
        <p role="status" className="pointer-events-none absolute top-full right-2 z-10 mt-1.5 max-w-85 rounded-md border border-hair-strong bg-pop px-3 py-2 text-xs text-text shadow-menu empty:hidden">{alerts.said}</p>
        <div className="@container flex h-12.75 items-center gap-2 pr-[calc(.75rem+env(safe-area-inset-right,0px))] pl-[calc(.75rem+var(--beside,env(safe-area-inset-left,0px)))] wide:h-10.25">
          {narrow && !covered && <a {...use("pane_back")} className={`back ${TOOL}`} href={`${HOME}/`} aria-label={elsewhere.length ? t.backWaiting(elsewhere.length) : t.back}><Menu size={18} /></a>}
          {narrow && covered && <><span className="grid size-11 flex-none place-items-center"><img className="rounded-sm" width={22} height={22} src={icon} alt="Ovis" /></span>{pc && <span className="min-w-0 flex-1 truncate font-semibold tracking-tight text-strong">{pc.name}{workspace && <small className="ml-2 text-xs font-normal text-dim">{workspace.name}</small>}</span>}</>}
          {narrow && !covered && pane && <span className={`contents ${TO_NOTE}`}><Mark agent={pane.agent} /></span>}
          <div data-title={narrow && !covered ? "" : undefined} data-menu={isLone ? `tab:${tab.id}` : undefined} className={narrow && !covered ? `min-w-0 flex-1 ${TO_NOTE}` : "sr-only"}>
            <h1 className="truncate leading-tight font-semibold tracking-tight text-strong">{pane ? narrow ? pane.agent ? pane.topic ?? pane.title : nameOf(pane.folder) || pane.title : pane.title : "Ovis"}</h1>
            {/* two agents may have one name */ narrow && !covered && pc && workspace && <p className="flex truncate text-xs/tight text-dim">{pcs.length > 1 && <><span className="max-w-1/2 flex-none truncate">{pc.name}</span><span aria-hidden className="mx-1">›</span></>}<span className="truncate">{workspace.name}</span></p>}
          </div>
          {touch && !covered && !headed && <NoticePlace of="" tell={tellPlace} look="wide:not-has-[a,button]:max-w-1/2 wide:not-has-[a,button]:flex-none wide:order-1" />}
          {!narrow && <div className={`min-w-0 flex-1 ${TO_ACTS}`}>{collie ? <span aria-hidden className="flex items-center gap-2 px-1.5 text-sm font-semibold text-strong"><Mark agent={pane.agent} size={16} />{pane.title}</span> : strip}</div>}
          <span className={`contents ${narrow ? TO_TWO : ""} wide:*:order-2`}>{pc && pane && !collie && (narrow
            ? !isShell(address, pane) && FACES.map(({ face, icon: Icon, label }) => face !== shown && <a key={face} className={TOOL} href={linkTo(pc, pane.id, face)} data-replace {...shows("view_switch_header")} {...views(face)} aria-label={label} title={label}><Icon size={18} /></a>)
            : <>{switchOf(itsPc!, its!)}{!there && turnOf(pane, `${TOOL} @min-[38rem]:hidden`, 16)}{files && <a {...use(files.uses)} className={TOOL} href={files.href} aria-label={files.label} title={files.label} data-toggle-folder><FolderOpen size={16} /></a>}</>)}
          {talks && collie && pc && pane.earlier && !pc.watch && <talks.Talks key={`${address}|${pane.id}`} address={address} pane={pane} />}
          {roomy && <AlertButton {...alerts} />}</span>
          <span className={`contents ${narrow ? TO_ACTS : ""} wide:*:order-2`}>{more}</span>
        </div>
      </header>
      {collie && does && does.of === `${address}|${pane.id}` && talks && pc && <talks.Doing key={does.of} does={does.what} pc={pc} pane={pane} onClose={() => setDoes(null)} />}
      {menu && pc && pane && workspace && <menu.PaneMenu key={`menu ${home} ${countOf(pc)}`} {...{ pc, workspace, layout, offered }} shown={pane} />}
      {steps && !covered && pc && pane && workspace && <steps.Steps {...{ pcs, pc, workspace, pane, layout, place }} />}
      {loaded && hasBoxes && pane && <loaded.Leads front={`${address}|${pane.id}`} own={own.map((id) => `${address}|${id}`)} all={out} seen={[...beside.keys()]} {...{ pcs, place, home, covered, busy, sight, sees, known }} />}
      <Restarted pcs={pcs} />
      {unsent && unsentOf?.startsWith(`${address}|`) && <unsent.Unsent key={unsentOf} {...{ pcs, drafts }} here={pc && unsentPane && { pc, pane: unsentPane }} onClose={() => askFor(null)} />}
      {narrow && !isLone && strip}
      {narrow && pc && pane && shown !== "terminal" && why && <why.Trouble pcs={pcs} pc={pc} />}
      {layout.said}
      {gone && (/restarted|unkept/.test(gone) || holdsUnsent) && left && <left.Gone kind={gone} look={() => askUnsent(`${address}|${at["pane"]}`)} close={() => drafts.readLeft(address)} />}
      {pc && pane ? <div className="flex min-h-0 flex-1 wide:bg-chrome">
        <div className="flex min-w-0 flex-1 flex-col wide:bg-chrome wide:px-0.75"><Panes pc={pc} tab={tab} shown={pane} inTab={!there} layout={layout}
          beside={boxed ? { from, draw: (size, resize) => loaded && <loaded.Boxes pc={pc} pane={pane} workspace={home} boxes={open} sees={sees} busy={busy} size={size} resize={resize} /> } : null}
          around={{ home: hasBoxes && home || undefined, shape: whole, share: (between, share) => void /* the lines may be here before it is */ useBoxes.get().then((boxes) => boxes.share(between, share), () => {}), draw: (key) => { const { box, it } = beside.get(key)!; return loaded && <Whose address={key.slice(0, key.indexOf("|"))}><loaded.Shown box={box} beside={it} stays={(was) => agentIn(was) !== undefined} /></Whose>; } }}
          head={headed ? (one) => <Head tell={touch ? tellPlace : undefined} pc={pc} workspace={workspace!} tab={tab!} pane={one} on={one === its} layout={layout} asks={menu !== null} turn={turnOf(one)}
            status={!one.agent || away ? null : standOf(seen, `${address}|${one.id}`, one)} /> : undefined}
          face={(one) => <><Restarted key={`stopped ${address}|${one.id}`} pcs={[pc]} pane={one.id} />{drawn(pc, one, faceShown(one), one === its && !covered, touch ? places[headed ? one.id : one === pane ? "" : "none"] ?? null : undefined)}</>} /></div>
      </div> : <p className="m-auto p-8 text-center text-dim"><None pcs={pcs} pc={pc} />{pc?.connection === "update" && why && <> <why.Older pc={pc} earlier={today(address, at["pane"], shown || "chat")} /></>}{last && <> <a {...use("pane_last")} className="text-accent" href={last} data-replace>{t.toLast}</a></>}</p>}
      {!narrow && pc && <footer ref={stands} {...shows("status_bar")} className="flex h-7 flex-none items-center gap-3 bg-chrome px-3 text-xs text-text">
        <span className="flex min-w-0 items-center gap-1"><Monitor size={14} className="flex-none text-dim" /><b className="truncate font-medium">{pc.name}</b>{workspace && <span className="truncate">› {workspace.name}</span>}</span>
        {workspace && onOf(workspace) && <span className="flex min-w-0 items-center gap-1"><GitBranch size={12} className="flex-none text-dim" /><span className="truncate" title={onOf(workspace)}>{onOf(workspace)}</span></span>}
        {pulls && <PullFoot key={home} pulls={pulls} of={pc.watch ? undefined : home} />}
        {settings.pcLoad && load && <load.PcLoad pc={pc} />}
        <div className="ml-auto flex min-w-0 items-center gap-2.5">
          {/* the one that is open is counted as in the list, but there is nowhere to go for it */}
          {elsewhere[0] ? <a className="flex h-6 flex-none items-center gap-1 rounded-full bg-blocked-soft px-2 font-medium text-strong" href={elsewhere[0]} {...use("status_bar_waiting")} title={t.nextWaiting}><CircleHelp size={12} className="text-blocked" />{t.needYou(waiting)}</a>
            : waiting > 0 && <span className="flex flex-none items-center gap-1"><CircleHelp size={12} className="text-blocked" />{t.needYou(waiting)}</span>}
          {updates && <updates.UpdatesPill pcs={pcs} current={pc} />}
          <span className={`flex min-w-0 items-center gap-1 text-dim ${stuck ? "" : "flex-none"} ${waiting ? "before:mr-1.5 before:h-3 before:w-px before:bg-hair" : ""}`}><i className={`size-1.5 flex-none rounded-full ${isOn(pc) && !stuck ? "bg-done" : "bg-notice"}`} />{stuck ? <span className="truncate text-notice" title={stuck}>{stuck}</span> : t.connection[isOn(pc) ? "live" : pc.connection]}</span>
        </div>
      </footer>}
    </main></Whose></InTab.Provider>
  );
}

/** The face shown of a pane, and behind it those that stay. */
function Faces({ shown, front, offer, ends, ...given }: Omit<FaceProps, "behind"> & { shown: string }) {
  const [opened, setOpened] = useState<readonly string[]>([shown]);
  if (!opened.includes(shown)) setOpened([...opened, shown]);
  return <div className="relative min-h-0 flex-1">{FACES.map(({ face, Face, stays }) => (face === shown || stays && opened.includes(face)) && (
    <div key={face} className={`absolute inset-0 flex flex-col ${face === shown ? "" : "invisible"}`}><Held of={face === shown}><Face {...given} front={front && face === shown} behind={face !== shown} offer={face === shown ? offer : undefined} ends={face === shown ? ends : undefined} /></Held></div>
  ))}</div>;
}
