/**
 * An agent's control of a browser panel's page (packages/protocol/browser-panel.ts): an agent in a pane of this PC
 * drives the page, by reading it, clicking, typing, scrolling and taking screenshots, through the server
 * (apps/host/services/browser/browser-control.ts). No one is asked first: the person sees what the agent does in the
 * panel and takes the page over by using it.
 *
 * What a control is, stated on every record:
 * - `runs_in: "pc"`: the page the agent drives is a headless browser the server runs on this PC, not the window that
 *   shows the panel. The panel shows that browser's page while the control lasts, a site that refuses to be framed
 *   included.
 * - `profile`: `agent`, the agent browser's own profile, one per PC in Ovis's state folder: what an agent signs in to
 *   stays signed in for the next control. `fresh`: an empty profile asked for at the start, gone with the control.
 *   Neither the viewer's cookies and sign-ins nor the PC user's own browser profile are used, and the agent never
 *   reaches another tab: one control is one page (`target_id`).
 * - `agent`: the pane that started it. Only the key that start returned drives it (the server keeps its sha256).
 * - `holder`: who acts now. `person` from the moment the person uses the page in the panel until they hand it back
 *   or leave it alone for `PERSON_HOLD_MS`; the agent's actions are refused meanwhile, none is queued for later.
 * The control ends with that pane, with the panel, or when the agent ends it. One agent drives a page at a time.
 *
 * Who may do what:
 * - The agent's side (start, act, end) is answered only for a caller on this PC: its own loopback, not forwarded,
 *   not through the relay (`browser_control_elsewhere`), as agents run here. The pane it names is taken at its word,
 *   as everywhere in Ovis; the key ties every later action to the start.
 * - The page may be any web page: `navigate` takes any http(s) address without a user name or password
 *   (`browser_not_web` for any other), and the page follows links, redirects and the windows it opens anywhere.
 * - The person's side (input, hand-back) is answered only for a request with an Origin header, as an Ovis window's
 *   are, or one through the relay, and never one that carries the agent's key (`browser_control_person_only`). The
 *   SDK and the CLI send no Origin; a program that forges one is not told apart from a window. A device that
 *   drives this PC, through the relay or over the network too, sees the page's frames and may take it over, as it may
 *   type into its terminals; a device that only watches sees who holds the page and what was done, never the page.
 *
 * The agent may also speak the Chrome DevTools Protocol to its page, for a tool that drives a browser by it
 * (Playwright's `connectOverCDP`): the start answers `cdp`, a WebSocket address on this PC's loopback, a listener of
 * the server's own that neither the relay nor any other device reaches. It is let in as the agent's side is, from
 * this PC itself, with the key in KEY_HEADER and no Origin. The connection sees one browser holding one page, the
 * control's, on a session of its own beside the server's (apps/host/services/browser/agent-cdp.ts): its cookie reads
 * are refused and network events reach it without cookies (a script it runs in the page sees what `document.cookie`
 * shows), it sends no file, opens no other page and keeps the page's CONTROL_VIEWPORT, and while the person holds the
 * page a command that acts on it is answered with an error naming `browser_control_paused`. It closes when the control
 * ends.
 */
import { browserPanelUrl } from "./browser-panel.ts";

/**
 * `<panel>/control`: GET reads (`?after=<seq>` waits for a change; `?frame=0` leaves the image out), POST starts,
 * DELETE ends.
 */
export const CONTROL_SEGMENT = "control";
/** `<panel>/control/act`: one agent action, with the key in KEY_HEADER. */
export const ACT_SEGMENT = "act";
/** `<panel>/control/input`: the person's input in the panel; the page is theirs from then on. */
export const INPUT_SEGMENT = "input";
/** `<panel>/control/hand-back`: the person gives the page back to the agent. */
export const HAND_BACK_SEGMENT = "hand-back";
export const KEY_HEADER = "x-ovis-browser-key";

