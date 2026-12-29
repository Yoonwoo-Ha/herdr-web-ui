import "./old.ts";
import "./typed-whole.ts";
import { arrivalOf, leaving } from "./arrival.ts";
import { tapped } from "./tapped.ts";
import { Plus, SquareTerminal } from "lucide-react";
import { type ComponentType, type ReactNode, StrictMode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { alertsNow, alertTrouble, stayOn, TURNED } from "./alerts.ts";
import { Beside } from "./beside.tsx";
import { BTN_PRIMARY } from "./buttons.ts";
import { askAhead } from "./chat/ahead.ts";
import { Drafts } from "./drafts.ts";
import { cameAlone, drawn, go, isLeaving, isShown, lead, led, onNavigate, placeNow, removed } from "./go.ts";
import "./app-offer.ts";
import { ON_HOME } from "./home.ts";
import { Broke, Held, useBroken } from "./held.tsx";
import { arrive, isHere, tellHere } from "./here.ts";
import { takeKey } from "./key.ts";
import { keptUnder, STORE_MS } from "./kept.ts";
import { keysNow, onKey, useKey } from "./keys.ts";
import { firstThat, type Later, later } from "./later.ts";
import { letters } from "./letters.ts";
import { useFollow } from "./follow-focus.ts";
import { follow } from "./linked.ts";
import type { News } from "./news.ts";
import { followLocks } from "./locks.ts";
import { Outbox } from "./outbox.ts";
import { Logo, UNDER, useMarks, useNarrow } from "./parts.tsx";
import type { PcKept, PcView } from "./pc.ts";
import { PullsHere } from "./pull.tsx";
import { besideOf, canBegin, faceOf, hasBegun, inNeed, isAway, isOn, lastLooked, linkTo, ownOf, paneOf, pcOf, Pcs, placeAt, seenWith, shownOf, toldBy, waitingAfter, workspacesOf } from "./pcs.ts";
import { ReadMarks } from "./read.ts";
import { useArrange } from "./screens/agents.tsx";
import { nameOf, placed } from "./box/first.ts";
import { SHOWN, useOpen } from "./box/open.ts";
import { BoxScreen } from "./screens/box.tsx";
import { fileIn, FileScreen } from "./screens/file.tsx";
import { List, useListMenu, useNotice, useUsage } from "./screens/list.tsx";
import { NewScreen } from "./screens/new.tsx";
import { PaneScreen, useBoxes, useChat, usePaneMenu, useTerminal } from "./screens/pane.tsx";
import { usePlus, useSpaces } from "./screens/plus.tsx";
import { SettingsScreen } from "./screens/settings.tsx";
import { newerPage } from "./page.ts";
import { taking } from "./taking.ts";
import { LAST, OUT, recall, remember } from "./remember.ts";
import { Restarted } from "./restarted.tsx";
import { followPc, followTheme, settings, subscribeSettings } from "./settings.ts";
import { soon } from "./soon.ts";
import { firstSeen, opens } from "./timings.ts";
import { HOME, leadsIn, pcIn, screenAt, SERVED, shows } from "./way.ts";
import { language, learn, t } from "./words.ts";
import { worker } from "./worker.ts";
import { say } from "./writing.ts";
import { None } from "./why.tsx";
import { view } from "./workspaces.ts";
import "./style.css";

/** What every screen is given: the PCs as they are known now, what its path names (`/pane/:pane` gives `pane`, and `pc` is the address of its PC), and what this device keeps. */
export interface ScreenProps { pcs: readonly PcView[]; at: Record<string, string>; /** Its own path after HOME, which is not the address while it is `covered`. */ path: string; outbox: Outbox; drafts: Drafts; read: ReadMarks; /** The list lies over it: nobody looks at it now. */ covered: boolean; /** On a PC, the list beside the screen is folded to its strip of marks. */ folded: boolean; /** What somebody is in that is only shown around the tab, by `address|pane`; "" for the tab. */ place: string }

/** Every screen beside the list and the path it stands at, after the address of its PC. A new one is its file and its line; any other path is the list alone. */
const SCREENS: readonly (readonly [path: string, screen: ComponentType<ScreenProps>])[] = [
  ["/pane/:pane/file/:path", BoxScreen], ["/pane/:pane/web/:page", BoxScreen], ["/pane/:pane/helper/:task", BoxScreen], ["/pane/:pane/changes", BoxScreen], ["/pane/:pane", PaneScreen], ["/pane/:pane/:face", PaneScreen],
  ["/file/:path", FileScreen],
];
/** Where new work begins, which lies over the screen as the settings do. */
const NEW = ["/new", "/new/:workspace", "/new/:workspace/:for"];

/** What `path` names in `pattern`, and as `pc` the address of the PC it begins with, or null when it is another path. */
function match(pattern: string, path: string): Record<string, string> | null {
  const pc = pcIn(path), [wanted, given] = [pattern, path.slice(pc.length)].map((text) => text.split("/").filter(Boolean));
  if (wanted!.length !== given!.length || !wanted!.every((part, i) => part.startsWith(":") || part === given![i])) return null;
  try { return Object.fromEntries([["pc", pc] as const, ...wanted!.flatMap((part, i) => part.startsWith(":") ? [[part.slice(1), decodeURIComponent(given![i]!)]] : [])]); } catch { return null; }
}

const useSheet = later(() => import("./sheet.tsx"));
/** Comes after the first picture, or with the first thing it has to tell. */
const useNote = later(() => import("./note.tsx"), "first");
const useSpoken = later(() => import("./spoken.tsx"), "first");
const useLinks = later(() => import("./link-menu.tsx"));
const useTip = later(() => import("./link-tip.tsx"));
const useAsksCard = later(() => import("./asks-card.tsx"), "first");
const useHerdrKeys = later(() => import("./herdr-keys.ts"));
/** Neither the WebView of the Android app nor the app of an iPhone's home screen has a menu of its own for a link that a finger rests on. */
const NO_LINK_MENU = ON_HOME || "Capacitor" in window && /Android/.test(navigator.userAgent);
/** Loaded only where somebody wants it, and at once: the first press on the page lets it sound. */
const sounds = settings.sound ? import("./sound.ts").catch(() => null) : null;
/** Until what finds out the news is here there is none. */
const never = () => () => {};
/** The pane somebody looks at, also before that is here. */
let looks: string | undefined;

/**
 * The Enter or Ctrl+D somebody pressed last in a terminal or the line for messages: whoever ends a pane by their own hand
 * did it with that, a moment ago. They may press it once more, or hold it, until they see that it has led on: that was
 * meant for the pane that ended, and would end the next one too.
 */
let ended: { at: number; box: Element } | undefined, pressed = 0;
const ENDS_MS = 3_000, SEEN_MS = 500, WAIT_PC_MS = 3_000;
window.addEventListener("keydown", (event) => {
  const { target, timeStamp, keyCode } = event;
  if (!event.repeat) pressed = timeStamp;
  if (pressed < led.at + SEEN_MS) { event.preventDefault(); return event.stopImmediatePropagation(); }
  onKey(event);
  // by its number, as the terminal takes it: with Hangul or Cyrillic that key has another letter
  ended = (keyCode === 13 || (event.ctrlKey && keyCode === 68)) && target instanceof Element && target.matches(".terminal textarea, .composer [role=combobox]") ? { at: timeStamp, box: target } : undefined;
}, true);

/** The app stands on the page: it has been drawn, and nothing broke. */
let stands!: () => void;
const standing = new Promise<void>((resolve) => { stands = resolve; });

function App({ all, useNews, outbox, drafts, read, workspaceLink }: { all: Pcs; useNews: Later<News>; workspaceLink: boolean } & Pick<ScreenProps, "outbox" | "drafts" | "read">) {
  const views = useSyncExternalStore(all.subscribe, all.views);
  // `set`: the address of what lies over the screen at `path`, the settings or new work
  const [screens, place] = useSyncExternalStore(onNavigate, () => `${[...new Set([drawn(), screenAt(location.href)])].map((at) => at.slice(HOME.length)).join(" ")}\n${placeNow()}`).split("\n") as [string, string], [path, set] = screens.split(" ") as [string, string?];
  // the names of the buttons have their keys beside them
  useSyncExternalStore(subscribeSettings, keysNow);
  const byHerdr = useSyncExternalStore(subscribeSettings, () => settings.herdrKeys), herdrKeys = useHerdrKeys(byHerdr);
  useEffect(() => byHerdr ? herdrKeys?.begin() : undefined, [byHerdr, herdrKeys]);
  const narrow = useNarrow();
  const find = (path: string) => SCREENS.flatMap(([pattern, Screen]) => { const at = match(pattern, path); return at ? [{ Screen, at, path }] : []; })[0];
  /** The address names a PC that the list does not have, or not yet: nothing of another one comes in its place. */
  const unlisted = pcIn(path) !== "" && !views.some(({ address }) => address === pcIn(path));
  // that of the PC alone says so as that of a pane there does, once the list is here
  const here = find(path) ?? (unlisted && ownOf(views).seen !== null ? find(`${pcIn(path)}/pane/-`) : undefined), begins = set === undefined ? null : NEW.reduce<Record<string, string> | null>((at, pattern) => at ?? match(pattern, set), null);
  const shown = here ?? (narrow && !unlisted ? find(recall(LAST) ?? "") : undefined);

  // whoever looks at a pane when it ends goes to the one beside it, or to the next if that ends before they are there. The browser may take a moment, in which the pane is drawn as it was whatever else is told: or all that stands around it would be taken away and made anew
  const stood = useRef<{ key: string; views: readonly PcView[]; pc: PcView; pane: string; /** Where it leads, once it does, and whether that is somebody's own doing. */ next?: string; mine?: boolean }>(undefined), [, again] = useState(0);
  const pane = shown?.Screen === PaneScreen ? shown.at["pane"]! : undefined, key = pane === undefined ? "" : `${shown!.at["pc"]}|${pane}`, pc = views.find(({ address }) => address === shown?.at["pc"]);
  const missing = pane !== undefined && (!pc || (pc.connection === "live" && !paneOf(pc, pane)));
  const was = stood.current, leads = here && isLeaving() && was?.next !== undefined && was.key === key;
  const gone = leads || (pc && missing && (was?.key === key || was?.next === key)) ? was : undefined, pcs = gone && here ? gone.views : views;
  // where nothing stands beside the list of a wide window, what was looked at last does; and what was before that, where its PC now says that it has ended, or does not answer while others do
  const opened = useRef<string>(undefined), came = opened.current === HOME + path;
  // and the app that is opened on a phone begins there too, until somebody touches it: the list they go to later, or load again there, is what they want
  const [isFresh, setFresh] = useState(() => path === "/" && set === undefined && history.state === null);
  // Settings take the query out of the address before the PC may have answered. A workspace bookmark owns the
  // initial selection until its pane opens or somebody picks another one. A closed workspace stays on the list.
  const finding = useRef(workspaceLink);
  // A pane in the address can be gone. Only a pane the PC confirms ends the wait.
  useLayoutEffect(() => {
    if (finding.current && here && pc?.connection === "live" && !pcOf(pc)?.problem && paneOf(pc, here.at["pane"]!)) finding.current = false;
  });
  const seeks = !finding.current && !unlisted && (narrow ? isFresh : !shown || (came && (missing || isAway(views, pc!))));
  const [waited, setWaited] = useState(false);
  const last = seeks ? lastLooked(views, narrow || !waited, !narrow) : undefined;
  const waits = seeks && !narrow && last === undefined && !waited && lastLooked(views, false) !== undefined;
  useEffect(() => {
    if (!waits) return;
    const timer = setTimeout(() => setWaited(true), WAIT_PC_MS);
    return () => clearTimeout(timer);
  }, [waits]);
  useEffect(() => { if (!seeks && waited) setWaited(false); }, [seeks, waited]);
  useEffect(() => {
    if (!isFresh) return;
    const over = (): void => setFresh(false);
    if (path !== "/") return over();
    const timer = setTimeout(over, WAIT_PC_MS), heard = new AbortController();
    for (const type of ["pointerdown", "keydown"]) addEventListener(type, over, { capture: true, signal: heard.signal });
    return () => { clearTimeout(timer); heard.abort(); };
  }, [isFresh, path]);
  // a list that somebody has come back to, or was left at, is no app just opened when it is loaded again: its place in the history says so
  useEffect(() => { if (!isFresh && path === "/" && set === undefined && history.state === null) history.replaceState({}, ""); }, [isFresh, path, set]);
  useLayoutEffect(() => {
    // its keyboard is for who types nowhere else, nor had begun to in the one before it
    if (last !== undefined) return go(opened.current = last, true, came || cameAlone() || document.activeElement !== document.body);
    if (came && missing) go(`${HOME}/`, true);
    // the list has gone without a PC that was removed here: before that its panes are still among what was looked at last. Whoever comes to one later is told that it is gone
    for (const address of removed) if (!views.some((one) => one.address === address)) {
      removed.delete(address);
      if (shown?.at["pc"] !== address) continue;
      remember(LAST, null);
      if (here) go(`${HOME}/`, true, true); else again((n) => n + 1);
    }
    // from here on it stands there as one that somebody chose
    if (!came || missing || pc?.connection === "live") opened.current = undefined;
  });
  useLayoutEffect(() => { opens(pane === undefined ? null : key); }, [key, pane]);
  const reaches = views.some(({ connection }) => connection === "live") ? true : views.every(({ connection }) => connection !== "connecting") ? false : null;
  useEffect(() => { if (reaches !== null) firstSeen(reaches); }, [reaches]);
  useLayoutEffect(() => {
    if (leads) return;
    if (!gone) {
      const there = was?.next === key;
      // a key pressed once more, as nothing seemed to happen, is not meant for this one
      if (there && was.mine) led.at = performance.now();
      // one that is not there when somebody comes to it, as from an old alert, is not answered with another
      if (pane === undefined || (pc && missing)) stood.current = undefined; else if (pc?.connection === "live") stood.current = { key, views, pc, pane };
      // whether this one is still there is told later. What led here leads nobody who comes back to it
      else if (was?.next !== undefined) stood.current = there || was.key === key ? { key, views: was.views, pc: was.pc, pane: was.pane } : undefined;
      return;
    }
    // where nothing is beside it a wide window goes on with what was looked at before that, in one step: what is only shown around the tab stays as it is
    const beside = besideOf(gone.pc, pc!, gone.pane), before = beside === undefined && !narrow ? lastLooked(views, true, true, isShown) : undefined, next = (beside === undefined ? before ?? `${HOME}/` : linkTo(pc!, beside)).slice(HOME.length);
    // under the list of a phone it is only another one that waits there
    if (!here || beside === undefined) remember(LAST, beside === undefined ? null : next);
    if (!here) { stood.current = undefined; return again((n) => n + 1); }
    const mine = gone.mine ?? (ended !== undefined && ended.box === document.activeElement && performance.now() - ended.at < ENDS_MS);
    if (mine) led.at = performance.now();
    stood.current = { ...gone, key, next: beside === undefined ? "" : `${pc!.address}|${beside}`, mine };
    opened.current = before;
    // where that has to wait it leads on only from here: somebody may have pressed a link before
    go(HOME + next, true, !mine, () => drawn() === HOME + path);
  });
  useEffect(() => { if (here && !gone && pc) remember(LAST, path); });
  const FOLDED = "ovis:next-list-folded", [folded, setFolded] = useState(() => recall(FOLDED) === "1"), fold = (now: boolean) => (): void => { setFolded(now); remember(FOLDED, now ? "1" : ""); };
  const at = shown?.at ?? {}, given = { pcs, at, path: shown?.path ?? "", outbox, drafts, read, covered: !here, folded, place };
  // a pane opened by its address comes first; the list behind it is made ready once it stands
  const [ready, setReady] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setReady(true), 1_000); return () => clearTimeout(timer); }, []);
  const address = at["pc"] ?? "", chosen = at["pane"] === undefined ? undefined : `${address}|${at["pane"]}`, /** What the list has lit, and leads. */ isIn = place || chosen;
  // of a PC that is not in the list nothing was looked at
  useEffect(() => { if (here && pc && chosen !== undefined) view(chosen); });
  // today's Ovis and its alerts have herdr's own id of a pane that went to another workspace: the address is made that of the pane. Once it has shown a pane it is that one's, also when that is closed
  const [had] = useState(() => new Set<string>()), of = pcs.find((pc) => pc.address === address), asked = here && of && at["pane"];
  useLayoutEffect(() => {
    if (!asked || !chosen) return;
    const told = toldBy(of, asked);
    if (paneOf(of, asked)) had.add(chosen);
    // what was kept from an earlier visit may know another one by that id
    else if (told && of.connection === "live" && !had.has(chosen)) go(HOME + path.replace(/\/pane\/[^/]+/, `/pane/${encodeURIComponent(told)}`), true);
  });
  const beside = placeAt(pcs, place), looked = here && set === undefined ? chosen : undefined, sees = looked && isIn, waiting = waitingAfter(pcs, sees, beside ? faceOf(beside.pc, beside.pane.id) : at["face"])[0];
  useFollow(looked === undefined ? undefined : of, at["pane"], drafts);
  const news = useNews();
  // also as something is shown or taken away, which nobody has to be in for that
  useOpen(SHOWN);
  useEffect(() => { looks = sees; news?.look(sees, looked); });
  const needs = inNeed(views), title = here && of && (at["path"] !== undefined && at["pane"] === undefined ? nameOf(placed(fileIn(path.slice(of.address.length + 1))).path) : at["pane"] !== undefined && paneOf(of, at["pane"])?.title);
  useEffect(() => { document.title = `${needs > 0 ? `(${needs}) ` : ""}${title ? `${title} · ` : ""}Ovis`; }, [needs, title]);
  useEffect(stands, []);
  useKey("waiting", waiting === undefined ? undefined : () => lead(waiting));
  // another choice of what panes open in puts the one under the settings on it too
  const opensIn = useSyncExternalStore(subscribeSettings, () => settings.opensWith), [openedIn, setOpenedIn] = useState(opensIn), turns = openedIn !== opensIn && set !== undefined && here?.Screen === PaneScreen;
  useLayoutEffect(() => {
    if (openedIn === opensIn) return;
    setOpenedIn(opensIn);
    if (turns && of) go(linkTo(of, at["pane"]!), true);
  });
  // before the list is drawn, whose link to this pane leads to the face one sees
  if (!turns && of && shown?.Screen === PaneScreen && !(at["face"] !== "terminal" && paneOf(of, at["pane"]!)?.agent === null)) seenWith(address, at["pane"]!, at["face"] ?? "");
  const newSpace = usePlus(pcs, isIn);
  const list = (hide?: () => void) => <Held as="list"><PullsHere pcs={pcs} drafts={drafts}><List {...given} chosen={isIn} front={chosen} hide={hide} newSpace={newSpace} /></PullsHere></Held>;
  const screen = shown ? <Held of={`${!here} ${shown.path}`} as="screen"><PullsHere pcs={pcs} drafts={drafts}><shown.Screen {...given} /></PullsHere></Held> : <main className="pane flex h-full bg-panel"><p className="m-auto p-8 text-center text-dim"><Nothing pcs={pcs} /></p></main>;
  // under the open list of a phone it waits: the list itself tells who asks
  const top = useNote(useSyncExternalStore(news?.subscribe ?? never, () => (news?.items().length ?? 0) > 0)), note = news && top && (here || !narrow) && <top.Note pcs={pcs} news={news} outbox={outbox} />;
  const spoken = useSpoken(), links = useLinks(NO_LINK_MENU), tip = useTip(), asks = useAsksCard();
  // the screen stands at the same place in both, so that a phone that is turned loses nothing that was begun on it
  return <>{spoken && <spoken.Spoken />}{links && <links.LinkMenu />}{tip && <tip.LinkTip />}{asks && <asks.AsksCard pcs={views} />}{newSpace.part}<Left all={all} pcs={views} /><Beside {...{ pcs, read, folded, fold, newSpace, list: narrow ? null : list }} chosen={isIn} under={set !== undefined} toList={() => { if (here) go(`${HOME}/`); else if (shown) go(`${HOME}${shown.path}`); }}><div className="relative flex h-full min-w-0 flex-col">
    {/* the uppermost of both leaves the room for what lies over the top of the page */ !narrow && shown?.Screen !== PaneScreen && <div className="peer bg-chrome pt-safe empty:hidden"><Restarted pcs={pcs} /></div>}
    {shown || !narrow ? <div className="min-h-0 flex-1 peer-[:not(:empty)]:[--top:0px]">{screen}</div> : <header className="flex h-[calc(3.25rem+var(--top))] items-center border-b border-hair bg-chrome px-safe-3 pt-safe"><Logo height={24} /></header>}
    {narrow && (ready || !here) && <Over open={!here} under={set !== undefined} onClose={shown && (() => go(`${HOME}${shown.path}`))}>{list()}</Over>}{note}
  </div></Beside><Held of={set} as="screen"><NewScreen {...given} open={begins !== null} at={begins ?? {}} /><SettingsScreen {...given} open={set !== undefined && !begins} at={match("/settings/:page", set ?? "") ?? {}} /></Held></>;
}

