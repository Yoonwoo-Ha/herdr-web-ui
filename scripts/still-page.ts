import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import type { Browser, BrowserType, CDPSession, LaunchOptions, Logger, Page } from "playwright-core";
import { publicAddress } from "./slow-step.ts";

/** No call of a script lasts this long in a run that goes well: the longest waits are 45 s (app-context.ts). */
const STILL_MS = 60_000;
/** A call that failed after this long ran out of time; one the page refuses fails sooner. */
const RAN_OUT_MS = 3_000;
/**
 * How long a look waits. `silentMs`: for the page's own thread, whose silence is a finding. `drawMs`: for its next frame.
 * `askMs`: for what the browser answers whatever the page does. `pauseMs`: for a script the page runs to stop.
 * `lookMs`: for the whole look, whatever its parts do.
 */
export interface LookLimits { readonly silentMs: number; readonly drawMs: number; readonly askMs: number; readonly pauseMs: number; readonly lookMs: number }
export const LOOK_LIMITS: LookLimits = { silentMs: 2_000, drawMs: 1_000, askMs: 2_000, pauseMs: 1_000, lookMs: 20_000 };
const CONSOLE_LINES = 10;
const STACK_FRAMES = 12;
const TEXT_LIMIT = 300;

/** What the look itself asks Playwright is not the script's: the watch does not count it. */
const looking = new AsyncLocalStorage<true>();

/** `ask`'s answer, or an error after `ms`. An answer that comes later, or never, is nobody's. */
async function within<T>(ms: number, ask: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => { reject(new Error(`no answer in ${ms / 1000} s`)); }, ms); });
  try { return await Promise.race([ask, late]); } finally { clearTimeout(timer); }
}

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split("\n")[0]!;

/** The logs are public: one line, short, its web addresses without user, query and fragment. */
const publicText = (text: string): string =>
  text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)]+/gi, publicAddress).replace(/\s+/g, " ").trim().slice(0, TEXT_LIMIT);

/** A session with the page's debugger on, and what each script it parsed is: a paused frame names only the number. */
interface Debugged {
  readonly session: CDPSession;
  readonly scripts: ReadonlyMap<string, { readonly url: string; readonly startLine: number; readonly startColumn: number }>;
}

async function debuggerOn(session: CDPSession): Promise<Debugged> {
  const scripts = new Map<string, { url: string; startLine: number; startColumn: number }>();
  session.on("Debugger.scriptParsed", ({ scriptId, url, startLine, startColumn }) => { scripts.set(scriptId, { url, startLine, startColumn }); });
  await session.send("Debugger.enable");
  return { session, scripts };
}

/** Pauses what the page runs now, names it, and lets the page go on. */
async function stack({ session, scripts }: Debugged, { askMs, pauseMs }: LookLimits): Promise<string> {
  const paused = new Promise<{ name: string; scriptId: string; line: number; column: number }[]>((resolve) => {
    session.once("Debugger.paused", ({ callFrames }) => {
      resolve(callFrames.map(({ functionName, location }) => ({ name: functionName || "(anonymous)", scriptId: location.scriptId, line: location.lineNumber, column: location.columnNumber ?? 0 })));
    });
  });
  let stopped = false;
  try {
    await within(askMs, session.send("Debugger.pause"));
    const all = await within(pauseMs, paused).then((frames) => { stopped = true; return frames; }, () => []);
    // what Playwright and this look run in the page has no address
    const frames = all.flatMap((frame) => { const script = scripts.get(frame.scriptId); return script !== undefined && /^https?:/.test(script.url) ? [{ ...frame, script }] : []; });
    const [top] = frames;
    if (top === undefined) return "none ran";
    // the built client's names are short, and its lines long: the code round the place says more
    const code = await within(askMs, session.send("Debugger.getScriptSource", { scriptId: top.scriptId })).then(({ scriptSource }) => {
      const line = top.line - top.script.startLine;
      const column = top.column - (line === 0 ? top.script.startColumn : 0);
      return `; at the top: ${publicText((scriptSource.split("\n")[line] ?? "").slice(Math.max(0, column - 80), column + 80))}`;
    }).catch(() => "");
    return frames.slice(0, STACK_FRAMES).map(({ name, script, line, column }) => `${name} @ ${publicAddress(script.url)}:${line + 1}:${column + 1}`).join(" < ") + code;
  } finally {
    // a pause nothing has met yet would stop the page later: only turning the debugger off takes it back
    for (const method of stopped ? ["Debugger.resume"] as const : ["Debugger.disable", "Debugger.enable"] as const) session.send(method).catch(() => undefined);
  }
}

