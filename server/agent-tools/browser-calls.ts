/**
 * The browser calls (`ovis_browser_*`, docs/fap.md): Ovis drives the Ovis browser for an agent itself, over its own CDP
 * connection to the browser's endpoint (cdp-client.ts), with the grant of the pane the agent runs in. No browser tool
 * runs in the agent: it calls these through its `ovis-agent` MCP server or `ovis browser` in its shell, and the hub
 * (hub.ts) says which pane is calling, from the run's token or the pane's proof, never from what the caller sends.
 *
 * A page is told as an outline of its accessibility tree, each element with a ref (`e12`) the acting calls take: the
 * ref names the element's DOM node in the caller's last outline of that tab. A page's words are the page's, never
 * instructions (G11): every outline and evaluate result is marked untrusted.
 */
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { untrusted } from "./turns.ts";
import { fail, type Failure } from "./fap-errors.ts";
import { CdpClient, CdpClosed, CdpRefused, CdpTimeout, type CdpEvent } from "./cdp-client.ts";
import { TERMINAL_GRANT } from "../../shared/browser-tools.ts";
import type { BrowserPaneSteps, BrowserStep, BrowserStepCall } from "../../shared/protocol.ts";

type Json = Record<string, unknown>;

/** the pane calling, and the agent its grant is named for (`terminal` for a pane hc started) */
export interface BrowserCaller {
  readonly pane: string;
  readonly kind: string;
  /** the agent running in the pane, whose Browser tool choice applies, where it is known (a pane hc started) */
  readonly agent?: string;
  /** when hc made the pane: a pane given an earlier pane's address after a restart is not that pane */
  readonly born?: number;
}
/** the endpoint (`http://127.0.0.1:<port>`) and the token of a pane's grant (agent-launch.ts browserGrantForPane) */
export interface BrowserGrant {
  readonly key: string;
  readonly url: string;
  readonly token: string;
}
export type BrowserRefusal = "off" | "not_chosen" | "unreachable";
export interface BrowserCallsOptions {
  grant(caller: BrowserCaller): BrowserGrant | BrowserRefusal;
  /** why an agent of this kind is not offered the calls, or null (agent-launch.ts browserCallsRefusal) */
  refusal(kind: string): BrowserRefusal | null;
  /** where screenshots are written, only the user's */
  shots: string;
  idleMs?: number;
  /** how long a page is given to load after an act, and how long a wait waits at most */
  loadMs?: number;
}

/** the most of an outline one answer carries */
export const OUTLINE_BYTES = 48 * 1024;
/** the most of an evaluate result one answer carries */
export const RESULT_BYTES = 32 * 1024;
const KEEP_SHOTS = 30;
/** how long after an act a page load it started is told, at most */
const START_MS = 500;
/** calls one pane makes in a minute at most: a page is read and acted on in many small steps */
export const BROWSER_CALLS_PER_MINUTE = 120;
const NAME_CHARS = 200;
/** the steps kept of one pane, and the panes kept (the ones whose last step is oldest go first) */
export const STEPS_PER_PANE = 20;
export const STEP_PANES = 32;
/** how much of an element's name, a page's title and its address one step keeps */
const STEP_TARGET_CHARS = 80;
const STEP_TITLE_CHARS = 120;
const STEP_ADDRESS_CHARS = 200;

interface AxValue { value?: unknown }
export interface AxNode {
  nodeId: string;
  ignored?: boolean;
  role?: AxValue;
  name?: AxValue;
  value?: AxValue;
  properties?: { name: string; value: AxValue }[];
  childIds?: string[];
  parentId?: string;
  backendDOMNodeId?: number;
}

/** roles whose node is only its children: told as them, one level up, unless the node has a name */
const PLAIN = new Set(["generic", "GenericContainer", "none", "presentation", "Section", "LineBreak", "paragraph", "group", "LayoutTable", "LayoutTableRow", "LayoutTableCell", "Div", "Pre", "LabelText", "MenuListPopup", "form"]);
const SKIPPED = new Set(["InlineTextBox", "ListMarker"]);
const STATES = ["checked", "disabled", "expanded", "selected", "pressed", "required", "level"];