/** What a terminal showed last is kept by what the list says. A part of its own, as the page is not to be drawn anew when the first terminal comes. */
function Left({ all, pcs }: { all: Pcs; pcs: readonly PcView[] }) {
  const terminals = useTerminal(false);
  useEffect(() => terminals?.forget(pcs));
  // and at once: a question may come and go before the page is drawn again
  useEffect(() => terminals ? all.subscribe(() => terminals.forget(all.views())) : undefined, [all, terminals]);
  return null;
}

/** What a wide window says beside its list while there is nothing to show there. */
function Nothing({ pcs }: { pcs: readonly PcView[] }) {
  const own = ownOf(pcs);
  if (shownOf(pcs).some((pc) => !isAway(pcs, pc) && workspacesOf(pc).length > 0)) return t.pick;
  if (!isOn(own) || pcOf(own)?.problem) return <None pcs={pcs} pc={own} />;
  return <><SquareTerminal size={20} aria-hidden className="mx-auto mb-3" /><b className="block font-semibold text-strong">{own.name}</b>{t.noneOpen}
    {canBegin(pcs, own) && <a className="mx-auto mt-4 flex min-h-9 w-max items-center gap-2 rounded-md border border-hair-strong bg-raised px-3.5 text-sm font-medium text-strong hover:bg-hover touch:min-h-11" href={`${HOME}${own.address}/new`}><Plus size={16} />{t.newWork}</a>}</>;
}

