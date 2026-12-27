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
 * ends. The next one is given again what sites had given that one until it closes, as many do with a sign-in: Chrome
 * forgets it then, and nobody but this server closed that browser. It is kept in this server's memory alone. An agent's
 * own DevTools Protocol connection (agent-cdp.ts) gets sessions of its own on its page (PageWire), beside the one the
 * server draws the panel's frames on.
 *
 * A page may open windows, as one does for a sign-in. Each stays in this browser and is the page's: the newest that is open
 * stands in front, which is the one that is shown and driven, and then the one before it. They know each other as in any
 * browser (`opener`, `postMessage`, `close`), and end with the page. Chrome itself opens none that nobody pressed for.
 *
 * While a dialog of one of them is open (page-dialogs.ts) nothing is asked of any that only the page could answer: that fails
 * at once then (DialogOpen), and what it had been given before counts as taken.
 *
 * A page is CONTROL_VIEWPORT large, or as large and as sharp as it is shown to a person (`view`), and so is a window of it.
 * For that each page has a headless screen of its own in Chrome, which is made as sharp as theirs.
 *
 * Chrome's sandbox stays on. Where it cannot start (a container, a distribution that restricts user namespaces), the
 * control is refused unless the person running Ovis set OVIS_BROWSER_NO_SANDBOX=1.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readlinkSync, rmdirSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { CONTROL_VIEWPORT, type ControlFrame, type PageDialog, type PageFile } from "../../../../packages/protocol/browser-control.ts";
import { AGENT_CALL_WAIT_MS, CALL_WAIT_MS, type CdpEvent, type CdpReply, inTime, Pipe } from "./chrome-pipe.ts";
import { DialogOpen, dialogOf, Dialogs } from "./page-dialogs.ts";
import { Downloads, downloadsFolder, type Saves } from "./page-downloads.ts";
import { openField, type OpenField } from "./page-fields.ts";
import { PageFiles } from "./page-files.ts";
import { Frames } from "./page-frames.ts";
import { Notes, type PageNote } from "./page-notes.ts";
import { isOf } from "./page-pictures.ts";

/** A window's size in CSS pixels, and how many dots of its screen are one of them across. */
export interface PageView { readonly width: number; readonly height: number; readonly sharpness: number }
/** Input as the DevTools Protocol takes it, its points in the page's CSS pixels. */
export type InputCall = readonly [method: `Input.${string}`, params: Record<string, unknown>];

/**
 * The DevTools Protocol of a page, or of a window of it, for an agent's own connection (agent-cdp.ts, which decides what
 * goes through): sessions of the agent's own on it, apart from the one this server draws the panel's frames on.
 */
export interface PageWire {
  readonly targetId: string;
  /** What `begins` makes of a new flat session on the page: it hears its ID in its place among the events, those of that session and its end included. */
  attach<T>(begins: (sessionId: string) => T): Promise<T>;
  detach(sessionId: string): void;
  /**
   * A call on a session; `answer` hears Chrome's reply in its place among the events, before the next one is heard. The
   * function returned cancels it: no answer is heard for it after that.
   */
  forward(method: string, params: Record<string, unknown>, sessionId: string, answer: (reply: CdpReply) => void): () => void;
  /** stops the page that is on its way, whichever session asked for it */
  stopLoading(): void;
  /** hears every event of the browser, those of this server's own session included: the listener keeps its own */
  listen(listener: (event: CdpEvent) => void): () => void;
  /** the browser's `Browser.getVersion` */
  version(): Promise<Record<string, unknown>>;
  /** the page's `Target.getTargetInfo` */
  info(): Promise<Record<string, unknown>>;
}

/** A page, or a window that it opened. What is begun in it goes on there, also once another one stands in front. */
export interface PageWindow {
  readonly targetId: string;
  readonly wire: PageWire;
  /** Has a window that has just come stand still until that is over too, but for SETS_UP_MS at most, and says whether it does: one that runs does not. */
  waitsFor(ready: Promise<unknown>): boolean;
  url(): string;
  title(): string;
  /** a name of the document in it: another one once another page has come there, or the same one anew */
  document(): string;
  /** whether it is on its way, and whether the page has others before it and after it to go to */
  way(): { readonly loading: boolean; readonly back: boolean; readonly forward: boolean };
  /** its size now, in CSS pixels */
  size(): { readonly width: number; readonly height: number };
  /**
   * Input to it, all sent at once and in this order: nothing comes between, and it waits for nothing, not for a page on its
   * way either. Over once Chrome has handed it to the page, or once another page has come, a dialog has opened or this one is
   * closed: Chrome says nothing of some that was under way then. It fails after `waitMs`, though the page may still take it;
   * without, it is waited for however long that takes.
   */
  input(calls: readonly InputCall[], waitMs?: number): Promise<void>;
  /** has it go where a person wants it; over as `input` is, and not only once that page is there in whole */
  go(to: { readonly url: string } | "back" | "forward" | "reload"): Promise<void>;
  /** waits for the page's load, unless `signal` ends the wait first (the person took the page) */
  navigate(url: string, signal?: AbortSignal): Promise<void>;
  /** asks the page itself for its address and title, which waits for one on its way: what was just done there may have changed them */
  look(): Promise<void>;
  evaluate(script: string): Promise<unknown>;
  /** the viewport as a PNG of one pixel to each of its CSS pixels, base64, and its size in it */
  screenshot(): Promise<{ readonly data: string; readonly width: number; readonly height: number }>;
  /** the field there whose list or picker has just opened, which no picture shows and which is closed again: whoever opened it chooses elsewhere */
  opened(): Promise<OpenField | null>;
  close(): void;
}

