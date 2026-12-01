/**
 * The desktop app's built-in browser: tabs drawn by the main process (WebContentsView) where the
 * Ovis page keeps their place. The person's tabs have a persistent profile; each agent launch
 * has its own in-memory profile. Every request, navigation, redirect, frame and socket is decided
 * by shared/browser-policy.ts before it leaves the PC.
 * A tab carries no preload and no bridge to the app; a window it opens is a tab of its profile. A
 * tab is listed only once an address it committed was allowed, with that address shown without
 * its query.
 */
import { BrowserWindow, screen, session as sessions, WebContentsView, type Session, type WebContents } from "electron";
import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { BrowserResults, type BrowserResult } from "./browserResults.ts";
import { startElementPick, type ActivePick, type PickedBrowserElement } from "./browserPicker.ts";
import { stageSupported } from "./browserState.ts";
import { BlockList, isIP } from "node:net";
import { canonicalHost, decide, machineHost, ovisAt, shownAddress, urlPort, type Allowed, type BrowserPolicy } from "../../../shared/browser-policy.ts";
import { hostForm } from "./browserState.ts";

export const BROWSER_PROFILES = ["mine", "agent"] as const;
export type BrowserProfile = (typeof BROWSER_PROFILES)[number];
export const MAX_BROWSER_TABS = 8;
/** what `work` settles to, or null when it fails or takes longer than PICTURE_MS */
async function settledWithin<T>(work: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((done) => { timer = setTimeout(() => done(null), PICTURE_MS); });
  return Promise.race([work.catch(() => null), late]).finally(() => clearTimeout(timer));
}

/** a picture of a page as it is drawn (`width` px wide, or its own size), or null when it has none or does not answer in time */
async function capture(contents: WebContents, width: number | null): Promise<string | null> {
  const image = await settledWithin(contents.capturePage(undefined, { stayHidden: true }));
  if (image === null || image.isEmpty()) return null;
  return (width === null ? image : image.resize({ width })).toDataURL();
}

/** whether `bounds` overlap any screen */
function onScreen(bounds: { x: number; y: number; width: number; height: number }): boolean {
  return screen.getAllDisplays().some(({ bounds: area }) => bounds.x < area.x + area.width && bounds.x + bounds.width > area.x && bounds.y < area.y + area.height && bounds.y + bounds.height > area.y);
}

/** how many frames, this far apart, a tab brought to the top of the stage gets to paint before its picture is given up */
const STAGE_FRAMES = 8;
/** how long one capture may take before it is given up (one that never answers would hold every later picture) */
const PICTURE_MS = 1000;
/** how wide a card's picture is (the right panel) */
const CARD_WIDTH = 320;
/** the isolated world a picture waits for the page's frames in (none of the page's own scripts run there) */
const PICTURE_WORLD = 1_017;
/** a tab smaller than this on a side has no room to draw a picture in, and is laid out as a desktop window first */
const MIN_PICTURED = 100;
const DESKTOP_SIZE = { width: 1280, height: 800 };
const STAGE_FRAME_MS = 50;
const AGENT_OPEN_MS = 30_000;
/** a download larger than this is cancelled, and a profile keeps at most MAX_DOWNLOADS from one start of the app */
export const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;
export const MAX_DOWNLOADS = 50;
/**
 * The BrowserTabs each session answers to now (a setting turned off and on makes a new BrowserTabs). Its
 * request and permission handlers are set again by each new one; its download listener, an event, is added once.
 */
const owners = new WeakMap<Session, BrowserTabs>();
/** the sessions whose download listener (an event, which would stack) is added */
const downloadsWatched = new WeakSet<Session>();
const downloads = new Map<BrowserProfile, number>();

export interface BrowserTab {
  id: number;
  profile: BrowserProfile;
  address: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** an agent tab a person holds: the agent's tools wait, and the tab takes the person's input */
  held: boolean;
  /** the pane whose agent opened it; null for a tab of the person's own */
  owner: string | null;
}

/** the downloads of this run of the app, of both profiles */
const results = new BrowserResults();

export interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** an agent the broker answers: its launch's key and the pane that launch runs in now */
export interface AgentGrant {
  grant: string;
  pane: string;
}

interface Tab {
  id: number;
  profile: BrowserProfile;
  /** the pane whose agent opened it, as shown in the app; it follows the pane when herdr moves it */
  owner: string | null;
  /** the launch whose agent opened it (its token's key, browserCdp.ts): its endpoint shows it no other tab */
  grant: string | null;
  view: WebContentsView;
  allowed: Allowed | null;
  title: string;
  held: boolean;
}

