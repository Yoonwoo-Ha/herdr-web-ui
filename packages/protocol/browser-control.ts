/**
 * An agent's control of a browser panel's page (packages/protocol/browser-panel.ts): an agent in a pane of this PC
 * drives the page, by reading it, clicking, typing, scrolling and taking screenshots, through the server
 * (apps/host/services/browser/browser-control.ts). No one is asked first, nor says whose turn it is: the person sees what the
 * agent does in the panel, has the page by using it, and the agent goes on once they have left it alone.
 *
 * What a control is, stated on every record:
 * - `runs_in: "pc"`: the page the agent drives is a headless browser the server runs on this PC, not the window that
 *   shows the panel. The panel shows that browser's page while the control lasts, a site that refuses to be framed
 *   included.
 * - `profile`: `agent`, the agent browser's own profile, one per PC in Ovis's state folder: what an agent signs in to
 *   stays signed in for the next control. `fresh`: an empty profile asked for at the start, gone with the page.
 *   Neither the viewer's cookies and sign-ins nor the PC user's own browser profile are used. `own`: the person's own
 *   Chrome, which they have connected to Ovis, on whichever computer that is, with what they are signed in to there: only as the
 *   start asks for it, and once they have said yes to that agent for its conversation
 *   (apps/host/services/browser/own-chromes.ts). In each of them the agent never reaches another tab: one control is one
 *   page, with the windows that it opens.
 * - `window`: such a window stands in front of the page, the newest of those that are open. It is what the panel shows and
 *   whoever has the page uses, as they would the page (`target_id`, `url` and `title` are its own), until it closes, or one
 *   of them closes it.
 * - `dialog`: a script of the page has opened one (`alert`, `confirm`, `prompt`), or the page asks whether it may be left. It
 *   stands still until whoever has it answers: an agent is told so (`browser_dialog_open`) rather than kept waiting.
 * - `file`: a field of the page asks for one. An agent gives none: it hands the page over, or goes on, and the field gets none.
 * - `agent`: the pane that started it. Only the key that start returned drives it (the server keeps its sha256).
 * - `holder`: who has the page now. `person` from the moment the person uses the page in the panel until they say something
 *   to its agent, hand it back or leave it alone for `PERSON_HOLD_MS`; or from the moment the agent hands it over with a
 *   reason, until they hand it back, or the agent comes for it after they have said something to it, however long that is.
 *   Meanwhile the agent can neither act on the page nor learn what is on it: its actions are refused
 *   (`browser_control_paused`), the ones under way included, and none is queued for later. What only looks there, as a read,
 *   waits for a person who uses the page, for up to CONTROL_WAIT_MS. Once they have, the first action that is no look is
 *   refused too (`browser_page_used`): the agent is to see what they have done before it goes on.
 * The control ends with that pane, with the panel, or when the agent ends it. One agent drives a page at a time. A page whose
 * agent has ended its control stays open for the person, and the record of it, with nobody who drives it: the same conversation
 * goes on there with its next start, any other agent gets a new page at the panel's address.
 *
 * Who may do what:
 * - The agent's side (start, act, hand-over, end) is answered only for a caller on this PC: its own loopback, not forwarded,
 *   not through the relay (`browser_control_elsewhere`), as agents run here. The pane it names is taken at its word,
 *   as everywhere in Ovis; the key ties every later action to the start.
 * - The page may be any web page: `navigate` takes any http(s) address without a user name or password
 *   (`browser_not_web` for any other), and the page follows links and redirects, and opens windows, anywhere.
 * - The person's side (input, hand-back) is answered only for a request with an Origin header, as an Ovis window's
 *   are, or one through the relay, and never one that carries the agent's key or names an SDK caller
 *   (`browser_control_person_only`). A program that forges a window's request is not told apart from a window. A device
 *   that drives this PC, through the relay or over the network too, sees the page's frames and may take it over, as it
 *   may type into its terminals; a device that only watches sees who holds the page and what was done, never the page.
 * - While the person holds the page, a caller that may be an agent (one that names an SDK caller, or a program on this
 *   PC that is no window) reads of the control who holds it and since when, with no address, title or frame, and a read
 *   that waits is not answered by what they do there. No agent ends the control, starts a new one or closes the panel
 *   then (`browser_control_paused`).
 *
 * The agent may also speak the Chrome DevTools Protocol to its page, but for one in the person's own Chrome, for a tool that
 * drives a browser by it (Playwright's `connectOverCDP`): the start answers `cdp`, a WebSocket address on this PC's loopback, a listener of
 * the server's own that neither the relay nor any other device reaches. It is let in as the agent's side is, from
 * this PC itself, with the key in KEY_HEADER and no Origin. The connection sees one browser holding one page, the
 * control's, and the windows of that, on sessions of its own beside the server's (apps/host/services/browser/agent-cdp.ts):
 * its cookie reads are refused and network events reach it without cookies (a script it runs in the page sees what
 * `document.cookie` shows), it sends no file, opens no page of its own, does not size the one it has, and gives input to
 * none that another one stands in front of. While the person holds the page
 * every command is answered with an error naming `browser_control_paused`, the ones under way included, no event comes
 * and a new connection is refused. It closes once the page is the agent's again, as what the tool knew of the page is
 * old by then and it connects anew, and when the control ends.
 */