/** The page of a control. Its windows are closed with it. */
export interface ControlledPage extends PageWindow {
  /** the windows of it that are open, the newest last */
  windows(): readonly PageWindow[];
  /** the one that is shown and driven: the newest of those, else the page itself */
  front(): PageWindow;
  /** the dialog that is open in one of them, the first of several */
  dialog(): PageDialog | undefined;
  /** Answers it, and says whether it was open still. It fails where Chrome says nothing for CALL_WAIT_MS: it may take the answer yet, and no other is given. */
  answer(dialog: string, accept: boolean, text?: string): Promise<boolean>;
  /** the file that a field in one of them asks for, the first of several. Other input to that one than to give it leaves the field without */
  file(): PageFile | undefined;
  /**
   * Gives the field that asked for it these files of this PC, or none, whatever stands in front by now, and says whether it asked for
   * them still and has them. Over once it has, however long that takes: while a dialog is open Chrome gives it none. `gone` is told once
   * the page has no more use for them.
   */
  gives(file: string, paths: readonly string[], gone: () => void): Promise<boolean>;
  /** whether a file that one of them saves is on its way */
  isSaving(): boolean;
  /** the last thing that one of them did and no picture shows, until somebody has read it */
  note(): PageNote | undefined;
  /** Somebody has read that `note`. Without its name: a person goes on there, who has read what has stood for a while. */
  reads(note?: string): void;
  /** gives the one in front the size of what shows it, or with null its own again; over as `input` is */
  view(view: PageView | null): Promise<void>;
}

