/**
 * The page an agent's control drives (browser-control.ts): a tab of the agent's browser, a headless Chrome this server
 * runs on this PC (AgentBrowser). The server speaks the Chrome DevTools Protocol to it over the pipe Chrome opens on its
 * file descriptors 3 and 4 (`--remote-debugging-pipe`), so no port is opened that another program on this PC could
 * reach. The page may be any web page, and goes wherever its links, redirects and windows take it.
 *
 * The browser keeps one profile, the agent profile, in a folder of Ovis's state (AGENT_BROWSER_DIR), never the PC
 * user's own browser profile: what an agent signs in to there stays signed in for the next control. A control may ask
 * for a fresh profile instead: its page then opens in a browser context of its own (`Target.createBrowserContext`),
 * empty, kept in memory and gone with the control. The browser runs while a control has a page in it, and is asked to
 * close over that pipe (`Browser.close`, so it writes its profile out and takes its lock off it) once the last one
 * ends. The agent drives its one page; a window that page opens stays inside this browser, the page is brought back in
 * front of it, and it is closed with the page. An agent's own DevTools Protocol connection (agent-cdp.ts) gets sessions
 * of its own on its page (PageWire), beside the one the server draws the panel's frames on.
 *
 * Chrome's sandbox stays on. Where it cannot start (a container, a distribution that restricts user namespaces), the
 * control is refused unless the person running Ovis set OVIS_BROWSER_NO_SANDBOX=1.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readlinkSync, rmdirSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { CONTROL_VIEWPORT, type ControlFrame } from "../../../../packages/protocol/browser-control.ts";

/** A message of the DevTools Protocol that answers nothing: an event of the browser, or with `sessionId` of a session. */
export interface CdpEvent { readonly method: string; readonly params: Record<string, unknown>; readonly sessionId?: string }
/** Chrome's answer to a call, as it gave it. */
export type CdpReply = { readonly result: Record<string, unknown> } | { readonly error: { readonly code: number; readonly message: string; readonly data?: unknown } };

/**
 * The page's DevTools Protocol for an agent's own connection to it (agent-cdp.ts, which decides what goes through):
 * sessions of the agent's own on the page, apart from the one this server draws the panel's frames on.
 */
export interface PageWire {
  readonly targetId: string;
  /** a new flat session on the page; its events come with its ID */
  attach(): Promise<string>;
  detach(sessionId: string): void;
  /**
   * A call on a session; `answer` hears Chrome's reply in its place among the events, before the next one is heard. The
   * function returned cancels it: no answer is heard for it after that.
   */
  forward(method: string, params: Record<string, unknown>, sessionId: string, answer: (reply: CdpReply) => void): () => void;
  /** hears every event of the browser, those of this server's own session included: the listener keeps its own */
  listen(listener: (event: CdpEvent) => void): () => void;
  /** the browser's `Browser.getVersion` */
  version(): Promise<Record<string, unknown>>;
  /** the page's `Target.getTargetInfo` */
  info(): Promise<Record<string, unknown>>;
}

export interface ControlledPage {
  readonly targetId: string;
  readonly wire: PageWire;
  url(): string;
  title(): string;
  /** waits for the page's load, unless `signal` ends the wait first (the person took the page) */
  navigate(url: string, signal?: AbortSignal): Promise<void>;
  evaluate(script: string): Promise<unknown>;
  /** `beforePress` runs between the move and the press, and stops the click by throwing: the press is never sent */
  click(x: number, y: number, beforePress?: () => void): Promise<void>;
  type(text: string): Promise<void>;
  press(key: string): Promise<void>;
  scroll(dx: number, dy: number): Promise<void>;
  /** the viewport as a PNG, base64 */
  screenshot(): Promise<string>;
  close(): void;
}

export interface PageEvents {
  /** each frame the browser draws of the page */
  readonly onFrame: (frame: ControlFrame) => void;
  /** the page or its browser ended without being closed */
  readonly onExit: () => void;
}

export interface PageOptions {
  /** an empty profile of the page's own, gone with it, instead of the agent profile */
  readonly fresh?: boolean | undefined;
}