/** How long the page stays the person's after their last input, unless they hand it back sooner. */
export const PERSON_HOLD_MS = 10_000;
/** How long a read with `after` waits for a change before it answers with what is there. */
export const CONTROL_WAIT_MS = 25_000;
/** The page's own size, in CSS pixels, in the headless browser. */
export const CONTROL_VIEWPORT = { width: 1280, height: 800 } as const;

export const MAX_READ_TEXT = 20_000;
export const MAX_READ_ELEMENTS = 200;
export const MAX_TYPED_TEXT = 4_096;
/** the longest selector `click`, `type` and `read` take; a read names no element by a longer one */
export const MAX_SELECTOR = 1_000;

export type ControlHolder = "agent" | "person";

export interface ControlAgent {
  tab_id: string;
  pane_id: string;
  terminal_id?: string;
}

/** What was last done to the page, and by whom: the panel says it. Typed text is never repeated, only its length. */
export interface ControlAction {
  by: ControlHolder;
  kind: "navigate" | "read" | "click" | "type" | "press" | "scroll" | "screenshot" | "take-over" | "hand-back";
  /** the element clicked or typed into, as the page names it (its label or text), or the address opened */
  target?: string;
  chars?: number;
  at: number;
}

export interface BrowserControl {
  panel_id: string;
  machine_id: string;
  runs_in: "pc";
  profile: "agent" | "fresh";
  agent: ControlAgent;
  /** the one page (a CDP target) the control drives */
  target_id: string;
  holder: ControlHolder;
  /** while the person holds it: when the page goes back to the agent unless they act again (server clock, ms) */
  person_until?: number;
  url: string;
  title: string;
  last_action: ControlAction | null;
  started_at: number;
}

/** The newest frame of the page, a JPEG as a data URL, with the page's size it was drawn at. */
export interface ControlFrame {
  data: string;
  width: number;
  height: number;
}

/** GET `<panel>/control`: `seq` grows with every change of the control, its frame included. */
export interface ControlState {
  seq: number;
  control: BrowserControl | null;
  frame: ControlFrame | null;
}

/**
 * POST `<panel>/control` asks for the agent's pane, and `fresh` for an empty profile instead of the agent profile; the
 * key comes back once and is needed for every action.
 */
export interface StartControlRequest { pane_id: string; fresh?: boolean }
export interface ControlStarted {
  control: BrowserControl;
  key: string;
  /** the page's own DevTools Protocol; absent where the server could not listen for it */
  cdp?: ControlCdp;
}

/** `ws://127.0.0.1:<port>/cdp/<panel>`: the page's DevTools Protocol, for the key sent in `header` (KEY_HEADER). */
export interface ControlCdp { url: string; header: typeof KEY_HEADER }
/** The path of a panel's DevTools Protocol on the server's own loopback listener, before the panel's ID. */
export const CDP_PATH = "/cdp/";

/** An element a read found that can be clicked or typed into; `selector` names it to `click` and `type`. */
export interface PageElement {
  selector: string;
  tag: string;
  role?: string;
  name: string;
  type?: string;
  href?: string;
}

export interface PageRead {
  url: string;
  title: string;
  text: string;
  /** the text was cut at MAX_READ_TEXT characters */
  cut: boolean;
  elements: PageElement[];
}

export type AgentAction =
  | { kind: "navigate"; url: string }
  | { kind: "read"; selector?: string }
  | { kind: "click"; selector: string }
  | { kind: "click"; x: number; y: number }
  | { kind: "type"; text: string; selector?: string; submit?: boolean }
  | { kind: "press"; key: string }
  | { kind: "scroll"; dx?: number; dy: number }
  | { kind: "screenshot" };

export type ActionResult =
  | { kind: "read"; page: PageRead }
  | { kind: "screenshot"; mime: "image/png"; data: string }
  | { kind: "done"; url: string; title: string };

/** The person's input in the panel, in the page's own CSS pixels. */
export type PersonInput =
  | { kind: "click"; x: number; y: number }
  | { kind: "scroll"; dx: number; dy: number }
  | { kind: "press"; key: string }
  | { kind: "text"; text: string };