export interface PageEvents {
  /** each frame the browser draws of the one in front, the address that this had then and the `document` it is of, or null while it has drawn none yet */
  readonly onFrame: (frame: ControlFrame | null, at?: string, document?: string) => void;
  /** its address, its title or its way changed, another one stands in front, a dialog has opened or closed, a field asks for a file or does no more, or there is another note */
  readonly onChange?: (() => void) | undefined;
  /** The page opened a window. Whoever is to see it begin has it wait for that at once (waitsFor). */
  readonly onWindow?: ((window: PageWindow) => void) | undefined;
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
 * How long the acknowledgement of a frame is held back. Chrome sends FRAMES_AHEAD frames that wait for theirs and drops
 * what it draws meanwhile, so a page that scrolls or animates is shown at about 22 frames a second: at its own rate (up
 * to 60) the frames' decoding, here and in the window that shows them, took turns with the terminal and doubled its
 * slowest key echoes.
 */
const FRAME_GAP_MS = 100;
const FRAMES_AHEAD = 3;
const FRAME = { format: "jpeg", quality: 60 };
/**
 * How long a page rests before it is taken as it is (catchUp), and how long at most where that showed nothing new again and
 * again: a page that draws the same picture anew every quarter of a second was taken 3.5 times a second, for a sixth of
 * a processor.
 */
const REST_MS = 2 * FRAME_GAP_MS;
const MOST_REST_MS = 8 * REST_MS;
/** So many windows a page has open at a time. One more is closed as it comes. */
const MOST_WINDOWS = 5;
/** So long a window that names no opener is waited for, once a page has asked for one (a busy PC: 32 ms). */
const ASKED_MS = 2_000;
/** So long a window stands still at most for a tool that is to see it begin, and with it the page that opened it if they know each other. */
const SETS_UP_MS = 5_000;
/** So many dots a frame has at most, for which a very large window is less sharp: a device's connection takes no message over 3 MiB. */
const MOST_DOTS = 4_000_000;
/** How long after a page has shown something new the browser is asked for its title and its way: they may be others with it. */
const ASK_MS = 200;
/** How long after another page has come a picture of the one before may still come (measured: 124 ms); every second one never does. */
const LATE_MS = 500;
/** So long after a page has come Chrome may draw the one before, by its own time: a 60th of a second (measured: 15 ms; the new one from 14 on, mostly later). */
const STILL_MS = 17;
/** How long the page has to say where it is scrolled to (a very busy one: 120 ms), before its last frame is taken at its word. */
const SAYS_MS = 200;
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

const mouse = (type: string, x: number, y: number, more: Record<string, unknown> = {}): InputCall => ["Input.dispatchMouseEvent", { type, x, y, ...more }];
/** The mouse goes to a point, and is pressed and let go there. */
export const clicked = (x: number, y: number): InputCall[] =>
  [mouse("mouseMoved", x, y), ...["mousePressed", "mouseReleased"].map((type) => mouse(type, x, y, { button: "left", clickCount: 1 }))];
export const wheeled = (x: number, y: number, deltaX: number, deltaY: number): InputCall => mouse("mouseWheel", x, y, { deltaX, deltaY });
export const typed = (text: string): InputCall => ["Input.insertText", { text }];
/** A key by its name in KEYS, or one character, pressed and let go. */
export function pressed(name: string): InputCall[] {
  const { text, keyCode, ...named } = KEYS[name] ?? { text: name, keyCode: undefined };
  const key = { key: name === "Space" ? " " : name, ...named, ...(keyCode === undefined ? {} : { windowsVirtualKeyCode: keyCode }) };
  return [["Input.dispatchKeyEvent", { type: text === undefined ? "rawKeyDown" : "keyDown", ...key, ...(text === undefined ? {} : { text, unmodifiedText: text }) }], ["Input.dispatchKeyEvent", { type: "keyUp", ...key }]];
}
/** A call's points where Chrome shows a page `dots` times its size, and takes them so; those of a drag alone it takes in the page's own. */
function inDots(method: string, params: Record<string, unknown>, dots: number): Record<string, unknown> {
  if (dots === 1 || !method.startsWith("Input.") || method === "Input.dispatchDragEvent") return params;
  const point = <Part extends Record<string, unknown>>({ x, y, ...rest }: Part): Record<string, unknown> => ({ ...rest, ...(typeof x === "number" ? { x: x * dots } : {}), ...(typeof y === "number" ? { y: y * dots } : {}) });
  const { touchPoints } = params;
  return { ...point(params), ...(Array.isArray(touchPoints) ? { touchPoints: touchPoints.map(point) } : {}) };
}
/** The page's own size and sharpness, while no window gives it another. */
const OWN_VIEW: PageView = { ...CONTROL_VIEWPORT, sharpness: 1 };

/** A page of the browser with a session of this server on it. It stands still until that has it run, and with it the page that opens it. */
interface Came { readonly targetId: string; readonly sessionId: string; readonly openerId?: string | undefined; /** it cannot reach that one, as one that a link opens */ readonly apart?: boolean | undefined }

/** Closes a page, which runs first: closed before that, a window would leave the page that opens it standing still for good. */
function shut(pipe: Pipe, { targetId, sessionId }: Came): Promise<unknown> {
  void pipe.call("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => undefined);
  return pipe.call("Target.closeTarget", { targetId }).catch(() => undefined);
}

/** The page of a control as the browser's own windows are given to it, and what it saves. */
interface Tab extends Saves {
  /** the page, and each window that it ever had */
  readonly known: ReadonlySet<string>;
  /** when it asked last for a window that names no opener, as a link does that is pressed with Ctrl or the middle button */
  asked: number;
  takes(came: Came): void;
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
  /** the spots beside its own screen where a page's is, or null where it has none for them */
  readonly spots: Set<number> | null;
  readonly tabs: Set<Tab>;
  readonly downloads: Downloads;
  /** makes a page */
  make(params: Record<string, unknown>): Promise<Came>;
  /** the cookies that it forgets as it closes */
  passing(): Promise<Cookie[]>;
  /** asks it to close, and kills it if it has not within CLOSE_WAIT_MS */
  close(): void;
}
interface Cookie { readonly session: boolean }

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

/**
 * What the browser is started with. Chrome on Linux takes files by the locale that it runs in: in one without UTF-8, as a service
 * has that was told none, it leaves out each whose name is not all ASCII, and says nothing of it.
 */
function surroundings(): NodeJS.ProcessEnv {
  const { LC_ALL, LC_CTYPE, LANG } = process.env;
  return process.platform !== "linux" || /utf-?8/i.test(LC_ALL || LC_CTYPE || LANG || "") ? process.env : { ...process.env, LC_ALL: "", LC_CTYPE: "C.UTF-8" };
}

/** The browser on that profile, with those `cookies` in it. Its pages save into the folder `saves`, and `holds` keeps it for as long as one is under way there. */
async function startBrowser(profile: string, saves: string, holds: () => () => void, cookies: readonly Cookie[]): Promise<Running> {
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
    // each page has a window (openTab), and nobody sees the buttons and the menu for which Chrome runs a page of its own in each
    "--disable-features=WebUIReloadButton,WebUIOmniboxPopup",
    `--window-size=${CONTROL_VIEWPORT.width},${CONTROL_VIEWPORT.height}`,
    // On Linux Chrome asks the desktop keyring for the key it locks cookies with, and starts no request until it has an
    // answer: a keyring that is locked, or that no one can unlock on a PC with no screen, held every page at about:blank
    // with each read and load timing out. The key is then Chrome's own, and the profile folder (0700) is what guards it.
    ...(process.platform === "linux" ? ["--password-store=basic"] : []),
    ...(process.env["OVIS_BROWSER_NO_SANDBOX"] === "1" ? ["--no-sandbox"] : []),
    "about:blank",
  ];
  const child: ChildProcess = spawn(chrome, args, { env: surroundings(), stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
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
  let spots: Set<number> | null = new Set();
  const tabs = new Set<Tab>(), downloads = new Downloads(pipe, saves, holds);
  /** the pages that came and nobody has yet, and those that are being made here: only the answer to that says which they are */
  const came = new Map<string, Came>(), making = new Set<Promise<Came>>();
  const make = (params: Record<string, unknown>): Promise<Came> => {
    const made = pipe.call("Target.createTarget", params).then(({ targetId }) => {
      const page = came.get(targetId as string);
      if (!page) throw new Error("the browser gave no session on its page");
      came.delete(page.targetId);
      return page;
    }).finally(() => { making.delete(made); });
    making.add(made);
    return made;
  };
  /** A window goes to the page that opened it. One that names none goes to the only page that has just asked for one: of two it might be the other's. */
  const comes = (page: Came): void => {
    if (!came.delete(page.targetId)) return;
    const { openerId } = page, [whose, another] = [...tabs].filter((tab) => openerId === undefined ? Date.now() - tab.asked < ASKED_MS : tab.known.has(openerId));
    if (whose && !another) whose.takes(page);
    else void shut(pipe, page);
  };
  let closing = false;
  let ended = false;
  void gone.then(() => {
    ended = true;
    pipe.end(new Error("the browser ended"));
    downloads.drops();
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
    // each by itself: one that it does not take keeps out no other
    await Promise.all(cookies.map((cookie) => pipe.call("Storage.setCookies", { cookies: [cookie] }).catch(() => undefined)));
    await pipe.call("Target.setDiscoverTargets", { discover: true });
    /** the pages that were there before */
    const old: { targetId: string; url: string }[] = [];
    // each page waits as it comes until it has a session here: one whose first script asks something (`alert`) would never answer to it
    pipe.on("Target.attachedToTarget", ({ sessionId, targetInfo, waitingForDebugger }) => {
      const { targetId, url, openerId, canAccessOpener } = targetInfo as { targetId: string; url: string; openerId?: string; canAccessOpener?: boolean }, page = { targetId, sessionId: sessionId as string, openerId, apart: !canAccessOpener };
      if (waitingForDebugger !== true) return void old.push({ targetId, url });
      came.set(targetId, page);
      if (openerId !== undefined || making.size === 0) comes(page);
      else void Promise.allSettled([...making]).then(() => comes(page));
    });
    await pipe.call("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "page" }] });
    // some browsers (Brave) bring back what was open in them last, more with each start, and nobody asked for that: one empty page stays
    const [, ...back] = old.sort((a, b) => Number(b.url === "about:blank") - Number(a.url === "about:blank"));
    for (const { targetId } of back) void pipe.call("Target.closeTarget", { targetId }).catch(() => undefined);
    pipe.on("Browser.downloadWillBegin", (params) => downloads.begins(params, [...tabs].find(({ known }) => known.has(params["frameId"] as string))));
    await downloads.takes().catch(() => undefined);
    // a headless shell leaves an agent's picture of a page unanswered that is on another screen than its first
    if (String((await pipe.call("Browser.getVersion"))["product"]).startsWith("Headless")) spots = null;
  } catch (error) {
    close();
    await gone;
    throw error;
  }
  const passing = (): Promise<Cookie[]> => pipe.call("Storage.getCookies", {}, undefined, CLOSE_WAIT_MS).then(({ cookies: all }) => (all as Cookie[]).filter(({ session }) => session)).catch(() => []);
  return { pipe, gone, exits, spots, tabs, downloads, make, passing, close };
}

/** What the windows of a page have in common: the screen that they are on, how sharp it is now, whether it can be sharper than one dot to a pixel (from Chrome 147 on), and their dialogs. */
interface Common { readonly screen: string | undefined; ratio: number; sharp: boolean; readonly dialogs: Dialogs }

/** A window as its page has it, and what a field in it asks for. */
interface Driven extends PageWindow, Pick<ControlledPage, "file" | "gives"> {
  /** has it run, once all is over that it waits for; over once it does */
  runs(): Promise<void>;
  view(view: PageView): Promise<void>;
  /** It comes in front, and has that size there. */
  shows(view: PageView): void;
  /** Another one stands in front of it. */
  hides(): void;
  /** A dialog has opened, for which it stands still, or the last one has closed. */
  stands(still: boolean): void;
  /** It is closed, whoever began that; over once Chrome has heard of it. */
  ends(): Promise<unknown>;
}

/** What a page hears of its windows. */
interface Hears extends Pick<PageEvents, "onFrame" | "onChange"> {
  /** it asks for a window that will name no opener */
  readonly onAsk: () => void;
  /** it, or a frame in it, begins to save a file, by Chrome's `Page.downloadWillBegin` */
  readonly onDownload: (params: Record<string, unknown>) => void;
  /** somebody does something there: a press, a key, another address */
  readonly onAct: () => void;
  readonly onClose: () => void;
}

/** An address that leads to a file: that is saved, and the page stays what it was. */
export class IsFile extends Error {}

/** Lets a page that came run, in front and in the size `first`, and does there what is asked. It tells what it looks like and where it is for as long as it stands in front. */
function drive(pipe: Pipe, came: Came, common: Common, first: PageView, mac: boolean, { onFrame, onChange, onAsk, onDownload, onAct, onClose }: Hears): Driven {
  const { targetId, sessionId, apart } = came, { dialogs } = common;
  const gone = new AbortController();
  /** Chrome for it and its frames: a call fails at once where it has closed, as Chrome does not answer what comes as it closes. */
  const chrome = { on: pipe.on.bind(pipe), call: async (...given: Parameters<Pipe["call"]>) => { gone.signal.throwIfAborted(); return pipe.call(...given); } };
  const files = new PageFiles(chrome, targetId, (params, on) => does("DOM.setFileInputFiles", params, Infinity, on), () => onChange?.());
  const frames = new Frames(chrome, targetId, sessionId, (on) => {
    const heard = [
      ...files.hears(on), pipe.on("Page.downloadWillBegin", onDownload, on),
      // the load of the page may never end, and all that it shows may stand in a frame of it
      pipe.on("Page.lifecycleEvent", ({ name, frameId }) => { if (name === "firstPaint" && (frameId === targetId || !scrolled)) paints(); }, on),
    ];
    void chrome.call("Page.setLifecycleEventsEnabled", { enabled: true }, on).catch(() => undefined);
    return heard;
  });
  const offs: (() => void)[] = [() => frames.ends(), () => files.ends()];
  const call = (method: string, params?: Record<string, unknown>, waitMs?: number): Promise<Record<string, unknown>> => chrome.call(method, params, sessionId, waitMs);
  /** a call whose answer nobody waits for */
  const ask = (method: string, params?: Record<string, unknown>): void => { void call(method, params).catch(() => undefined); };
  let front = true;
  const changed = (): void => { if (front) onChange?.(); };
  /** what the page was asked and has not answered yet: Chrome says nothing of some that is under way as another page comes, or as this one is closed, nor while a `dialog` is open */
  const under = new Set<(dialog: boolean) => void>();
  /** what a person asks for, or a window: over once Chrome has taken it, however long that takes, unless it is to fail after `waitMs` */
  const does = async (method: string, params: Record<string, unknown> = {}, waitMs = Infinity, on = sessionId): Promise<void> => {
    gone.signal.throwIfAborted();
    const { promise, resolve, reject } = Promise.withResolvers<void>(), over = (): void => resolve();
    const drop = pipe.forward(method, params, on, (reply) => { if ("error" in reply) reject(new Error(reply.error.message)); else resolve(); }, waitMs);
    under.add(over);
    return promise.finally(() => { under.delete(over); drop(); });
  };
  /** what only the page itself can say or draw */
  const said = async <T>(ask: () => Promise<T>): Promise<T> => {
    if (dialogs.first()) throw new DialogOpen();
    const { promise, reject } = Promise.withResolvers<never>(), over = (dialog: boolean): void => { if (dialog) reject(new DialogOpen()); };
    under.add(over);
    try { return await Promise.race([ask(), promise]); } finally { under.delete(over); }
  };
  /** a picture, or undefined where there is none LATE_MS after another page has come */
  const answered = <T>(given: Promise<T>): Promise<T | undefined> => {
    const { promise, resolve, reject } = Promise.withResolvers<T | undefined>();
    const over = (dialog: boolean): void => { if (!dialog) setTimeout(() => resolve(undefined), LATE_MS); };
    under.add(over);
    void given.then(resolve, reject).finally(() => under.delete(over));
    return promise;
  };
  /**
   * What takes a picture of the page, and what sizes it, one after another: Chrome draws the page another way for a picture,
   * and at its end sets it back to what it was at the beginning, whatever size it was given meanwhile.
   */
  let turns: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(run: () => T | Promise<T>): Promise<T> => {
    const done = turns.then(() => run());
    turns = done.catch(() => undefined);
    return done;
  };
  /** how the page is drawn by now, and how it is to be once all before that have had their turn */
  let view = first, wanted = first;
  const plain = (): void => {
    common.sharp = false;
    void inTurn(setView);
  };
  /** Takes effect at once: no turn waits until it is `done`, which Chrome says with the next page where one is on its way. */
  const setView = (next = view): { done: Promise<unknown> } => {
    view = common.sharp || next.sharpness <= 1 ? next : { ...next, sharpness: 1 };
    const { width, height, sharpness } = view, before = common.ratio;
    // The screen is as sharp, or on a Mac, where that is a whole number, sharper, and the page shown smaller on it. Shown
    // larger than it is, on a screen less sharp, it is as sharp too, but Chrome takes the mouse to be further down then
    // while words are marked, and scrolls there by itself
    const ratio = common.ratio = mac ? Math.ceil(sharpness) : Math.max(1, sharpness);
    const scale = sharpness / ratio, metrics = { width, height, deviceScaleFactor: sharpness, mobile: false };
    if (ratio !== before) void pipe.call("Emulation.updateScreen", { screenId: common.screen, width: Math.round(CONTROL_VIEWPORT.width * ratio), height: Math.round(CONTROL_VIEWPORT.height * ratio), devicePixelRatio: ratio }).catch(() => { common.ratio = 1; if (view.sharpness > 1) plain(); });
    return { done: Promise.all([
      does("Emulation.setDeviceMetricsOverride", scale === 1 ? metrics : { ...metrics, scale, dontSetVisibleSize: true }),
      ...(scale === 1 ? [] : [does("Emulation.setVisibleSize", { width: Math.round(width * scale), height: Math.round(height * scale) })]),
    ]).catch(() => undefined) };
  };
  /** the dots of its screen that Chrome counts for one of the page, where it takes a point */
  const dots = (): number => view.sharpness / common.ratio;
  /** a picture as `asked` would have it by its turn, and how large the page is in it. One that a dialog comes in the way of ends with that: its turn lasts so long. One that `waits` comes once the dialog is closed, as Chrome has it */
  const taken = (asked: () => Record<string, unknown> | Promise<Record<string, unknown>>, waits = false) => {
    const takes = () => inTurn(async () => {
      if (dialogs.first() && !waits) throw new DialogOpen();
      const { width, height } = view, params = await asked(), picture = await answered(call("Page.captureScreenshot", params, dialogs.first() && AGENT_CALL_WAIT_MS));
      if (picture) return { data: picture["data"] as string, width, height };
      // Chrome does not set the page back then either
      setView();
      throw new Error("another page came");
    });
    return waits ? takes() : said(takes);
  };
  let url = "about:blank";
  let title = "";
  let document = "";
  let loading = false;
  let past: { currentIndex: number; entries: readonly { id: number; url: string }[] } = { currentIndex: 0, entries: [] };
  const beside = (step: -1 | 1): number | undefined => {
    const entry = past.entries[past.currentIndex + step];
    // the empty page that the tab began on is none to go back to
    return entry === undefined || (step < 0 && past.currentIndex === 1 && entry.url === "about:blank") ? undefined : entry.id;
  };
  const way = () => ({ loading, back: beside(-1) !== undefined, forward: beside(1) !== undefined });
  const look = async (): Promise<void> => {
    const answer = await said(async () => {
      const said = await call("Runtime.evaluate", { expression: "[location.href, document.title]", returnByValue: true });
      // a file that it asks for since what was done there last is known then, too
      await files.known();
      return said;
    });
    [url, title] = (answer["result"] as { value: [string, string] }).value;
  };
  const is = ({ targetInfo }: Record<string, unknown>): void => {
    const info = targetInfo as { targetId: string; url: string; title: string };
    if (info.targetId !== targetId || (info.url === url && info.title === title)) return;
    if (info.url !== url) soon();
    ({ url, title } = info);
    changed();
  };
  // the browser tells of each change of the page's address (setDiscoverTargets), whoever made it: an agent's own
  // DevTools Protocol connection, or the page itself
  offs.push(pipe.on("Target.targetInfoChanged", is));
  /** What it does not tell by itself: another title than the page came with, and what there is before the page and after it. */
  const asks = (): void => {
    void pipe.call("Target.getTargetInfo", { targetId }).then(is, () => undefined);
    void call("Page.getNavigationHistory").then((history) => {
      const before = way();
      past = history as typeof past;
      const now = way();
      if (now.back !== before.back || now.forward !== before.forward) changed();
    }, () => undefined);
  };
  let later: ReturnType<typeof setTimeout> | undefined;
  const soon = (): void => {
    later ??= setTimeout(() => { later = undefined; asks(); }, ASK_MS);
  };
  offs.push(() => clearTimeout(later));
  const loads = (now: boolean) => ({ frameId }: Record<string, unknown>): void => {
    if (frameId !== targetId) return;
    loading = now;
    changed();
    if (now) return;
    asks();
    // an empty one paints nothing
    if (document && !scrolled) paints();
  };
  offs.push(
    pipe.on("Page.frameNavigated", ({ frame, type }) => {
      const { id, loaderId } = frame as { id: string; loaderId: string };
      if (id !== targetId) return;
      for (const over of under) over(false);
      [former, document, until] = [document, loaderId, Date.now() + STILL_MS];
      files.comes(document);
      changed();
      scrolled = undefined;
      rests();
      // one that Chrome had kept is there as it was, and nothing more is told of it
      if (type === "BackForwardCacheRestore") paints();
    }, sessionId),
    pipe.on("Page.javascriptDialogOpening", (params) => {
      const dialog = dialogOf(params);
      // Of what the page wrote into the field of a prompt only so much is told. All of it goes back where nobody changed it; Chrome would give nothing
      dialogs.opens(targetId, dialog, (accept, text = dialog.value) => call("Page.handleJavaScriptDialog", { accept, ...(text !== undefined && { promptText: text === dialog.value ? params["defaultPrompt"] : text }) }, Infinity));
    }, sessionId),
    pipe.on("Page.javascriptDialogClosed", () => dialogs.closes(targetId), sessionId),
    pipe.on("Page.frameStartedLoading", loads(true), sessionId), pipe.on("Page.frameStoppedLoading", loads(false), sessionId),
    pipe.on("Page.navigatedWithinDocument", ({ frameId }) => { if (frameId === targetId) soon(); }, sessionId),
    pipe.on("Page.frameRequestedNavigation", ({ disposition }) => { if (disposition === "newTab" || disposition === "newWindow") onAsk(); }, sessionId),
  );
  let last = "";
  /** its newest picture, in front or not, where it was then, and the document it is of */
  let drawn: ControlFrame | undefined, at = "", of = "";
  /** the document before, and until when Chrome may draw that one still */
  let former = "", until = 0;
  /** how long the page is to rest before it is taken as it is: longer each time that has shown nothing new */
  let patience = REST_MS;
  const show = (data: string, its = document, { width, height }: { width: number; height: number } = view): void => {
    if (data === last && its === of) return;
    last = data;
    patience = REST_MS;
    drawn = { data: `data:image/jpeg;base64,${data}`, width, height };
    [at, of] = [its === document ? url : at, its];
    if (front) onFrame(drawn, at, of);
    soon();
  };
  /** Whether a picture is of the size a window gave the page: as that changes, and as a tool takes a picture of its own, others come between. */
  const fits = (data: string): boolean => view === OWN_VIEW || isOf(data, view);
  /** how many in a row were not, though the page has long had that size */
  let astray = 0;
  /** the frames that wait for their acknowledgement, and whether Chrome may have dropped what it drew after them */
  let waiting = 0;
  let crowded = false;
  /** the acknowledgements of those that came while another one stood in front: without them Chrome draws no fourth */
  const owed: (() => void)[] = [];
  let rest: ReturnType<typeof setTimeout> | undefined;
  /** where the page was scrolled to in its last frame, at first to its top: undefined until there is something to see of it, as it answers nothing before */
  let scrolled: { x: number; y: number } | undefined;
  /**
   * What Chrome dropped of a page that rests by now never comes by itself: shows the page as it is, unless a frame comes
   * first. The screencast runs on: stopped as another page comes, it does not start again.
   */
  const catchUp = (): void => {
    crowded = false;
    const before = last;
    let had = view, its = document;
    patience = Math.min(2 * patience, MOST_REST_MS);
    void taken(() => { [had, its] = [view, document]; return FRAME; }).then(({ data }) => {
      if (had !== view || its !== document) return;
      astray = fits(data) ? 0 : astray + 1;
      if (!astray) { if (last === before) show(data); return; }
      // a Chrome that took it and yet draws the page no sharper
      if (astray > 1 && view.sharpness > 1) plain();
      crowded = true;
      rests();
    }, () => { if (!gone.signal.aborted) rests(); });
  };
  const rests = (): void => {
    clearTimeout(rest);
    // its only frame may have been taken for one of the page before
    if ((crowded || of !== document) && front && scrolled) rest = setTimeout(catchUp, patience);
  };
  /**
   * There is something to see of the page. Chrome may lose the only frame of one that is there at once: it is taken as it is
   * unless one comes. A busy PC takes a while for that, so it has longer where there is a picture and none was dropped.
   */
  const paints = (): void => {
    scrolled ??= { x: 0, y: 0 };
    clearTimeout(rest);
    if (front) rest = setTimeout(catchUp, drawn && !crowded ? 2 * REST_MS : REST_MS);
  };
  /** so long what stood in front before may still be seen */
  let late: ReturnType<typeof setTimeout> | undefined;
  offs.push(() => { clearTimeout(rest); clearTimeout(late); });
  offs.push(pipe.on("Page.screencastFrame", (params) => {
    const data = params["data"] as string;
    const metadata = params["metadata"] as Record<"deviceWidth" | "deviceHeight" | "scrollOffsetX" | "scrollOffsetY" | "timestamp", number>;
    const its = metadata.timestamp * 1_000 < until ? former : document;
    // one of the page before says nothing of this one, nor an empty one
    if (scrolled || !document) scrolled = { x: metadata.scrollOffsetX, y: metadata.scrollOffsetY };
    waiting += 1;
    // frames that show nothing new take their places too; a busy server may never see three wait at once
    crowded ||= waiting === FRAMES_AHEAD || (waiting > 1 && data !== last);
    if (view === OWN_VIEW) show(data, its, { width: metadata.deviceWidth, height: metadata.deviceHeight });
    else if (fits(data)) show(data, its);
    const acknowledge = (): void => {
      waiting -= 1;
      ask("Page.screencastFrameAck", { sessionId: params["sessionId"] });
    };
    setTimeout(() => { if (front) acknowledge(); else owed.push(acknowledge); }, FRAME_GAP_MS);
    rests();
  }, sessionId));
  /** the agent's own sessions on the page itself, and not on a frame or a worker of it */
  const tools = new Set<string>();
  /** Where the page is scrolled to by now. It does not say while another one is on its way. */
  const place = (): Promise<{ x: number; y: number }> => Promise.race([
    call("Page.getLayoutMetrics").then(({ cssVisualViewport }) => { const { pageX: x, pageY: y } = cssVisualViewport as { pageX: number; pageY: number }; return { x, y }; }),
    new Promise<{ x: number; y: number }>((resolve) => { setTimeout(() => resolve(scrolled ?? { x: 0, y: 0 }), SAYS_MS); }),
  ]);
  /** A picture as an agent asks for it, of one pixel to each of the page's where a window has it sharper: what it sees there is where it clicks. */
  const seen = (params: Record<string, unknown>, waits?: boolean) => taken(async () => {
    const { width, height, sharpness } = view;
    if (sharpness === 1) return params;
    const clip = params["clip"] as Record<string, unknown> | undefined ?? { ...await place(), width, height };
    return { ...params, clip: { ...clip, scale: (typeof clip["scale"] === "number" ? clip["scale"] : 1) / sharpness } };
  }, waits);
  const wire: PageWire = {
    targetId,
    attach: (begins) => new Promise((resolve, reject) => {
      pipe.forward("Target.attachToTarget", { targetId, flatten: true }, undefined, (reply) => {
        if ("error" in reply) return reject(new Error(reply.error.message));
        const session = reply.result["sessionId"] as string;
        tools.add(session);
        resolve((async () => begins(session))());
      }, CALL_WAIT_MS);
    }),
    detach: (session) => {
      tools.delete(session);
      void pipe.call("Target.detachFromTarget", { sessionId: session }).catch(() => undefined);
      // a session that had set the view's size takes this server's with it as it ends
      void inTurn(setView);
    },
    forward: (method, params, session, answer) => {
      if (files.passes(method, params) || method === "Page.navigate") onAct();
      // while a window shows the page it has that one's size, whatever a tool sets
      if (wanted !== OWN_VIEW && (method === "Emulation.setDeviceMetricsOverride" || method === "Emulation.clearDeviceMetricsOverride")) {
        answer({ result: {} });
        return () => undefined;
      }
      const answers = method === "Page.handleJavaScriptDialog";
      if (!answers && (method !== "Page.captureScreenshot" || !tools.has(session))) return pipe.forward(method, inDots(method, params, dots()), session, answer);
      // heard to its end though nobody waits for it any more
      let waits = true;
      const hear = (reply: CdpReply): void => { if (waits) answer(reply); };
      if (answers) {
        const over = dialogs.answering(targetId);
        if (over) pipe.forward(method, params, session, (reply) => { over("result" in reply); hear(reply); }, Infinity);
        // in Chrome's own words
        else hear({ error: { code: -32602, message: "No dialog is showing" } });
      // one on the tool's own session leaves the page no size but Chrome's own, one on this server's leaves it the window's
      } else if (wanted === OWN_VIEW) pipe.forward(method, params, session, (reply) => {
        hear(reply);
        if (view !== OWN_VIEW) void inTurn(setView);
      });
      else void seen(params, true).then(({ data }) => hear({ result: { data } }), ({ message }: Error) => hear({ error: { code: -32000, message } }));
      return () => { waits = false; };
    },
    stopLoading: () => ask("Page.stopLoading"),
    listen: (listener) => pipe.tap(listener),
    version: () => pipe.call("Browser.getVersion"),
    info: async () => (await pipe.call("Target.getTargetInfo", { targetId }))["targetInfo"] as Record<string, unknown>,
  };
  const sized = async (next: PageView): Promise<void> => {
    if ((next === OWN_VIEW) === (wanted === OWN_VIEW) && next.width === wanted.width && next.height === wanted.height && next.sharpness === wanted.sharpness) return;
    wanted = next;
    // Chrome may draw nothing for it, or stop at a size on the way to it
    crowded = true;
    patience = REST_MS;
    rests();
    const { done } = await inTurn(() => setView(next));
    await done;
  };
  // all of it before it runs, for which whoever opened it stands still: it has its size and is heard from its first script on
  const begins = [call("Emulation.setFocusEmulationEnabled", { enabled: true })];
  setView();
  begins.push(call("Page.startScreencast", FRAME));
  // it may be closed before it runs
  for (const one of begins) one.catch(() => undefined);
  /** what is to be over before it runs */
  const waits: Promise<unknown>[] = [];
  let begun = false;
  return {
    targetId,
    wire,
    waitsFor(ready) {
      if (!begun) waits.push(ready);
      return !begun;
    },
    async runs() {
      const run = (): Promise<unknown> => call("Runtime.runIfWaitingForDebugger");
      if (waits.length > 0) {
        // Chrome answers nobody in a window apart before its page has come, which may ask something at once: it goes there, and stands still before its first script
        if (apart) {
          const comes = run();
          ask("Page.waitForDebugger");
          await comes.catch(() => undefined);
        }
        // each tool adds to these as it gets its session there
        await inTime((async () => { for (const ready of waits) await ready; })(), SETS_UP_MS).catch(() => undefined);
      }
      begun = true;
      await Promise.all([...begins, run()]);
    },
    url: () => url,
    title: () => title,
    document: () => document,
    way,
    size: () => ({ width: view.width, height: view.height }),
    view: sized,
    shows(next) {
      front = true;
      ask("Page.bringToFront");
      for (const acknowledge of owed.splice(0)) acknowledge();
      // what it looked like, until it is drawn anew: Chrome draws nothing of one that rests. Most that are new have a picture in less than a moment
      if (drawn) onFrame(drawn, at, of); else late = setTimeout(() => { if (!drawn) onFrame(null); }, REST_MS);
      crowded = true;
      patience = REST_MS;
      rests();
      void sized(next);
    },
    hides() {
      front = false;
      clearTimeout(rest);
      clearTimeout(late);
    },
    stands(still) {
      if (still) for (const over of under) over(true);
      else {
        // what it had drawn before may not have been shown
        crowded = true;
        patience = REST_MS;
        rests();
      }
    },
    ends() {
      for (const off of offs) off();
      for (const over of under) over(false);
      dialogs.closes(targetId);
      gone.abort(new Error("the window closed"));
      const over = shut(pipe, came);
      pipe.leave(sessionId);
      return over;
    },
    async input(calls, waitMs) {
      if (dialogs.first()) throw new DialogOpen();
      for (const given of calls) if (files.passes(...given)) onAct();
      await Promise.all(calls.map(([method, params]) => does(method, inDots(method, params, dots()), waitMs)));
    },
    async go(to) {
      onAct();
      if (typeof to === "object") return does("Page.navigate", { url: to.url });
      if (to === "reload") return does("Page.reload");
      const entryId = beside(to === "back" ? -1 : 1);
      if (entryId !== undefined) await does("Page.navigateToHistoryEntry", { entryId });
    },
    look,
    async navigate(to, given) {
      onAct();
      const signal = given ? AbortSignal.any([given, gone.signal]) : gone.signal, load = loaded(pipe, sessionId, signal);
      // the person took the page: the load is stopped, and its answer (a slow server's headers) is not waited for
      const stopped = new Promise<never>((_, reject) => {
        const stop = (): void => { ask("Page.stopLoading"); reject(new Error("the wait for the page was stopped")); };
        if (signal.aborted) stop();
        else signal.addEventListener("abort", stop, { once: true });
      });
      stopped.catch(() => undefined);
      await said(async () => {
        const answer = await Promise.race([call("Page.navigate", { url: to }), stopped]);
        if (typeof answer["errorText"] === "string" && answer["errorText"] !== "") {
          await look().catch(() => undefined);
          throw answer["isDownload"] === true ? new IsFile() : new Error(answer["errorText"]);
        }
        // a change of the address within the same document fires no load
        if (answer["loaderId"] !== undefined) await load.promise;
        await look();
      }).finally(() => load.stop());
    },
    async evaluate(script) {
      const answer = await said(() => call("Runtime.evaluate", { expression: script, returnByValue: true, awaitPromise: true }));
      if (answer["exceptionDetails"] !== undefined) throw new Error("the page's script failed");
      return (answer["result"] as { value?: unknown }).value;
    },
    screenshot: () => seen({ format: "png" }),
    opened: () => said(() => openField(frames, view)),
    file: () => files.asked(),
    gives: (id, paths, gone) => files.gives(id, paths, document, gone),
    close: onClose,
  };
}

/** A page of the running browser for one control, with the windows that it opens; `released` is told once it is closed. */
async function openTab(running: Running, { onFrame, onChange, onWindow, onExit }: PageEvents, fresh: boolean, mac: boolean, released: () => void): Promise<ControlledPage> {
  const { pipe } = running;
  const offs: (() => void)[] = [];
  const pages = new Map<string, Driven>(), known = new Set<string>();
  let context: string | undefined;
  let screenId: string | undefined;
  let spot = 1;
  while (running.spots?.has(spot)) spot += 1;
  running.spots?.add(spot);
  let closed = false;
  const exit = (): void => { if (!closed) onExit(); };
  const teardown = (): void => {
    if (closed) return;
    closed = true;
    running.exits.delete(exit);
    for (const off of offs) off();
    const ends = (method: string, params: Record<string, unknown>) => pipe.call(method, params).catch(() => undefined);
    const windows = [...pages.values()].reverse().map((page) => page.ends());
    if (context !== undefined) windows.push(ends("Target.disposeBrowserContext", { browserContextId: context }));
    void Promise.all(windows).then(() => screenId === undefined ? undefined : ends("Emulation.removeScreen", { screenId })).then(() => running.spots?.delete(spot));
  };
  const close = (): void => {
    if (closed) return;
    teardown();
    released();
  };
  try {
    if (fresh) {
      context = (await pipe.call("Target.createBrowserContext"))["browserContextId"] as string;
      await running.downloads.takes(context).catch(() => undefined);
    }
    // one without a screen of its own, as before Chrome 141, is a tab
    const at = { left: spot * CONTROL_VIEWPORT.width, top: 0, ...CONTROL_VIEWPORT };
    screenId = running.spots === null ? undefined : await pipe.call("Emulation.addScreen", at).then(({ screenInfo }) => (screenInfo as { id: string }).id, () => undefined);
    const came = await running.make({ url: "about:blank", ...(screenId === undefined ? {} : { newWindow: true, ...at }), ...(context === undefined ? {} : { browserContextId: context }) });
    const dialogs = new Dialogs((open) => {
      if (closed) return;
      for (const window of pages.values()) window.stands(open);
      onChange?.();
    });
    const common: Common = { screen: screenId, ratio: 1, sharp: screenId !== undefined, dialogs };
    /** how large the one in front is to be */
    let view = OWN_VIEW;
    /** the files that it began to save since somebody did something there */
    let saves = 0;
    const notes = new Notes(() => onChange?.());
    const tab: Tab = {
      known, asked: -Infinity, context,
      begins: () => ++saves,
      notes: (note) => notes.tells(note),
      takes(window) {
        if (pages.size > MOST_WINDOWS) {
          notes.tells({ kind: "windows", most: MOST_WINDOWS });
          return void shut(pipe, window);
        }
        const opened = keeps(window, () => goes(window.targetId));
        onWindow?.(opened);
        // before it comes in front, for which Chrome takes some milliseconds: one that was opened with Ctrl is on its way already. It may be closed before it runs
        opened.runs().catch(() => undefined);
        turns();
      },
    };
    const keeps = (page: Came, onClose: () => void): Driven => {
      known.add(page.targetId);
      const driven = drive(pipe, page, common, view, mac, {
        onFrame, onChange, onClose, onAsk: () => { tab.asked = Date.now(); }, onDownload: (params) => running.downloads.begins(params, tab), onAct: () => { saves = 0; notes.acts(); },
      });
      pages.set(page.targetId, driven);
      return driven;
    };
    const main = keeps(came, close);
    let shown = main;
    /** The newest one stands in front. */
    const turns = (): void => {
      const next = [...pages.values()].at(-1)!;
      if (next === shown) return;
      shown.hides();
      shown = next;
      next.shows(view);
      onChange?.();
    };
    /** A window is closed: by itself, by whoever has the page, or as it crashed. */
    const goes = (targetId: string): void => {
      const window = pages.get(targetId);
      if (window === undefined) return;
      // there is no page left to drive
      if (window === main) return exit();
      pages.delete(targetId);
      void window.ends();
      // what it opened last may still come
      setTimeout(() => known.delete(targetId), ASKED_MS);
      turns();
    };
    const ended = ({ targetId }: Record<string, unknown>): void => goes(targetId as string);
    offs.push(pipe.on("Target.targetDestroyed", ended), pipe.on("Target.targetCrashed", ended));
    running.tabs.add(tab);
    offs.push(() => running.tabs.delete(tab));
    await main.runs();
    running.exits.add(exit);
    const page: ControlledPage = {
      ...main,
      windows: () => [...pages.values()].slice(1),
      front: () => shown === main ? page : shown,
      dialog: () => dialogs.first(),
      answer: (...given) => inTime(dialogs.answer(...given), CALL_WAIT_MS),
      // the name of each begins with the next number
      file: () => [...pages.values()].flatMap((one) => one.file() ?? []).sort((one, other) => parseInt(one.id) - parseInt(other.id))[0],
      gives: async (file, ...what) => await [...pages.values()].find((one) => one.file()?.id === file)?.gives(file, ...what) ?? false,
      isSaving: () => running.downloads.saves(tab),
      note: () => notes.last(),
      reads: (note) => notes.reads(note),
      view(given) {
        view = given === null ? OWN_VIEW : { ...given, sharpness: Math.min(given.sharpness, Math.sqrt(MOST_DOTS / (given.width * given.height))) };
        return shown.view(view);
      },
    };
    return page;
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
  /** what the one before forgot as it closed, for the next one */
  private forgotten: Cookie[] = [];

  constructor(
    private readonly profile: string,
    /** whose Chrome has screens of a whole number of dots to a pixel alone */
    private readonly mac = process.platform === "darwin",
    /** the folder that its pages save into */
    private readonly saves = downloadsFolder(),
  ) {}

  private running(): Promise<Running> {
    if (this.current === null) {
      const starting = this.previous.then(() => startBrowser(this.profile, this.saves, () => { this.pages += 1; return () => this.release(); }, this.forgotten));
      this.current = starting;
      // from here on it knows better: a sign-in that ended there does not come back, though it crashes
      void starting.then(() => { this.forgotten = []; }, () => undefined);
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
    this.previous = closing.then(async (running) => {
      this.forgotten = await running.passing();
      running.close();
      await running.gone;
    }, () => undefined);
  }

  readonly openPage: OpenPage = async (events, options) => {
    this.pages += 1;
    try {
      return await openTab(await this.running(), events, options?.fresh === true, this.mac, () => this.release());
    } catch (error) {
      this.release();
      throw error;
    }
  };
}
