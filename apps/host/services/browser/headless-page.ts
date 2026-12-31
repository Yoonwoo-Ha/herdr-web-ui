/**
 * The agent's browser: a Chrome this server runs on this PC (AgentBrowser), with the pages that the controls of agents
 * drive (controlled-page.ts). The server speaks the Chrome DevTools Protocol to it over the pipe Chrome opens on its
 * file descriptors 3 and 4 (`--remote-debugging-pipe`), so no port is opened that another program on this PC could
 * reach.
 *
 * The browser keeps one profile, the agent profile, in a folder of Ovis's state (AGENT_BROWSER_DIR), never the PC
 * user's own browser profile, and does not take over their account of this PC there: what an agent signs in to stays
 * signed in for the next control. A control may ask for a fresh profile instead: its page then opens in a browser
 * context of its own (`Target.createBrowserContext`), empty, kept in memory and gone with the control. The browser runs
 * while a control has a page in it, and is asked to close over that pipe (`Browser.close`, so it writes its profile out
 * and takes its lock off it) once the last one ends. The next one is given again what sites had given that one until it
 * closes, as many do with a sign-in: Chrome forgets it then, and nobody but this server closed that browser. It is kept
 * in this server's memory alone.
 *
 * It may have windows, on a screen that nobody sees (virtual-screen.ts): some sites refuse a headless one, by the name that it gives itself.
 * Nothing else is another there, nor hidden: a site is told as before that the browser is driven. A page works as in a headless one.
 *
 * Else each page has a headless screen of its own in Chrome, with its windows, which is made as sharp as the one that a person sees it on.
 *
 * Chrome's sandbox stays on. Where it cannot start (a container, a distribution that restricts user namespaces), the
 * control is refused unless the person running Ovis set OVIS_BROWSER_NO_SANDBOX=1.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { CONTROL_VIEWPORT } from "../../../../packages/protocol/browser-control.ts";
import { BROWSER_NAMES } from "../../../../packages/protocol/browser-panel.ts";
import { libraryHint, missingLibraries, sandboxHint } from "./chrome-diagnostics.ts";
import { type Cdp, overPipe } from "./chrome-cdp.ts";
import { type Browser, type Came, comes, type Made, NotStarted, type OpenPage, openTab, type Screen, type Tab } from "./controlled-page.ts";
import { Downloads, downloadsFolder } from "./page-downloads.ts";
import { SCREEN_RATIO, type VirtualScreen } from "./virtual-screen.ts";

/** The agent profile's folder, in Ovis's state folder. */
export const AGENT_BROWSER_DIR = "agent-browser";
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
    const found = Bun.which(name, env["PATH"] === undefined ? undefined : { PATH: env["PATH"] });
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

/**
 * What is off in it, by the one switch for that: of several only the last one counts. Each page has a window (openTab), and nobody
 * sees the buttons and the menu for which Chrome runs a page of its own in each. Edge takes over the account of the computer by
 * itself: it signs a new profile in with that, has one without an account use it at the sites of Microsoft, and on Linux asks for it
 * even then. No other browser knows those names.
 */
const OFF = ["WebUIReloadButton", "WebUIOmniboxPopup", "msImplicitSignin", "msAutoToggleAADPrtSSOForNonAADProfile", "msAutoToggleMSAPrtSSOForNonMSAProfile", "msEnableAADSignInOnLinux"];

/** Which of them a program is, by the name of its file or of the one that a link leads to, which the link's may say nothing of. */
function kindOf(program: string): keyof typeof BROWSER_NAMES | undefined {
  let file = program;
  try { file = realpathSync(program); } catch { /* as it is named */ }
  const files = `${basename(program)} ${basename(file)}`.toLowerCase();
  return (Object.keys(BROWSER_NAMES) as (keyof typeof BROWSER_NAMES)[]).find((one) => files.includes(one));
}
/** As people know it; one of another name by that of its file. */
const nameOf = (program: string): string => { const kind = kindOf(program); return kind ? BROWSER_NAMES[kind] : basename(program); };