import { browserPanelUrl } from "./browser-panel.ts";

/**
 * `<panel>/control`: GET reads (`?after=<seq>` waits for a change; `?frame=0` leaves the image out; `?watches=1`, as an Ovis
 * says that asks for a device of its own that only watches, answers what that may see), POST starts, DELETE ends.
 */
export const CONTROL_SEGMENT = "control";
/** `<panel>/control/act`: one agent action, with the key in KEY_HEADER. */
export const ACT_SEGMENT = "act";
/** `<panel>/control/input`: the person's input in the panel; the page is theirs from then on. */
export const INPUT_SEGMENT = "input";
/** `<panel>/control/hand-over`: the agent gives the page to the person, `{ reason }`, with the key in KEY_HEADER. */
export const HAND_OVER_SEGMENT = "hand-over";
/** `/api/browser-panels/tabs`: no panel has that for its ID. */
export const TABS_SEGMENT = "tabs";
/** `<panel>/control/hand-back`: the person gives the page back to the agent. */
export const HAND_BACK_SEGMENT = "hand-back";
export const KEY_HEADER = "x-ovis-browser-key";

/**
 * How long a page the person only used stays theirs after their last input, unless they hand it back sooner: after they wrote something there, as they may
 * only think of how it goes on, and after they only looked around in it, with its wheel.
 */
export const PERSON_HOLD_MS = 10_000, PERSON_WRITE_MS = 20_000, PERSON_LOOK_MS = 3_000;
/** How long a read with `after` waits for a change before it answers with what is there. */
export const CONTROL_WAIT_MS = 25_000;
/**
 * The page's own size in the headless browser, in CSS pixels. While a window of the new screens shows the page it has that
 * window's, up to MOST_VIEWPORT; today's panel shows it as large as it is, and names its points as if it had its own.
 */
/** Where a Chrome of the person's own comes to its Ovis by itself, by Ovis's own extension (packages/browser/bridge.ts). */
export const EXTENSION_PATH = "/api/extension";
export const CONTROL_VIEWPORT = { width: 1280, height: 800 } as const;
export const MOST_VIEWPORT = { width: 4_000, height: 4_000 } as const;

export const MAX_READ_TEXT = 20_000;
export const MAX_READ_ELEMENTS = 200;
export const MAX_TYPED_TEXT = 4_096;
export const MAX_REF = 32;
export const MAX_SNAPSHOT_ID = 100;
/** the longest selector `click`, `type`, `select` and `read` take; a read names no element by a longer one */
export const MAX_SELECTOR = 1_000;
/** the longest value or label by which `select` names an option; one with a longer value has its index */
export const MAX_OPTION = 1_000;
/** so many letters of an option's label a read tells, and so many letters of options in all */
export const MAX_READ_LABEL = 100, MAX_READ_OPTIONS = 20_000;
export const MAX_REASON = 160;
/** so many files a field is given at a time, and so long a path of one may be */
export const MAX_GIVEN = 20, MAX_PATH = 4_096;