const focus = (box: HTMLElement | null): void => box?.focus();

/** The list of a phone, over the pane: a drawer, or before that has come only a box, which stays one until it is closed. */
function Over({ open, under, onClose, children }: { open: boolean; /** The settings or new work lie over it: what closes something closes them. */ under: boolean; /** Without it nothing is open below: it stays, and takes all the width. */ onClose: (() => void) | undefined; children: ReactNode }) {
  const alone = !onClose, come = useSheet(), [sheet, setSheet] = useState(come), [whole, setWhole] = useState(alone), width = whole ? "w-full" : "w-75 max-w-[80vw]";
  // on its way out it stays as wide as it was, and then something is open below it
  if (open && whole !== alone) setWhole(alone);
  // never while somebody looks at the list: what is under the finger would be made anew
  if (!open && sheet !== come) { setSheet(come); setWhole(false); }
  if (sheet) return <sheet.Side label={t.workspaces} {...{ open, under, width }} onClose={under ? undefined : onClose} onGone={() => setWhole(false)}>{children}</sheet.Side>;
  return open && <div inert={under} role="dialog" aria-modal aria-label={t.workspaces} tabIndex={-1} ref={focus} className={`fixed inset-0 z-30 bg-scrim outline-none ${UNDER}`} onKeyDown={({ key }) => { if (key === "Escape") onClose?.(); }}
    onClick={({ target, currentTarget }) => { if (target === currentTarget) onClose?.(); }}><div className={`h-full ${width}`}>{children}</div></div>;
}