export type OpenPage = (events: PageEvents, options?: PageOptions) => Promise<ControlledPage>;

/** The agent profile's folder, in Ovis's state folder. */
export const AGENT_BROWSER_DIR = "agent-browser";
const LOAD_WAIT_MS = 30_000;
/**
 * The least time between two frames of the page. Chrome sends no frame before the last one is acknowledged, so a page
 * that scrolls or animates is shown at about 10 frames a second: at its own rate (up to 60) the frames' decoding, here
 * and in the window that shows them, took turns with the terminal and doubled its slowest key echoes.
 */
const FRAME_GAP_MS = 100;
const CALL_WAIT_MS = 30_000;
/** How long an agent's own call waits (agent-cdp.ts): its tool sets its own waits, which may be longer than this server's. */
const AGENT_CALL_WAIT_MS = 10 * 60_000;
/** How long a browser asked to close has to write its profile out before it is killed. */
const CLOSE_WAIT_MS = 5_000;
/** How long the last words of a browser that ended as it started are waited for: they say why it did. */
const LAST_WORDS_MS = 500;
/** What Chrome keeps in a profile while it runs on it: who has it, and the socket and cookie another start reaches it by. */
const PROFILE_LOCK = "SingletonLock";
const PROFILE_SOCKET = "SingletonSocket";
const PROFILE_COOKIE = "SingletonCookie";
/**
 * The code Chrome ends with when it leaves the profile to the browser that has it (its RESULT_CODE_PROFILE_IN_USE):
 * measured for a browser that runs on this PC, and for a lock that names another PC.
 */
const PROFILE_IN_USE = 21;

/** Where Chrome, Chromium, Edge or Brave is on this PC: OVIS_CHROME_PATH when set, else the usual places. */
export function findChrome(env: NodeJS.ProcessEnv = process.env): string | null {
  const named = env["OVIS_CHROME_PATH"];
  if (named) return existsSync(named) ? named : null;
  for (const name of ["google-chrome-stable", "google-chrome", "chromium-browser", "chromium", "brave-browser", "microsoft-edge", "chrome"]) {
    const found = Bun.which(name);
    if (found) return found;
  }
  const programs = [env["ProgramFiles"], env["ProgramFiles(x86)"], env["LOCALAPPDATA"]].filter((dir): dir is string => dir !== undefined);
  const places = process.platform === "darwin"
    ? ["Google Chrome.app/Contents/MacOS/Google Chrome", "Chromium.app/Contents/MacOS/Chromium", "Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "Brave Browser.app/Contents/MacOS/Brave Browser"]
      .flatMap((app) => [join("/Applications", app), join(env["HOME"] ?? "", "Applications", app)])
    : process.platform === "win32"
      ? programs.flatMap((dir) => [join(dir, "Google", "Chrome", "Application", "chrome.exe"), join(dir, "Microsoft", "Edge", "Application", "msedge.exe")])
      : [];
  return places.find((place) => existsSync(place)) ?? null;
}

const KEYS: Record<string, { code: string; keyCode: number; text?: string }> = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" }, Tab: { code: "Tab", keyCode: 9 }, Space: { code: "Space", keyCode: 32, text: " " },
  Backspace: { code: "Backspace", keyCode: 8 }, Delete: { code: "Delete", keyCode: 46 }, Escape: { code: "Escape", keyCode: 27 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 }, ArrowUp: { code: "ArrowUp", keyCode: 38 }, ArrowRight: { code: "ArrowRight", keyCode: 39 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 }, Home: { code: "Home", keyCode: 36 }, End: { code: "End", keyCode: 35 },
  PageUp: { code: "PageUp", keyCode: 33 }, PageDown: { code: "PageDown", keyCode: 34 },
};

interface Message { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { code?: number; message: string; data?: unknown }; sessionId?: string }
type Listener = (params: Record<string, unknown>) => void;