export type ControlHolder = "agent" | "person";

export interface ControlAgent {
  tab_id: string;
  pane_id: string;
  terminal_id?: string;
}

/** What was last done to the page, and by whom: the panel says it. Typed text is never repeated, only its length, nor which option was chosen; and of a secret field, or one that nobody could ask about, neither that nor which it was. */
export interface ControlAction {
  by: ControlHolder;
  kind: "navigate" | "read" | "click" | "hover" | "select" | "type" | "press" | "scroll" | "screenshot" | "close-window" | "answer-dialog" | "give-files" | "take-over" | "hand-over" | "hand-back";
  /** the element clicked or typed into, as the page names it (its label or text), the address opened, or the names of the files given, never where they lie */
  target?: string;
  chars?: number;
  /** why the agent handed the page over, in its own words (`handOverReason`) */
  reason?: string;
  at: number;
}

/** A dialog that the page or a window of it has open, and waits in for an answer. */
export interface PageDialog {
  /** another one with each dialog */
  id: string;
  /** `leave`: something written there may be lost if the page is left. It says so in no words of its own */
  kind: "alert" | "confirm" | "prompt" | "leave";
  /** the site that asks, such as `accounts.example.com`, which may be that of a frame of the page; "" where it has none */
  from: string;
  /** in the page's own words */
  says: string;
  /** what a prompt has written there already */
  value?: string;
}

/** A file that a field of the page asks for, or of a window of it. The page goes on meanwhile. */
export interface PageFile {
  /** another one each time */
  id: string;
  /** the site that asks, as with a dialog */
  from: string;
  /** the kinds that the field takes, as its `accept` names them; absent where that is any */
  takes?: string;
  /** it takes several */
  many?: true;
  /** it wants a whole folder */
  folder?: true;
}

export interface BrowserControl {
  panel_id: string;
  machine_id: string;
  runs_in: "pc";
  profile: "agent" | "fresh" | "own";
  agent: ControlAgent;
  /** the page the control drives, or the window of it in front (a CDP target) */
  target_id: string;
  /** whether a window stands in front of the page; absent from an Ovis that shows none, and to an agent while a person holds the page */
  window?: boolean;
  /** the dialog that is open; absent where none is, and to an agent while a person holds the page */
  dialog?: PageDialog;
  /** the file that a field asks for, the first of several; absent as a dialog is */
  file?: PageFile;
  holder: ControlHolder;
  /**
   * while the person uses it: when the page goes back to the agent unless they act again (server clock, ms); absent for
   * a page they took, which is theirs until they hand it back
   */
  person_until?: number;
  url: string;
  title: string;
  last_action: ControlAction | null;
  started_at: number;
}

/** The newest frame of the page, or of the window in front of it, as a JPEG or WebP data URL, with its drawn size. */
export interface ControlFrame {
  data: string;
  width: number;
  height: number;
}

/**
 * GET `<panel>/control`: `seq` grows with every change of the control, its frame included. To an agent, and a device that
 * only watches, it stands still while a person holds the page.
 */
export interface ControlState {
  seq: number;
  control: BrowserControl | null;
  frame: ControlFrame | null;
}

/**
 * POST `<panel>/control` asks for the agent's pane, and `fresh` for an empty profile instead of the agent profile, or `own` for the
 * person's own browser, or for that one of them; the key comes back once and is needed for every action.
 */
export interface StartControlRequest { pane_id: string; fresh?: boolean; own?: boolean | OwnBrowserId; /** with `own`: in a copy of that tab of theirs (OpenTab) */ tab?: string | undefined }
/** POST `/api/browser-panels/tabs`, by an agent: which tabs the person has open in their own browser. */
export interface OpenTabsRequest { pane_id: string; own?: true | OwnBrowserId }
export interface OpenTabs { tabs: OpenTab[] }
/**
 * The browsers of a person's own in which Ovis can work, each by its name. All are made of Chromium and take the same extension. Without one
 * that is named, `own` is the one that is connected, or the first of several. How each is found on a computer own-far.ts knows.
 */