/** No bar of a browser takes as much as the lowest keyboard. */
const KEYBOARD_PX = 120;
/** A line to write in and what stands around it need more: an iPhone that was turned with its keyboard open may tell of less than nothing. */
const LEAST_PX = 48;
/** What a phone tells while it is turned is over sooner: iOS 27 passes other heights for up to 0.11 s. */
const STANDS_MS = 300;
/** What a keyboard left of the page, by the width of that. Tomorrow it may be another one: each right height that stands takes the place of the one before. */
const KEYBOARD = "ovis:next-keyboard";
/** The app was turned: iOS goes on with its wrong heights where the page is loaded anew, until the app is started again. */
const WAS_TURNED = "ovis:next-turned";
/** So much of the page the box gets where nobody has written on this iPhone yet, held upright and sideways. Upright less than any keyboard seen has left: a gap over the keys is better than a box behind them. Sideways the line of the PC's load stands lowest, and in less room than this it would lie over the words. */
const LEFT = { upright: .45, sideways: .27 };
function keptKeyboards(of: () => string | null): [number, number][] {
  try {
    const all = JSON.parse(of() ?? "[]") as [number, number][];
    return all.filter(([width, height]) => typeof width === "number" && height >= LEAST_PX);
  } catch { return []; /* what is there is not from here */ }
}
function wasTurned(): boolean { try { return sessionStorage.getItem(WAS_TURNED) !== null; } catch { return false; } }
/** The part of the window a keyboard leaves free, which a phone's browser does not take off the page by itself. */
function followKeyboard(): void {
  const view = window.visualViewport;
  if (!view) return;
  // an iPad has keys of its own more often, and nobody has seen it tell of a wrong height
  const inApp = (navigator as { standalone?: boolean }).standalone === true && navigator.userAgent.includes("iPhone");
  let free = view.height, wide = document.documentElement.clientWidth, turned = inApp && wasTurned(), stands: ReturnType<typeof setTimeout> | undefined;
  /** How high the page was at the most, by its width, and what a keyboard left of that: since the app was started, and before, when it may have been another one. */
  const most = new Map<number, number>(), left = new Map(keptKeyboards(() => sessionStorage.getItem(KEYBOARD))), before = new Map(keptKeyboards(() => recall(KEYBOARD)));
  const fit = (): void => {
    if (view.scale > 1.01) return;
    const { style, clientWidth, clientHeight } = document.documentElement, told = view.height, isOne = told >= LEAST_PX, writes = document.activeElement?.matches("input, textarea, [contenteditable]") === true;
    if (isOne) most.set(clientWidth, Math.max(clientHeight, most.get(clientWidth) ?? 0));
    // held sideways it may never have been seen without a keyboard, and is as high as the screen is wide
    const isSideways = inApp && clientWidth === Math.max(screen.width, screen.height), whole = Math.max(most.get(clientWidth) ?? clientHeight, isSideways ? Math.min(screen.width, screen.height) : 0), isOpen = writes && whole - told > KEYBOARD_PX;
    if (inApp && clientWidth !== wide && !turned) {
      turned = true;
      try { sessionStorage.setItem(WAS_TURNED, "1"); } catch { /* until the page is loaded anew */ }
    }
    // once an iPhone was turned, the app of its home screen is told a wrong height at each one that opens, until it is started anew: less than nothing, or only the bar over the keys. No other number there says it right
    const isWrong = !isOne || (turned && writes && !isOpen && told < whole);
    // of one from before and a guess the lower one: a gap over the keys, and no box behind them
    const guess = Math.min(before.get(clientWidth) ?? Infinity, turned ? Math.round(whole * (isSideways ? LEFT.sideways : LEFT.upright)) : Infinity);
    const height = !isWrong ? told : (writes ? left.get(clientWidth) ?? (guess < Infinity ? guess : undefined) : undefined) ?? (isOne ? told : clientWidth === wide ? free : clientHeight);
    clearTimeout(stands);
    // at once where it is the first one or lower than that, as somebody may turn it right away. On the way of a turn it tells of higher ones: such a one has to stand first
    if (isOpen && !isWrong && told !== left.get(clientWidth)) {
      const known = (): void => {
        left.set(clientWidth, told);
        before.set(clientWidth, told);
        if (!inApp) return;
        remember(KEYBOARD, JSON.stringify([...before]));
        try { sessionStorage.setItem(KEYBOARD, JSON.stringify([...left])); } catch { /* until the page is loaded anew */ }
      };
      if (told <= (left.get(clientWidth) ?? before.get(clientWidth) ?? Infinity)) known(); else stands = setTimeout(known, STANDS_MS);
    }
    style.setProperty("--height", `${height}px`);
    // an iPhone says that the bar at the lower edge takes its room under the keyboard too. In the app of its home screen the page itself gets lower with what is seen of it, as a window does that somebody makes smaller
    if (clientHeight - height > KEYBOARD_PX || (writes && whole - height > KEYBOARD_PX)) style.setProperty("--foot", "0px"); else style.removeProperty("--foot");
    if (view.offsetTop > 0) window.scrollTo(0, 0);
    // that takes a field far down out of sight again, which the browser had just moved above the keyboard
    const field = document.activeElement;
    if (height < free && field?.matches("input, textarea:not(.xterm-helper-textarea)")) field.scrollIntoView({ block: "nearest" });
    free = height;
    wide = clientWidth;
  };
  view.addEventListener("resize", fit);
  view.addEventListener("scroll", fit);
  fit();
}

