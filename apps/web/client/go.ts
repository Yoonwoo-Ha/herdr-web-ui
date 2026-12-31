import { HOME, leadsIn, pcIn, screenAt } from "./way.ts";

/** The screen this one was opened from, kept with its place in the browser's history: to go there is to go back, so that a phone's own back leads out and not through the list again. */
export const cameFrom = (): string | undefined => place().from;
/** `over`: how many things lie over the screen. `under`: which screen the settings or new work lie over, `deep` how many places back that is, and `is` what has come in its place. */
interface Place { from?: string; over?: number; under?: string; deep?: number; is?: string }
/** What lies over a screen by the place that was looked at last, or would by the next one. Settings that were opened by their address lie as if the list had been there before. */
let last: Place = { under: `${HOME}/`, deep: -1 };
const place = (): Place => {
  const over = isOver();
  // a `#` that somebody puts behind the address is one more place of what lies there, and has nothing of ours
  if (over && !history.state?.under) history.replaceState({ ...last, ...history.state, from: undefined, deep: last.deep! + 1 }, "");
  const now = (history.state ?? {}) as Place;
  last = over ? now : { under: screenAt(location.href), deep: 0 };
  return now;
};

/** The settings, and new work on any PC, lie over a screen, which stays as it is. */
const SETTINGS = `${HOME}/settings`, areSettings = (screen: string): boolean => `${screen}/`.startsWith(`${SETTINGS}/`);
const liesOver = (screen: string): boolean => { const path = screen.slice(HOME.length); return areSettings(screen) || `${path.slice(pcIn(path).length)}/`.startsWith("/new/"); };
/** What has come under them since they were opened over `over`, as the pane beside one that ended. */
let since: { over: string | undefined; is: string } | undefined;
/** Where they lead that are on their way out. */
let closes: string | undefined;
let opener: Element | null = null, openedAt = SETTINGS;
/** What had the keyboard when they were opened. Safari leaves it on the page when a link is pressed, and then it is that link. */
export const openedFrom = (): HTMLElement | null => opener instanceof HTMLElement && opener.isConnected && opener !== document.body ? opener : document.querySelector<HTMLElement>(`a[href="${openedAt}"]`);
/** Whether the address is of what lies over a screen. */
export const isOver = (): boolean => liesOver(screenAt(location.href));
/** The screen that is drawn: the one of the address, or the one under what lies over it. Whoever opened that by its address has the list there. */
export function drawn(): string {
  const { under } = place();
  if (!isOver()) return screenAt(location.href);
  keepSince();
  return since?.is ?? under!;
}
/** Leads back to the screen from what lies over it, past the places in the history that it took. */
export function closeOver(): void {
  if (leaving || !isOver()) return;
  const to = closes = drawn(), places = place().deep! + overlays();
  if (places) return back(places, () => { history.replaceState({ ...history.state, over: 0 }, "", to); });
  late = undefined;
  dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
}
/** Each of their places in the history has it, for whoever loads the page again there. */
function keepSince(): void {
  const { under, is } = place();
  if (!since || since.over !== under) since = is === undefined ? undefined : { over: under, is };
  else if (is !== since.is) history.replaceState({ ...history.state, is: since.is }, "");
}
/** On the way back, which takes the browser a moment: a second click in it must not lead out of the app. */
let leaving = false;
/** It leads only from what lay over the screen to the screen. */
let uncovering = false;
/** Where somebody goes, or is led, after such a step: in the order in which it was asked for. */
const waiting: (() => void)[] = [];
/** Another page is on its way in place of these screens. */
let ending = false;
let changed = (): void => {};
/** The step that is on its way. */
let step: object | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
/** Synthetic popstate dispatched by `miss()` so the capture handler knows it is count #1. */
let missed: Event | undefined;
/** Destination already reached by `miss()`; a real popstate arriving late at this same place must not count twice. */
let late: { screen: string; over: number } | undefined;
// whoever draws the screens may come later than the first of these; capture runs before back.ts and queued listeners
addEventListener("popstate", (event) => {
  if (event === missed) {
    missed = undefined;
  } else if (late && screenAt(location.href) === late.screen && overlays() === late.over) {
    late = undefined;
    event.stopImmediatePropagation();
    return;
  } else {
    late = undefined;
  }
  clearTimeout(timer);
  step = undefined;
  if (!leaving) alone = false;
  leaving = uncovering = false;
  if (closes || !isOver()) {
    const here = screenAt(location.href), to = closes ?? (since?.over === here ? since.is : here);
    closes = since = undefined;
    if (to !== here) history.replaceState(history.state, "", to);
  }
  changed();
}, true);