const text = (value: unknown, max = NAME_CHARS): string => {
  const flat = String(value ?? "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

/**
 * The page's accessibility tree as an indented outline, `- role "name" [state] [ref=eN]: value`, and each ref's DOM
 * node. Ignored and nameless plain nodes are told as their children; a text that only repeats its parent's name is
 * left out. Cut at OUTLINE_BYTES. `names`: each named ref's name, which the panel's line of a step on it tells.
 */
export function outline(nodes: readonly AxNode[], first = 1): { text: string; refs: Map<string, number>; names: Map<string, string>; truncated: boolean } {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const root = nodes.find((node) => node.parentId === undefined || !byId.has(node.parentId));
  const lines: string[] = [];
  const refs = new Map<string, number>();
  const names = new Map<string, string>();
  let bytes = 0, truncated = false;
  const add = (line: string): boolean => {
    bytes += Buffer.byteLength(line) + 1;
    if (bytes > OUTLINE_BYTES) {
      truncated = true;
      return false;
    }
    lines.push(line);
    return true;
  };
  // `told`: what the node above already says (its name and value), which a text below it only repeats
  const walk = (node: AxNode, depth: number, told: readonly string[]): boolean => {
    const role = String(node.role?.value ?? "");
    if (SKIPPED.has(role)) return true;
    const name = text(node.name?.value);
    const children = (node.childIds ?? []).map((id) => byId.get(id)).filter((child): child is AxNode => child !== undefined);
    const through = node.ignored === true || role === "RootWebArea" || (PLAIN.has(role) && name === "");
    if (through) {
      for (const child of children) if (!walk(child, depth, role === "RootWebArea" ? [] : told)) return false;
      return true;
    }
    if (role === "StaticText") return name === "" || told.includes(name) || add(`${"  ".repeat(depth)}- text: ${JSON.stringify(name)}`);
    let line = `${"  ".repeat(depth)}- ${role}${name ? ` ${JSON.stringify(name)}` : ""}`;
    for (const state of STATES) {
      const value = node.properties?.find((property) => property.name === state)?.value?.value;
      if (value === undefined || value === false || value === "false") continue;
      line += value === true || value === "true" ? ` [${state}]` : ` [${state}=${text(value, 40)}]`;
    }
    if (node.backendDOMNodeId !== undefined) {
      const ref = `e${first + refs.size}`;
      refs.set(ref, node.backendDOMNodeId);
      if (name !== "") names.set(ref, name);
      line += ` [ref=${ref}]`;
    }
    const value = text(node.value?.value);
    if (value !== "") line += `: ${JSON.stringify(value)}`;
    if (!add(line)) return false;
    for (const child of children) if (!walk(child, depth + 1, [name, value])) return false;
    return true;
  };
  if (root) walk(root, 0, []);
  if (truncated) lines.push("- (the page is longer than one outline: read a part of it with ovis_browser_evaluate)");
  return { text: lines.join("\n"), refs, names, truncated };
}

const MODIFIERS: Record<string, number> = { Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Command: 4, Shift: 8 };
const KEYS: Record<string, { code: number; text?: string; codeName?: string }> = {
  Enter: { code: 13, text: "\r" }, Tab: { code: 9, text: "\t" }, Escape: { code: 27 }, Backspace: { code: 8 }, Delete: { code: 46 },
  ArrowUp: { code: 38 }, ArrowDown: { code: 40 }, ArrowLeft: { code: 37 }, ArrowRight: { code: 39 }, Home: { code: 36 }, End: { code: 35 },
  PageUp: { code: 33 }, PageDown: { code: 34 }, Space: { code: 32, text: " ", codeName: "Space" }, Insert: { code: 45 },
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`F${i + 1}`, { code: 112 + i }])),
};

/** a key or chord (`Enter`, `Control+a`, `Shift+Tab`) as CDP's key events: keyDown then keyUp; null when it is not one */
export function keyEvents(chord: string): Json[] | null {
  // a chord's last key may be + itself (`+`, `Shift++`)
  const literalPlus = chord.endsWith("+");
  const parts = (literalPlus ? chord.slice(0, -1) : chord).split("+");
  const key = literalPlus ? "+" : parts.pop();
  if (key === undefined || key === "") return null;
  let modifiers = 0;
  for (const part of literalPlus ? parts.filter((each) => each !== "") : parts) {
    const bit = Object.hasOwn(MODIFIERS, part) ? MODIFIERS[part] : undefined;
    if (bit === undefined) return null;
    modifiers |= bit;
  }
  const named = Object.hasOwn(KEYS, key) ? KEYS[key] : undefined;
  let base: Json;
  if (named) {
    const name = key === "Space" ? " " : key;
    base = { key: name, code: named.codeName ?? key, windowsVirtualKeyCode: named.code, ...(named.text && (modifiers & ~8) === 0 ? { text: named.text } : {}) };
  } else if ([...key].length === 1) {
    const upper = key.toUpperCase();
    const code = /^[A-Z]$/.test(upper) ? `Key${upper}` : /^[0-9]$/.test(key) ? `Digit${key}` : "";
    base = { key, code, windowsVirtualKeyCode: /^[A-Z0-9]$/.test(upper) ? upper.charCodeAt(0) : 0, ...((modifiers & ~8) === 0 ? { text: key } : {}) };
  } else return null;
  return [{ type: base["text"] ? "keyDown" : "rawKeyDown", modifiers, ...base }, { type: "keyUp", modifiers, key: base["key"], code: base["code"], windowsVirtualKeyCode: base["windowsVirtualKeyCode"] }];
}

/** an address as typed (`example.com`, `localhost:3000`) as one with its scheme */
export function webAddress(typed: string): string {
  const trimmed = typed.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) || /^(about|data|blob|javascript|mailto|file):/i.test(trimmed)) return trimmed;
  return /^(localhost|127\.|\[::1\])/i.test(trimmed) ? `http://${trimmed}` : `https://${trimmed}`;
}

const SELECT_ALL = `function () {
  if (this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement) { this.select(); return; }
  const range = document.createRange(); range.selectNodeContents(this);
  const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
}`;
const ON_TOP = `function (x, y) {
  const hit = document.elementFromPoint(x, y);
  return hit !== null && (hit === this || this.contains(hit));
}`;
const CHOOSE = `function (values) {
  if (!(this instanceof HTMLSelectElement)) return -1;
  // each value names an option by its value first, else by its label
  const options = [...this.options];
  const wanted = [...new Set(values.map((value) => options.find((option) => option.value === value) ?? options.find((option) => option.label.trim() === value || option.text.trim() === value)).filter(Boolean))];
  if (wanted.length === 0) return 0;
  // a single choice is set by its index: clearing its option first would let the browser choose the first one again
  if (this.multiple) for (const option of this.options) option.selected = wanted.includes(option);
  else this.selectedIndex = wanted[0].index;
  this.dispatchEvent(new Event("input", { bubbles: true }));
  this.dispatchEvent(new Event("change", { bubbles: true }));
  return this.multiple ? wanted.length : 1;
}`;

interface Tab {
  sessionId: string;
  /** the tab's main frame: only its loads end a wait */
  frame: string;
}

/**
 * What a grant keeps across its connections (one ends when idle, the next opens on the next call): the tab it acts on,
 * and each tab's refs of its last outline, numbered on from every earlier outline's, so a ref of an older outline or of
 * another tab names nothing
 */
interface Kept {
  /** the endpoint these tabs and refs are of: another browser chosen meanwhile starts them anew */
  url: string;
  current: string | null;
  nextRef: number;
  refs: Map<string, Told>;
}