/** Whether the page's own thread answers, and whether the page still draws. */
async function pageState(session: CDPSession, drawMs: number): Promise<string> {
  const { result } = await session.send("Runtime.evaluate", {
    returnByValue: true, awaitPromise: true,
    expression: `new Promise((resolve) => {
      const say = (drew) => resolve([drew ? "answers and draws" : "answers, but drew no frame in ${drawMs / 1000} s", document.visibilityState, document.readyState, document.hasFocus() ? "focused" : "not focused"].join(", "));
      const timer = setTimeout(() => say(false), ${drawMs});
      requestAnimationFrame(() => { clearTimeout(timer); say(true); });
    })`,
  });
  return String(result.value);
}

/** Sessions whose debugger was on before the page did anything (`stacks`). */
const debugged = new WeakMap<Page, Debugged>();
const debugging = new WeakMap<Page, Promise<void>>();
/** Turns `page`'s debugger on, once however often it is asked. */
function debugFromStart(page: Page): Promise<void> {
  const turning = debugging.get(page) ?? looking.run(true, async () => { debugged.set(page, await debuggerOn(await page.context().newCDPSession(page))); }).catch(() => undefined);
  debugging.set(page, turning);
  return turning;
}

/** Says what one page does; false when its thread did not answer. */
async function lookAtPage(page: Page, say: (line: string) => void, limits: LookLimits): Promise<boolean> {
  const { silentMs, drawMs, askMs } = limits;
  const address = publicAddress(page.url());
  const told = (line: string): void => { say(`${address}: ${line}`); };
  let answers = false;
  const opened = await within(askMs, page.context().newCDPSession(page)).catch((error: unknown) => { told(`no session: ${reason(error)}`); return null; });
  if (opened !== null) {
    try {
      told(await within(silentMs, pageState(opened, drawMs)));
      answers = true;
      told(`its script: ${await stack(await within(askMs, debuggerOn(opened)), limits)}`);
    } catch (error) { told(reason(error)); }
    opened.detach().catch(() => undefined);
  }
  const before = debugged.get(page);
  // a debugger turned on now waits for the page's own thread; one that was on stops even a loop that never ends
  if (!answers) told(before === undefined ? "its script: not known, its debugger was off (OVIS_PAGE_STACKS=1 has it on from the start)" : `its script: ${await stack(before, limits).catch((error: unknown) => `not known (${reason(error)})`)}`);
  // Playwright holds these itself: a page that does not answer still has them
  const [said, thrown] = await Promise.all([within(askMs, page.consoleMessages()), within(askMs, page.pageErrors())]).catch(() => [[], []]);
  // Chromium's own advice on performance is "verbose", and there is much of it
  const lines = said.map((message): [type: string, text: string] => [message.type(), message.text()]).filter(([type]) => type !== "verbose");
  for (const [type, text] of lines.slice(-CONSOLE_LINES)) told(`console ${type}: ${publicText(text)}`);
  for (const error of thrown.slice(-CONSOLE_LINES)) told(`page error: ${publicText(error.message)}`);
  return answers;
}

/** CPU seconds a renderer has used, and those its page's thread was ready to run and waited for a processor (Linux; null elsewhere). */
interface RendererTime { readonly used: number; readonly waited: number | null }

function waitedForCpu(pid: number): number | null {
  try { return Number(readFileSync(`/proc/${pid}/schedstat`, "utf8").split(" ")[1]) / 1e9; } catch { return null; }
}

async function renderersCpu(browser: Browser, askMs: number): Promise<Map<number, RendererTime>> {
  const session = await within(askMs, browser.newBrowserCDPSession());
  try {
    const { processInfo } = await within(askMs, session.send("SystemInfo.getProcessInfo"));
    return new Map(processInfo.filter(({ type }) => type === "renderer").map(({ id, cpuTime }) => [id, { used: cpuTime, waited: waitedForCpu(id) }]));
  } finally { session.detach().catch(() => undefined); }
}

/** What the renderer `pid` took since `before`: "0.05 s, and 1.93 s ready but without a processor (4242)". */
function rendererSaid(pid: number, { used, waited }: RendererTime, before: RendererTime | undefined): string {
  const without = waited === null ? "" : `, and ${(waited - (before?.waited ?? 0)).toFixed(2)} s ready but without a processor`;
  return `${(used - (before?.used ?? 0)).toFixed(2)} s${without} (${pid})`;
}

export async function lookAt(browsers: Iterable<Browser>, say: (line: string) => void, limits: LookLimits = LOOK_LIMITS): Promise<void> {
  await Promise.all([...browsers].map(async (browser) => {
    const pages = browser.contexts().flatMap((context) => context.pages());
    if (pages.length === 0) say("the browser has no page open");
    const before = await renderersCpu(browser, limits.askMs).catch(() => new Map<number, RendererTime>());
    const from = performance.now();
    const answered = await Promise.all(pages.map((page) => lookAtPage(page, say, limits)));
    if (answered.every(Boolean)) return;
    // a page that loops used the CPU while it was asked, or on a busy machine stood in line for it; one that waits inside
    // Chromium (#5946) did neither
    const seconds = ((performance.now() - from) / 1000).toFixed(1);
    say(await renderersCpu(browser, limits.askMs).then((after) => `the browser: CPU its renderers used in ${seconds} s: ${[...after].map(([pid, time]) => rendererSaid(pid, time, before.get(pid))).join("; ")}`, (error: unknown) => `the browser: ${reason(error)}`));
  }));
}