/** what the agents' tools may hold of a tab: one of the owner's, while the person does not hold it */
export interface AgentTab {
  id: number;
  contents: WebContents;
  address: string;
}

const MINE_PARTITION = "persist:ovis-browser-mine";
/** each agent launch's own in-memory profile: one launch's sign-ins never reach another's tabs */
const agentPartition = (grant: string | null): string => `ovis-agent-${grant ?? "unowned"}`;
const TAB_HELD = "The user has taken control of this tab: wait until they hand it back.";
/** what a page of the person's own tabs may use; an agent tab gets nothing it would have to ask for */
const MINE_PERMISSIONS = new Set(["clipboard-sanitized-write", "fullscreen"]);
/**
 * Where a PC saved by its name is refused at an address: tailnet, private, link-local and loopback addresses, a PC's
 * own. Never a public one, which a CDN or a shared proxy in front of a PC also serves every other site from.
 */
const UNSHARED = new BlockList();
for (const [net, bits] of [["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["100.64.0.0", 10], ["169.254.0.0", 16], ["127.0.0.0", 8]] as const) UNSHARED.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["fc00::", 7], ["fe80::", 10], ["::1", 128]] as const) UNSHARED.addSubnet(net, bits, "ipv6");
const unshared = (form: string): boolean => {
  const bare = form.replace(/^\[|\]$/g, "");
  const family = isIP(bare);
  return family !== 0 && UNSHARED.check(bare, family === 6 ? "ipv6" : "ipv4");
};

export class BrowserTabs {
  private tabs = new Map<number, Tab>();
  private nextId = 1;
  private shown: number | null = null;
  /** counts each show and hide asked for: a freeze hides only if none came while it took its picture */
  private placed = 0;
  /**
   * Where an agent's tab nobody looks at is drawn while its picture is taken (thumbnail): a window of its own, off the
   * screen and closed to the pointer (Linux ignores a window's opacity, so off the screen is what hides it). None on a
   * Wayland desktop, which does not place a window off the screen: there a tab has a picture only while shown.
   */
  private stage: BrowserWindow | null = null;
  /** the stage turned out visible here (the window manager placed it on a screen): it is not made again */
  private noStage = false;
  /** the picture being taken, which the next one waits for, and each tab's picture asked for and not yet taken */
  private pictures: Promise<void> = Promise.resolve();
  private waitingPictures = new Map<number, Promise<string | null>>();
  /** the one-shot element pick currently active on a shown tab, if any */
  private activePick: { tabId: number; pick: ActivePick } | null = null;
  /** the sessions this BrowserTabs has guarded: webRequest and permission handlers replace the previous ones */
  private guarded = new WeakSet<Session>();
  /** told of every change of the tabs beside `changed` (browserCdp.ts's connections) */
  private listeners = new Set<() => void>();
  /** each agent tab's Input.* commands of its agent's CDP session in flight: their events are the agent's, not a person's */
  private agentInput = new Map<number, number>();
  /** agent tabs CDP clients work on (browserCdp.ts), with how many: kept painting out of sight (drive) */
  private driven = new Map<number, number>();
  /** where each Ovis server saved by its name last resolved: kept while a lookup of it fails for a moment (MagicDNS) */
  private namedAt = new Map<string, string[]>();

  constructor(
    private window: () => BrowserWindow | null,
    private policy: BrowserPolicy,
    private downloads: string,
    private changed: (tabs: BrowserTab[]) => void,
    /** this PC's addresses outside loopback, read on each request (Wi-Fi, a VPN or Tailscale may come up any time) */
    private ownAddresses: () => readonly string[] = () => [],
    /** told of each request as its name starts to resolve (browserTabs.test.ts orders its steps by it) */
    private waiting: (url: string) => void = () => {},
    private maxDownloadBytes = MAX_DOWNLOAD_BYTES,
  ) {}

  /** A new policy applies to every request from now on; a tab whose page it now refuses closes. */
  setPolicy(policy: BrowserPolicy): void {
    this.policy = policy;
    for (const tab of [...this.tabs.values()]) {
      const url = tab.view.webContents.getURL();
      // an empty agent tab made for a CDP client (openBlankFor) is decided when it loads an address
      if (url !== "" && !(url === "about:blank" && tab.profile === "agent") && !this.decide(url, null).allowed) this.close(tab.id);
    }
  }

  /** the tab whose page `contents` is, null for another */
  tabOf(contents: WebContents): number | null {
    for (const tab of this.tabs.values()) if (tab.view.webContents === contents) return tab.id;
    return null;
  }

  /** the downloads of this run of the app, newest first */
  results(): BrowserResult[] {
    return results.list();
  }

  /** where a finished download was kept, for the person to see in its folder (main never opens it) */
  resultPath(id: string): string | null {
    return results.path(id);
  }

  list(): BrowserTab[] {
    return [...this.tabs.values()].flatMap((tab) => tab.allowed === null ? [] : [{
      id: tab.id,
      profile: tab.profile,
      address: shownAddress(tab.allowed),
      title: tab.title,
      loading: tab.view.webContents.isLoading(),
      canGoBack: tab.view.webContents.navigationHistory.canGoBack(),
      canGoForward: tab.view.webContents.navigationHistory.canGoForward(),
      held: tab.held,
      owner: tab.owner,
    }]);
  }

  /** a tab of `profile` on `url`, or null when the address is refused or the tabs are at their limit */
  open(url: string, profile: BrowserProfile, owner: string | null = null, grant: string | null = null): number | null {
    // each profile has its own limit: a person's tabs never leave an agent without one, nor the other way round
    const sameProfile = [...this.tabs.values()].filter((tab) => tab.profile === profile).length;
    if (sameProfile >= MAX_BROWSER_TABS || !this.decide(url, null).allowed) return null;
    const partition = sessions.fromPartition(profile === "mine" ? MINE_PARTITION : agentPartition(grant));
    this.guard(partition, profile);
    const view = new WebContentsView({ webPreferences: { session: partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, devTools: false, safeDialogs: true } });
    // a page lays out at its view's size, drawn or not: one no person has placed yet gets a desktop window's
    view.setBounds({ x: 0, y: 0, ...DESKTOP_SIZE });
    const tab: Tab = { id: this.nextId++, profile, owner: profile === "agent" ? owner : null, grant: profile === "agent" ? grant : null, view, allowed: null, title: "", held: false };
    this.tabs.set(tab.id, tab);
    this.watch(tab);
    void view.webContents.loadURL(url).catch(() => {});
    return tab.id;
  }

  close(id: number): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    if (this.activePick?.tabId === id) this.cancelPick(id);
    this.tabs.delete(id);
    if (this.shown === id) this.hide();
    this.driven.delete(id);
    const window = this.window();
    if (window && !window.isDestroyed()) window.contentView.removeChildView(tab.view);
    if (this.stage && !this.stage.isDestroyed()) this.stage.contentView.removeChildView(tab.view);
    // while the app quits a view can be gone with its contents before their "destroyed" calls this: nothing to close then
    const contents = tab.view.webContents as Electron.WebContents | undefined;
    if (contents && !contents.isDestroyed()) contents.close();
    this.tell();
  }

  closeAll(): void {
    for (const id of [...this.tabs.keys()]) this.close(id);
    // let go of it first: its "closed" handler gives up the stage only when something else closed it
    const stage = this.stage;
    this.stage = null;
    if (stage && !stage.isDestroyed()) stage.destroy();
  }

  /** Draws the tab in `bounds` of the window (in the page's CSS pixels), over the place the page keeps for it. */
  show(id: number, bounds: BrowserBounds): void {
    this.placed += 1;
    const tab = this.tabs.get(id);
    const window = this.window();
    if (!tab || tab.allowed === null || !window) return;
    if (this.shown !== null && this.shown !== id) this.hide();
    const zoom = window.webContents.getZoomFactor();
    const [width = 0, height = 0] = window.getContentSize();
    const x = Math.max(0, Math.round(bounds.x * zoom)), y = Math.max(0, Math.round(bounds.y * zoom));
    tab.view.setBounds({ x, y, width: Math.max(0, Math.min(Math.round(bounds.width * zoom), width - x)), height: Math.max(0, Math.min(Math.round(bounds.height * zoom), height - y)) });
    if (this.stage && !this.stage.isDestroyed()) this.stage.contentView.removeChildView(tab.view);
    // a window made anew (the old one closed) holds no view yet; one driven out of sight is raised over the others
    if (!window.contentView.children.includes(tab.view) || this.driven.has(id)) window.contentView.addChildView(tab.view);
    this.shown = id;
  }

  /**
   * Steps the shown tab aside for a dialog or menu. Only picture it if it is the tab the page asked for.
   * A show or hide asked for while the picture is taken wins.
   */
  async freeze(id: number | null): Promise<string | null> {
    const tab = id !== null && this.shown === id ? this.tabs.get(id) : undefined;
    if (!tab) {
      this.hide();
      return null;
    }
    const placed = ++this.placed;
    const picture = await capture(tab.view.webContents, null);
    if (this.placed === placed) this.hide();
    return picture;
  }

  hide(): void {
    this.placed += 1;
    if (this.activePick !== null) this.cancelPick();
    const tab = this.shown === null ? undefined : this.tabs.get(this.shown);
    this.shown = null;
    const window = this.window();
    if (!tab || !window || window.isDestroyed()) return;
    if (this.driven.has(tab.id)) this.outOfSight(tab, window);
    else window.contentView.removeChildView(tab.view);
  }

  /**
   * Keeps an agent tab a CDP client works on drawing while nobody looks at it: a page off screen is hidden and runs no
   * animation frames, which a client such as Playwright waits for before a click. It goes on the stage (where there is
   * one, else in the window beside the place it would be seen, out of its sight), with its background throttling off
   * (which in Electron also keeps the page visible to itself), until the last client lets go
   * (the returned call).
   */
  drive(id: number): () => void {
    const tab = this.tabs.get(id);
    const window = this.window();
    if (!tab || tab.profile !== "agent" || !window || window.isDestroyed()) return () => {};
    const first = !this.driven.has(id);
    this.driven.set(id, (this.driven.get(id) ?? 0) + 1);
    if (first) tab.view.webContents.setBackgroundThrottling(false);
    if (this.shown !== id) this.outOfSight(tab, window);
    return () => {
      const left = (this.driven.get(id) ?? 1) - 1;
      if (left > 0) return void this.driven.set(id, left);
      if (!this.driven.delete(id)) return;
      if (!tab.view.webContents.isDestroyed()) tab.view.webContents.setBackgroundThrottling(true);
      if (this.shown === id) return;
      if (this.onStage(tab)) this.stage!.contentView.removeChildView(tab.view);
      const now = this.window();
      if (now && !now.isDestroyed()) now.contentView.removeChildView(tab.view);
    };
  }

  private outOfSight(tab: Tab, window: BrowserWindow): void {
    const placed = tab.view.getBounds();
    const size = placed.width < MIN_PICTURED || placed.height < MIN_PICTURED ? DESKTOP_SIZE : { width: placed.width, height: placed.height };
    const stage = this.stageWindow();
    if (stage !== null) {
      window.contentView.removeChildView(tab.view);
      tab.view.setBounds({ x: 0, y: 0, ...size });
      stage.contentView.addChildView(tab.view);
      return;
    }
    tab.view.setBounds({ x: -size.width - 64, y: 0, ...size });
    window.contentView.addChildView(tab.view, 0);
  }

  /**
   * A picture of the tab as PNG data, or null when it cannot be drawn. A tab nobody looks at paints nothing, so it is put
   * on the stage (an off-screen window) only while its picture is taken, and taken off again: it costs nothing between
   * pictures. Pictures are taken one at a time and each waits for a frame the page drew on the stage (up to PICTURE_MS),
   * so with many agent tabs the right panel's cards refresh more slowly than every 4 s: correct pictures over cadence.
   */
  thumbnail(id: number): Promise<string | null> {
    // one picture of a tab asked for while another is waiting is that one
    const waiting = this.waitingPictures.get(id);
    if (waiting) return waiting;
    // one picture at a time: two tabs on the stage at once would cover each other
    const taken = this.pictures.then(() => this.takePicture(id, CARD_WIDTH));
    this.waitingPictures.set(id, taken);
    this.pictures = taken.then(() => undefined, () => undefined);
    void taken.finally(() => this.waitingPictures.delete(id));
    return taken;
  }

  private async takePicture(id: number, width: number): Promise<string | null> {
    const tab = this.tabs.get(id);
    if (!tab || tab.allowed === null) return null;
    if (this.shown === id || this.driven.has(id)) return capture(tab.view.webContents, width);
    // only an agent's tab is pictured while nobody looks at it (the right panel's cards); a person's own tab only shown
    if (tab.profile !== "agent") return null;
    const stage = this.stageWindow();
    if (stage === null) return null;
    stage.contentView.addChildView(tab.view);
    try {
      // put in as it is, not resized (a page the agent works on gets no resize event from a picture), unless it was
      // left with no room to draw in (hidden while its window had none). The first frame it has there may still be the
      // one from when it was last drawn, so the picture is the frame after it.
      const placed = tab.view.getBounds();
      if (placed.width < MIN_PICTURED || placed.height < MIN_PICTURED) tab.view.setBounds({ x: 0, y: 0, ...DESKTOP_SIZE });
      // two animation frames in the page (in a world of its own, which the page never sees) mean a frame drawn since it
      // came on the stage; a page that does not answer in time is taken from the second frame it has, as below
      const painted = await settledWithin(tab.view.webContents.executeJavaScriptInIsolatedWorld(PICTURE_WORLD, [{ code: "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))" }]));
      let primed = painted === true;
      for (let attempt = 0; attempt < STAGE_FRAMES; attempt++) {
        await new Promise((next) => setTimeout(next, STAGE_FRAME_MS));
        // shown or closed meanwhile: show() has placed it, or it is gone
        if (!this.onStage(tab) || tab.view.webContents.isDestroyed()) return null;
        const picture = await capture(tab.view.webContents, width);
        if (picture !== null && primed) return picture;
        primed ||= picture !== null;
      }
      return null;
    } finally {
      if (this.onStage(tab) && !this.driven.has(tab.id)) this.stage?.contentView.removeChildView(tab.view);
    }
  }

  private onStage(tab: Tab): boolean {
    const stage = this.stage;
    return stage !== null && !stage.isDestroyed() && stage.contentView.children.includes(tab.view);
  }

  private stageWindow(): BrowserWindow | null {
    if (this.noStage) return null;
    if (this.stage && !this.stage.isDestroyed()) return this.stage;
    if (!stageSupported(process.platform, process.env)) return null;
    const stage = new BrowserWindow({ show: false, x: -20000, y: -20000, width: 1280, height: 800, frame: false, focusable: false, skipTaskbar: true, hasShadow: false, title: "Ovis browser stage" });
    // nor in macOS's Window menu
    stage.excludedFromShownWindowsMenu = true;
    stage.setIgnoreMouseEvents(true);
    stage.showInactive();
    stage.setPosition(-20000, -20000);
    // closed from outside (a window manager): its tabs are not staged again, as on Wayland
    stage.on("closed", () => { if (this.stage === stage) { this.stage = null; this.noStage = true; } });
    // a window manager that keeps windows on the screen would show it: then no stage, as on Wayland
    // dropped after the window manager's move is done: destroying a window inside its own move crashes Electron
    const check = () => { if (!stage.isDestroyed() && onScreen(stage.getBounds())) setImmediate(() => { if (this.stage === stage) this.dropStage(); }); };
    stage.on("move", check);
    this.stage = stage;
    check();
    return this.stage;
  }

  /**
   * Gives up the stage for good: tabs nobody looks at have no picture from then on. The window is hidden, not destroyed
   * (a picture being taken may still hold a tab in it); closeAll destroys it.
   */
  private dropStage(): void {
    this.noStage = true;
    if (this.stage && !this.stage.isDestroyed()) this.stage.hide();
  }

  navigate(id: number, url: string): boolean {
    const tab = this.tabs.get(id);
    if (!tab || !this.decide(url, null).allowed) return false;
    void tab.view.webContents.loadURL(url).catch(() => {});
    return true;
  }

  go(id: number, step: "back" | "forward" | "reload" | "stop"): void {
    const contents = this.tabs.get(id)?.view.webContents;
    if (!contents) return;
    if (step === "back") contents.navigationHistory.goBack();
    else if (step === "forward") contents.navigationHistory.goForward();
    else if (step === "reload") contents.reload();
    else contents.stop();
  }

  /** A person takes an agent tab (its input becomes theirs, the agent's tools wait) or hands it back. */
  hold(id: number, held: boolean): void {
    const tab = this.tabs.get(id);
    if (!tab || tab.profile !== "agent" || tab.held === held) return;
    if (!held && this.activePick?.tabId === id) this.cancelPick(id);
    tab.held = held;
    this.tell();
  }

  releaseHolds(): void {
    for (const tab of this.tabs.values()) if (tab.held) this.hold(tab.id, false);
  }

  /**
   * Starts a one-shot element pick on a shown tab the person controls (`mine`, or an `agent` tab
   * they hold). Resolves to the picked element (with a cropped PNG) or null when cancelled,
   * hidden, navigated away, or closed.
   */
  pick(id: number): Promise<PickedBrowserElement | null> {
    this.cancelPick();
    const tab = this.tabs.get(id);
    if (!tab || tab.allowed === null || this.shown !== id || (tab.profile === "agent" && !tab.held)) {
      return Promise.resolve(null);
    }
    const started = startElementPick(tab.view.webContents, {
      address: shownAddress(tab.allowed),
      title: tab.title,
      bounds: () => tab.view.getBounds(),
    });
    const entry = { tabId: id, pick: { cancel: started.cancel } };
    this.activePick = entry;
    return started.promise.finally(() => {
      if (this.activePick === entry) this.activePick = null;
    });
  }

  cancelPick(id?: number): void {
    const current = this.activePick;
    if (!current || (id !== undefined && current.tabId !== id)) return;
    this.activePick = null;
    current.pick.cancel();
  }

  /**
   * An agent tab for `agent` on `url`: its id once the first address it commits is allowed, or null
   * when it is refused, fails to load or the tabs are at their limit (and then it is gone).
   */
  openFor(agent: AgentGrant, url: string): Promise<number | null> {
    return this.openLoaded(url, "agent", agent.pane, agent.grant);
  }

  /** A tab on `url` once it loaded, as `openFor`: a person's own for a web link they clicked (main.ts, Browser for links). */
  async openLoaded(url: string, profile: BrowserProfile, owner: string | null = null, grant: string | null = null): Promise<number | null> {
    const id = this.open(url, profile, owner, grant);
    const tab = id === null ? undefined : this.tabs.get(id);
    if (!tab) return null;
    const contents = tab.view.webContents;
    const listed = await new Promise<boolean>((settle) => {
      const stopped = () => done(tab.allowed !== null);
      const failed = (_event: unknown, code: number, _text: string, _url: string, isMainFrame: boolean) => { if (isMainFrame && code !== -3) done(false); };
      const gone = () => done(false);
      // a page that never stops loading is listed if its first address was allowed, by then
      const timer = setTimeout(() => done(tab.allowed !== null), AGENT_OPEN_MS);
      function done(result: boolean): void {
        clearTimeout(timer);
        contents.off("did-stop-loading", stopped);
        contents.off("did-fail-load", failed);
        contents.off("destroyed", gone);
        settle(result);
      }
      contents.on("did-stop-loading", stopped);
      contents.on("did-fail-load", failed);
      contents.on("destroyed", gone);
    });
    if (!listed) this.close(tab.id);
    return listed ? tab.id : null;
  }

  ownTabs(grant: string): BrowserTab[] {
    return this.list().filter((tab) => this.tabs.get(tab.id)?.grant === grant);
  }

  closeRevokedGrants(isLive: (grant: string) => boolean): void {
    for (const tab of this.tabs.values()) if (tab.grant !== null && !isLive(tab.grant)) this.close(tab.id);
  }

  /** A launch's tabs now shown under `pane` (herdr moved its pane): its agent keeps them, a pane given the old id does not. */
  reown(agent: AgentGrant): void {
    let moved = false;
    for (const tab of this.tabs.values()) if (tab.grant === agent.grant && tab.owner !== agent.pane) { tab.owner = agent.pane; moved = true; }
    if (moved) this.tell();
  }

  /**
   * An empty agent tab for `agent` (CDP's Target.createTarget for about:blank, which the policy refuses as a first
   * address with no frame behind it): listed at once, its next address decided as every other.
   */
  async openBlankFor(agent: AgentGrant): Promise<number | null> {
    if ([...this.tabs.values()].filter((tab) => tab.profile === "agent").length >= MAX_BROWSER_TABS) return null;
    const partition = sessions.fromPartition(agentPartition(agent.grant));
    this.guard(partition, "agent");
    const view = new WebContentsView({ webPreferences: { session: partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, devTools: false, safeDialogs: true } });
    view.setBounds({ x: 0, y: 0, ...DESKTOP_SIZE });
    const tab: Tab = { id: this.nextId++, profile: "agent", owner: agent.pane, grant: agent.grant, view, allowed: { allowed: true, url: "about:blank", origin: "about:blank" } as Allowed, title: "", held: false };
    this.tabs.set(tab.id, tab);
    this.watch(tab);
    await view.webContents.loadURL("about:blank").catch(() => {});
    this.tell();
    return this.tabs.has(tab.id) ? tab.id : null;
  }

  /** whether the person holds a launch's tab now */
  heldBy(grant: string, id: number): boolean {
    const tab = this.tabs.get(id);
    return tab !== undefined && tab.grant === grant && tab.held;
  }

  /** a launch's tab's page whether or not the person holds it (a CDP connection attaches to it either way) */
  agentContents(grant: string, id: number): WebContents | null {
    const tab = this.tabs.get(id);
    return tab && tab.grant === grant && tab.allowed !== null ? tab.view.webContents : null;
  }

  /** runs an agent's own input command (CDP Input.*) on its tab: the tab's guard against a person's input lets its events through */
  async asAgentInput<T>(id: number, work: () => Promise<T>): Promise<T> {
    this.agentInput.set(id, (this.agentInput.get(id) ?? 0) + 1);
    try {
      return await work();
    } finally {
      const left = (this.agentInput.get(id) ?? 1) - 1;
      if (left > 0) this.agentInput.set(id, left);
      else this.agentInput.delete(id);
    }
  }

  listen(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** A launch's tab its tools may use now, or the reason they may not. */
  agentTab(grant: string, id: number): AgentTab | string {
    const tab = this.tabs.get(id);
    if (!tab || tab.grant !== grant || tab.allowed === null) return "No such tab of yours: list them with browser_tabs.";
    if (tab.held) return TAB_HELD;
    return { id, contents: tab.view.webContents, address: shownAddress(tab.allowed) };
  }

  private decide(url: string, frameOrigin: string | null) {
    return decide(url, this.policy, frameOrigin);
  }

  /**
   * Whether an address the policy allowed reaches an Ovis server after all: at any port on one of this PC's own
   * addresses (`tailscale serve` or a proxy may front the server on any port of them), or at a name that resolves,
   * in the profile's own resolver, to one of those or to an Ovis server of the policy; and at an address, or a name
   * resolving to one, where an Ovis server of the policy saved by its name resolves now (`namedOvis`). A loopback name
   * was decided by the policy, and a dev server is reached under it. A name this PC cannot resolve is let through: the
   * browser cannot resolve it either, so it reaches no address of this PC except through a proxy, which sees no loopback.
   */
  private async reachesOvis(partition: Session, address: string): Promise<boolean> {
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      return false;
    }
    if (url.protocol === "blob:" || url.protocol === "filesystem:") return false;
    const host = canonicalHost(url.hostname);
    if (this.ownAddresses().includes(host)) return true;
    const port = urlPort(url);
    // own addresses read again once the lookups are in: an interface may have come up meanwhile
    if (isIP(host.replace(/^\[|\]$/g, "")) !== 0) return await this.namedOvis(partition, [host], port) || this.ownAddresses().includes(host);
    if (host === "" || machineHost(host) === "localhost") return false;
    let resolved: string[];
    try {
      resolved = (await partition.resolveHost(host)).endpoints.map(({ address: each }) => hostForm(each));
    } catch {
      return false;
    }
    if (await this.namedOvis(partition, resolved, port)) return true;
    const own = new Set(this.ownAddresses());
    return resolved.some((form) => own.has(form) || ovisAt(form, port, this.policy));
  }

  /**
   * Whether one of `addresses` (in the host form the policy compares) at `port` is where an Ovis server of the policy
   * saved by its name (a PC added by its tailnet name) resolves, in the profile's own resolver: only an address of a PC's
   * own (`unshared`), and where the name last resolved while a lookup of it fails. The server's own browser decides the
   * same in its proxy.
   */
  private async namedOvis(partition: Session, addresses: readonly string[], port: number): Promise<boolean> {
    const wanted = new Set(addresses.filter(unshared));
    if (wanted.size === 0) return false;
    const policy = this.policy;
    const names = new Set(policy.ovis.flatMap((server) => {
      const name = canonicalHost(server.host);
      return server.port !== port || machineHost(name) === "localhost" || isIP(name.replace(/^\[|\]$/g, "")) !== 0 ? [] : [name];
    }));
    const found = await Promise.all([...names].map(async (name) => {
      try {
        const at = (await partition.resolveHost(name)).endpoints.map(({ address }) => hostForm(address));
        this.namedAt.set(name, at);
        return at;
      } catch {
        return this.namedAt.get(name) ?? [];
      }
    }));
    if (found.some((at) => at.some((each) => wanted.has(each)))) return true;
    // a PC saved while the names resolved is checked too
    return this.policy !== policy && await this.namedOvis(partition, addresses, port);
  }

  tell(): void {
    this.changed(this.list());
    for (const listener of this.listeners) listener();
  }

  /** The profile's own guards, once per session: requests, permissions and downloads. */
  private guard(partition: Session, profile: BrowserProfile): void {
    owners.set(partition, this);
    if (this.guarded.has(partition)) return;
    this.guarded.add(partition);
    // every request of the profile: pages, frames, redirects (each hop comes here again), subresources and sockets. The one
    // guard: a navigation reaches the network only through it, and refusing a frame's navigation earlier (will-frame-navigate)
    // takes down its page in Electron 45
    partition.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, answer) => {
      const initiator = details.initiatorOrigin ?? null;
      if (!this.decide(details.url, initiator).allowed) return answer({ cancel: true });
      // decided again once its name has resolved: the policy may have changed meanwhile (a site blocked)
      this.waiting(details.url);
      void this.reachesOvis(partition, details.url)
        .then((ovis) => answer({ cancel: ovis || !this.decide(details.url, initiator).allowed }), () => answer({ cancel: true }));
    });
    const allowed = (permission: string) => profile === "mine" && MINE_PERMISSIONS.has(permission);
    partition.setPermissionRequestHandler((_contents, permission, answer) => answer(allowed(permission)));
    partition.setPermissionCheckHandler((_contents, permission) => allowed(permission));
    partition.setDevicePermissionHandler(() => false);
    partition.setDisplayMediaRequestHandler((_request, answer) => answer({}));
    // a download is kept in the app's folder for it and never opened; no site fills the disk: a size and a count cap
    if (downloadsWatched.has(partition)) return;
    downloadsWatched.add(partition);
    partition.on("will-download", (_event, item, from) => {
      const tabs = owners.get(partition);
      const count = (downloads.get(profile) ?? 0) + 1;
      downloads.set(profile, count);
      if (!tabs || count > MAX_DOWNLOADS || item.getTotalBytes() > tabs.maxDownloadBytes) return item.cancel();
      item.on("updated", () => { if (item.getReceivedBytes() > tabs.maxDownloadBytes) item.cancel(); });
      const folder = join(tabs.downloads, profile);
      mkdirSync(folder, { recursive: true });
      const path = join(folder, `${Date.now()}-${basename(item.getFilename()).replace(/[^\w.-]+/g, "_").slice(-120) || "download"}`);
      item.setSavePath(path);
      const tab = tabs.tabOf(from);
      const id = `d${count}-${profile}`;
      results.add({ id, kind: "download", name: item.getFilename().slice(0, 200), at: Date.now(), bytes: item.getTotalBytes() || null, done: false, tab, profile }, path);
      tabs.tell();
      item.once("done", (_done, state) => {
        if (state === "completed") results.finish(id, item.getReceivedBytes());
        else results.drop(id);
        owners.get(partition)?.tell();
      });
    });
  }

  private watch(tab: Tab): void {
    const contents: WebContents = tab.view.webContents;
    if (tab.profile === "agent") contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    contents.setWindowOpenHandler(({ url }) => {
      if (!this.tabs.has(tab.id)) return { action: "deny" };
      // a window the page opens is a tab of the same profile and, for an agent's, of the same pane
      this.open(url, tab.profile, tab.owner, tab.grant);
      this.tell();
      return { action: "deny" };
    });
    const committed = (url: string) => {
      // an empty tab made for a CDP client (openBlankFor) commits about:blank first
      if (url === "about:blank" && tab.profile === "agent" && tab.allowed !== null) return;
      const decision = this.decide(url, null);
      if (!decision.allowed) {
        this.close(tab.id);
        return;
      }
      tab.allowed = decision;
      this.tell();
    };
    contents.on("did-navigate", (_event, url) => committed(url));
    contents.on("did-navigate-in-page", (_event, url, isMainFrame) => { if (isMainFrame) committed(url); });
    contents.on("page-title-updated", (_event, title) => {
      tab.title = title.slice(0, 200);
      this.tell();
    });
    contents.on("did-start-loading", () => this.tell());
    // a first navigation that ends without a page (a 204, a refused or failed load) leaves a tab nobody can see: it goes
    contents.on("did-stop-loading", () => {
      if (tab.allowed === null) this.close(tab.id);
      else this.tell();
    });
    // an agent's tab takes no input from a person until they hold it
    const ignored = () => tab.profile === "agent" && !tab.held && !this.agentInput.has(tab.id);
    contents.on("before-input-event", (event) => { if (ignored()) event.preventDefault(); });
    contents.on("before-mouse-event", (event) => { if (ignored()) event.preventDefault(); });
    contents.on("render-process-gone", () => this.close(tab.id));
    contents.on("destroyed", () => { if (this.tabs.get(tab.id) === tab) this.close(tab.id); });
  }
}