/** Keys `press` sends by name; any other key is one character. */
export const NAMED_KEYS = ["Enter", "Tab", "Space", "Backspace", "Delete", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"] as const;

/** one character: one code point, as `press` sends it */
export const ONE_CHARACTER = /^.$/su;
const isKey = (key: unknown): key is string => typeof key === "string" && ((NAMED_KEYS as readonly string[]).includes(key) || ONE_CHARACTER.test(key));
const isText = (value: unknown, max: number): value is string => typeof value === "string" && value.length > 0 && value.length <= max;
const isPoint = (x: unknown, y: unknown): boolean =>
  typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x < CONTROL_VIEWPORT.width && y < CONTROL_VIEWPORT.height;
const isDelta = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 100_000;
const isSelector = (value: unknown): value is string => isText(value, MAX_SELECTOR);
const record = (value: unknown): Record<string, unknown> | null => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
const only = (value: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(value).every((key) => keys.includes(key));

/** An address the agent may open: any web page, as a panel's page is (browserPanelUrl). */
export const controlUrl = (given: unknown): string | null => typeof given === "string" ? browserPanelUrl(given) : null;

/** The action as the wire carries it, or null for anything else. */
export function agentAction(value: unknown): AgentAction | null {
  const action = record(value);
  switch (action?.["kind"]) {
    case "navigate": return only(action, ["kind", "url"]) && typeof action["url"] === "string" && action["url"] !== "" ? { kind: "navigate", url: action["url"] } : null;
    case "read":
      if (!only(action, ["kind", "selector"]) || (action["selector"] !== undefined && !isSelector(action["selector"]))) return null;
      return action["selector"] === undefined ? { kind: "read" } : { kind: "read", selector: action["selector"] as string };
    case "click":
      if (only(action, ["kind", "selector"]) && isSelector(action["selector"])) return { kind: "click", selector: action["selector"] };
      return only(action, ["kind", "x", "y"]) && isPoint(action["x"], action["y"]) ? { kind: "click", x: action["x"] as number, y: action["y"] as number } : null;
    case "type": {
      const { text, selector, submit } = action;
      if (!only(action, ["kind", "text", "selector", "submit"]) || !isText(text, MAX_TYPED_TEXT) || (selector !== undefined && !isSelector(selector)) || (submit !== undefined && typeof submit !== "boolean")) return null;
      return { kind: "type", text, ...(selector === undefined ? {} : { selector: selector as string }), ...(submit === undefined ? {} : { submit }) };
    }
    case "press": return only(action, ["kind", "key"]) && isKey(action["key"]) ? { kind: "press", key: action["key"] } : null;
    case "scroll": {
      const { dx = 0, dy } = action;
      return only(action, ["kind", "dx", "dy"]) && isDelta(dx) && isDelta(dy) ? { kind: "scroll", dx, dy } : null;
    }
    case "screenshot": return only(action, ["kind"]) ? { kind: "screenshot" } : null;
    default: return null;
  }
}

/** The person's input as the wire carries it, or null for anything else. */
export function personInput(value: unknown): PersonInput | null {
  const input = record(value);
  switch (input?.["kind"]) {
    case "click": return only(input, ["kind", "x", "y"]) && isPoint(input["x"], input["y"]) ? { kind: "click", x: input["x"] as number, y: input["y"] as number } : null;
    case "scroll": return only(input, ["kind", "dx", "dy"]) && isDelta(input["dx"]) && isDelta(input["dy"]) ? { kind: "scroll", dx: input["dx"], dy: input["dy"] } : null;
    case "press": return only(input, ["kind", "key"]) && isKey(input["key"]) ? { kind: "press", key: input["key"] } : null;
    case "text": return only(input, ["kind", "text"]) && isText(input["text"], MAX_TYPED_TEXT) ? { kind: "text", text: input["text"] } : null;
    default: return null;
  }
}
