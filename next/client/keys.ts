import { useLayoutEffect } from "react";
import { isOver } from "./go.ts";
import { onceWhole } from "./once-whole.ts";
import { settings, subscribeSettings } from "./settings.ts";
import { used } from "./used.ts";

/** Everything a key does, wherever one types, with the old client's name for it. The one for who waits is new, no browser takes it for itself; and so is the one to what one said above, which a browser leaves to a page that wants it. */
export const KEYS = {
  waiting: ["1", null], search: ["k", "palette"], face: ["j", "toggle-view"], quote: ["9", "quote-chat"], find: ["f", "find"], mine: ["m", null],
  write: ["e", "focus-input"], up: ["PageUp", "scroll-up"], down: ["PageDown", "scroll-down"], list: ["b", "toggle-sidebar"], begin: ["o", "new-session"], settings: [",", "settings"],
  tabBefore: ["[", "previous-tab"], tabAfter: ["]", "next-tab"], paneBefore: ["ArrowUp", "previous-pane"], paneAfter: ["ArrowDown", "next-pane"],
  // these have a key once somebody gives them one
  workspaceBefore: [null, "previous-workspace"], workspaceAfter: [null, "next-workspace"], agentBefore: [null, "previous-agent"], agentAfter: [null, "next-agent"],
  newTab: [null, "new-tab"], renameTab: [null, "rename-tab"], splitRight: [null, "split-right"], splitDown: [null, "split-down"], zoom: [null, "zoom-pane"], closePane: [null, "close-pane"], closeTab: [null, "close-tab"],
  // nothing here does this yet: it is known so that the key somebody gave it is not typed into a program
  reopen: [null, "reopen-panel"],
} as const satisfies Record<string, readonly [string | null, string | null]>;
export type Key = keyof typeof KEYS;
/** They act also over what lies above the screen, but over the settings and new work only the first. The others are left to that. */
const OVER_ALL: ReadonlySet<Key> = new Set(["waiting", "search", "face", "quote", "find"]);
/** The list over the screen of a small window is no question: from there they lead on too. */
const OVER_LIST: ReadonlySet<Key> = new Set(["begin", "settings", "list"]);
/** They go on for as long as they are held. */
const HELD: ReadonlySet<Key> = new Set(["up", "down", "tabBefore", "tabAfter", "paneBefore", "paneAfter", "workspaceBefore", "workspaceAfter", "agentBefore", "agentAfter"]);

export const MAC = /Mac|iP/.test(navigator.platform);
/** The button that asks for a menu. On a Mac Ctrl and the left one are it too; elsewhere those are for a program in a terminal. */
export const asksMenu = ({ button, ctrlKey }: { button: number; ctrlKey: boolean }): boolean => button === 2 || (MAC && ctrlKey && button === 0);
const NAMES: Readonly<Record<string, string>> = MAC ? { ctrl: "⌃", alt: "⌥", shift: "⇧", meta: "⌘" } : { ctrl: "Ctrl", alt: "Alt", shift: "Shift", meta: "Meta" };

/** On a Mac a browser takes ⇧⌘[ and ⇧⌘] for its own tabs before the page hears of them; its own app has none. */
const APP = /\bOvisMac\//.test(navigator.userAgent), TABS = MAC && !APP;
/** What `wanted` is all of, as the old client keeps a key somebody chose: `k` goes with Ctrl or ⌘ and Shift, `ctrl+alt+k` is all of it. */
export const whole = (wanted: string): string => wanted.includes("+") ? wanted : `${MAC ? "shift+meta" : "ctrl+shift"}+${wanted}`;
/** The key it has where nobody chose one. */
export function usualOf(key: Key): string | null {
  const [usual] = KEYS[key];
  return usual === null ? null : TABS && /[[\]]/.test(usual) ? `ctrl+shift+${usual}` : whole(usual);
}
/** What somebody chose for it: null is none, undefined that they did not choose. */
export const ownKey = (key: Key): string | null | undefined => { const [, name] = KEYS[key]; return name === null ? undefined : settings.keys[name]; };
function chordOf(key: Key): string | null {
  const own = ownKey(key);
  return own === undefined ? usualOf(key) : own === null ? null : whole(own);
}
const isOwn = (key: Key): boolean => ownKey(key) !== undefined;
function chordsNow(): Map<string | null, Key> {
  // what somebody chose comes before the usual one of another
  const all = new Map<string | null, Key>((Object.keys(KEYS) as Key[]).sort((a, b) => Number(isOwn(a)) - Number(isOwn(b))).map((key) => [chordOf(key), key]));
  all.delete(null);
  /** The app on a Mac has its settings there, as every app has. Chrome keeps Ctrl+Shift+N for itself; where it is let through, it begins new work as it did before O. */
  for (const [chord, key] of [[MAC ? "shift+meta+n" : "ctrl+shift+n", "begin"], ...MAC && APP ? [["meta+,", "settings"] as const] : [], ...TABS ? [["shift+meta+[", "tabBefore"], ["shift+meta+]", "tabAfter"]] as const : []] as const) if (!isOwn(key) && !all.has(chord)) all.set(chord, key);
  return all;
}
let chosen = JSON.stringify(settings.keys), chords = chordsNow();
// also where another window or the old client chose it
subscribeSettings(() => { const now = JSON.stringify(settings.keys); if (now !== chosen) { chosen = now; chords = chordsNow(); } });
/** Another one as soon as somebody chose other keys: what is drawn has them beside its names. */
export const keysNow = (): unknown => chords;
/** Which of them has that key now. */
export const withChord = (chord: string): Key | undefined => chords.get(chord);