const useDoor = later(() => import("./door.tsx"), "first");
/** Before all else stands the door of the PC that has served the page, while it does not let this device in: until it does, also where the line breaks meanwhile. */
function Inside({ all, children }: { all: Pcs; children: ReactNode }) {
  // that alone: a chat tells of itself many times a second
  const connection = useSyncExternalStore(all.subscribe, () => ownOf(all.views()).connection), [out, setOut] = useState(() => recall(OUT) !== null);
  /** What the PC told over the line of before says nothing of whoever has signed out since. */
  const [stale, setStale] = useState(false), refused = useRef(false);
  /** Somebody asked in this window to be let in. `tried` counts what an address brought in vain, which a new door says. */
  const asked = useRef(false), [tried, setTried] = useState(0);
  /** Opened just now by a device that was out: the first word of the PC says whether it still is, and nobody can have typed here before. */
  const [fresh, setFresh] = useState(out);
  const open = connection === "live" && !stale, shut = connection === "signed_out" || out, part = useDoor(shut);
  if (shut !== out) setOut(shut);
  if (fresh && connection !== "connecting") { setFresh(false); if (open) setOut(false); }
  // what is kept here of the PC is not shown either at the next start, though the PC may be off then. Said once: something before the PC may let another window in, which takes it back each time
  useEffect(() => {
    if (connection === "signed_out" && !refused.current) { refused.current = true; remember(OUT, "1"); }
    else if (open) { refused.current = false; remember(OUT, null); }
  }, [connection, open]);
  useEffect(() => { asked.current = false; if (shut) document.title = "Ovis"; }, [shut]);
  useEffect(() => {
    // the line of this window goes on for whoever has signed out in another one: only a new one asks who this is
    const shuts = (): void => { setOut(true); setStale(ownOf(all.views()).connection === "live"); all.wake(true); };
    const told = ({ key, newValue }: StorageEvent): void => { if (key === OUT) { if (newValue === null) all.wake(true); else shuts(); } };
    const ended = all.subscribe(() => { if (ownOf(all.views()).connection !== "live") setStale(false); });
    // a token that is put behind the address of a page that stands loads nothing
    const brought = (): void => {
      const key = takeKey();
      if (!key) return;
      asked.current = true;
      useDoor.get().then(({ enter }) => enter(key)).then((isIn) => {
        if (!isIn) { asked.current = false; setTried((times) => times + 1); }
        // another window had the line let in before
        else if (ownOf(all.views()).connection === "live") setOut(false);
        all.wake(true);
      }).catch((error: unknown) => { asked.current = false; console.warn(error); });
    };
    addEventListener(OUT, shuts);
    window.addEventListener("storage", told);
    window.addEventListener("hashchange", brought);
    // one that somebody went back to before this stood here (arrival.ts)
    brought();
    return () => { ended(); removeEventListener(OUT, shuts); window.removeEventListener("storage", told); window.removeEventListener("hashchange", brought); };
  }, [all]);
  return !shut ? children : part && !fresh ? <part.Door key={tried} open={open} asked={asked} wake={() => all.wake(true)} enters={() => setOut(false)} />
    // the door is on its way still, or does not come: nobody is led in by that either
    : open && !fresh ? <p className="p-8"><button type="button" className={BTN_PRIMARY} onClick={() => setOut(false)}>{t.openOvis}</button></p>
    : <p className="p-8 text-dim">{t.connection.connecting}</p>;
}