export const OWN_BROWSERS = { chrome: "Chrome", aside: "Aside" } as const;
export type OwnBrowserId = keyof typeof OWN_BROWSERS;
export const isOwnBrowser = (given: unknown): given is OwnBrowserId => typeof given === "string" && Object.hasOwn(OWN_BROWSERS, given);
/** A tab that the person has open in their own browser themselves, as an agent that they have let in hears of it. */
export interface OpenTab {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  /** it is in front in its window */
  readonly active?: true;
}
/** So many of them are told of, those first that they looked at last. */
export const MOST_OPEN_TABS = 200;
export interface ControlStarted {
  control: BrowserControl;
  key: string;
  /** the page's own DevTools Protocol; absent where the server could not listen for it */
  cdp?: ControlCdp;
  /** who does the last press (HAND_OVER), as the person has set it for this PC; absent from an Ovis that takes no hand-over yet */
  last_press?: ControlHolder;
}

/** What the agent is told to hand over, by who does the last press on this PC. It is a rule for the agent, and no lock. */
export const HAND_OVER: Readonly<Record<ControlHolder, string>> = {
  person: "Hand the page to the person (browser.hand_over) for the last press that pays, sends an application, posts or deletes, also where the task asks for just that, and for each sign-in, code and password unless they told you otherwise.",
  agent: "The last press that pays, sends an application, posts or deletes is yours on this PC where the task asks for just that: do it to the end. Where the task leaves open whether to, or for how much, ask the person first. Hand the page to them (browser.hand_over) for each sign-in, code and password unless they told you otherwise.",
};

/** `ws://127.0.0.1:<port>/cdp/<panel>`: the page's DevTools Protocol, for the key sent in `header` (KEY_HEADER). */
export interface ControlCdp { url: string; header: typeof KEY_HEADER }
/** The path of a panel's DevTools Protocol on the server's own loopback listener, before the panel's ID. */
export const CDP_PATH = "/cdp/";

/** An option of a `<select>`, as `select` may name it. Those that the page does not show are left out. */
export interface PageOption {
  /** its place among all the options of the list, from 0 on */
  index: number;
  /** as the page shows it, cut at MAX_READ_LABEL characters, or fewer where the read has no room left, with "…" after them: a longer one is chosen by its value or index */
  label: string;
  /** absent where it is longer than MAX_OPTION, or the read has no room left for it */
  value?: string;
  /** the label of its `<optgroup>` */
  group?: string;
  selected?: true;
  disabled?: true;
}

/** An element a read found that can be clicked, typed into or chosen from; `ref` or `selector` names it to `click`, `type` and `select`. */
export interface PageElement {
  /** absent for one in a frame or in a shadow root, where no selector leads: its `ref` names it */
  selector?: string;
  /** A short reference from the latest `read`, such as `@e1`. */
  ref?: string;
  tag: string;
  role?: string;
  name: string;
  type?: string;
  href?: string;
  /** the site of the frame that it stands in; absent for one of the page itself */
  frame?: string;
  /** what stands in a field by now, cut where it is long. Of a password, a code or a card only that there is something (`filled`) */
  value?: string;
  filled?: true;
  checked?: true;
  selected?: true;
  expanded?: boolean;
  disabled?: true;
  /** of a `<select>`: what can be chosen there. A read of that list alone (its `selector`) tells more of a long one */
  options?: PageOption[];
  /** so many more options it has that are not told here */
  more_options?: number;
  /** several can be chosen */
  multiple?: true;
}