/** Somebody is choosing a key: until they have, none of them does anything. */
export const choosing = { now: false };

const SIGNS: Readonly<Record<string, string>> = { Comma: ",", Period: ".", Slash: "/", Semicolon: ";", Quote: "'", BracketLeft: "[", BracketRight: "]", Backslash: "\\", IntlBackslash: "§", Minus: "-", Equal: "=", Backquote: "`" };
/** A Latin letter is the one that was typed, and so is a sign that lies on the key of one, as the comma of a French keyboard. Any other key is known by its place: so are Hangul, a shifted 1 or comma, and the signs a Mac types with ⌥. */
export function nameOf({ key, code, altKey }: KeyboardEvent): string {
  const place = /^(?:Key|Digit)(.)$/.exec(code)?.[1]!.toLowerCase() ?? SIGNS[code], typed = key.length === 1 ? key.toLowerCase() : key, letter = code.startsWith("Key");
  const latin = letter ? !altKey && /^(?:\p{Script=Latin}|[!-/:-@[-`{-~])$/u.test(typed) : /^[a-z]$/.test(typed);
  return latin ? typed : place ?? (typed === "Process" ? code : typed);
}
const pressed = (event: KeyboardEvent): string =>
  [event.ctrlKey && "ctrl", event.altKey && "alt", event.shiftKey && "shift", event.metaKey && "meta", nameOf(event)].filter(Boolean).join("+");

/** The field in which something that was composed ended last, and when. */
let ended: { field: EventTarget | null; at: number } | null = null;
/** The key that ended it comes right behind, as Safari sends it; by its own time, however long the page took meanwhile. */
const ENDS_MS = 100;
/**
 * The key ends a syllable or picks a Chinese character. Safari ends what is composed first and says so only by the number then.
 * But a keyboard of Android may give any key that number, and an Enter that ends nothing is one like each other.
 */
export const composes = ({ isComposing, keyCode, key, target, timeStamp }: KeyboardEvent): boolean =>
  isComposing || (keyCode === 229 && (key !== "Enter" || (ended !== null && ended.field === target && timeStamp - ended.at < ENDS_MS)));

/** With such a key somebody marks what they wrote, up to where there is nothing more to mark. A terminal's own field has nothing to mark. */
function marks({ key, code, target }: KeyboardEvent): boolean {
  const named = key === "Process" ? code : key;
  if (!/^(?:Arrow|Home$|End$)/.test(named) || !(target instanceof HTMLElement) || target.matches(".terminal .pane-canvas textarea")) return false;
  if (target.isContentEditable) return true;
  if (!(target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) || !target.value) return false;
  const { selectionStart: from, selectionEnd: to, selectionDirection } = target, moving = selectionDirection === "backward" ? from : to;
  return moving === null || (/Up|Left|Home/.test(named) ? moving > 0 : moving < target.value.length);
}
// Safari leaves the focus on the page when a menu opens under a mouse
const MODAL = "[aria-modal=true], [role=alertdialog]:not([aria-modal=false]), [role=menu]", OVER = `dialog, [role=dialog], [role=listbox], ${MODAL}`;
function isUnder({ target }: KeyboardEvent, key: Key): boolean {
  const lists = OVER_LIST.has(key), isList = (over: Element | null): boolean => lists && over?.querySelector(".list") != null;
  return [...document.querySelectorAll(MODAL)].some((over) => !isList(over)) || target instanceof Element && target.closest(OVER) !== null && !isList(target.closest(OVER));
}

/** Which of them it is. In Chrome a shortcut with Ctrl or ⌘ still arrives as 229 right after a syllable. */
export const keyIn = (event: KeyboardEvent): Key | undefined => composes(event) && !(event.metaKey || event.ctrlKey) ? undefined : chords.get(pressed(event));

const acts = new Map<Key, () => void>();
/** The field whose input method holds an open syllable, and the shortcuts that wait for its commit before they move focus. */
let composing: EventTarget | null = null, waiting: (() => void)[] = [];
if (typeof window !== "undefined") {
  window.addEventListener("compositionstart", (event) => { composing = event.target; }, true);
  window.addEventListener("compositionend", ({ target, timeStamp }) => { composing = null; ended = { field: target, at: timeStamp }; }, true);
  window.addEventListener("blur", (event) => { if (event.target === composing) composing = null; }, true);
}
/** So long a 229 shortcut waits for the input method's own compositionend before acting anyway. */
const COMPOSE_END_MS = 80;

function afterComposition(): void {
  let timer = setTimeout(fire, COMPOSE_END_MS);
  function fire(): void { clearTimeout(timer); window.removeEventListener("compositionend", ended); for (const run of waiting.splice(0)) run(); }
  // let the field's own compositionend and any deferred terminal commit finish before focus moves
  function ended(): void { window.removeEventListener("compositionend", ended); clearTimeout(timer); timer = setTimeout(fire, 0); }
  window.addEventListener("compositionend", ended);
}

/** Comes before the terminal and the message box: what is a key here is none there. */
export function onKey(event: KeyboardEvent): void {
  // the Enter that an input method took for a syllable or a character sends no form with what is written by then. The keyboard of an
  // Android phone leaves it to the page with its own number, 13, also with a syllable open: what that sends stands there whole
  if (event.key === "Enter" && event.keyCode === 229 && composes(event) && event.target instanceof HTMLInputElement) event.preventDefault();
  // a form it sends by itself; to a field without one it is none while it composes
  if (event.target instanceof HTMLInputElement && !event.target.form) onceWhole(event);
  if (choosing.now) return;
  const key = keyIn(event), act = key && acts.get(key);
  // what somebody chose is not typed into a program either while there is nothing for it to do. Only the one that quotes goes on to it: without marked words it is the program's, as in today's screens
  if (!key || !act && (!isOwn(key) || key === "quote") || marks(event) || !(OVER_ALL.has(key) && (key === "waiting" || !isOver())) && isUnder(event, key)) return;
  event.preventDefault();
  event.stopPropagation();
  if (!act || event.repeat && !HELD.has(key)) return;
  const at = location.pathname, run = (): void => {
    // what was meant for one pane is not done to the next, which the page may show since
    if (location.pathname !== at) return;
    acts.get(key)?.();
    // one somebody chose for themselves
    if (isOwn(key)) used("own_shortcut");
  };
  // in Chrome an input method may commit its open syllable right behind a 229 shortcut: moving focus first would double it into the new field
  if (waiting.length) waiting.push(run);
  else if (event.isComposing || composing === event.target) { waiting = [run]; afterComposition(); }
  else run();
}

/** What `key` does while this is on the page, from the moment it is drawn; without `act` it does nothing. */
export function useKey(key: Key, act: (() => void) | undefined): void {
  useLayoutEffect(() => {
    if (!act) return;
    acts.set(key, act);
    if (awaited === key) { awaited = undefined; act(); }
    return () => { if (acts.get(key) === act) acts.delete(key); };
  });
}
/** What was pressed before what does it was here. */
let awaited: Key | undefined;
/** Does what the key does; false where nothing does it now. With `waits` that does it as it comes. */
export function press(key: Key, waits = false): boolean {
  const act = acts.get(key);
  awaited = act || !waits ? undefined : key;
  act?.();
  return act !== undefined;
}

/** The key as it is written on a keyboard: `Ctrl+Shift+K`, or `⇧⌘K` on a Mac. None is, where somebody chose it for another one. With `label`, that label with the key beside it. */
export function written(key: Key): string | undefined;
export function written(key: Key, label: string): string;
export function written(key: Key, label?: string): string | undefined {
  const chord = chordOf(key);
  const text = chords.get(chord) !== key ? undefined : chord?.split("+").map((part) => NAMES[part] ?? (part.length === 1 ? part.toUpperCase() : part)).join(MAC ? "" : "+");
  return label === undefined ? text : text ? `${label} ${text}` : label;
}