/** The DevTools Protocol over Chrome's pipe: messages are JSON, each ended by a NUL byte; an event is heard by its session. */
class Pipe {
  private next = 0;
  private buffer = "";
  private readonly waiting = new Map<number, { answer(message: Message): void; timer: ReturnType<typeof setTimeout> }>();
  private readonly listeners = new Map<string, Set<Listener>>();
  /** what hears every event, whatever its session (PageWire.listen) */
  private readonly taps = new Set<(event: CdpEvent) => void>();
  private ended: Error | null = null;

  constructor(private readonly output: Writable, input: Readable) {
    // a write to a browser that is already gone fails. Its end, heard next, is what refuses the calls: the failed write
    // is no error of the host's own
    output.on("error", () => undefined);
    input.setEncoding("utf8");
    input.on("data", (chunk: string) => {
      this.buffer += chunk;
      for (let at = this.buffer.indexOf("\0"); at >= 0; at = this.buffer.indexOf("\0")) {
        const text = this.buffer.slice(0, at);
        this.buffer = this.buffer.slice(at + 1);
        let message: Message;
        // Chrome is trusted, but one bad message must not take the host down: it is left out
        try { message = JSON.parse(text) as Message; } catch { continue; }
        this.receive(message);
      }
    });
  }

  private receive(message: Message): void {
    if (message.id !== undefined) {
      const call = this.waiting.get(message.id);
      if (call === undefined) return;
      this.waiting.delete(message.id);
      clearTimeout(call.timer);
      call.answer(message);
      return;
    }
    if (message.method === undefined) return;
    const params = message.params ?? {};
    if (this.taps.size > 0) {
      const event: CdpEvent = message.sessionId === undefined ? { method: message.method, params } : { method: message.method, params, sessionId: message.sessionId };
      for (const tap of [...this.taps]) tap(event);
    }
    for (const listener of [...this.listeners.get(`${message.sessionId ?? ""}\n${message.method}`) ?? []]) listener(params);
  }

  /** Sends a call; `answer` hears its answer, or the error that stands for one, as soon as it comes. Its number, or null. */
  private send(method: string, params: Record<string, unknown>, sessionId: string | undefined, waitMs: number, answer: (message: Message) => void): number | null {
    if (this.ended) {
      answer({ error: { message: this.ended.message } });
      return null;
    }
    const id = ++this.next;
    const timer = setTimeout(() => {
      this.waiting.delete(id);
      answer({ error: { message: `${method} got no answer` } });
    }, waitMs);
    this.waiting.set(id, { answer, timer });
    this.output.write(`${JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) })}\0`);
    return id;
  }

  /** A call to the browser, or with `sessionId` to that page. */
  call(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => this.send(method, params, sessionId, CALL_WAIT_MS, (message) => {
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result ?? {});
    }));
  }

  /**
   * An agent's own call (PageWire.forward): Chrome's answer as it gave it, heard before the events that follow it, as
   * a client of Chrome's own would hear them. The function returned drops the call, its wait with it.
   */
  forward(method: string, params: Record<string, unknown>, sessionId: string, answer: (reply: CdpReply) => void): () => void {
    const id = this.send(method, params, sessionId, AGENT_CALL_WAIT_MS, ({ error, result }) => answer(error
      ? { error: { code: error.code ?? -32000, message: error.message, ...(error.data === undefined ? {} : { data: error.data }) } }
      : { result: result ?? {} }));
    return () => {
      const call = id === null ? undefined : this.waiting.get(id);
      if (id === null || call === undefined) return;
      clearTimeout(call.timer);
      this.waiting.delete(id);
    };
  }

  /** Every event, whatever its session. */
  tap(listener: (event: CdpEvent) => void): () => void {
    this.taps.add(listener);
    return () => this.taps.delete(listener);
  }

  /** The browser's events, or with `sessionId` that page's. */
  on(method: string, listener: Listener, sessionId?: string): () => void {
    const key = `${sessionId ?? ""}\n${method}`;
    const set = this.listeners.get(key) ?? new Set();
    set.add(listener);
    this.listeners.set(key, set);
    return () => set.delete(listener);
  }

  end(error: Error): void {
    this.ended ??= error;
    for (const [id, call] of this.waiting) {
      clearTimeout(call.timer);
      this.waiting.delete(id);
      call.answer({ error: { message: error.message } });
    }
  }
}