/** How many things lie over the screen that a phone's back closes first (`useBack`). */
export const overlays = (): number => place().over ?? 0;

/** So long a step takes at most where the browser does not say what became of it, as in the old client. */
const STEP_MS = 1_000;
/**
 * Where the browser does say it, a step may take longer than that: a phone that wakes, a heavy page. Who gives up sooner goes on
 * to the next screen, and the step still arrives and leads away from it. `SAID_MS` after the step is done, no popstate comes any more.
 */
const TOLD_STEP_MS = 10_000, SAID_MS = 100;
/**
 * So many of these screens' own places back. The pages that somebody followed in the box of a web page have places in the same
 * history: where the browser can, it passes them by, and else the first step goes back in that box and nobody here hears of it.
 * Then `other` leads there, and all go on as after a step.
 */
function back(places: number, other: () => void): void {
  leaving = true;
  late = undefined;
  clearTimeout(timer);
  const mine = step = {}, miss = (mayArrive = true): void => {
    if (step !== mine) return;
    clearTimeout(timer);
    other();
    if (mayArrive) late = { screen: screenAt(location.href), over: overlays() };
    dispatchEvent(missed = new PopStateEvent("popstate", { state: history.state }));
  };
  const { navigation } = window as { navigation?: { currentEntry: { index: number } | null; entries(): { key: string }[]; traverseTo(key: string): Record<"committed" | "finished", Promise<unknown>> } };
  // Safari 27.3 has a place twice in a row, by one key, once a link has opened the same page again there
  const past = navigation?.currentEntry && navigation.entries().slice(0, navigation.currentEntry.index + 1).filter(({ key }, i, all) => key !== all[i + 1]?.key);
  const to = past?.at(-1 - places);
  timer = setTimeout(miss, to ? TOLD_STEP_MS : STEP_MS);
  if (to) {
    try {
      const { committed, finished } = navigation!.traverseTo(to.key);
      committed.catch(() => miss(false));
      // Safari 27.3 can resolve committed and finished without moving or sending popstate
      finished.then(() => { setTimeout(miss, SAID_MS); }, () => miss(false));
    } catch { miss(false); }
  } else {
    history.go(-places);
  }
}

export const isLeaving = (): boolean => leaving || ending || waiting.length > 0;
/** Pushes a place for an overlay over the current screen. */
export function cover(): void {
  late = undefined;
  history.pushState({ ...history.state, over: overlays() + 1 }, "", location.href);
}
/** Takes so many of them out of the history. */
export function uncover(places: number): void {
  const over = Math.max(0, overlays() - places);
  uncovering = true;
  back(places, () => { history.replaceState({ ...history.state, over }, ""); });
}

/** Leaves these screens for another page. That takes the place of what lies over the screen: to give it back first would call the page off. */
export function exit(href: string, replace = overlays() > 0): void {
  ending = true;
  setTimeout(() => { ending = false; }, 1_000);
  if (replace) location.replace(href); else location.assign(href);
}

/** Whether the screen shown came by itself, to somebody who may type elsewhere: it takes no keyboard. */
export const cameAlone = (): boolean => alone;
let alone = false;
/** What had the keyboard as this screen was asked for, and whether something was pressed since that does something: its menu may be on its way, and Safari gives a button no keyboard. */
let asker: Element | null = null, isPressed = false;
const asks = (): void => { asker = document.activeElement; isPressed = false; };
/** What had the keyboard as this screen was asked for: what comes here may take it from there. */
export const askedBy = (): Element | null => asker;
const DOES = "a, button, input, textarea, select, [contenteditable], [role=dialog], [role=alertdialog], [role=menu]", pressed = ({ button, target }: MouseEvent): void => { if (button === 2 || (target instanceof Element && target.closest(DOES))) isPressed = true; };
addEventListener("pointerdown", pressed, true);
addEventListener("popstate", asks);
/** Whether what comes to this screen may take the keyboard: nobody has it for something else that they opened, pressed or write in since they asked for the screen. */
export const isFree = (): boolean => { const has = document.activeElement; return !alone && !isPressed && (has === null || has === document.body || has === asker); };
/** When somebody was led on together with their keyboard, whose next keys may be meant for where they were. */
export const led = { at: -Infinity };

