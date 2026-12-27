import { Bot, CircleHelp, Ellipsis, ExternalLink, FolderOpen, GitBranch, GitCompare, GitPullRequest, Globe, Link, type LucideIcon, Menu, MessageCircle, Monitor, Search, SquareTerminal, Undo2, X } from "lucide-react";
import { type ComponentType, type MouseEvent, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { SCREENS } from "../../protocol/first.ts";
import { panesIn } from "../../protocol/shape.ts";
import { COLLIE, type Pane } from "../../protocol/v1-first.ts";
import { AlertButton, useAlerts } from "../alert-switch.tsx";
import { fixed, linkToFile, nameOf } from "../box/first.ts";
import { BROWSER, change, opens, placeOf, same, useOpen, withOpen } from "../box/open.ts";
import { useChanges } from "../box/use-changes.ts";
import { Awaited } from "../awaited.tsx";
import { copyTold } from "../copy.ts";
import { useLeft } from "../drafts.ts";
import { go, isOver } from "../go.ts";
import { Held } from "../held.tsx";
import { inFront, isHere, onUse } from "../here.ts";
import { press, useKey, written } from "../keys.ts";
import { type Later, later } from "../later.ts";
import type { ScreenProps } from "../main.tsx";
import { type Choice, More } from "../more.tsx";
import { stands } from "../moves.ts";
import icon from "../icon.png?no-inline";
import { useAwake } from "../awake.ts";
import { useBackMeanwhile } from "../back.ts";
import { Mark, SMALL, TOOL, useNarrow, useRoomy, useUpdates } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { beginsFor, faceOf, halts, isAway, isHeld, isOn, isShell, lastLooked, linkTo, linkToNew, ownOf, paneOf, tabsOf, waitingAfter, wasShell, workspacesOf } from "../pcs.ts";
import { type Asked, pullChoices, PullFoot, useOpens } from "../pull.tsx";
import { standOf } from "../read.ts";
import { remember } from "../remember.ts";
import { Restarted } from "../restarted.tsx";
import { settings, settingsVersion, subscribeSettings } from "../settings.ts";
import { shows, use, used, viewed } from "../used.ts";
import { FIRST_HERE, HOME, isOwn, screenAt, today } from "../way.ts";
import { None, useAway } from "../why.tsx";
import { t } from "../words.ts";
import { onOf } from "../workspaces.ts";
import { Head } from "./head.tsx";
import { Panes } from "./split.tsx";
import { Strip, useLayout } from "./tabs.tsx";

/** What a right click has for a tab and a pane; main.tsx fetches it after the first picture. */
export const usePaneMenu = later(() => import("./pane-menu.tsx"));
const useClose = later(() => import("./close.tsx"));
export const useBoxes = later(() => import("../box/boxes.tsx"));
const useLoad = later(() => import("../load.tsx"));
const useSteps = later(() => import("../steps.ts"));

/** It has no room for a head over one pane, also where it is held on its side and is as wide as a tablet. */
const PHONE = Math.min(screen.width, screen.height) < 500 && matchMedia("(pointer: coarse)").matches;

/** What a face of a pane is given. `front`: it is the one shown of the pane the address names, and so what somebody types into. `behind`: the other face covers it. `offer` puts what else can be done with it into the pane's menu. */
export interface FaceProps extends ScreenProps { pc: PcView; pane: Pane; front: boolean; behind: boolean; offer: ((choices: readonly Choice[]) => void) | undefined }

/** The engine that draws a terminal is as large as all the rest: it comes with the first terminal somebody opens. It is asked for with its letters as they begin to press: to read them takes about as long as a press. */
export const useTerminal = later(() => import("../terminal/face.tsx"));
addEventListener("pointerdown", ({ target }) => { if ((target as Element).closest?.("a[href$='/terminal']:not([target])")) useTerminal.get().then(({ fontsReady }) => fontsReady(), () => {}); });
/** What reads and draws a conversation. The list alone does without it; main.tsx fetches it at once where the page opens at a chat, and else after the list. */
export const useChat = later(() => import("../chat/face.tsx"));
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

/** A device that was asleep hears only so long after somebody came what they came to. */
const CAME_MS = 10_000;

/** One pane, as the face its address names. */
export function PaneScreen(props: ScreenProps) {
  const { pcs, read, at, covered, drafts, folded } = props;
  const address = at["pc"]!;
  const pc = pcs.find((pc) => pc.address === address), pane = pc && paneOf(pc, at["pane"]!);
  /** Collie has a chat and nothing else: no terminal, no files of a project, and no workspace whose tabs could stand over it. */
  const collie = pane?.id === COLLIE, shown = pane && isShell(address, pane) ? "terminal" : named(collie ? "" : at["face"]).face;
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
  const [offered, offer] = useState<readonly Choice[]>([]);
  useAwake(settings.staysLit && pane !== undefined && !covered);

  // read is what somebody comes to, or touches the page at: one that merely stands open says nothing of a person, and the alert is still to come
  const came = useRef<{ place: string; at: number }>(undefined), done = pane?.status === "done";
  useEffect(() => {
    const place = pane && `${address}|${pane.id}`;
    const add = (): void => { if (place && done && !covered && !isOver()) read.add(place, pane); };
    const look = (): void => {
      if (!place || covered || isOver() || !inFront()) { came.current = undefined; return; }
      if (came.current?.place !== place) came.current = { place, at: Date.now() };
      if (isHere() && Date.now() - came.current.at < CAME_MS) add();
    };
    look();
    const leave = onUse(add);
    document.addEventListener("visibilitychange", look);
    for (const kind of ["focus", "blur"]) window.addEventListener(kind, look);
    return () => {
      leave();
      document.removeEventListener("visibilitychange", look);
      for (const kind of ["focus", "blur"]) window.removeEventListener(kind, look);
    };
  });

  const last = !pane && isOn(pc ?? ownOf(pcs)) ? lastLooked(pcs, false) : undefined;
  const away = pc !== undefined && isAway(pcs, pc), elsewhere = waitingAfter(pcs, `${address}|${at["pane"]}`);
  const waiting = elsewhere.length + (pane?.agent && !collie && halts(pane) && !away ? 1 : 0);
  /** The PC answers, but not what runs the terminals there: with the list folded away nothing else tells that. */
  const stuck = pc && isOn(pc) && why ? why.troubleOf(pc) : "";
  // the open list and the foot of a wide window say it themselves
  const count = narrow && !covered ? elsewhere.length : 0;
  const workspace = pc && pane && workspacesOf(pc).find(({ panes }) => panes.includes(pane.id)), pulls = workspace?.pulls;
  const home = pc && workspace ? `${pc.address}|${workspace.id}` : "", kept = useOpen(home), busy = useRef(new Set<number>()), loaded = useBoxes(!narrow), boxFailed = useBoxes.useFailed(), noBoxes = useRef(false);
  if (boxFailed) noBoxes.current = true;
  // a device that may only watch is given no files: what it had open comes back once it may, and what somebody writes in one stays. What a helper says is of its own pane alone, and so is the page in the browser of the PC
  const open = kept.filter(({ id, at, pane }) => at.startsWith("helper/") || at === BROWSER ? paneOf(pc!, pane) || at === BROWSER && isHeld(pc!, pane) : !pc?.watch || !/^(?:file\/|changes$)/.test(at) || busy.current.has(id));
  /** On a PC a link to a box of this workspace opens it beside, and the address stays. */
  function openBeside(event: MouseEvent): void {
    const link = (event.target as Element).closest<HTMLAnchorElement>(`a[href^='${HOME}/']`), place = link && placeOf(screenAt(link.href));
    if (narrow || !place || place.pc !== pc?.address || !workspace?.panes.includes(place.pane) || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const { at } = place, of = paneOf(pc, place.pane);
    const from = link.closest<HTMLElement>("[data-box]")?.dataset["box"];
    const to = { pane: place.pane, at: of ? fixed(of, at) : at };
    change(home, (all) => {
      const then = withOpen(all, to, { from: from === undefined ? undefined : Number(from), busy: [...busy.current], instead: link.dataset["replace"] !== undefined, within: link.dataset["within"] !== undefined });
      if (from === undefined) opens(link, then.find((box) => same(box, to))?.id);
      return then;
    });
  }

  /** The workspace somebody was asked about, whether to close it. */
  const [closing, setClosing] = useState<string | null>(null), close = useClose(closing !== null), menu = usePaneMenu(false);
  useBackMeanwhile(() => setClosing(null), closing !== null && !close);
  // it asks about the workspace that is shown, and of nobody who may only watch
  if (closing !== null && (closing !== home || pc?.watch)) setClosing(null);

  const changes = useChanges(pc, pc?.watch || covered || collie ? undefined : pane, ""), changed = changes && "files" in changes ? changes.files.length : 0;
  const other = FACES.find(({ face }) => face !== shown)!;
  const boxed = !narrow && open.length > 0 && (loaded !== null || !noBoxes.current);
  const showPulls = useOpens(), openPulls = (asked: Asked): void => { showPulls(asked); if (isOwn(address)) used("pull_requests_open"); };
  const layout = useLayout(ownOf(pcs), pc, workspace, pane, drafts);
  const steps = useSteps(), strip = pc && pane && workspace && <Strip pc={pc} away={away} workspace={workspace} pane={pane} read={read} layout={layout} asks={menu !== null} />;
  const toOther = pc && pane && !collie && !isShell(address, pane) && linkTo(pc, pane.id, other.face), kind = (face: string) => face === "terminal" ? "terminal" as const : "chat" as const;
  useKey("face", toOther && !covered ? () => { go(toOther, true); if (isOwn(address)) used(...viewed(kind(other.face), "shortcut", pane.agent)); } : undefined);
  /** For what opens another face: which one, and whose. */
  const views = (face: string, of = pane) => of && use(...viewed(kind(face), "header", of.agent));
  const tab = pc && workspace && tabsOf(pc, workspace).find(({ shape }) => panesIn(shape).includes(pane!.id));
  const faceShown = (one: Pane): string => one === pane ? shown : isShell(address, one) ? "terminal" : named(faceOf(pc!, one.id)).face;
  /** From one face of the pane one is in to the other. Where the head is narrow `turnOf` stands for it, and the tabs keep their room. */
  const switchOf = (one: Pane) => !isShell(address, one) && (
    <nav {...shows("view_switch_header")} className="hidden min-w-0 gap-0.5 rounded-md bg-key p-0.5 @min-[38rem]:flex shadow-[inset_0_0_0_1px_var(--hair)]">{FACES.map(({ face, icon: Icon, label }) => { const on = face === faceShown(one); return (
      <a key={face} href={linkTo(pc!, one.id, face)} data-replace {...!on && views(face, one)} aria-current={on ? "page" : undefined} aria-label={label} title={on ? undefined : written("face", t.toFace[kind(face)])}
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
  const files = pc && pane && !collie && !pc.watch ? { icon: FolderOpen, label: t.files, href: linkToFile(pc, pane.id, pane.folder || "."), uses: isOwn(address) && use(narrow ? "files_by_menu" : "files_by_button") } : null;
  const more = pc && pane && <More label={t.more} head={collie ? undefined : pane.folder} trigger={<><Ellipsis size={18} />{count > 0 && <b className="absolute top-0.5 right-0.5 min-w-4 rounded-full bg-blocked px-1 text-center text-xs/4 font-semibold text-bg">{count}</b>}</>}
    choices={[
      // with nothing uncommitted as well: from there the whole branch is compared
      ...!pc.watch && !collie ? [{ id: "changes", icon: GitCompare, label: changed > 0 ? t.changedFiles(changed) : t.changes, href: linkTo(pc, pane.id, "changes") }] : [],
      ...elsewhere[0] ? [{ icon: CircleHelp, label: t.nextWaiting, hint: String(elsewhere.length), keys: written("waiting"), href: elsewhere[0] }] : [],
      ...offered,
      ...narrow && files ? [files] : [],
      ...!roomy && alerts.can ? [{ icon: alerts.icon, label: t.alerts, hint: t.alertsNow(alerts.is), act: alerts.turn }] : [],
      // the list's search field is gone while folded
      ...!narrow && folded ? [{ icon: Search, label: t.search, keys: written("search"), act: () => press("search") }] : [],
      ...!collie && settings.pulls && isOn(pc) && !pc.watch ? [{ icon: GitPullRequest, label: t.pullRequests, act: () => openPulls({ of: `${pc.address}|` }) }] : [],
      ...collie ? [] : [{ icon: Globe, label: t.webPage, href: linkTo(pc, pane.id, BROWSER) }],
      ...workspace && !pc.watch ? [{ icon: Bot, label: t.newAgentTab, href: linkToNew(pc, workspace.id) }] : [],
      { icon: Link, label: t.copyLink, act: () => void copyTold(location.href, "link") },
      // from then on this device stays with those
      ...collie ? [] : [FIRST_HERE ? { icon: Undo2, label: t.toEarlier, href: today(address, pane.own ?? pane.id, shown || "chat"), act: () => remember(SCREENS, "today") } : { icon: ExternalLink, label: t.openInOld, href: today(address, pane.own ?? pane.id, shown || "chat") }],
      ...narrow && pulls ? pullChoices(pulls, pc.watch ? undefined : (url) => openPulls({ of: home, url })) : [],
      ...workspace && !workspace.loose && !pc.watch ? [{ icon: X, label: t.closeWorkspace, part: "", ends: true as const, act: () => setClosing(home) }] : [],
    ]} />;
  return (
    <main data-away={isOwn(address) ? undefined : ""} className="pane flex h-full min-w-0 flex-col bg-panel max-wide:has-[.composer.over]:not-has-[.opened]:[--over:2rem]" onClick={openBeside}>
      <header ref={stands} className="relative flex-none border-hair bg-chrome pt-safe max-wide:border-b">
        <p role="status" className="pointer-events-none absolute top-full right-2 z-10 mt-1.5 max-w-85 rounded-md border border-hair-strong bg-pop px-3 py-2 text-xs text-text shadow-menu empty:hidden">{alerts.said}</p>
        <div className="@container flex h-12.75 items-center gap-2 pr-[calc(.75rem+env(safe-area-inset-right,0px))] pl-[calc(.75rem+var(--beside,env(safe-area-inset-left,0px)))] wide:h-10.25">
          {narrow && !covered && <a className={`back ${TOOL}`} href={`${HOME}/`} aria-label={elsewhere.length ? t.backWaiting(elsewhere.length) : t.back}><Menu size={18} /></a>}
          {narrow && covered && <><span className="grid size-11 flex-none place-items-center"><img className="rounded-sm" width={22} height={22} src={icon} alt="Ovis" /></span>{pc && <span className="min-w-0 flex-1 truncate font-semibold tracking-tight text-strong">{pc.name}{workspace && <small className="ml-2 text-xs font-normal text-dim">{workspace.name}</small>}</span>}</>}
          {narrow && !covered && pane && <Mark agent={pane.agent} />}
          <div data-title={narrow && !covered ? "" : undefined} className={narrow && !covered ? "min-w-0 flex-1" : "sr-only"}>
            <h1 className="truncate leading-tight font-semibold tracking-tight text-strong">{pane ? narrow ? pane.agent ? pane.topic ?? pane.title : nameOf(pane.folder) || pane.title : pane.title : "Ovis"}</h1>
            {/* two agents may have one name */ narrow && !covered && pc && workspace && <p className="flex truncate text-xs/tight text-dim">{pcs.length > 1 && <><span className="max-w-1/2 flex-none truncate">{pc.name}</span><span aria-hidden className="mx-1">›</span></>}<span className="truncate">{workspace.name}</span></p>}
          </div>
          {!narrow && <div className="min-w-0 flex-1">{collie ? <span aria-hidden className="flex items-center gap-2 px-1.5 text-sm font-semibold text-strong"><Mark agent={pane.agent} size={16} />{pane.title}</span> : strip}</div>}
          {pc && pane && !collie && (narrow
            ? !isShell(address, pane) && FACES.map(({ face, icon: Icon, label }) => face !== shown && <a key={face} className={TOOL} href={linkTo(pc, pane.id, face)} data-replace {...shows("view_switch_header")} {...views(face)} aria-label={label} title={label}><Icon size={18} /></a>)
            : <>{switchOf(pane)}{turnOf(pane, `${TOOL} @min-[38rem]:hidden`, 16)}{files && <a {...files.uses} className={TOOL} href={files.href} aria-label={files.label} title={files.label}><FolderOpen size={16} /></a>}</>)}
          {roomy && <AlertButton {...alerts} />}
          {more}
        </div>
      </header>
      {closing !== null && close && pc && workspace && <close.CloseWorkspace key={home} {...{ pc, workspace, layout }} onClose={() => setClosing(null)} />}
      {menu && pc && pane && workspace && <menu.PaneMenu key={`menu ${home}`} {...{ pc, workspace, layout, offered }} shown={pane} />}
      {steps && !covered && pc && pane && workspace && <steps.Steps {...{ pcs, pc, workspace, pane, layout }} />}
      <Restarted pcs={pcs} />
      {narrow && strip}
      {narrow && pc && pane && shown !== "terminal" && why && <why.Trouble pcs={pcs} pc={pc} />}
      {layout.said}
      {gone && left && <left.Gone kind={gone} href={today(address, at["pane"], shown || "chat")} close={() => drafts.readLeft(address)} />}
      {pc && pane ? <div className="flex min-h-0 flex-1 wide:bg-chrome">
        <div className="flex min-w-0 flex-1 flex-col wide:bg-chrome wide:px-0.75"><Panes key={address} pc={pc} tab={tab} shown={pane} layout={layout}
          beside={boxed ? { from: open.map(({ pane }) => pane), draw: (size, resize) => loaded && <loaded.Boxes pc={pc} pane={pane} workspace={home} boxes={open} busy={busy} size={size} resize={resize} /> } : null}
          head={!narrow && tab && !(PHONE && "pane" in tab.shape) ? (one) => <Head pc={pc} workspace={workspace!} tab={tab} pane={one} on={one === pane} layout={layout} asks={menu !== null} turn={turnOf(one)}
            status={!one.agent || away ? null : standOf(seen, `${address}|${one.id}`, one)} /> : undefined}
          face={(one) => <><Restarted key={`stopped ${address}|${one.id}`} pcs={[pc]} pane={one.id} />{one.unrestored ? why ? <why.Unrestored pane={one} /> : <Awaited part={useAway} /> : <Faces {...props} pc={pc} pane={one} shown={faceShown(one)} front={one === pane && !covered} offer={one === pane ? offer : undefined} />}</>} /></div>
      </div> : <p className="m-auto p-8 text-center text-dim"><None pcs={pcs} pc={pc} />{pc?.connection === "update" && <> <a className="text-accent" href={today(address, at["pane"], shown || "chat")}>{t.openInOld}</a></>}{last && <> <a className="text-accent" href={last} data-replace>{t.toLast}</a></>}</p>}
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
    </main>
  );
}

/** The face shown of a pane, and behind it those that stay. */
function Faces({ shown, front, offer, ...given }: Omit<FaceProps, "behind"> & { shown: string }) {
  const [opened, setOpened] = useState<readonly string[]>([shown]);
  if (!opened.includes(shown)) setOpened([...opened, shown]);
  return <div className="relative min-h-0 flex-1">{FACES.map(({ face, Face, stays }) => (face === shown || stays && opened.includes(face)) && (
    <div key={face} className={`absolute inset-0 flex flex-col ${face === shown ? "" : "invisible"}`}><Held of={face === shown}><Face {...given} front={front && face === shown} behind={face !== shown} offer={face === shown ? offer : undefined} /></Held></div>
  ))}</div>;
}