/** The page's own events for one load: resolves at its `load`, rejects when it did not load. */
function loaded(pipe: Pipe, sessionId: string, signal?: AbortSignal): { promise: Promise<void>; stop(): void } {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const timer = setTimeout(() => reject(new Error("the page did not finish loading")), LOAD_WAIT_MS);
  const off = pipe.on("Page.loadEventFired", () => resolve(), sessionId);
  const abort = (): void => reject(new Error("the wait for the page was stopped"));
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  const stop = (): void => { clearTimeout(timer); off(); signal?.removeEventListener("abort", abort); };
  void promise.then(stop, stop);
  return { promise, stop };
}

/** The agent's browser while it runs: its pipe, and the end of each page in it, heard when the browser ends on its own. */
interface Running {
  readonly pipe: Pipe;
  readonly gone: Promise<void>;
  readonly exits: Set<() => void>;
  /** asks it to close, and kills it if it has not within CLOSE_WAIT_MS */
  close(): void;
}

/** Where a link in the profile points, or null where there is none by that name. */
function linkIn(profile: string, name: string): string | null {
  try { return readlinkSync(join(profile, name)); } catch { return null; }
}

/** The lock Chrome writes on the profile it runs on: the PC's name, as `gethostname` gives it, and its own process number. */
const lockOf = (pid: number): string => `${hostname()}-${pid}`;

/**
 * Takes away what the browser `pid` left in the profile when it ended without closing (it was killed, or it crashed):
 * its lock, and the socket it kept for the profile, with that socket's folder in the temp folder. A browser that
 * closed took them away itself. Left there, they are the next start's to judge, by the PC's name and that process
 * number: under another name Chrome refuses the profile until someone deletes the lock, and a process of Chrome's own
 * name that has the number by then is waited on for 20 s and killed.
 *
 * Nothing is taken unless the lock reads as that browser's own, in full. Any other lock is another browser's, and so
 * are the socket and the cookie beside it: a browser on a PC that shares this folder may well have the same number.
 */