/**
 * Tells a script that hangs from one that is slow. Playwright names each call as it starts and ends (its `logger`);
 * once none has done either for STILL_MS, every page is asked for what it does, and its lines go into the script's log
 * before the lane stops the script at its limit. A call that ran out of time and ends the script is told the same way,
 * before its page closes. In a run that goes well this notes the time of each call, and nothing else.
 */
export class StillWatch implements Logger {
  readonly browsers = new Set<Browser>();
  private readonly under: { readonly name: string; readonly at: number }[] = [];
  private movedAt = performance.now();
  private told = false;
  private ranOut: string | null = null;

  constructor(
    private readonly look: (browsers: Iterable<Browser>, say: (line: string) => void, limits: LookLimits) => Promise<void> = lookAt,
    private readonly say: (line: string) => void = (line) => { console.error(`STILL ${line}`); },
    private readonly limits: LookLimits = LOOK_LIMITS,
  ) {}

  isEnabled(name: string): boolean { return name === "api" && looking.getStore() === undefined; }

  log(_name: string, _severity: string, message: string | Error): void {
    const now = performance.now();
    this.movedAt = now;
    this.told = false;
    const [, mark, name, end] = /^(=>|<=) (.*) (started|succeeded|failed)$/.exec(String(message)) ?? [];
    if (name === undefined) return;
    if (mark === "=>") { this.under.push({ name, at: now }); return; }
    const at = this.under.findIndex((call) => call.name === name);
    const [call] = at < 0 ? [] : this.under.splice(at, 1);
    this.ranOut = end === "failed" && call !== undefined && now - call.at >= RAN_OUT_MS ? `${name} failed after ${Math.round((now - call.at) / 1000)} s` : null;
  }

  /** Asks the pages, once each time the script comes to a stand. */
  async check(now = performance.now()): Promise<void> {
    if (this.told || this.browsers.size === 0 || now - this.movedAt < STILL_MS) return;
    this.told = true;
    const seconds = (at: number): number => Math.round((now - at) / 1000);
    const waits = this.under.map(({ name, at }) => `${name} for ${seconds(at)} s`).join(", ");
    await this.tell(`no call of the script started or ended for ${seconds(this.movedAt)} s; under way: ${waits || "none"}`);
  }

  /** Asks the pages before they close, when the script's last call ran out of time. */
  async beforeClose(): Promise<void> {
    const { ranOut } = this;
    this.ranOut = null;
    // a browser that was stopped has no page left to ask
    if (ranOut !== null && [...this.browsers].some((browser) => browser.contexts().some((context) => context.pages().length > 0))) await this.tell(`${ranOut}, and the script closes its pages`);
  }

  private async tell(what: string): Promise<void> {
    let open = true;
    const say = (line: string): void => { if (open) this.say(line); };
    say(what);
    await looking.run(true, () => within(this.limits.lookMs, this.look(this.browsers, say, this.limits))).catch((error: unknown) => { say(`the look at the pages: ${reason(error)}`); });
    open = false;
  }
}

/**
 * Has every browser `chromium` launches from now on watched. `stacks` turns each page's debugger on from its start, so
 * that a loop that never ends can be stopped and named: DevTools cannot attach to one that has begun.
 */
export function watchLaunches(chromium: BrowserType, { watch = new StillWatch(), stacks = false }: { watch?: StillWatch; stacks?: boolean } = {}): void {
  const launch = chromium.launch.bind(chromium);
  chromium.launch = async (options?: LaunchOptions) => {
    const browser = await launch({ logger: watch, ...options });
    watch.browsers.add(browser);
    const timer = setInterval(() => { void watch.check(); }, STILL_MS / 4);
    timer.unref();
    browser.once("disconnected", () => { clearInterval(timer); watch.browsers.delete(browser); });
    const close = browser.close.bind(browser);
    browser.close = async (how) => { await watch.beforeClose(); await close(how); };
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (how) => {
      const context = await newContext(how);
      if (stacks) {
        context.on("page", (page) => { void debugFromStart(page); });
        // the script has the page once its debugger is on: a loop could begin before
        const newPage = context.newPage.bind(context);
        context.newPage = async () => { const page = await newPage(); await debugFromStart(page); return page; };
      }
      const closeContext = context.close.bind(context);
      context.close = async (why) => { await watch.beforeClose(); await closeContext(why); };
      return context;
    };
    return browser;
  };
}