export interface PageRead {
  url: string;
  title: string;
  text: string;
  /** the text was cut at MAX_READ_TEXT characters */
  cut: boolean;
  elements: PageElement[];
  /** so many more controls there are than are told here */
  more_elements?: number;
  /** One line for each of the `elements`, with all that is needed to use it, those of a frame under its site. Or the accessibility tree with inline refs when requested. */
  snapshot?: string;
  /** Who asks there whether somebody is a person, such as `reCAPTCHA`: a person answers that. */
  captcha?: string;
  /** Identifies the set of refs returned by this read. */
  snapshot_id?: string;
  /** The document generation in which the refs are valid. */
  document_id?: string;
  /** it is a window in front of the page */
  window?: true;
}

/** Names one option: by its `value`, by its label as the page shows it, or by its place among the options, from 0 on. */
export type OptionChoice = { value: string } | { label: string } | { index: number };

/** What is waited for: words, an element that can be seen, or a part of the address. */
export type Awaited = { text: string } | { selector: string } | { url: string };
/** What a page repeats: each item by its selector, and by `fields` the parts of it that are wanted, each as `selector`, `selector@attribute` or `@attribute`. */
export interface Collected { items: string; fields?: Record<string, string>; limit?: number; scrolls?: number }

export type AgentAction =
  | { kind: "navigate"; url: string }
  /** `visible`: only what is in view now. */
  | { kind: "read"; selector?: string; accessibility?: boolean; visible?: boolean }
  /** Over once that is there, or with `gone` once it is not. It fails after `ms`. */
  | { kind: "wait"; for: Awaited; gone?: boolean; ms?: number }
  /** Gathers the items of a list, each once, and scrolls on for more until there are `limit` or none comes any more. */
  | { kind: "collect" } & Collected
  | { kind: "hover"; selector: string }
  | { kind: "hover"; ref: string; snapshot_id?: string }
  /** Chooses that option of a `<select>`, and no other one with it. */
  | { kind: "select"; selector: string } & OptionChoice
  | { kind: "select"; ref: string; snapshot_id?: string } & OptionChoice
  | { kind: "click"; selector: string }
  | { kind: "click"; ref: string; snapshot_id?: string }
  | { kind: "click"; x: number; y: number }
  /** `clear`: the text takes the place of all that the field has, instead of going in where the caret is. */
  | { kind: "type"; text: string; selector?: string; ref?: never; clear?: boolean; submit?: boolean }
  | { kind: "type"; text: string; ref: string; snapshot_id?: string; clear?: boolean; submit?: boolean }
  | { kind: "press"; key: string }
  | { kind: "scroll"; dx?: number; dy: number }
  | { kind: "screenshot" }
  | { kind: "close-window" }
  /** Gives the `file` of that ID, which a field asks for, these files of this PC, by their whole paths. */
  | { kind: "give-files"; file: string; paths: string[] }
  | AnswerDialog;

/** What whoever has the page says to the `dialog` of that ID: `accept` is its OK, or that the page may be left; `text` is for a prompt, which has its own `value` without. */
export interface AnswerDialog { kind: "answer-dialog"; dialog: string; accept: boolean; text?: string }

export type ActionResult =
  | { kind: "read"; page: PageRead }
  /** `end`: the list has no more. Else more may come: it had its `limit`, or was scrolled so often as was asked. */
  | { kind: "collected"; url: string; rows: Record<string, string | null>[]; scrolls: number; end: boolean }
  /** `window` where it is of a window in front of the page, or led there */
  | { kind: "screenshot"; mime: "image/png"; data: string; window?: true }
  /** `dialog`: one is open, mostly for what was done just then, as `file` is asked for. `loading`: the page that this led to is not there in whole yet. `captcha`: as in a read */
  | { kind: "done"; url: string; title: string; window?: true; dialog?: PageDialog; file?: PageFile; loading?: true; captcha?: string };

/** The person's input in the panel, as on a page of CONTROL_VIEWPORT. */
export type PersonInput =
  | { kind: "click"; x: number; y: number }
  | { kind: "scroll"; dx: number; dy: number }
  | { kind: "press"; key: string }
  | { kind: "text"; text: string }
  | { kind: "close-window" }
  | AnswerDialog;
/**
 * POST `<panel>/control/input`. `target_id`: the control's, of the page or the window whose picture they had before them as
 * they did it, or as they began the word that an input method wrote. It goes to no other that has come in front since. Without
 * it, as an older window sends it, it goes to whichever is in front. An Ovis that says nothing of a `window` takes none.
 */