function clearLock(profile: string, pid: number): void {
  if (linkIn(profile, PROFILE_LOCK) !== lockOf(pid)) return;
  const socket = linkIn(profile, PROFILE_SOCKET);
  const folder = socket !== null && basename(socket) === PROFILE_SOCKET ? dirname(socket) : null;
  try {
    for (const name of [PROFILE_SOCKET, PROFILE_COOKIE, PROFILE_LOCK]) rmSync(join(profile, name), { force: true });
    if (folder !== null) for (const name of [PROFILE_SOCKET, PROFILE_COOKIE]) rmSync(join(folder, name), { force: true });
  } catch (error) {
    console.warn(`Could not clear what the agent's browser left in ${profile}: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  if (folder === null) return;
  // the folder Chrome made for its socket held those two alone: with anything else in it, it is not this browser's to remove
  try { rmdirSync(folder); } catch { /* it stays */ }
}

async function startBrowser(profile: string): Promise<Running> {
  const chrome = findChrome();
  if (chrome === null) throw new Error("no Chrome, Chromium, Edge or Brave found (set OVIS_CHROME_PATH)");
  // the profile holds the agent's sign-ins: this user's alone, a folder made by an earlier release or by hand included
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(profile, 0o700);
  const args = [
    "--headless=new", "--remote-debugging-pipe", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--disable-background-networking", "--disable-sync", "--disable-component-update", "--mute-audio",
    // every agent's page stays a page in front, whatever windows it opens: none of its input or drawing is held back
    "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--disable-background-timer-throttling",
    `--window-size=${CONTROL_VIEWPORT.width},${CONTROL_VIEWPORT.height}`,
    // On Linux Chrome asks the desktop keyring for the key it locks cookies with, and starts no request until it has an
    // answer: a keyring that is locked, or that no one can unlock on a PC with no screen, held every page at about:blank
    // with each read and load timing out. The key is then Chrome's own, and the profile folder (0700) is what guards it.
    ...(process.platform === "linux" ? ["--password-store=basic"] : []),
    ...(process.env["OVIS_BROWSER_NO_SANDBOX"] === "1" ? ["--no-sandbox"] : []),
    "about:blank",
  ];
  const child: ChildProcess = spawn(chrome, args, { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
  // a process that could not be started reports `error` and may never report `exit`
  let failed: (Error & { code?: string }) | undefined;
  let code: number | null | undefined;
  const gone = new Promise<void>((resolve) => { child.once("exit", (exitCode) => { code = exitCode; resolve(); }); child.once("error", (error) => { failed = error; resolve(); }); });
  const [output, input] = [child.stdio[3], child.stdio[4]];
  if (output === null || output === undefined || input === null || input === undefined) {
    await gone;
    throw new Error(`the browser could not be started (${failed?.code ?? "no pipe"})`, { cause: failed });
  }
  let said = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => { said = (said + chunk).slice(-4_000); });
  const saidAll = new Promise<void>((resolve) => { if (child.stderr) child.stderr.once("end", () => resolve()); else resolve(); });
  const pipe = new Pipe(output as Writable, input as Readable);
  const exits = new Set<() => void>();
  let closing = false;
  let ended = false;
  void gone.then(() => {
    ended = true;
    pipe.end(new Error("the browser ended"));
    if (child.pid !== undefined) clearLock(profile, child.pid);
    if (!closing) for (const exit of [...exits]) exit();
  });
  const close = (): void => {
    if (closing) return;
    closing = true;
    // Asked over its pipe, the browser closes as it does by hand: its profile is written out, and its lock and socket
    // go with it. A SIGTERM is a session's end to Chrome on Linux, which then leaves at once with both left behind,
    // and on Windows it ends the browser with nothing written.
    void pipe.call("Browser.close").catch(() => undefined);
    const killer = setTimeout(() => child.kill("SIGKILL"), CLOSE_WAIT_MS);
    killer.unref();
    void gone.then(() => clearTimeout(killer));
  };
  try {
    // its answer, or null from a browser that ended before it gave one: its end is what refuses the call
    const started = await pipe.call("Target.getTargets").catch((error: unknown) => { if (ended) return null; throw error; });
    if (started === null) {
      // what it said last may still be on its way when its end is heard
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, LAST_WORDS_MS);
        void saidAll.then(() => { clearTimeout(timer); resolve(); });
      });
      if (/No usable sandbox/.test(said)) throw new Error("Chrome has no usable sandbox here; set OVIS_BROWSER_NO_SANDBOX=1 to run the agent's browser without one");
      // By that code Chrome left the profile to the browser that has it. Its own lock, had it written one, went as it
      // ended (clearLock): the lock on the profile is that browser's. Without the code a lock there says nothing: one
      // a browser of this PC left behind gives way to the next start, and is still there if that start failed first
      const theirs = code === PROFILE_IN_USE ? linkIn(profile, PROFILE_LOCK) : null;
      throw new Error(theirs === null ? "the browser ended as it started" : `another browser has the agent profile (its lock ${join(profile, PROFILE_LOCK)} reads ${theirs})`);
    }
    await pipe.call("Target.setDiscoverTargets", { discover: true });
  } catch (error) {
    close();
    await gone;
    throw error;
  }
  return { pipe, gone, exits, close };
}

/** A tab of the running browser for one control; `released` is told once it is closed. */
async function openTab(running: Running, { onFrame, onExit }: PageEvents, fresh: boolean, released: () => void): Promise<ControlledPage> {
  const { pipe } = running;
  const offs: (() => void)[] = [];
  /** the windows the page opened, and theirs: closed with it */
  const opened = new Set<string>();
  let context: string | undefined;
  let targetId = "";
  let sessionId = "";
  let closed = false;
  const exit = (): void => { if (!closed) onExit(); };
  const teardown = (): void => {
    if (closed) return;
    closed = true;
    running.exits.delete(exit);
    for (const off of offs) off();
    for (const id of [...opened, ...(targetId === "" ? [] : [targetId])]) void pipe.call("Target.closeTarget", { targetId: id }).catch(() => undefined);
    if (context !== undefined) void pipe.call("Target.disposeBrowserContext", { browserContextId: context }).catch(() => undefined);
  };
  try {
    if (fresh) context = (await pipe.call("Target.createBrowserContext"))["browserContextId"] as string;
    targetId = (await pipe.call("Target.createTarget", { url: "about:blank", ...(context === undefined ? {} : { browserContextId: context }) }))["targetId"] as string;
    // a window the page opens comes in front of it; the agent's page is brought back, as the one it drives
    offs.push(pipe.on("Target.targetCreated", (params) => {
      const info = params["targetInfo"] as { targetId: string; type: string; openerId?: string };
      if (info.type !== "page" || info.openerId === undefined || (info.openerId !== targetId && !opened.has(info.openerId))) return;
      opened.add(info.targetId);
      void pipe.call("Page.bringToFront", {}, sessionId).catch(() => undefined);
    }));
    // the page closed itself or crashed: there is no page left to drive
    const ended = (params: Record<string, unknown>): void => {
      opened.delete(params["targetId"] as string);
      if (params["targetId"] === targetId) exit();
    };
    offs.push(pipe.on("Target.targetDestroyed", ended), pipe.on("Target.targetCrashed", ended));
    sessionId = (await pipe.call("Target.attachToTarget", { targetId, flatten: true }))["sessionId"] as string;
    const call = (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> => pipe.call(method, params, sessionId);
    await call("Page.enable");
    await call("Emulation.setFocusEmulationEnabled", { enabled: true });
    await call("Emulation.setDeviceMetricsOverride", { ...CONTROL_VIEWPORT, deviceScaleFactor: 1, mobile: false });
    let url = "about:blank";
    let title = "";
    const look = async (): Promise<void> => {
      const answer = await call("Runtime.evaluate", { expression: "[location.href, document.title]", returnByValue: true });
      [url, title] = (answer["result"] as { value: [string, string] }).value;
    };
    // the browser tells of each change of the page's address and title (setDiscoverTargets), whoever made it: an agent's
    // own DevTools Protocol connection, or the page itself
    offs.push(pipe.on("Target.targetInfoChanged", (params) => {
      const info = params["targetInfo"] as { targetId: string; url?: unknown; title?: unknown };
      if (info.targetId !== targetId) return;
      if (typeof info.url === "string") url = info.url;
      if (typeof info.title === "string") title = info.title;
    }));
    offs.push(pipe.on("Page.screencastFrame", (params) => {
      const metadata = params["metadata"] as { deviceWidth: number; deviceHeight: number };
      onFrame({ data: `data:image/jpeg;base64,${params["data"] as string}`, width: metadata.deviceWidth, height: metadata.deviceHeight });
      setTimeout(() => void call("Page.screencastFrameAck", { sessionId: params["sessionId"] }).catch(() => undefined), FRAME_GAP_MS);
    }, sessionId));
    await call("Page.startScreencast", { format: "jpeg", quality: 60, maxWidth: CONTROL_VIEWPORT.width, maxHeight: CONTROL_VIEWPORT.height });
    running.exits.add(exit);
    const mouse = (type: string, x: number, y: number, extra: Record<string, unknown> = {}) => call("Input.dispatchMouseEvent", { type, x, y, ...extra });
    const key = async (pressed: string): Promise<void> => {
      const named = KEYS[pressed];
      const down = named === undefined
        ? { key: pressed, text: pressed, unmodifiedText: pressed }
        : { key: pressed === "Space" ? " " : pressed, code: named.code, windowsVirtualKeyCode: named.keyCode, ...(named.text === undefined ? {} : { text: named.text, unmodifiedText: named.text }) };
      await call("Input.dispatchKeyEvent", { type: down.text === undefined ? "rawKeyDown" : "keyDown", ...down });
      await call("Input.dispatchKeyEvent", { type: "keyUp", ...down, text: undefined, unmodifiedText: undefined });
    };
    const wire: PageWire = {
      targetId,
      attach: async () => (await pipe.call("Target.attachToTarget", { targetId, flatten: true }))["sessionId"] as string,
      detach: (session) => void pipe.call("Target.detachFromTarget", { sessionId: session }).catch(() => undefined),
      forward: (method, params, session, answer) => pipe.forward(method, params, session, answer),
      listen: (listener) => pipe.tap(listener),
      version: () => pipe.call("Browser.getVersion"),
      info: async () => (await pipe.call("Target.getTargetInfo", { targetId }))["targetInfo"] as Record<string, unknown>,
    };
    return {
      targetId,
      wire,
      url: () => url,
      title: () => title,
      async navigate(to, signal) {
        const load = loaded(pipe, sessionId, signal);
        // the person took the page: the load is stopped, and its answer (a slow server's headers) is not waited for
        const stopped = new Promise<never>((_, reject) => {
          const stop = (): void => { void call("Page.stopLoading").catch(() => undefined); reject(new Error("the wait for the page was stopped")); };
          if (signal?.aborted) stop();
          else signal?.addEventListener("abort", stop, { once: true });
        });
        stopped.catch(() => undefined);
        const asked = call("Page.navigate", { url: to });
        asked.catch(() => undefined);
        const answer = await Promise.race([asked, stopped]).catch((error: unknown) => { load.stop(); throw error; });
        if (typeof answer["errorText"] === "string" && answer["errorText"] !== "") {
          load.stop();
          await look().catch(() => undefined);
          throw new Error(answer["errorText"]);
        }
        // a change of the address within the same document fires no load
        if (answer["loaderId"] === undefined) load.stop();
        else await load.promise;
        await look();
      },
      async evaluate(script) {
        const answer = await call("Runtime.evaluate", { expression: script, returnByValue: true, awaitPromise: true });
        if (answer["exceptionDetails"] !== undefined) throw new Error("the page's script failed");
        return (answer["result"] as { value?: unknown }).value;
      },
      async click(x, y, beforePress) {
        await mouse("mouseMoved", x, y);
        beforePress?.();
        await mouse("mousePressed", x, y, { button: "left", clickCount: 1 });
        await mouse("mouseReleased", x, y, { button: "left", clickCount: 1 });
        await look().catch(() => undefined);
      },
      async type(text) {
        await call("Input.insertText", { text });
      },
      async press(pressed) {
        await key(pressed);
        await look().catch(() => undefined);
      },
      async scroll(dx, dy) {
        await mouse("mouseWheel", CONTROL_VIEWPORT.width / 2, CONTROL_VIEWPORT.height / 2, { deltaX: dx, deltaY: dy });
      },
      async screenshot() {
        return (await call("Page.captureScreenshot", { format: "png" }))["data"] as string;
      },
      close() {
        if (closed) return;
        teardown();
        released();
      },
    };
  } catch (error) {
    teardown();
    throw error;
  }
}

/**
 * The agent's browser on this PC, on the agent profile in `profile`: started for the first page asked of it and closed
 * once no page is left in it. A browser being closed is waited for before the next one starts, as both would take
 * the same profile.
 */
export class AgentBrowser {
  private current: Promise<Running> | null = null;
  private previous: Promise<void> = Promise.resolve();
  /** the pages open or being opened, in whichever browser */
  private pages = 0;

  constructor(private readonly profile: string) {}

  private running(): Promise<Running> {
    if (this.current === null) {
      const starting = this.previous.then(() => startBrowser(this.profile));
      this.current = starting;
      // a browser that ended on its own, or never started, is not asked again
      void starting.then((running) => running.gone, () => undefined).then(() => { if (this.current === starting) this.current = null; });
    }
    return this.current;
  }

  private release(): void {
    this.pages -= 1;
    if (this.pages > 0 || this.current === null) return;
    const closing = this.current;
    this.current = null;
    this.previous = closing.then((running) => { running.close(); return running.gone; }, () => undefined);
  }

  readonly openPage: OpenPage = async (events, options) => {
    this.pages += 1;
    try {
      return await openTab(await this.running(), events, options?.fresh === true, () => this.release());
    } catch (error) {
      this.release();
      throw error;
    }
  };
}