/** What is only done where these screens and today's meet. It is here before it is needed: a PC that went back to an Ovis of before has it no more. */
const withOld = () => import("./with-old.ts");
/** Other parts read them while they are loaded, so none is fetched before. */
const learned = leaving ? new Promise<never>(() => {}) : learn();
/** Without a chat on the screen it comes after the list, for the first tap on a row, and to be there while the PC is off. */
const fetchChat = (): void => { learned.then(useChat.get).catch(() => {}); };

const root = createRoot(document.getElementById("root")!);
async function start(): Promise<void> {
  document.documentElement.lang = language;
  const key = SERVED ? takeKey() : null;
  const themed = followTheme();
  followKeyboard();
  // an iPad, which may have an app in a window
  if ("ongesturestart" in window && navigator.maxTouchPoints > 1) import("./window-buttons.ts").catch(() => {});
  /** To the pane that an alert or a link names, which may be another one by now: once the PCs are known. */
  let named: [string, string | null] | undefined, lead = (...to: [string, string | null]): void => { named = to; };
  // somebody tapped an alert, which may be while this still starts
  const toAlert = (open: string | undefined): void => { const to = open && (SERVED ? arrivalOf(open) : open); if (to && leadsIn(to)) {
    const { pathname, searchParams } = new URL(to, location.href), ws = searchParams.get("ws");
    arrive();
    go(pathname);
    lead(pathname, ws);
  } };
  navigator.serviceWorker?.addEventListener("message", ({ data }: MessageEvent<{ open?: string }>) => { if (data.open) void tapped(); toAlert(data.open); });
  // and a phone app that shows this page says it so, as it does to today's. Whoever hands in the way hears it themselves
  const select = (event: Event): void => {
    const { type, pane_id: pane, machine_id: pc, workspace_id: ws } = ((event as MessageEvent<{ type?: string; pane_id?: string; machine_id?: string; workspace_id?: string } | null>).data ?? {});
    if (type !== undefined && type !== "select-pane" || !pane) return;
    event.preventDefault();
    arrive();
    const path = `${HOME}${pc && pc !== "local" ? `/pc/${encodeURIComponent(pc)}` : ""}/pane/${encodeURIComponent(pane)}`;
    go(path);
    lead(path, ws ?? null);
  };
  // the worker of an earlier Ovis says so of an alert too, until this page has brought its own
  if (SERVED) { window.addEventListener("ovis-select-pane", select); navigator.serviceWorker?.addEventListener("message", (event) => { const data = event.data as { type?: unknown; open?: unknown } | null; if (data?.type === "select-pane" && data.open === undefined) select(event); }); }
  const draftsReady = Drafts.open();
  const isBare = location.pathname === "/" && !location.search, toTapped = SERVED ? tapped() : Promise.resolve(undefined);
  const [before, outbox, drafts, read, , , alert] = await Promise.all([
    soon(keptUnder<PcKept>("pc:"), STORE_MS, "store").then((all) => all ?? new Map<string, PcKept>()),
    Outbox.open(async (sent) => {
      const [{ recover }, ready] = await Promise.all([import("./earlier.ts"), draftsReady]);
      const got = await recover(sent);
      if (got) ready.addGone(got);
      return got !== false;
    }),
    draftsReady,
    ReadMarks.open(),
    learned,
    Promise.race([themed, wait(500)]),
    Promise.race([toTapped.then((open) => ({ open })), wait(1_000).then(() => undefined)]),
  ]);
  // whoever was led somewhere meanwhile stays there, and who has touched the page before a slow cache told of the alert
  if (isBare && location.pathname === "/") if (alert) toAlert(alert.open); else void toTapped.then((open) => { if (!isHere()) toAlert(open); });
  // the first thing that the PC is asked for is known to whom it lets in
  if (key) await useDoor.get().then(({ enter }) => enter(key)).catch((error: unknown) => { console.warn(error); });
  const all = new Pcs(before, settings.usage), begun = screenAt(location.href);
  const query = new URLSearchParams(location.search);
  drafts.follow(all.views());
  followLocks(all.views());

  const takes = taking(() => import("./taken.ts"), async () => await newerPage() !== undefined);
  let live = "", knownPcs: string | null = null, leaving = false, wasOut = recall(OUT) !== null, onIcon: number | undefined;
  all.subscribe(() => {
    const pcs = all.views(), own = ownOf(pcs);
    followPc(own);
    // until it answers there is only what it said the last time
    const told = own.connection === "live" ? pcOf(own)?.settings : undefined;
    takes(told);
    read.follow(pcs);
    drafts.follow(pcs);
    followLocks(pcs);
    hasBegun(pcs);
    shows?.(pcs);
    const active = pcs.filter(({ twin }) => !twin).map(({ address }) => address), known = own.connection === "live" ? [...active].sort().join("\0") : null;
    if (known !== knownPcs) { knownPcs = known; outbox.know(known === null ? null : new Set(active)); }
    const now = pcs.filter(({ connection }) => connection === "live").map(({ address }) => `${address}|`).join();
    if (now !== live) { live = now; outbox.wake(); void first.then(fetchChat); }
    const waiting = own.connection === "signed_out" ? 0 : inNeed(pcs);
    // the PC took no address for alerts from who was out
    if (own.connection === "signed_out") wasOut = true;
    else if (wasOut && own.connection === "live") { wasOut = false; void stayOn().catch(warn).then(ask); }
    if (SERVED && own.connection === "update" && !leaving) {
      leaving = true;
      // nothing more can be begun here, and what was typed into a terminal goes into its line
      root.render(<p className="p-8 text-dim">{t.connection.connecting}</p>);
      withOld().then(({ leave }) => leave(outbox, drafts)).then((left) => { if (!left) throw new Error("This PC hands out these screens, and what they ask it for does not arrive (/v1)."); }).catch((error: unknown) => { console.error(error); root.render(<Broke as="page" error={error} />); });
    }
    // the icon of the installed app says the same. Other windows write it too: one that has no list yet does not
    if (waiting !== onIcon && (now || onIcon !== undefined)) {
      onIcon = waiting;
      void (waiting > 0 ? navigator.setAppBadge?.(waiting) : navigator.clearAppBadge?.())?.catch(() => {});
    }
  });
  shows?.(all.views());
  read.subscribe(() => read.follow(all.views()));
  document.addEventListener("visibilitychange", () => { say(); if (document.hidden) all.keepNow(); else { all.wake(); outbox.wake(); } });
  window.addEventListener("pagehide", all.keepNow);
  window.addEventListener("online", () => { all.wake(true); outbox.wake(); });

  tellHere();
  const warn = (error: unknown): void => { console.warn(error); };

  // Install the workspace check before a shell can switch to its terminal and replace the address. The pane
  // number may have been reused. A notification that arrived during startup takes precedence over the bookmark.
  const ws = query.get("ws");
  lead = (opened, ws) => { follow(all, opened, ws); };
  if (named) lead(...named); else if (ws !== null) lead(begun, ws);
  // the first picture does not wait for what finds out the news, which hears then all that the PCs told since somebody looks
  let told: PcView[] = [];
  const hear = (): void => { if (!document.hidden) told.push(...all.views().filter((view) => view.connection === "live" && !told.includes(view))); }, forget = (): void => { told = []; };
  const heard = all.subscribe(hear);
  document.addEventListener("visibilitychange", forget);
  hear();
  const useNews = later(async () => {
    const { News } = await import("./news.ts");
    heard();
    document.removeEventListener("visibilitychange", forget);
    return new News(all, outbox, (item, where) => { useSpoken.get().then(({ tell }) => tell(item, where), () => {}); }, sounds, told, looks);
  }, "first");
  const look = (): void => { if (alertsNow() === "page") Promise.all([import("./alone.ts"), useNews.get()]).then(([{ begin }, news]) => { begin(news, all); }).catch(warn); };
  for (const type of ["storage", TURNED]) window.addEventListener(type, look);
  look();
  // the bell is not to say that they come where the last one was refused
  const ask = (): void => { if (SERVED && !document.hidden) alertTrouble().catch(warn); };
  // where the PC did not hand out this page, whoever did looks after them once somebody has seen what they came for
  if (SERVED) void stayOn().catch(warn).then(ask);
  document.addEventListener("visibilitychange", ask);
  const app = <App all={all} useNews={useNews} outbox={outbox} drafts={drafts} read={read} workspaceLink={ws !== null} />;
  root.render(<StrictMode><Held as="page">{SERVED ? <Inside all={all}>{app}</Inside> : app}</Held></StrictMode>);
}
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const at = screenAt(location.href).slice(HOME.length), opened = match("/pane/:pane", at);
// opened at a chat, as from an alert: what is said in it comes beside what draws it
if (opened) askAhead(opened["pc"]!, opened["pane"]!);
/** Opened at the settings: they come first, and all that lies under them after. */
const settingsFirst = /^\/settings(?:\/|$)/.test(at) && !leaving ? firstThat() : undefined;
/** What draws the chat or the terminal that was opened has the line to itself, for so long at most: all that nobody waits for comes after it, and never on a page that begins nothing (arrival.ts). */
const first = leaving ? new Promise<never>(() => {}) : learned.then(() => {
  const drawn = opened ? useChat.get() : match("/pane/:pane/terminal", at) && useTerminal.get().then(({ engine }) => engine);
  return drawn ? Promise.race([drawn.catch(() => {}), wait(10_000)]) : settingsFirst?.stood;
});
if (!leaving) start().catch(async (error: unknown) => { console.error(error); await learned; root.render(<Broke as="page" error={error} />); });
/** What the settings need as well comes beside them. */
const beside = settingsFirst ? learned : first;
// they come beside a chat. Until they are here, or without a connection, the browser draws them with the device's own
const typed = (opened ? learned : beside).then(letters).catch(() => {});
// a font somebody chose may be on the PC alone; until it is here the words are drawn as on a device without it
const { uiFont, chatFont } = settings;
if (uiFont || chatFont) void beside.then(() => import("./pc-fonts.ts")).then(({ fontsOfPc }) => fontsOfPc([uiFont, chatFont].filter(Boolean).join())).catch(() => {});
const { userAgent, maxTouchPoints } = navigator;
if (/Macintosh/.test(userAgent) && /Version\/[\d.]+ Safari\//.test(userAgent) && !/Chrom|Edg|OPR/.test(userAgent) && maxTouchPoints === 0) void beside.then(() => import("./lost-press.ts")).catch(() => {});
// these come one after the other, for whoever opens something meanwhile needs the line too, and at the first visit once what is read has come
void first.then(async () => {
  await settingsFirst?.came;
  await withOld().catch(() => {});
  if (!navigator.serviceWorker?.controller) await wait(3_000);
  await later(() => import("./count.tsx")).get().catch(() => {});
  for (const part of [useNote, useListMenu, useSpaces, useUsage, usePaneMenu, useArrange, useBroken, useBoxes, useNotice, useMarks]) await part.get().catch(part.want);
});
// it keeps this page for a time without a connection, but none that broke; after the fonts, lest they share a slow line
if (import.meta.env.PROD && SERVED && !leaving && "serviceWorker" in navigator) void worker().then(async ({ active }) => {
  await standing; await first;
  // one frame lets the drawn screen begin its font files before fonts.ready settles; a hanging sheet does not hold caching for ever
  await Promise.race([typed.then<unknown>(() => document.hidden || new Promise<number>(requestAnimationFrame)).then(() => { void document.body.offsetWidth; return document.fonts.ready; }), wait(10_000)]);
  active?.postMessage({ keep: `${HOME}/` });
}).catch((error: unknown) => { console.warn(error); });