export interface ControlInputRequest { input: PersonInput; target_id?: string }

/** So long `wait` waits at most, and by itself: a call is not to be held for longer. */
export const MOST_WAIT_MS = 25_000, WAIT_MS = 10_000;
/** So many items `collect` gathers at most and by itself, so many parts of each, and so often it scrolls. */
export const MOST_COLLECTED = 1_000, COLLECTS = 50, MOST_FIELDS = 20, MOST_SCROLLS = 100, SCROLLS = 10;

/** Keys that are held while `press` presses another one, before that and a `+`. `ControlOrMeta` is the one that a Mac has for what others do with Control. */
export const HELD_KEYS = ["Alt", "Control", "Meta", "Shift", "ControlOrMeta"] as const;
/** Keys `press` sends by name; any other key is one character. */
export const NAMED_KEYS = ["Enter", "Tab", "Space", "Backspace", "Delete", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"] as const;

/** one character: one code point, as `press` sends it */
export const ONE_CHARACTER = /^.$/su;
/** The key of a `press`, and what is held meanwhile; null for what is no key. */
export function keysOf(given: unknown): { readonly key: string; readonly held: readonly (typeof HELD_KEYS)[number][] } | null {
  // a plus may be the key itself
  const [, before = "", key = ""] = typeof given === "string" ? /^((?:[A-Za-z]+\+)*)(.+)$/su.exec(given) ?? [] : [], held = before.split("+").filter((one) => one !== "").map((one) => one === "Ctrl" ? "Control" : one === "Command" || one === "Cmd" ? "Meta" : one === "Option" ? "Alt" : one);
  if (!(NAMED_KEYS as readonly string[]).includes(key) && !ONE_CHARACTER.test(key)) return null;
  return held.every((one): one is (typeof HELD_KEYS)[number] => (HELD_KEYS as readonly string[]).includes(one)) && new Set(held).size === held.length ? { key, held } : null;
}
const isKey = (key: unknown): key is string => (NAMED_KEYS as readonly unknown[]).includes(key) || (typeof key === "string" && ONE_CHARACTER.test(key));
const isWhole = (value: unknown, least: number, most: number): value is number => Number.isSafeInteger(value) && (value as number) >= least && (value as number) <= most;
const isText = (value: unknown, max: number): value is string => typeof value === "string" && value.length > 0 && value.length <= max;
const isPoint = (x: unknown, y: unknown, { width, height }: { width: number; height: number }): boolean =>
  typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x < width && y < height;
const isDelta = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 100_000;
const isSelector = (value: unknown): value is string => isText(value, MAX_SELECTOR);
const isRef = (value: unknown): value is string => typeof value === "string" && value.length <= MAX_REF && /^@e\d{1,4}$/u.test(value);
const isSnapshotId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= MAX_SNAPSHOT_ID && !/\p{Cc}/u.test(value);
const record = (value: unknown): Record<string, unknown> | null => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
const only = (value: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(value).every((key) => keys.includes(key));

/** The option as the wire carries it: named in one way alone. */
export function optionChoice(value: unknown): OptionChoice | null {
  const option = record(value);
  if (option === null || Object.keys(option).length !== 1) return null;
  const { value: its, label, index } = option;
  // the value of "Please choose" is mostly an empty one
  if (typeof its === "string" && its.length <= MAX_OPTION) return { value: its };
  if (isText(label, MAX_OPTION) && label.trim() !== "") return { label };
  return Number.isSafeInteger(index) && (index as number) >= 0 ? { index: index as number } : null;
}

function answerDialog(given: Record<string, unknown>): AnswerDialog | null {
  const { dialog, accept, text } = given;
  if (!only(given, ["kind", "dialog", "accept", "text"]) || !isText(dialog, 100) || typeof accept !== "boolean" || (text !== undefined && (typeof text !== "string" || text.length > MAX_TYPED_TEXT))) return null;
  return { kind: "answer-dialog", dialog, accept, ...(text === undefined ? {} : { text }) };
}

/** An address the agent may open: any web page, as a panel's page is (browserPanelUrl). */
export const controlUrl = (given: unknown): string | null => typeof given === "string" ? browserPanelUrl(given) : null;

/** What shows nothing itself, and all of that but what makes another letter or sign of those around it, as Persian and emoji need it. */
const JOINS = /[\u200c\u200d\p{Variation_Selector}]/gu;
export const HIDES = /(?![\u200c\u200d\p{Variation_Selector}])[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

/** Why an agent hands its page over, as one line of plain text. The devices' alerts carry it too, and are not to say where the page is. */
export function handOverReason(given: unknown): string | null {
  // what does not show hides an address from the check below, or turns what follows around
  const reason = typeof given === "string" ? given.replace(HIDES, "").replace(/\s+/gu, " ").trim() : "", seen = reason.replace(JOINS, "").trim();
  return seen && isText(reason, MAX_REASON) && !/\p{Cc}|:\/\/|\bwww\./iu.test(seen) ? reason : null;
}

export const NO_REASON = `A page is handed over with a reason: what the person is to do there, in up to ${MAX_REASON} characters of plain text and without an address.`;

/** The action as the wire carries it, or null for anything else. */
export function agentAction(value: unknown): AgentAction | null {
  const action = record(value);
  switch (action?.["kind"]) {
    case "navigate": return only(action, ["kind", "url"]) && typeof action["url"] === "string" && action["url"] !== "" ? { kind: "navigate", url: action["url"] } : null;
    case "read": {
      const { accessibility, selector, visible } = action;
      if (accessibility !== undefined) {
        if (!only(action, ["kind", "accessibility"]) || typeof accessibility !== "boolean") return null;
        return { kind: "read", accessibility };
      }
      if (!only(action, ["kind", "selector", "visible"]) || (selector !== undefined && !isSelector(selector)) || (visible !== undefined && typeof visible !== "boolean")) return null;
      return { kind: "read", ...selector !== undefined && { selector }, ...visible !== undefined && { visible } };
    }
    case "wait": {
      const { for: given, gone, ms } = action, sought = record(given), [[name, what] = []] = Object.entries(sought ?? {});
      if (!only(action, ["kind", "for", "gone", "ms"]) || Object.keys(sought ?? {}).length !== 1 || !["text", "selector", "url"].includes(name!) || !isSelector(what)) return null;
      if ((gone !== undefined && typeof gone !== "boolean") || (ms !== undefined && !isWhole(ms, 0, MOST_WAIT_MS))) return null;
      return { kind: "wait", for: { [name!]: what } as Awaited, ...gone !== undefined && { gone }, ...ms !== undefined && { ms } };
    }
    case "collect": {
      const { items, fields, limit, scrolls } = action, parts = fields === undefined ? [] : Object.entries(record(fields) ?? { "": null });
      if (!only(action, ["kind", "items", "fields", "limit", "scrolls"]) || !isSelector(items) || parts.length > MOST_FIELDS) return null;
      if (!parts.every(([name, part]) => name !== "" && name.length <= 60 && typeof part === "string" && part.length <= MAX_SELECTOR)) return null;
      if ((limit !== undefined && !isWhole(limit, 1, MOST_COLLECTED)) || (scrolls !== undefined && !isWhole(scrolls, 0, MOST_SCROLLS))) return null;
      return { kind: "collect", items, ...fields !== undefined && { fields: Object.fromEntries(parts) as Record<string, string> }, ...limit !== undefined && { limit }, ...scrolls !== undefined && { scrolls } };
    }
    case "hover":
    case "select": {
      const { kind, selector, ref, snapshot_id } = action, named = ["value", "label", "index"].filter((key) => key in action);
      const option = kind === "select" ? optionChoice(Object.fromEntries(named.map((key) => [key, action[key]]))) : null;
      if (kind === "select" && option === null) return null;
      const keys = kind === "select" ? ["kind", ...named] : ["kind"];
      const target = only(action, [...keys, "selector"]) && isSelector(selector) ? { selector }
        : only(action, [...keys, "ref", "snapshot_id"]) && isRef(ref) && (snapshot_id === undefined || isSnapshotId(snapshot_id))
          ? { ref, ...snapshot_id !== undefined && { snapshot_id } } : null;
      if (!target) return null;
      return option ? { kind: "select", ...target, ...option } : { kind: "hover", ...target };
    }
    case "click":
      if (only(action, ["kind", "selector"]) && isSelector(action["selector"])) return { kind: "click", selector: action["selector"] };
      if (only(action, ["kind", "ref", "snapshot_id"]) && isRef(action["ref"]) && (action["snapshot_id"] === undefined || isSnapshotId(action["snapshot_id"]))) {
        return { kind: "click", ref: action["ref"], ...(action["snapshot_id"] === undefined ? {} : { snapshot_id: action["snapshot_id"] }) };
      }
      return only(action, ["kind", "x", "y"]) && isPoint(action["x"], action["y"], MOST_VIEWPORT) ? { kind: "click", x: action["x"] as number, y: action["y"] as number } : null;
    case "type": {
      const { text, selector, ref, snapshot_id, clear, submit } = action;
      if (!isText(text, MAX_TYPED_TEXT) || (clear !== undefined && typeof clear !== "boolean") || (submit !== undefined && typeof submit !== "boolean")) return null;
      const how = { ...(clear === undefined ? {} : { clear }), ...(submit === undefined ? {} : { submit }) };
      if (only(action, ["kind", "text", "selector", "clear", "submit"])) {
        return selector === undefined ? { kind: "type", text, ...how } : isSelector(selector) ? { kind: "type", text, selector, ...how } : null;
      }
      if (!only(action, ["kind", "text", "ref", "snapshot_id", "clear", "submit"]) || !isRef(ref) || (snapshot_id !== undefined && !isSnapshotId(snapshot_id))) return null;
      return { kind: "type", text, ref, ...(snapshot_id === undefined ? {} : { snapshot_id }), ...how };
    }
    case "press": return only(action, ["kind", "key"]) && keysOf(action["key"]) ? { kind: "press", key: action["key"] as string } : null;
    case "scroll": {
      const { dx = 0, dy } = action;
      return only(action, ["kind", "dx", "dy"]) && isDelta(dx) && isDelta(dy) ? { kind: "scroll", dx, dy } : null;
    }
    case "screenshot": case "close-window": return only(action, ["kind"]) ? { kind: action["kind"] } : null;
    case "give-files": {
      const { file, paths } = action;
      if (!only(action, ["kind", "file", "paths"]) || !isText(file, 100) || !Array.isArray(paths) || paths.length === 0 || paths.length > MAX_GIVEN) return null;
      return paths.every((path) => isText(path, MAX_PATH)) ? { kind: "give-files", file, paths: paths as string[] } : null;
    }
    case "answer-dialog": return answerDialog(action);
    default: return null;
  }
}

/** The person's input as the wire carries it, or null for anything else. */
export function personInput(value: unknown): PersonInput | null {
  const input = record(value);
  switch (input?.["kind"]) {
    case "click": return only(input, ["kind", "x", "y"]) && isPoint(input["x"], input["y"], CONTROL_VIEWPORT) ? { kind: "click", x: input["x"] as number, y: input["y"] as number } : null;
    case "scroll": return only(input, ["kind", "dx", "dy"]) && isDelta(input["dx"]) && isDelta(input["dy"]) ? { kind: "scroll", dx: input["dx"], dy: input["dy"] } : null;
    case "press": return only(input, ["kind", "key"]) && isKey(input["key"]) ? { kind: "press", key: input["key"] } : null;
    case "text": return only(input, ["kind", "text"]) && isText(input["text"], MAX_TYPED_TEXT) ? { kind: "text", text: input["text"] } : null;
    case "close-window": return only(input, ["kind"]) ? { kind: "close-window" } : null;
    case "answer-dialog": return answerDialog(input);
    default: return null;
  }
}