/** In what of the screen somebody is: in the tab in front (""), or in what is only shown around it, by `address|pane`. It is no address, and nothing to go back to. */
let into = "";
export const placeNow = (): string => into;
/** Whether that one is shown around the tab now. */
export const isShown = (key: string): boolean => document.querySelector(`[data-agent-box="${CSS.escape(key)}"]`) !== null;
/** Somebody is in that one now. `byItself`: what they were in is gone, and nothing here takes the keyboard for that. `anew`: they were in it, and it has another face now. */
export function enter(place: string, byItself = false, anew = false): void {
  if (place === into && !anew) return;
  into = place;
  alone = byItself;
  asks();
  changed();
}
/** While something is only shown around the tab: whether a link to a pane, or a key that leads to one, has led the place that somebody is in, and the address stays (tiles/lead.ts). */
export const leads: { now?: ((href: string, link?: Element) => boolean) | undefined } = {};
/** Goes to a pane that somebody chose by its name or with a key. */
export const lead = (href: string, replace = false): void => { if (!leads.now?.(href)) go(href, replace); };

/** Goes to a screen; with `replace` it is another face of the same place. `byItself`: nobody asked for it. `still`: whether it is to go there yet once a step that is on its way has been waited for. `out`: it is asked for by what lies over the screen, and that goes with it. */
export function go(href: string, replace = false, byItself = false, still = (): boolean => true, out = false): void {
  const screen = screenAt(href), here = screenAt(location.href), set = isOver(), opens = liesOver(screen), { from, under, deep = 0 } = place();
  if ((leaving && !uncovering) || screen === here) return;
  if (set && !opens && !uncovering) {
    const is = drawn();
    // what lies under it leads on by itself, and it stays
    if (replace && !out) { if (screen !== is) { alone = true; since = { over: under, is: screen }; changed(); } return; }
    if (screen === is) return closeOver();
  }
  // what lies over this screen goes first, and its places in the history with it
  if (!leaving && overlays()) uncover(overlays());
  if (uncovering || waiting.length) {
    // one listener for all: between two of them the browser lets the page be drawn, which would lead on by itself from where nobody is to stay
    if (!waiting.length) addEventListener("popstate", () => { for (const goes of waiting.splice(0)) goes(); }, { once: true });
    waiting.push(() => { if (still()) go(href, replace, byItself, still, out); });
    return;
  }
  alone = byItself;
  asks();
  if (opens && !set) { since = undefined; opener = document.activeElement; openedAt = areSettings(screen) ? SETTINGS : screen; }
  const next = { from: here, ...opens && { under: set ? under : here, deep: set ? deep + 1 : 1, is: since?.is } };
  if (screen === cameFrom()) return back(1, () => { if (screenAt(location.href) !== screen) history.pushState(next, "", href); });
  late = undefined;
  // what takes the place of new work was come to from the screen under that, where that is the place before it. And what takes the place of a screen lies over that
  if (replace) history.replaceState(set === opens ? history.state : opens ? { under: here, deep: 0 } : { from: from === under ? from : undefined }, "", href); else history.pushState(next, "", href);
  changed();
}

/** With a key held a click on a link is the browser's, which opens that in a tab or a window of its own. */
export const isPlain = ({ metaKey, ctrlKey, shiftKey, altKey }: Pick<MouseEvent, "metaKey" | "ctrlKey" | "shiftKey" | "altKey">): boolean => !(metaKey || ctrlKey || shiftKey || altKey);

/** The addresses of the PCs that somebody removes here, until the list is told that they are gone: whoever looks at one leaves it then. */
export const removed = new Set<string>();

/** Is told of a link that somebody followed to a pane and that names its workspace, which may not have that pane any more (linked.ts). */
export const meant: { now?: ((screen: string, ws: string) => void) | undefined } = {};
/** A link to a screen is a plain `<a href={`${HOME}/…`}>`: it changes the address and not the page. `data-replace` replaces it. Whoever is quick presses one before the screens listen (`onNavigate`). */
addEventListener("click", (event: MouseEvent) => {
  const link = (event.target as Element).closest?.<HTMLAnchorElement>("a[href]"), leadsOut = !leadsIn(link?.getAttribute("href") ?? "");
  if (!link || (leadsOut && (!overlays() || !link.matches("[href^='/']:not([target], [download])"))) || event.defaultPrevented || event.button !== 0 || !isPlain(event)) return;
  event.preventDefault();
  if (leadsOut) return exit(link.href);
  if (leads.now?.(link.href, link)) return;
  go(link.href, link.dataset["replace"] !== undefined, false, undefined, true);
  const ws = /\?ws=([^&#]*)/.exec(link.href)?.[1];
  // before the pane is drawn, which may lead on to its terminal
  if (ws !== undefined) meant.now?.(screenAt(link.href), decodeURIComponent(ws));
});
/** Tells of each new address, for whoever draws the screens. */
export function onNavigate(tell: () => void): () => void {
  changed = tell;
  return () => { changed = () => {}; };
}