/** a tab's last outline: each ref's DOM node and name, and the page's title then */
interface Told {
  nodes: Map<string, number>;
  names: Map<string, string>;
  title: string;
}

/** a call's step before it runs: what it acts on and the page it acts on, from the caller's last outline of its tab */
interface Before {
  call: BrowserStepCall;
  target: string | null;
  title: string | null;
}

const cut = (value: string, max: number): string => value.length > max ? `${value.slice(0, max - 1)}…` : value;
/** a web address without its query and fragment, which may carry what is not the panel's to show (a token, a search); none of another kind */
const stepAddress = (url: unknown): string => {
  try {
    const parsed = new URL(String(url));
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? cut(`${parsed.origin}${parsed.pathname}`, STEP_ADDRESS_CHARS) : "";
  } catch {
    return "";
  }
};
/**
 * A page's words without the query and fragment of an address in them, with its scheme (`https://x/?t=1`) or without
 * (`x.com/?t=1`): a page may title itself, or name a link, with a whole address
 */
const withoutQueries = (words: string): string => words
  .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s?#]*)[?#]\S*/gi, "$1")
  .replace(/(\b(?:(?:[a-z0-9-]+\.)+[a-z]{2,}|localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:\/[^\s?#]*)?)[?#]\S+/gi, "$1");
/** a key the panel may name: a named key, or a chord with a command key; never a character typed, as a PIN typed key by key */
const namedKey = (chord: string): string | null => {
  const literalPlus = chord.endsWith("+");
  const parts = (literalPlus ? chord.slice(0, -1) : chord).split("+").filter((part) => part !== "");
  const key = literalPlus ? "+" : parts.pop() ?? "";
  return Object.hasOwn(KEYS, key) || parts.some((part) => part !== "Shift") ? chord : null;
};
const TAB_STEPS: Record<string, BrowserStepCall> = { new: "tab_new", select: "tab_select", close: "tab_close" };
const pageTitle = (answer: Json): string | null => {
  const title = answer["title"];
  return typeof title === "object" && title !== null && typeof (title as Json)["text"] === "string" ? (title as Json)["text"] as string : null;
};

/** the step a call is, before it runs; null for one the panel tells nothing of (listing the tabs) */
function before(kept: Kept, name: string, params: Json): Before | null {
  const told = kept.current === null ? undefined : kept.refs.get(kept.current);
  const title = told?.title ?? null;
  const on = (call: BrowserStepCall): Before => ({ call, target: told?.names.get(String(params["ref"])) ?? null, title });
  switch (name) {
    case "ovis_browser_click": return on("click");
    case "ovis_browser_hover": return on("hover");
    // never the text typed or the values chosen: a field's name only
    case "ovis_browser_type": return on("type");
    case "ovis_browser_select": return on("select");
    case "ovis_browser_press": return { call: "press", target: namedKey(String(params["key"])), title };
    case "ovis_browser_wait": return { call: "wait", target: null, title };
    case "ovis_browser_open": return { call: "open", target: null, title: null };
    case "ovis_browser_back": return { call: "back", target: null, title: null };
    case "ovis_browser_snapshot": return { call: "snapshot", target: null, title: null };
    case "ovis_browser_evaluate": return { call: "evaluate", target: null, title: null };
    case "ovis_browser_screenshot": return { call: "screenshot", target: null, title: null };
    case "ovis_browser_tabs": {
      const call = TAB_STEPS[String(params["action"] ?? "list")];
      return call === undefined ? null : { call, target: null, title: null };
    }
    default: return null;
  }
}

/** one grant's connection: its tabs' sessions, its calls one after another, and how many are under way */
class Driver {
  readonly tabs = new Map<string, Tab>();
  tail: Promise<unknown> = Promise.resolve();
  timer: ReturnType<typeof setTimeout> | null = null;
  busy = 0;
  constructor(readonly client: CdpClient, readonly token: string, readonly kept: Kept, readonly url: string) {}
}

const failure = (code: string, message: string, next: string, ovis: string, extra: Json = {}): Failure => fail(code, message, next, { ovis_code: ovis, ...extra });
const isFailure = (value: unknown): value is Failure => typeof value === "object" && value !== null && (value as Json)["kind"] === "error";
const REFUSED: Record<BrowserRefusal, Failure> = {
  off: failure("scope_denied", "The Ovis browser is off.", "Do not retry: a person turns the Built-in browser on in Ovis's Settings.", "browser_off"),
  not_chosen: failure("scope_denied", "The person chose no browser tool for this agent in Ovis.", "Do not retry: a person picks this agent's browser tool in Ovis's Settings.", "not_granted"),
  unreachable: failure("unsupported", "The Ovis browser is not open on this PC.", "Do not retry: open the Ovis desktop app, or turn the Built-in browser on in Ovis.", "browser_unreachable"),
};

/** a connection that finished opening for an endpoint its grant no longer names: the one that does name it stays */
class Superseded extends Error {
  constructor() {
    super("Another browser was chosen for agents while this one connected.");
  }
}

export class BrowserCalls {
  private drivers = new Map<string, Driver>();
  private connecting = new Map<string, Promise<Driver>>();
  /** the endpoint each grant asked for last */
  private asked = new Map<string, string>();
  /** the next ref of each grant whose tabs and refs were let go of: its new ones carry on from there */
  private refsGiven = new Map<string, number>();
  private kept = new Map<string, Kept>();
  private shot = 0;
  private calls = new Map<string, number[]>();
  /** each pane's steps, newest last, in the order its panes last stepped */
  private stepsOf = new Map<string, BrowserPaneSteps & { born?: number | undefined }>();
  private closed = false;

  constructor(private options: BrowserCallsOptions) {}

  offered(kind: string): boolean {
    return this.options.refusal(kind) === null;
  }

  /** one call by `caller`; its arguments were checked against its schema (fap_calls) */
  async call(caller: BrowserCaller, name: string, params: Json, signal?: AbortSignal, now = Date.now()): Promise<Json | Failure> {
    for (const [pane, times] of this.calls) if (!times.some((at) => at > now - 60_000)) this.calls.delete(pane);
    const recent = (this.calls.get(caller.pane) ?? []).filter((at) => at > now - 60_000);
    if (recent.length >= BROWSER_CALLS_PER_MINUTE) return failure("scope_denied", "Too many browser calls in the past minute.", "Wait a minute, then call again.", "rate_limited");
    this.calls.set(caller.pane, [...recent, now]);
    const grant = this.options.grant(caller);
    if (typeof grant === "string") return REFUSED[grant];
    let driver: Driver;
    try {
      driver = await this.driver(grant);
    } catch (error) {
      return this.failed(grant.key, error);
    }
    if (driver.timer) clearTimeout(driver.timer);
    driver.busy++;
    // a call waits behind the grant's earlier ones: it runs only if its caller still waits and may still browse
    const run = driver.tail.then(() => {
      if (signal?.aborted) return failure("device_unavailable", "The call was given up before it ran: nothing was done.", "Call again if it is still wanted.", "given_up");
      const refusal = this.options.refusal(caller.agent ?? caller.kind);
      if (refusal !== null) return REFUSED[refusal];
      const step = before(driver.kept, name, params);
      const on = driver.kept.current;
      return this.act(driver, name, params).then((answer) => {
        if (step !== null && !isFailure(answer)) this.step(caller, step, on, answer, now);
        return answer;
      });
    });
    driver.tail = run.catch(() => undefined);
    try {
      return await run;
    } catch (error) {
      return this.failed(grant.key, error, driver);
    } finally {
      if (--driver.busy === 0) this.idle(grant.key, driver);
    }
  }

  /** each pane's latest steps (GET /api/browser/steps): the pane that stepped last first, each one's newest step first */
  steps(): BrowserPaneSteps[] {
    return [...this.stepsOf.values()].reverse().map(({ pane, agent, steps }) => ({ pane, agent, steps: [...steps].reverse() }));
  }

  /** keeps a call that worked as its pane's step; one that only repeats the step before it (a page read again) moves it on */
  private step(caller: BrowserCaller, step: Before, on: string | null, answer: Json, at: number): void {
    const tab = step.call === "tab_close" || typeof answer["tab"] !== "string" ? null : answer["tab"];
    // the page's title from before the act only where it acted on that tab (not one closed meanwhile)
    const title = cut(withoutQueries((tab === on ? step.title : null) ?? pageTitle(answer) ?? ""), STEP_TITLE_CHARS);
    const target = step.target === null ? null : cut(withoutQueries(step.target), STEP_TARGET_CHARS);
    const next: BrowserStep = { at, call: step.call, target, title, address: tab === null ? "" : stepAddress(answer["url"]), tab };
    const pane = this.stepsOf.get(caller.pane) ?? { pane: caller.pane, agent: null, steps: [] };
    const agent = caller.agent ?? (caller.kind === TERMINAL_GRANT ? null : caller.kind);
    // another agent in the pane, or a new pane given the old one's id, has none of the steps before (a call that tells no
    // birth, as a launched agent's, is of the pane it knew)
    if (pane.agent !== agent || (pane.born !== undefined && caller.born !== undefined && pane.born !== caller.born)) pane.steps = [];
    pane.agent = agent;
    pane.born = caller.born ?? pane.born;
    const last = pane.steps.at(-1);
    if (last && last.call === next.call && last.target === next.target && last.title === next.title && last.address === next.address && last.tab === next.tab) last.at = at;
    else pane.steps = [...pane.steps, next].slice(-STEPS_PER_PANE);
    this.stepsOf.delete(caller.pane);
    this.stepsOf.set(caller.pane, pane);
    for (const oldest of [...this.stepsOf.keys()].slice(0, Math.max(0, this.stepsOf.size - STEP_PANES))) this.stepsOf.delete(oldest);
  }

  close(): void {
    this.closed = true;
    for (const [key, driver] of this.drivers) this.drop(key, driver);
  }

  /** the grant's connection: the one open, else one opened now, once however many calls ask at the same time */
  private driver(grant: BrowserGrant): Promise<Driver> {
    const known = this.drivers.get(grant.key);
    if (known && !known.client.closed && known.token === grant.token && known.url === grant.url) return Promise.resolve(known);
    if (known) this.drop(grant.key, known);
    // a connection on its way to an endpoint the grant no longer names is not the one asked for
    const pending = `${grant.key} ${grant.url}`;
    this.asked.set(grant.key, grant.url);
    const opening = this.connecting.get(pending);
    if (opening) return opening;
    const connected = this.connect(grant).finally(() => this.connecting.delete(pending));
    this.connecting.set(pending, connected);
    return connected;
  }

  private async connect(grant: BrowserGrant): Promise<Driver> {
    const client = await CdpClient.connect(grant.url, grant.token);
    if (this.closed) {
      client.close();
      throw new CdpClosed("Ovis is stopping.");
    }
    // one opened for an endpoint the grant no longer names (another browser chosen while it opened) is not kept
    if (this.asked.get(grant.key) !== grant.url) {
      client.close();
      throw new Superseded();
    }
    // another browser chosen for agents meanwhile (the endpoint moved): the tabs and refs kept were the other browser's.
    // Refs are never given twice for a grant, across a switch or a closed connection: an old one stays stale here
    let kept = this.kept.get(grant.key);
    if (!kept || kept.url !== grant.url) {
      kept = { url: grant.url, current: null, nextRef: kept?.nextRef ?? this.refsGiven.get(grant.key) ?? 1, refs: new Map() };
      this.kept.set(grant.key, kept);
    }
    const driver = new Driver(client, grant.token, kept, grant.url);
    // closed from the other end (its token taken back, the browser off): what the grant kept goes with it; an idle
    // close of ours (drop) unregisters the connection first, and keeps it for the next call
    client.whenClosed(() => {
      if (this.drivers.get(grant.key) !== driver) return;
      this.drop(grant.key, driver);
      this.forget(grant.key);
    });
    // a tab closed by the person or the page drops out of the caller's view at once
    client.listen((event) => {
      if (event.method === "Target.detachedFromTarget" && typeof event.params["sessionId"] === "string") {
        for (const [id, tab] of driver.tabs) if (tab.sessionId === event.params["sessionId"]) driver.tabs.delete(id);
      }
    });
    this.drivers.set(grant.key, driver);
    return driver;
  }

  private drop(key: string, driver: Driver): void {
    if (driver.timer) clearTimeout(driver.timer);
    this.drivers.delete(key);
    driver.client.close();
  }

  private idle(key: string, driver: Driver): void {
    if (driver.timer) clearTimeout(driver.timer);
    driver.timer = setTimeout(() => { if (this.drivers.get(key) === driver) this.drop(key, driver); }, this.options.idleMs ?? 5 * 60_000);
    (driver.timer as { unref?: () => void }).unref?.();
  }

  /** a call's error as the caller's failure; `by`, the connection it ran on: a newer one of the grant is never dropped for it */
  /** what a grant kept goes, but where its refs were up to */
  private forget(key: string): void {
    const kept = this.kept.get(key);
    if (kept !== undefined) this.refsGiven.set(key, kept.nextRef);
    this.kept.delete(key);
  }

  private failed(key: string, error: unknown, by?: Driver): Failure {
    if (error instanceof Superseded) return failure("device_unavailable", error.message, "Call again: it goes to the browser chosen now.", "browser_unreachable", { reason: "delivery_unknown" });
    // the endpoint answers a token taken back before it closes the connection (shared/browser-cdp-door.ts)
    if (error instanceof CdpClosed || (error instanceof CdpRefused && /taken back/i.test(error.message))) {
      const driver = this.drivers.get(key);
      if (driver && (by === undefined || driver === by)) {
        this.drop(key, driver);
        this.forget(key);
      }
      return failure("device_unavailable", `The Ovis browser is not answering: ${error.message}`, "Call again; if it keeps failing, the person checks the Built-in browser in Ovis's Settings.", "browser_unreachable", { reason: "delivery_unknown" });
    }
    if (error instanceof CdpTimeout) {
      return failure("device_unavailable", `${error.message} A person may have taken control of this tab in Ovis.`, "Take a snapshot before acting again.", "browser_timeout", { reason: "delivery_unknown" });
    }
    const message = error instanceof Error ? error.message : String(error);
    // the person's own browser still asks them to let Ovis in (server/browser-host/host.ts ownAsking): the asking goes on
    if (/is asking the person to allow Ovis/.test(message)) return failure("device_unavailable", message, "Tell the person to press Allow in their browser, then call again.", "browser_unreachable");
    if (/Another browser was chosen for agents/.test(message)) return failure("device_unavailable", message, "Call again: it goes to the browser chosen now.", "browser_unreachable");
    if (/let Ovis in but has not answered yet/.test(message)) return failure("device_unavailable", message, "Call again in a moment.", "browser_unreachable");
    // the person's own browser, chosen for agents, is closed or did not let Ovis in (server/browser-host/host.ts ownUnreachable)
    if (/is not open to Ovis/.test(message)) return failure("unsupported", message, "Do not retry now: tell the person what the message says; call again once they did.", "browser_unreachable");
    // the desktop app's one refusal of a new tab names both reasons
    if (/blocked/i.test(message) && /most tabs/i.test(message)) return failure("scope_denied", message, "Close a tab you no longer need (ovis_browser_tabs) and open it once more; if it is refused again, the person blocked this site in Ovis.", "not_opened");
    if (/blocked/i.test(message)) return failure("scope_denied", message, "Do not retry: the person blocked this site in Ovis.", "blocked");
    if (/most tabs/i.test(message)) return failure("scope_denied", message, "Close a tab you no longer need (ovis_browser_tabs).", "tab_limit");
    if (/taken control/i.test(message)) return failure("scope_denied", message, "A person holds this tab: leave it to them.", "taken_over");
    if (/No such target|No session/i.test(message)) {
      const driver = by ?? this.drivers.get(key);
      if (driver) { driver.tabs.clear(); driver.kept.current = null; }
      return failure("not_found", "That tab is no longer open.", "List your tabs with ovis_browser_tabs.", "tab_gone");
    }
    return failure("unsupported", message, "Take a snapshot and try another way.", "browser_refused");
  }

  private async act(driver: Driver, name: string, params: Json): Promise<Json | Failure> {
    switch (name) {
      case "ovis_browser_open": return this.open(driver, webAddress(String(params["url"])), params["new_tab"] === true);
      case "ovis_browser_tabs": return this.tabsCall(driver, params);
      case "ovis_browser_snapshot": {
        const tab = await this.tab(driver);
        return isFailure(tab) ? tab : this.state(driver, tab, true);
      }
    }
    const tab = await this.tab(driver);
    if (isFailure(tab)) return tab;
    const [id, at] = tab;
    const node = (ref: unknown): number | Failure => driver.kept.refs.get(id)?.nodes.get(String(ref)) ?? failure("not_found", `No element ${String(ref)} in your last snapshot of this page.`, "Take a new snapshot (ovis_browser_snapshot) and use its refs.", "stale_ref");
    const send = (method: string, args: Json = {}) => driver.client.send(method, args, at.sessionId);
    switch (name) {
      case "ovis_browser_back": {
        const history = await send("Page.getNavigationHistory") as { currentIndex?: number; entries?: { id: number }[] };
        const before = history.entries?.[(history.currentIndex ?? 0) - 1];
        if (!before) return failure("not_found", "There is no earlier page in this tab.", "Open an address instead.", "no_history");
        await this.settle(driver, at, () => send("Page.navigateToHistoryEntry", { entryId: before.id }));
        break;
      }
      case "ovis_browser_click":
      case "ovis_browser_hover": {
        const backendNodeId = node(params["ref"]);
        if (isFailure(backendNodeId)) return backendNodeId;
        const point = await this.centre(driver, at, backendNodeId);
        if (isFailure(point)) return point;
        // what is drawn at the point gets the events: another element over it (a banner, a sticky bar) would take the click
        const { object: target } = await send("DOM.resolveNode", { backendNodeId }) as { object?: { objectId?: string } };
        const { result: onTop } = await send("Runtime.callFunctionOn", { objectId: target?.objectId, functionDeclaration: ON_TOP, arguments: [{ value: point.x }, { value: point.y }], returnByValue: true }) as { result?: { value?: unknown } };
        if (onTop?.value !== true) return failure("not_found", `Another element covers ${String(params["ref"])} where it would be clicked.`, "Close what covers it (a banner, a dialog), or scroll, then take a new snapshot.", "covered");
        await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
        if (name === "ovis_browser_hover") break;
        const button = typeof params["button"] === "string" ? params["button"] : "left";
        const clicks = params["double"] === true ? 2 : 1;
        await this.settle(driver, at, async () => {
          for (let count = 1; count <= clicks; count++) {
            await send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button, clickCount: count });
            await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button, clickCount: count });
          }
        });
        break;
      }
      case "ovis_browser_type": {
        const backendNodeId = node(params["ref"]);
        if (isFailure(backendNodeId)) return backendNodeId;
        await send("DOM.scrollIntoViewIfNeeded", { backendNodeId }).catch(() => undefined);
        await send("DOM.focus", { backendNodeId });
        const { object } = await send("DOM.resolveNode", { backendNodeId }) as { object?: { objectId?: string } };
        if (object?.objectId) await send("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: SELECT_ALL });
        const typed = String(params["text"] ?? "");
        if (typed === "") for (const event of keyEvents("Backspace")!) await send("Input.dispatchKeyEvent", event);
        else await send("Input.insertText", { text: typed });
        if (params["submit"] === true) await this.settle(driver, at, () => this.press(send, "Enter"));
        break;
      }
      case "ovis_browser_press": {
        const chord = String(params["key"]);
        if (keyEvents(chord) === null) return failure("invalid_arguments", `${chord} is not a key Ovis knows.`, "Name a key such as Enter, Tab, Escape, ArrowDown, a single character, or a chord such as Control+a.", "unknown_key");
        await this.settle(driver, at, () => this.press(send, chord));
        break;
      }
      case "ovis_browser_select": {
        const backendNodeId = node(params["ref"]);
        if (isFailure(backendNodeId)) return backendNodeId;
        const { object } = await send("DOM.resolveNode", { backendNodeId }) as { object?: { objectId?: string } };
        const { result, exceptionDetails } = await send("Runtime.callFunctionOn", { objectId: object?.objectId, functionDeclaration: CHOOSE, arguments: [{ value: params["values"] }], returnByValue: true }) as { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string }; text?: string } };
        if (exceptionDetails) return { ...failure("unsupported", "The page refused the choice.", "Take a snapshot, then click the select and pick from what opens.", "select_failed"), page_error: untrusted("page", text(exceptionDetails.exception?.description ?? exceptionDetails.text, 2000)) };
        if (typeof result?.value !== "number") return failure("unsupported", "The page gave no answer to the choice.", "Take a snapshot to see the select.", "select_failed");
        if (result.value === -1) return failure("invalid_arguments", `${String(params["ref"])} is not a select element.`, "Click it and pick from what opens instead.", "not_a_select");
        if (result.value === 0) return failure("not_found", "None of those options is in the list.", "Take a snapshot to see its options.", "no_option");
        break;
      }
      case "ovis_browser_wait": {
        const done = await this.wait(driver, at, params);
        if (isFailure(done)) return done;
        break;
      }
      case "ovis_browser_screenshot": return this.screenshot(driver, id, at, params["full_page"] === true);
      case "ovis_browser_evaluate": {
        const answer = await send("Runtime.evaluate", { expression: String(params["expression"]), returnByValue: true, awaitPromise: true, userGesture: true, timeout: 10_000 }) as { result?: { value?: unknown; description?: string }; exceptionDetails?: { exception?: { description?: string }; text?: string } };
        const page = await this.state(driver, [id, at], false);
        if (answer.exceptionDetails) return { kind: "ok", ...page, error: untrusted("page", text(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text, 2000)) };
        const json = JSON.stringify(answer.result?.value ?? null) ?? "null";
        const cut = Buffer.byteLength(json) > RESULT_BYTES;
        return { kind: "ok", ...page, result: untrusted("page", cut ? Buffer.from(json).subarray(0, RESULT_BYTES).toString("utf8") : json), ...(cut ? { truncated: true } : {}) };
      }
      default: return failure("unsupported", `Ovis does not offer ${name}.`, "Call one of the calls scope lists.", "unknown_call", { op: name });
    }
    return this.state(driver, [id, at], true);
  }

  private async press(send: (method: string, args?: Json) => Promise<Json>, chord: string): Promise<void> {
    for (const event of keyEvents(chord)!) await send("Input.dispatchKeyEvent", event);
  }

  /** the caller's tab to act on: the one it chose, else its newest */
  private async tab(driver: Driver): Promise<[string, Tab] | Failure> {
    const { targetInfos } = await driver.client.send("Target.getTargets") as { targetInfos?: { targetId: string; type: string }[] };
    const open = (targetInfos ?? []).filter((info) => info.type === "page").map((info) => info.targetId);
    for (const id of [...driver.tabs.keys()]) if (!open.includes(id)) driver.tabs.delete(id);
    for (const id of [...driver.kept.refs.keys()]) if (!open.includes(id)) driver.kept.refs.delete(id);
    const id = driver.kept.current !== null && open.includes(driver.kept.current) ? driver.kept.current : open.at(-1) ?? null;
    if (id === null) return failure("not_found", "You have no tab open in the Ovis browser.", "Open one with ovis_browser_open.", "no_tab");
    driver.kept.current = id;
    return [id, await this.attach(driver, id)];
  }

  private async attach(driver: Driver, id: string): Promise<Tab> {
    const known = driver.tabs.get(id);
    if (known) return known;
    const { sessionId } = await driver.client.send("Target.attachToTarget", { targetId: id, flatten: true }) as { sessionId: string };
    await driver.client.send("Page.enable", {}, sessionId);
    const { frameTree } = await driver.client.send("Page.getFrameTree", {}, sessionId) as { frameTree?: { frame?: { id?: string } } };
    const tab: Tab = { sessionId, frame: frameTree?.frame?.id ?? "" };
    driver.tabs.set(id, tab);
    return tab;
  }

  private async open(driver: Driver, url: string, newTab: boolean): Promise<Json | Failure> {
    const existing = newTab ? null : await this.tab(driver);
    if (existing === null || isFailure(existing)) {
      const { targetId } = await driver.client.send("Target.createTarget", { url }) as { targetId: string };
      driver.kept.current = targetId;
      const tab = await this.attach(driver, targetId);
      await this.loaded(driver, tab);
      return this.state(driver, [targetId, tab], true);
    }
    const [id, tab] = existing;
    let loadError: string | undefined;
    await this.settle(driver, tab, async () => {
      const answer = await driver.client.send("Page.navigate", { url }, tab.sessionId) as { errorText?: string };
      if (answer.errorText) loadError = answer.errorText;
    });
    if (loadError === "net::ERR_BLOCKED_BY_CLIENT") return failure("scope_denied", "That address is blocked in Ovis.", "Do not retry: the person blocked this site in Ovis.", "blocked");
    const state = await this.state(driver, [id, tab], true);
    return loadError ? { ...state, load_error: loadError } : state;
  }

  private async tabsCall(driver: Driver, params: Json): Promise<Json | Failure> {
    const action = String(params["action"] ?? "list");
    const list = async (): Promise<Json> => {
      const { targetInfos } = await driver.client.send("Target.getTargets") as { targetInfos?: { targetId: string; type: string; url: string; title: string }[] };
      const pages = (targetInfos ?? []).filter((info) => info.type === "page");
      return { kind: "ok", tabs: pages.map((info) => ({ tab: info.targetId, url: info.url, title: untrusted("page", info.title), current: info.targetId === driver.kept.current })) };
    };
    if (action === "list") return list();
    if (action === "new") return this.open(driver, params["url"] === undefined ? "about:blank" : webAddress(String(params["url"])), true);
    const wanted = typeof params["tab"] === "string" ? params["tab"] : action === "close" ? driver.kept.current : null;
    if (wanted === null) return failure("invalid_arguments", "Name the tab.", "Pass tab, from ovis_browser_tabs with action list.", "no_tab");
    const { targetInfos } = await driver.client.send("Target.getTargets") as { targetInfos?: { targetId: string; type: string }[] };
    if (!(targetInfos ?? []).some((info) => info.targetId === wanted && info.type === "page")) return failure("not_found", "That tab is not one of yours.", "List your tabs with ovis_browser_tabs.", "tab_gone");
    if (action === "select") {
      driver.kept.current = wanted;
      const tab = await this.attach(driver, wanted);
      return this.state(driver, [wanted, tab], true);
    }
    const { success } = await driver.client.send("Target.closeTarget", { targetId: wanted }) as { success?: boolean };
    driver.tabs.delete(wanted);
    driver.kept.refs.delete(wanted);
    if (driver.kept.current === wanted) driver.kept.current = null;
    return success === false ? failure("not_found", "That tab is not one of yours.", "List your tabs with ovis_browser_tabs.", "tab_gone") : list();
  }

  /** the page's address and title, and with `outlined` its outline (whose refs the next acts take) */
  private async state(driver: Driver, [id, tab]: [string, Tab], outlined: boolean): Promise<Json> {
    const { result } = await driver.client.send("Runtime.evaluate", { expression: "({ url: location.href, title: document.title })", returnByValue: true }, tab.sessionId) as { result?: { value?: { url?: string; title?: string } } };
    const title = text(result?.value?.title, 500);
    const page: Json = { tab: id, url: result?.value?.url ?? "", title: untrusted("page", title) };
    if (!outlined) return page;
    const { nodes } = await driver.client.send("Accessibility.getFullAXTree", {}, tab.sessionId) as { nodes?: AxNode[] };
    const told = outline(nodes ?? [], driver.kept.nextRef);
    driver.kept.nextRef += told.refs.size;
    driver.kept.refs.set(id, { nodes: told.refs, names: told.names, title });
    return { kind: "ok", ...page, snapshot: untrusted("page", told.text), ...(told.truncated ? { truncated: true } : {}) };
  }

  private async centre(driver: Driver, tab: Tab, backendNodeId: number): Promise<{ x: number; y: number } | Failure> {
    await driver.client.send("DOM.scrollIntoViewIfNeeded", { backendNodeId }, tab.sessionId).catch(() => undefined);
    const { quads } = await driver.client.send("DOM.getContentQuads", { backendNodeId }, tab.sessionId).catch(() => ({ quads: [] })) as { quads?: number[][] };
    const { cssLayoutViewport: view } = await driver.client.send("Page.getLayoutMetrics", {}, tab.sessionId) as { cssLayoutViewport?: { clientWidth: number; clientHeight: number } };
    // the part of a box of the element inside the viewport: a click lands only there
    for (const quad of quads?.filter((each) => each.length === 8) ?? []) {
      const xs = [quad[0]!, quad[2]!, quad[4]!, quad[6]!], ys = [quad[1]!, quad[3]!, quad[5]!, quad[7]!];
      const left = Math.max(0, Math.min(...xs)), right = Math.min(view?.clientWidth ?? Infinity, Math.max(...xs));
      const top = Math.max(0, Math.min(...ys)), bottom = Math.min(view?.clientHeight ?? Infinity, Math.max(...ys));
      if (right > left && bottom > top) return { x: (left + right) / 2, y: (top + bottom) / 2 };
    }
    return failure("not_found", "That element is not on screen (hidden, or gone from the page).", "Take a new snapshot (ovis_browser_snapshot).", "not_visible");
  }

  /** runs an act, then, when it started a page load in the tab, waits for that load (at most loadMs) */
  private async settle(driver: Driver, tab: Tab, act: () => Promise<unknown>): Promise<void> {
    const started = Promise.withResolvers<boolean>(), stopped = Promise.withResolvers<void>();
    let seen = false;
    const off = driver.client.listen((event: CdpEvent) => {
      if (event.sessionId !== tab.sessionId) return;
      const main = event.params["frameId"] === tab.frame;
      if (event.method === "Page.frameStartedLoading" && main) { seen = true; started.resolve(true); }
      // a stop counts only after the act's own load started: one of a load before the act would end the wait early
      if (seen && (event.method === "Page.loadEventFired" || (event.method === "Page.frameStoppedLoading" && main))) stopped.resolve();
    });
    const timers: ReturnType<typeof setTimeout>[] = [];
    const within = <T>(ms: number, value: T) => new Promise<T>((done) => { timers.push(setTimeout(() => done(value), ms)); });
    try {
      await act();
      // a load the act starts is told within a moment of it, or there is none to wait for
      if (!await Promise.race([started.promise, within(START_MS, false)])) return;
      await Promise.race([stopped.promise, within(this.options.loadMs ?? 20_000, undefined)]);
    } finally {
      off();
      for (const timer of timers) clearTimeout(timer);
    }
  }

  /** a new tab's first page: until its document is complete, at most loadMs */
  private async loaded(driver: Driver, tab: Tab): Promise<void> {
    const until = Date.now() + (this.options.loadMs ?? 20_000);
    while (Date.now() < until) {
      const { result } = await driver.client.send("Runtime.evaluate", { expression: "document.readyState", returnByValue: true }, tab.sessionId).catch(() => ({ result: undefined })) as { result?: { value?: unknown } };
      if (result?.value === "complete") return;
      await Bun.sleep(200);
    }
  }

  private async wait(driver: Driver, tab: Tab, params: Json): Promise<true | Failure> {
    const seconds = typeof params["seconds"] === "number" ? params["seconds"] : null;
    const shows = typeof params["text"] === "string" ? params["text"] : null;
    const goes = typeof params["text_gone"] === "string" ? params["text_gone"] : null;
    if (shows === null && goes === null) return failure("invalid_arguments", "Say what to wait for.", "Pass text or text_gone; for a pause, sleep in your own shell.", "nothing_to_wait_for");
    const until = Date.now() + (seconds ?? 30) * 1000;
    for (;;) {
      // each read within the time left: a tab a person holds answers late, and a late answer is past the wait
      const { result } = await driver.client.send("Runtime.evaluate", { expression: "document.body ? document.body.innerText : ''", returnByValue: true }, tab.sessionId, Math.max(1, until - Date.now())).catch((error: unknown) => {
        if (error instanceof CdpTimeout) return { result: undefined };
        throw error;
      }) as { result?: { value?: unknown } };
      const page = String(result?.value ?? "");
      if (Date.now() <= until && result !== undefined && (shows === null || page.includes(shows)) && (goes === null || !page.includes(goes))) return true;
      if (Date.now() >= until) return failure("not_found", shows !== null ? `"${shows}" did not show on the page.` : `"${goes}" is still on the page.`, "Take a snapshot to see the page.", "wait_timeout");
      await Bun.sleep(Math.min(250, Math.max(0, until - Date.now())));
    }
  }

  private async screenshot(driver: Driver, id: string, tab: Tab, fullPage: boolean): Promise<Json> {
    let clip: Json | undefined;
    if (fullPage) {
      const metrics = await driver.client.send("Page.getLayoutMetrics", {}, tab.sessionId) as { cssContentSize?: { width: number; height: number }; contentSize?: { width: number; height: number } };
      const size = metrics.cssContentSize ?? metrics.contentSize;
      if (size) clip = { x: 0, y: 0, width: Math.ceil(size.width), height: Math.min(Math.ceil(size.height), 16_384), scale: 1 };
    }
    const { data } = await driver.client.send("Page.captureScreenshot", { format: "png", ...(clip ? { clip, captureBeyondViewport: true } : {}) }, tab.sessionId) as { data: string };
    mkdirSync(this.options.shots, { recursive: true, mode: 0o700 });
    const path = join(this.options.shots, `shot-${Date.now()}-${++this.shot}.png`);
    const bytes = Buffer.from(data, "base64");
    writeFileSync(path, bytes, { mode: 0o600 });
    this.prune();
    const page = await this.state(driver, [id, tab], false);
    return { kind: "ok", ...page, path, bytes: bytes.length, mime_type: "image/png" };
  }

  private prune(): void {
    const shots = readdirSync(this.options.shots).filter((name) => /^shot-\d+-\d+\.png$/.test(name))
      .map((name: string) => ({ name, at: statSync(join(this.options.shots, name)).mtimeMs })).sort((a, b) => b.at - a.at);
    for (const { name } of shots.slice(KEEP_SHOTS)) rmSync(join(this.options.shots, name), { force: true });
  }
}
