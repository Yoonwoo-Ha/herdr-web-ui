import { AsyncLocalStorage } from "node:async_hooks";
import type { Browser, BrowserType, CDPSession, LaunchOptions, Logger, Page } from "playwright-core";
import { publicAddress } from "./slow-step.ts";

/** No call of a script lasts this long in a run that goes well: the longest waits are 45 s (app-context.ts). */
const STILL_MS = 60_000;
/** A call that failed after this long ran out of time; one the page refuses fails sooner. */
const RAN_OUT_MS = 3_000;
const ASK_MS = 2_000;
const SAMPLE_MS = 1_000;
/** The whole look's own limit, whatever its parts do. */
const LOOK_MS = 20_000;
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
async function stack({ session, scripts }: Debugged): Promise<string> {
  const paused = new Promise<{ name: string; scriptId: string; line: number; column: number }[]>((resolve) => {
    session.once("Debugger.paused", ({ callFrames }) => {
      resolve(callFrames.map(({ functionName, location }) => ({ name: functionName || "(anonymous)", scriptId: location.scriptId, line: location.lineNumber, column: location.columnNumber ?? 0 })));
    });
  });
  let stopped = false;
  try {
    await within(ASK_MS, session.send("Debugger.pause"));
    const all = await within(SAMPLE_MS, paused).then((frames) => { stopped = true; return frames; }, () => []);
    // what Playwright and this look run in the page has no address
    const frames = all.flatMap((frame) => { const script = scripts.get(frame.scriptId); return script !== undefined && /^https?:/.test(script.url) ? [{ ...frame, script }] : []; });
    const [top] = frames;
    if (top === undefined) return "none ran";
    // the built client's names are short, and its lines long: the code round the place says more
    const code = await within(ASK_MS, session.send("Debugger.getScriptSource", { scriptId: top.scriptId })).then(({ scriptSource }) => {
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
async function pageState(session: CDPSession): Promise<string> {
  const { result } = await session.send("Runtime.evaluate", {
    returnByValue: true, awaitPromise: true,
    expression: `new Promise((resolve) => {
      const say = (drew) => resolve([drew ? "answers and draws" : "answers, but drew no frame in 1 s", document.visibilityState, document.readyState, document.hasFocus() ? "focused" : "not focused"].join(", "));
      const timer = setTimeout(() => say(false), 1000);
      requestAnimationFrame(() => { clearTimeout(timer); say(true); });
    })`,
  });
  return String(result.value);
}

/** Sessions whose debugger was on before the page did anything (`stacks`). */
const debugged = new WeakMap<Page, Debugged>();

/** Says what one page does; false when its thread did not answer. */
async function lookAtPage(page: Page, say: (line: string) => void): Promise<boolean> {
  const address = publicAddress(page.url());
  const told = (line: string): void => { say(`${address}: ${line}`); };
  let answers = false;
  const opened = await within(ASK_MS, page.context().newCDPSession(page)).catch((error: unknown) => { told(`no session: ${reason(error)}`); return null; });
  if (opened !== null) {
    try {
      told(await within(ASK_MS, pageState(opened)));
      answers = true;
      told(`its script: ${await stack(await within(ASK_MS, debuggerOn(opened)))}`);
    } catch (error) { told(reason(error)); }
    opened.detach().catch(() => undefined);
  }
  const before = debugged.get(page);
  // a debugger turned on now waits for the page's own thread; one that was on stops even a loop that never ends
  if (!answers) told(before === undefined ? "its script: not known, its debugger was off (OVIS_PAGE_STACKS=1 has it on from the start)" : `its script: ${await stack(before).catch((error: unknown) => `not known (${reason(error)})`)}`);
  // Playwright holds these itself: a page that does not answer still has them
  const [said, thrown] = await Promise.all([within(ASK_MS, page.consoleMessages()), within(ASK_MS, page.pageErrors())]).catch(() => [[], []]);
  // Chromium's own advice on performance is "verbose", and there is much of it
  const lines = said.map((message): [type: string, text: string] => [message.type(), message.text()]).filter(([type]) => type !== "verbose");
  for (const [type, text] of lines.slice(-CONSOLE_LINES)) told(`console ${type}: ${publicText(text)}`);
  for (const error of thrown.slice(-CONSOLE_LINES)) told(`page error: ${publicText(error.message)}`);
  return answers;
}

/** The CPU seconds each renderer of the browser has used. */
async function renderersCpu(browser: Browser): Promise<Map<number, number>> {
  const session = await within(ASK_MS, browser.newBrowserCDPSession());
  try {
    const { processInfo } = await within(ASK_MS, session.send("SystemInfo.getProcessInfo"));
    return new Map(processInfo.filter(({ type }) => type === "renderer").map(({ id, cpuTime }) => [id, cpuTime]));
  } finally { session.detach().catch(() => undefined); }
}

async function lookAt(browsers: Iterable<Browser>, say: (line: string) => void): Promise<void> {
  await Promise.all([...browsers].map(async (browser) => {
    const pages = browser.contexts().flatMap((context) => context.pages());
    if (pages.length === 0) say("the browser has no page open");
    const before = await renderersCpu(browser).catch(() => new Map<number, number>());
    const from = performance.now();
    const answered = await Promise.all(pages.map((page) => lookAtPage(page, say)));
    if (answered.every(Boolean)) return;
    // a page that loops used the CPU while it was asked; one that waits inside Chromium (#5946) did not
    const seconds = ((performance.now() - from) / 1000).toFixed(1);
    say(await renderersCpu(browser).then((after) => `the browser: CPU its renderers used in ${seconds} s: ${[...after].map(([pid, time]) => `${(time - (before.get(pid) ?? 0)).toFixed(2)} s (${pid})`).join(", ")}`, (error: unknown) => `the browser: ${reason(error)}`));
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
    private readonly look: (browsers: Iterable<Browser>, say: (line: string) => void) => Promise<void> = lookAt,
    private readonly say: (line: string) => void = (line) => { console.error(`STILL ${line}`); },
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
    await looking.run(true, () => within(LOOK_MS, this.look(this.browsers, say))).catch((error: unknown) => { say(`the look at the pages: ${reason(error)}`); });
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
      if (stacks) context.on("page", (page) => { void looking.run(true, async () => {
        debugged.set(page, await debuggerOn(await context.newCDPSession(page)));
      }).catch(() => undefined); });
      const closeContext = context.close.bind(context);
      context.close = async (why) => { await watch.beforeClose(); await closeContext(why); };
      return context;
    };
    return browser;
  };
}