/**
 * The folder of its profile: the one that all of them share, but for Edge, and for each of them where Edge has had that. It may stand
 * signed in there with that account, from before this was off: so that one stays as it is, and nobody uses it any more. Whoever has
 * begun one of its own stays there, also once the other is deleted.
 */
function folderOf(program: string, shared: string): string {
  const name = kindOf(program) ?? "chrome", own = `${shared}-${name}`;
  if (name === "edge" || existsSync(own)) return own;
  // in what a browser keeps of itself there, Edge has a part of that name
  try { if ("edge" in (JSON.parse(readFileSync(join(shared, "Local State"), "utf8")) as object)) return own; } catch { /* none has run there */ }
  return shared;
}
/** In such a folder, that somebody has read that they have to sign in to sites once more. */
const READ = "ovis-read";

/** The agent's browser while it runs. */
interface Running extends Browser {
  readonly gone: Promise<void>;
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

/** Whether a browser runs on that profile, on this PC or, as far as anybody here can tell, on another one. */
function isHeld(profile: string): boolean {
  const lock = linkIn(profile, PROFILE_LOCK), pid = Number(lock?.slice(lock.lastIndexOf("-") + 1));
  if (lock === null) return false;
  if (lock !== lockOf(pid)) return true;
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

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

/** The headless screen of a page. It can be sharper than one dot to a pixel from Chrome 147 on. */
class OwnScreen implements Screen {
  ratio = 1;
  sharp: boolean;

  constructor(private readonly cdp: Cdp, private readonly id: string | undefined, private readonly mac: boolean) { this.sharp = id !== undefined; }

  /**
   * It is as sharp, or on a Mac, where that is a whole number, sharper, and the page shown smaller on it. Shown larger than it is,
   * on a screen less sharp, it is as sharp too, but Chrome takes the mouse to be further down then while words are marked, and
   * scrolls there by itself.
   */
  shows(sharpness: number, fails: () => void): void {
    const before = this.ratio, ratio = this.ratio = this.mac ? Math.ceil(sharpness) : Math.max(1, sharpness);
    if (ratio !== before) void this.cdp.call("Emulation.updateScreen", { screenId: this.id, width: Math.round(CONTROL_VIEWPORT.width * ratio), height: Math.round(CONTROL_VIEWPORT.height * ratio), devicePixelRatio: ratio }).catch(() => { this.ratio = 1; fails(); });
  }
}

/**
 * What a page asks for by a prompt of Chrome's own, which stands on a screen that nobody sees: the page would wait for good. It hears no at
 * once, as from a headless one. What Chrome gives without a prompt, as to write to the clipboard, stays as it is.
 */
const PROMPTS = [
  ...["notifications", "geolocation", "camera", "microphone", "midi", "clipboard-read", "local-fonts", "window-management", "idle-detection", "local-network-access"].map((name) => ({ name })),
  { name: "midi", sysex: true },
];

/** The screen of a page in a window: one for all of them, of which each has its pictures as sharp as it is asked, up to its dots. */
const WINDOW_SCREEN: Screen = { sharp: true, ratio: SCREEN_RATIO, shows() { /* the pictures alone are another size */ } };

/** No page prints in a window: what asks for a printer would stand on a screen that nobody sees, and the page still behind it for good. A headless one prints nothing either. */
function printsNothing(profile: string): void {
  const folder = join(profile, "Default"), file = join(folder, "Preferences");
  let all: Record<string, unknown> = {};
  try { all = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>; } catch (error) {
    // one that cannot be read is Chrome's to put right
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return;
  }
  const printing = all["printing"] as Record<string, unknown> | undefined;
  if (printing?.["enabled"] === false) return;
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  // whole or not at all: the sign-ins of the profile hang on it
  writeFileSync(`${file}.ovis`, JSON.stringify({ ...all, printing: { ...printing, enabled: false } }), { mode: 0o600 });
  renameSync(`${file}.ovis`, file);
}

/** Has a screen for a browser with windows on that profile, or none: then it is headless. */
type Shows = (profile: string) => Promise<VirtualScreen | null>;

/** The browser `chrome` on its profile, in the folder `shared` or beside that, with those `cookies` in it. Its pages save into the folder `saves`, and `holds` keeps it for as long as one is under way there. */
async function startBrowser(chrome: string, shared: string, mac: boolean, saves: string, holds: () => () => void, cookies: readonly Cookie[], shows: Shows | null): Promise<Running> {
  const profile = folderOf(chrome, shared), read = join(profile, READ);
  // the profile holds the agent's sign-ins: this user's alone, a folder made by an earlier release or by hand included
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(profile, 0o700);
  // where another browser runs on that profile this one ends as it starts, and touches neither that one's screen nor what it has written
  const screen = isHeld(profile) ? null : await shows?.(profile) ?? null, windowed = screen !== null;
  try { if (windowed) printsNothing(profile); } catch (error) { screen?.close(); throw error; }
  const args = [
    // a headless one draws WebGL that way by itself, and one with windows none at all
    ...(windowed ? ["--ozone-platform=x11", "--use-angle=swiftshader-webgl", `--force-device-scale-factor=${SCREEN_RATIO}`] : ["--headless=new"]),
    "--remote-debugging-pipe", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--disable-background-networking", "--disable-sync", "--disable-component-update", "--mute-audio",
    // every agent's page stays a page in front, whatever windows it opens: none of its input or drawing is held back
    "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--disable-background-timer-throttling",
    `--disable-features=${OFF.join(",")}`,
    `--window-size=${CONTROL_VIEWPORT.width},${CONTROL_VIEWPORT.height}`,
    // On Linux Chrome asks the desktop keyring for the key it locks cookies with, and starts no request until it has an
    // answer: a keyring that is locked, or that no one can unlock on a PC with no screen, held every page at about:blank
    // with each read and load timing out. The key is then Chrome's own, and the profile folder (0700) is what guards it.
    ...(process.platform === "linux" ? ["--password-store=basic"] : []),
    ...(process.env["OVIS_BROWSER_NO_SANDBOX"] === "1" ? ["--no-sandbox"] : []),
    "about:blank",
  ];
  // by the bus of their desktop it would reach the person there
  const child: ChildProcess = spawn(chrome, args, { env: screen ? { ...surroundings(), ...screen.env, WAYLAND_DISPLAY: undefined, DBUS_SESSION_BUS_ADDRESS: "disabled:" } : surroundings(), stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
  // a process that could not be started reports `error` and may never report `exit`
  let failed: (Error & { code?: string }) | undefined;
  let code: number | null | undefined;
  const gone = new Promise<void>((resolve) => { child.once("exit", (exitCode) => { code = exitCode; resolve(); }); child.once("error", (error) => { failed = error; resolve(); }); });
  if (screen) void gone.then(() => { screen.close(); });
  const [output, input] = [child.stdio[3], child.stdio[4]];
  if (output === null || output === undefined || input === null || input === undefined) {
    await gone;
    throw new Error(`the browser could not be started (${failed?.code ?? "no pipe"})`, { cause: failed });
  }
  let said = "";
  child.stderr?.setEncoding("utf8");
  // why it cannot start stands first; at length where in itself that was follows
  child.stderr?.on("data", (chunk: string) => { said = (said + chunk).slice(0, 4_000); });
  const saidAll = new Promise<void>((resolve) => { if (child.stderr) child.stderr.once("end", () => resolve()); else resolve(); });
  const cdp = overPipe(output as Writable, input as Readable);
  const exits = new Set<() => void>();
  /** the spots beside its own screen where a page's is, or null where it has none for them */
  let spots: Set<number> | null = new Set();
  const tabs = new Set<Tab>(), downloads = new Downloads(cdp, saves, holds);
  /** the pages that came and nobody has yet, and those that are being made here: only the answer to that says which they are */
  const came = new Map<string, Came>(), making = new Set<Promise<Came>>();
  const make = (params: Record<string, unknown>): Promise<Came> => {
    const made = cdp.call("Target.createTarget", params).then(({ targetId }) => {
      const page = came.get(targetId as string);
      if (!page) throw new Error("the browser gave no session on its page");
      came.delete(page.targetId);
      return page;
    }).finally(() => { making.delete(made); });
    making.add(made);
    return made;
  };
  /** no page asks for what nobody would see */
  const quiet = async (context?: string): Promise<void> => {
    if (windowed) await Promise.all(PROMPTS.map((permission) => cdp.call("Browser.setPermission", { permission, setting: "denied", ...context !== undefined && { browserContextId: context } }).catch(() => undefined)));
  };
  const opened = (page: Came): void => { if (came.delete(page.targetId)) comes({ cdp, tabs }, page); };
  let closing = false;
  let ended = false;
  void gone.then(() => {
    ended = true;
    cdp.end(new Error("the browser ended"));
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
    void cdp.call("Browser.close").catch(() => undefined);
    const killer = setTimeout(() => child.kill("SIGKILL"), CLOSE_WAIT_MS);
    killer.unref();
    void gone.then(() => clearTimeout(killer));
  };
  try {
    // its answer, or null from a browser that ended before it gave one: its end is what refuses the call
    const started = await cdp.call("Target.getTargets").catch((error: unknown) => { if (ended) return null; throw error; });
    if (started === null) {
      // what it said last may still be on its way when its end is heard
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, LAST_WORDS_MS);
        void saidAll.then(() => { clearTimeout(timer); resolve(); });
      });
      if (/No usable sandbox|Failed to move to new namespace/.test(said)) throw new Error(sandboxHint());
      const missing = missingLibraries(said);
      if (missing.length) throw new Error(libraryHint(missing));
      // By that code Chrome left the profile to the browser that has it. Its own lock, had it written one, went as it
      // ended (clearLock): the lock on the profile is that browser's. Without the code a lock there says nothing: one
      // a browser of this PC left behind gives way to the next start, and is still there if that start failed first
      const theirs = code === PROFILE_IN_USE ? linkIn(profile, PROFILE_LOCK) : null;
      throw new Error(theirs === null ? `the browser ended as it started. It said: ${said.trim().slice(0, 500)}` : `another browser has the agent profile (its lock ${join(profile, PROFILE_LOCK)} reads ${theirs})`);
    }
    // each by itself: one that it does not take keeps out no other
    await Promise.all(cookies.map((cookie) => cdp.call("Storage.setCookies", { cookies: [cookie] }).catch(() => undefined)));
    await cdp.call("Target.setDiscoverTargets", { discover: true });
    /** the pages that were there before */
    const old: { targetId: string; url: string }[] = [];
    // each page waits as it comes until it has a session here: one whose first script asks something (`alert`) would never answer to it
    cdp.on("Target.attachedToTarget", ({ sessionId, targetInfo, waitingForDebugger }) => {
      const { targetId, url, openerId, canAccessOpener } = targetInfo as { targetId: string; url: string; openerId?: string; canAccessOpener?: boolean }, page = { targetId, sessionId: sessionId as string, openerId, apart: !canAccessOpener };
      if (waitingForDebugger !== true) return void old.push({ targetId, url });
      came.set(targetId, page);
      if (openerId !== undefined || making.size === 0) opened(page);
      else void Promise.allSettled([...making]).then(() => opened(page));
    });
    await cdp.call("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "page" }] });
    // some browsers (Brave) bring back what was open in them last, more with each start, and nobody asked for that: one empty page stays
    const [, ...back] = old.sort((a, b) => Number(b.url === "about:blank") - Number(a.url === "about:blank"));
    for (const { targetId } of back) void cdp.call("Target.closeTarget", { targetId }).catch(() => undefined);
    cdp.on("Browser.downloadWillBegin", (params) => downloads.begins(params, [...tabs].find(({ known }) => known.has(params["frameId"] as string))));
    await downloads.takes().catch(() => undefined);
    await quiet();
    // a headless shell leaves an agent's picture of a page unanswered that is on another screen than its first
    if (windowed) spots = null;
    else if (String((await cdp.call("Browser.getVersion"))["product"]).startsWith("Headless")) spots = null;
  } catch (error) {
    close();
    await gone;
    throw error;
  }
  const passing = (): Promise<Cookie[]> => cdp.call("Storage.getCookies", {}, undefined, CLOSE_WAIT_MS).then(({ cookies: all }) => (all as Cookie[]).filter(({ session }) => session)).catch(() => []);
  const makes = async (fresh: boolean): Promise<Made> => {
    let context: string | undefined;
    let screenId: string | undefined;
    let spot = 1;
    while (spots?.has(spot)) spot += 1;
    spots?.add(spot);
    const ends = (method: string, params: Record<string, unknown>) => cdp.call(method, params).catch(() => undefined);
    const leaves = (windows: readonly Promise<unknown>[]): void => {
      const all = context === undefined ? windows : [...windows, ends("Target.disposeBrowserContext", { browserContextId: context })];
      void Promise.all(all).then(() => screenId === undefined ? undefined : ends("Emulation.removeScreen", { screenId })).then(() => spots?.delete(spot));
    };
    try {
      if (fresh) {
        context = (await cdp.call("Target.createBrowserContext"))["browserContextId"] as string;
        await downloads.takes(context).catch(() => undefined);
        await quiet(context);
      }
      // one without a screen of its own, as before Chrome 141, is a tab
      const at = { left: spot * CONTROL_VIEWPORT.width, top: 0, ...CONTROL_VIEWPORT };
      screenId = spots === null ? undefined : await cdp.call("Emulation.addScreen", at).then(({ screenInfo }) => (screenInfo as { id: string }).id, () => undefined);
      const page = await make({ url: "about:blank", ...(windowed ? { newWindow: true, ...CONTROL_VIEWPORT } : screenId === undefined ? {} : { newWindow: true, ...at }), ...(context === undefined ? {} : { browserContextId: context }) });
      return { page, screen: windowed ? { ...WINDOW_SCREEN } : new OwnScreen(cdp, screenId, mac), context, leaves };
    } catch (error) {
      leaves([]);
      throw error;
    }
  };
  const running: Running = { cdp, mac, ...windowed && { windowed }, gone, exits, tabs, downloads, makes, passing, close };
  // somebody may have signed in to sites in the one before
  if (profile !== shared && existsSync(join(shared, "Local State")) && !existsSync(read)) running.news = {
    // each thing that a page did has a number
    note: { id: "anew", kind: "anew" },
    read() {
      running.news = undefined;
      try { writeFileSync(read, ""); } catch { /* it is told once more */ }
      for (const tab of tabs) tab.hears();
    },
  };
  return running;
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
    /** where it is, asked for each start */
    private readonly finds: () => string | null = findChrome,
    /** on-demand browser fallback, enabled by the production host and disabled by unit-test fakes */
    private readonly manages: (() => Promise<string | null>) | null = null,
    /** the screen that it has windows on (virtual-screen.ts), as some sites refuse a headless one; headless without */
    private readonly shows: Shows | null = null,
  ) {}

  private running(): Promise<Running> {
    if (this.current === null) {
      const starting = this.previous.then(async () => {
        let program = this.finds();
        if (program === null && this.manages !== null) program = await this.manages();
        if (program === null) throw new Error("no Chrome, Chromium, Edge or Brave found (set OVIS_CHROME_PATH)");
        try { return await startBrowser(program, this.profile, this.mac, this.saves, () => { this.pages += 1; return () => this.release(); }, this.forgotten, this.shows); } catch (error) { throw new NotStarted(nameOf(program), error); }
      });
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
      return await openTab(await this.running(), events, options?.fresh === true, () => this.release());
    } catch (error) {
      this.release();
      throw error;
    }
  };
}
