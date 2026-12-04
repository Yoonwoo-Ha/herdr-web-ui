/**
 * The browser a server runs itself for the agents it starts, where no desktop app is there to lend its own (a PC that
 * only runs the server): a headless Chrome or Edge of the PC (server/browser-host/chrome.ts) behind the same CDP
 * endpoint the desktop app's built-in browser has (shared/browser-cdp-door.ts), with the same tokens, and every request
 * through the policy proxy (server/browser-host/proxy.ts).
 *
 * Its one profile (sign-ins made there stay for the next agent, apart from every browser profile of the user's) is
 * shared by all agents; each connection sees and drives only the tabs its launch opened, and their popups. Commands are
 * passed to the real browser after a check, never a browser-level one that reaches past them (closing the browser, a
 * new context, another launch's tab). The browser starts when an agent first comes, and stops when no tab or
 * connection was there for IDLE_MS, when the setting is turned off, or with the server.
 */
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { CDP_NOOP, CdpDoor, type AgentGrant, type CdpBack, type CdpCommand, type CdpPage, type CdpSend, type CdpSession } from "../../shared/browser-cdp-door.ts";
import { decide, shownAddress, type BrowserPolicy } from "../../shared/browser-policy.ts";
import type { BrowserInput } from "../../shared/browser-input.ts";
import { CdpError, ChromePipe, ChromeSocket, START_MS, type CdpLink, type CdpMessage } from "./chrome.ts";
import { cdpInput, SELECTED_TEXT, TabHolds } from "./control.ts";
import { Chooser, type ChunkRefusal } from "./upload.ts";
import { PolicyProxy, reach, type ProxyRules } from "./proxy.ts";
import { LiveViewer, MAX_VIEWERS, type LiveEndReason, type LiveLimits, type LiveSource } from "./live.ts";

export const MAX_AGENT_TABS = 8;
export const MAX_TABS = 24;
export const IDLE_MS = 10 * 60_000;
/** how long letting go of the person's own browser waits for its agents' windows to close */
const CLOSE_MS = 5000;
/**
 * How long Ovis waits for the person's browser to let it in (its Allow prompt, which the person may not see at once).
 * It goes on across an agent's calls: one call waits for it at most ALLOW_WAIT_MS
 */
const ATTACH_MS = 120_000;
/**
 * How long one agent command waits for that Allow before it is told the browser is still asking: under the 30 s an
 * agent's browser call waits for its command, so the call hears why rather than a timeout
 */
const ALLOW_WAIT_MS = 20_000;
export const MEMORY_CAP = 4 * 1024 ** 3;
/** a download larger than this is cancelled, and at most MAX_DOWNLOADS are kept, the oldest going first */
export const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;
export const MAX_DOWNLOADS = 50;
const SWEEP_MS = 30_000;

/**
 * What an agent's tab may not ask of the person's own browser: its cookies, storage, caches and service workers are the
 * whole profile's (every site the person is signed in to), not the tab's; a request loaded past the tab's screening; a
 * certificate error let through for every tab. A browser Ovis started has a profile of its own, where they stay offered.
 */
const PROFILE_WIDE = /^(?:Storage|IndexedDB|CacheStorage|DOMStorage|ServiceWorker|BackgroundService|Security|SystemInfo|Tracing|Memory)\.|^Network\.(?:getAllCookies|setCookies?|deleteCookies|clearBrowserCookies|clearBrowserCache|loadNetworkResource|setCookieControls|setRequestInterception)$/;

/** page-level Target methods a tab's session may take: its own frames and workers, never another launch's tab */
const PAGE_TARGET = new Set(["Target.setAutoAttach", "Target.attachToTarget", "Target.detachFromTarget", "Target.getTargetInfo"]);

interface TargetInfo {
  targetId: string;
  type: string;
  title: string;
  url: string;
  openerId?: string;
  [key: string]: unknown;
}

/** the widest picture of a tab the right panel is sent (shared/browser-tabs.ts) */
export const PICTURE_WIDTH = 480;
/** the narrowest a live picture gets to fit the relay's size */
const SMALLEST_WIDTH = 480;
/** the lowest quality a live picture gets to fit the relay's size, once it is at its narrowest */
const SMALLEST_QUALITY = 10;
const PICTURE_WAIT_MS = 3000;

/** an agent's tab as the right panel lists it: no query or fragment of its address, which may carry a token */
export interface ServerBrowserTab {
  id: string;
  title: string;
  address: string;
  /** the pane whose agent opened it now, and the agent its token was issued for */
  owner: string | null;
  agent: string | null;
}

/** a file an agent's tab downloaded, kept on this PC in the browser's folder (the right panel's Results) */
export interface ServerBrowserResult {
  id: string;
  name: string;
  /** ms since the epoch */
  at: number;
  bytes: number | null;
  done: boolean;
  /** the pane whose agent's tab downloaded it, and the agent its token was issued for */
  owner: string | null;
  agent: string | null;
}

export interface ServerBrowserOptions {
  /** its folder in the server's state folder: the profile, and the endpoint's port file */
  dir: string;
  tokensDir: string;
  /** the Chrome or Edge it runs (chrome.ts chromeProgram), or the Chrome for Testing downloaded for it (download.ts); null while the PC has none */
  program(): string | null;
  /**
   * The browser of the person's their agents use (own.ts), driven instead of one started; null to start one. Agents get
   * windows of their own in it, never the person's tabs.
   */
  attach?(): OwnAttach | null;
  /** the shared Built-in browser setting */
  enabled(): boolean;
  /** the policy without the endpoint and the proxy, which are added to its Ovis servers */
  rules: ProxyRules;
  /** the summed memory of the browser's processes, null where it cannot be read */
  memory?(pid: number): number | null | Promise<number | null>;
  /** the largest download kept (MAX_DOWNLOAD_BYTES), and how many are (MAX_DOWNLOADS) */
  maxDownloadBytes?: number;
  maxDownloads?: number;
  /** how long the person's browser may take to let Ovis in (ATTACH_MS), and one agent command waits for that (ALLOW_WAIT_MS) */
  attachMs?: number;
  allowWaitMs?: number;
  now?(): number;
}

const refused = (message: string, code = -32000) => new CdpError(message, code);

/** an agent's tab of the person's own browser once its requests are screened: the screening session, or a refusal */
function screened(running: Running, targetId: string): Promise<string> {
  return running.screens.get(targetId)?.catch(() => { throw refused("This tab's requests could not be screened, so it is not driven."); })
    ?? Promise.reject(refused("This tab's requests are not screened, so it is not driven."));
}

/** the person's own browser to attach to: which one, and its DevToolsActivePort file (chrome.ts attachEndpoint) */
export interface OwnAttach {
  id: string;
  name: string;
  portFile: string;
}

/** what an agent is told while the person's browser still asks them to let Ovis in: the asking goes on, so a call made once they did is let in */
export function ownAsking(name: string): string {
  return `${name} is asking the person to allow Ovis to connect, and waits for their answer. The person presses Allow in ${name}; then this call works.`;
}

/** what an agent is told when another browser was chosen for agents while its command waited for the one before */
export const SWITCHED = "Another browser was chosen for agents while this call waited. Call again: it goes to the browser chosen now.";

/** what an agent is told while the person's browser let Ovis in but has yet to answer it */
export function ownSilent(name: string): string {
  return `${name} let Ovis in but has not answered yet. Call again in a moment.`;
}

/** what an agent is told when the person's browser cannot be reached, with the step that fixes it */
export function ownUnreachable(name: string, why: string): string {
  return `${name} is not open to Ovis (${why}). The person opens ${name}, turns on chrome://inspect/#remote-debugging "Allow remote debugging for this browser instance" in it, and allows Ovis when ${name} asks; or picks another browser for agents in Ovis's Settings, under Browser.`;
}

/** one process of a table of them: its id, its parent's, and its resident memory in bytes */
export type ProcessRow = [pid: number, parent: number, bytes: number];

/** the memory of `root` and every process below it in `rows`; null when `root` is not among them */
export function treeMemory(root: number, rows: ProcessRow[]): number | null {
  if (!rows.some(([pid]) => pid === root)) return null;
  const children = new Map<number, number[]>();
  const bytes = new Map<number, number>();
  for (const [pid, parent, used] of rows) {
    children.set(parent, [...(children.get(parent) ?? []), pid]);
    bytes.set(pid, used);
  }
  let total = 0;
  const seen = new Set<number>();
  for (const pending = [root]; pending.length > 0;) {
    const pid = pending.pop()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    total += bytes.get(pid) ?? 0;
    pending.push(...(children.get(pid) ?? []));
  }
  return total;
}

/** rows of "pid parent amount" lines, the amount times `unit` bytes (a Mac's ps in KiB, Windows' CIM in bytes) */
export function processRows(table: string, unit: number): ProcessRow[] {
  return table.split("\n").flatMap((line) => {
    const [pid, parent, amount] = line.trim().split(/\s+/).map(Number);
    return Number.isSafeInteger(pid) && Number.isSafeInteger(parent) && Number.isFinite(amount) ? [[pid!, parent!, amount! * unit] as ProcessRow] : [];
  });
}

/**
 * Each process's parent and the memory it holds of its own from its `status` (in kB whatever the kernel's page size): its
 * anonymous and shared-memory pages, without the program's file pages every browser process maps, which its resident
 * memory counts once in each (a page of many sites, a process each, seemed to use several times what it does). Read
 * from `status`, which a sandboxed renderer that cannot be inspected still shows.
 */
function linuxRows(proc: string): ProcessRow[] {
  return readdirSync(proc).flatMap((name): ProcessRow[] => {
    if (!/^\d+$/.test(name)) return [];
    try {
      const status = readFileSync(join(proc, name, "status"), "utf8");
      const parent = Number(/^PPid:\s+(\d+)/m.exec(status)?.[1]);
      // a kernel thread has none of its own
      const kib = Number(/^RssAnon:\s+(\d+) kB/m.exec(status)?.[1] ?? 0) + Number(/^RssShmem:\s+(\d+) kB/m.exec(status)?.[1] ?? 0);
      return Number.isSafeInteger(parent) ? [[Number(name), parent, kib * 1024]] : [];
    } catch {
      return [];
    }
  });
}

const run = promisify(execFile);
const WINDOWS_PROCESSES = "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize)\" }";

/** the memory of `root` and every process below it: its own on Linux (/proc), resident on a Mac (ps) and Windows (the process list); null where it cannot be read */
export async function processTreeMemory(root: number, platform: string = process.platform, proc = "/proc"): Promise<number | null> {
  try {
    if (platform === "linux") return existsSync(join(proc, String(root))) ? treeMemory(root, linuxRows(proc)) : null;
    if (platform === "darwin") return treeMemory(root, processRows((await run("/bin/ps", ["-A", "-o", "pid=,ppid=,rss="])).stdout, 1024));
    if (platform === "win32") return treeMemory(root, processRows((await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_PROCESSES], { windowsHide: true })).stdout, 1));
  } catch {}
  return null;
}

/** one started browser, its proxy, and who owns which of its tabs */
class Running {
  readonly owners = new Map<string, string>();
  readonly targets = new Map<string, TargetInfo>();
  readonly clients = new Set<Client>();
  /** every session a client made or its pages' own (frames, workers): id -> client */
  readonly sessions = new Map<string, Client>();
  /** each of those sessions: id -> the tab it is on, whose holder its commands wait for */
  readonly tabOf = new Map<string, string>();
  /** the server's own session on each tab, for its pictures and a holder's input, kept while the tab lives */
  readonly pictures = new Map<string, Promise<string>>();
  /** a holder's input to each tab, one after the other in the order it came */
  readonly inputs = new Map<string, Promise<unknown>>();
  /** the file chooser each held tab's page opened last */
  readonly choosers = new Map<string, Chooser>();
  /** tabs a picture is being taken of now */
  readonly picturing = new Set<string>();
  /** tabs of a launch whose token was taken back, closing: still its own until gone, but shown to no new connection */
  readonly closing = new Set<string>();
  /**
   * In the person's own browser, the server's session on each agent's tab that screens its requests (ServerBrowser.screenOn),
   * apart from the one of its pictures and input, which may be dropped and made anew: once it is set up, the tab is driven
   */
  readonly screens = new Map<string, Promise<string>>();
  /** those screening sessions: id -> their tab, which closes if its screening ends */
  readonly screening = new Map<string, string>();
  /** the server's own sessions (pictures, live pictures, a holder's input): id -> what hears their events */
  readonly own = new Map<string, (message: CdpMessage) => void>();
  /** the tabs someone watches live */
  readonly casts = new Map<string, TabCast>();
  /** the downloads of this run, newest last, each with the launch whose tab began it */
  readonly downloads = new Map<string, ServerBrowserResult & { grant: string }>();
  /** a download a launch's page told of on its own session (a frame of the page, say): its tab, before the browser tells it */
  private readonly begun = new Map<string, string>();
  /** downloads of a launch's tab refused as they began: its agent hears how they end */
  private readonly refused = new Map<string, string>();
  /** downloads told cancelled in place of their completion (`overrules`), so a page's own word of it is told the same */
  private readonly overruled = new Set<string>();
  idleSince: number;
  /**
   * The person's own browser, which no proxy of Ovis's stands before: which one, and the rules each request of an agent's
   * tab is screened by on the tab itself (ServerBrowser.screen); null for a browser Ovis started.
   */
  external: { browser: OwnAttach; rules: ProxyRules } | null = null;
  /** set once Ovis lets go of the person's own browser: an agent's popup opened meanwhile is closed, not adopted */
  stopping = false;
  /** told of each page the person's browser attached this connection to, paused until it is let go on (ServerBrowser.newPage) */
  onPage: (params: Record<string, unknown>) => void = () => {};

  constructor(readonly pipe: CdpLink, readonly proxy: PolicyProxy | null, readonly policy: () => BrowserPolicy, readonly holds: TabHolds, readonly dir: string, private clock: () => number, readonly downloadDir: string, private owner: (grant: string) => string | null, private maxDownloadBytes: number, private maxDownloads: number) {
    this.idleSince = clock();
    pipe.listen((message) => this.receive(message));
  }

  /** the files a person gave a tab's file choosers, kept while the tab lives */
  uploads(targetId: string): string {
    return join(this.dir, "uploads", targetId);
  }


  /**
   * A download of an agent's tab is kept in the browser's folder, under its id (`allowAndName`), told to that launch's
   * connections as the browser tells it, and copied, once done, where a connection of the launch asked downloads to go
   * (its Playwright reads them there). One of no agent's tab, of an address refused where it began or past
   * MAX_DOWNLOAD_BYTES is cancelled; past MAX_DOWNLOADS the oldest finished one goes, and while every kept one still
   * downloads a new one is cancelled, so none ever goes on unbounded.
   */
  private download(method: string, params: Record<string, unknown>): void {
    const guid = params["guid"] as string;
    const tell = (grant: string | undefined) => { for (const client of this.clients) if (client.grant.grant === grant) client.tell({ method, params }); };
    const cancel = () => { void this.pipe.send("Browser.cancelDownload", { guid }).catch(() => {}); };
    if (this.overrules(guid, params)) params = this.overrule(guid, params);
    // one refused as it began is still its agent's to hear: began, then cancelled
    const refused = this.refused.get(guid);
    if (refused !== undefined) {
      tell(refused);
      if (params["state"] === "canceled") {
        this.refused.delete(guid);
        this.removeFile(guid);
      }
      return;
    }
    if (method === "Browser.downloadWillBegin") {
      const tab = this.owners.has(params["frameId"] as string) ? params["frameId"] as string : this.begun.get(guid);
      this.begun.delete(guid);
      const grant = tab === undefined ? undefined : this.owners.get(tab);
      const page = tab === undefined ? undefined : this.targets.get(tab)?.url;
      // a data: or blob: address is decided by the page it began on
      const origin = page === undefined ? null : (() => { try { return new URL(page).origin; } catch { return null; } })();
      const refuse = () => {
        if (grant !== undefined) {
          this.refused.set(guid, grant);
          tell(grant);
        }
        cancel();
      };
      if (grant === undefined || !decide(String(params["url"]), this.policy(), origin).allowed) return refuse();
      if (this.downloads.size >= this.maxDownloads) {
        const oldest = [...this.downloads.values()].find((kept) => kept.done);
        if (oldest === undefined) return refuse();
        this.forget(oldest.id);
      }
      const name = [...String(params["suggestedFilename"] || "download").replace(/[\\/\u0000-\u001f]/g, "_")].slice(0, 200).join("");
      this.downloads.set(guid, { id: guid, name, at: this.clock(), bytes: null, done: false, owner: this.owner(grant), agent: /^([a-z0-9-]+)-[0-9a-f]{32}$/.exec(grant)?.[1] ?? null, grant });
    } else {
      const kept = this.downloads.get(guid);
      if (kept === undefined) return;
      const total = Number(params["totalBytes"]) || 0, received = Number(params["receivedBytes"]) || 0;
      if (params["state"] === "inProgress" && Math.max(total, received) > this.maxDownloadBytes) return cancel();
      if (params["state"] === "completed") {
        Object.assign(kept, { done: true, bytes: received });
        for (const client of this.clients) if (client.grant.grant === kept.grant) client.received(join(this.downloadDir, guid), guid);
      }
    }
    tell(this.downloads.get(guid)?.grant);
    // a cancelled one is told to its agent first, then gone
    if (params["state"] === "canceled") this.forget(guid);
  }

  /**
   * Whether a download's completion must not stand: it was refused as it began or is past MAX_DOWNLOAD_BYTES, and,
   * arriving fast, finished before the browser heard the cancel. Asked of the browser's word and a page's own alike.
   */
  private overrules(guid: string, params: Record<string, unknown>): boolean {
    if (params["state"] !== "completed") return false;
    if (this.overruled.has(guid) || this.refused.has(guid)) return true;
    return this.downloads.has(guid) && Math.max(Number(params["totalBytes"]) || 0, Number(params["receivedBytes"]) || 0) > this.maxDownloadBytes;
  }

  /** a completion that must not stand, told as cancelled (with no file), and remembered for the other word of it */
  private overrule(guid: string, params: Record<string, unknown>): Record<string, unknown> {
    this.overruled.add(guid);
    if (this.overruled.size > this.maxDownloads * 2) this.overruled.delete(this.overruled.values().next().value!);
    const told: Record<string, unknown> = { ...params, state: "canceled" };
    delete told["filePath"];
    return told;
  }

  private forget(guid: string): void {
    this.downloads.delete(guid);
    this.removeFile(guid);
  }

  /** a download's file goes; one the system still holds open (Windows) stays and is said in the log, never ending the server */
  private removeFile(guid: string): void {
    try {
      rmSync(join(this.downloadDir, guid), { force: true });
    } catch (error) {
      console.warn(`The server's browser could not remove a download's file: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  pagesOf(grant: string): TargetInfo[] {
    return [...this.owners].flatMap(([id, owner]) => owner === grant && this.targets.has(id) && !this.closing.has(id) ? [this.targets.get(id)!] : []);
  }

  /** a tab is a launch's: its connections are told, and attached where they asked to be */
  /** tab creations, one at a time: each is held to the limits only once the one before it has its tab */
  private creations: Promise<unknown> = Promise.resolve();
  /** the launch whose tab is being made now: that tab counts against the limits before the browser has it */
  private making: string | null = null;

  /** whether `grant`'s launch may have one more tab, a popup of its pages included */
  roomFor(grant: string): boolean {
    return this.pagesOf(grant).length + (this.making === grant ? 1 : 0) < MAX_AGENT_TABS && this.owners.size + (this.making === null ? 0 : 1) < MAX_TABS;
  }

  /** a new tab of `grant`'s launch, made by `make` once the one made before it is there and while there is room */
  makeTab(grant: string, make: () => Promise<string>): Promise<string> {
    const next = this.creations.then(async () => {
      if (!this.roomFor(grant)) throw refused("You have the most tabs there may be: close one first.");
      this.making = grant;
      try {
        const targetId = await make();
        this.making = null;
        await this.adopt(targetId, grant);
        return targetId;
      } finally {
        this.making = null;
      }
    });
    this.creations = next.catch(() => {});
    return next;
  }

  /** told of each tab that becomes a launch's */
  onAdopt: (targetId: string) => void = () => {};

  async adopt(targetId: string, grant: string): Promise<void> {
    // a tab made while Ovis lets go of the person's browser is closed, never left there with no owner
    if (this.stopping && this.external !== null) {
      await this.pipe.send("Target.closeTarget", { targetId }).catch(() => {});
      throw refused("Ovis is letting go of this browser.");
    }
    this.owners.set(targetId, grant);
    this.onAdopt(targetId);
    if (!this.targets.has(targetId)) {
      const { targetInfo } = await this.pipe.send("Target.getTargetInfo", { targetId }) as { targetInfo: TargetInfo };
      this.targets.set(targetId, targetInfo);
    }
    for (const client of this.clients) if (client.grant.grant === grant) await client.adopted(this.targets.get(targetId)!);
  }

  private receive(message: CdpMessage): void {
    const params = message.params ?? {};
    if (message.sessionId !== undefined) {
      const client = this.sessions.get(message.sessionId);
      if (message.method === "Target.attachedToTarget" && client && typeof params["sessionId"] === "string") {
        this.sessions.set(params["sessionId"], client);
        client.child(params["sessionId"], message.sessionId);
        const tab = this.tabOf.get(message.sessionId);
        if (tab !== undefined) this.tabOf.set(params["sessionId"], tab);
      }
      // a page's own word of a download names its session, so the tab whose frame began it is known whichever frame it was
      if (message.method === "Page.downloadWillBegin" && client) {
        const tab = client.tabOf(message.sessionId);
        if (tab !== null && typeof params["guid"] === "string") this.begun.set(params["guid"], tab);
      }
      // a page's own word of a completion told cancelled by the browser's (`overrules`), before or after it, is the same
      const told = message.method === "Page.downloadProgress" && typeof params["guid"] === "string" && this.overrules(params["guid"], params)
        ? { ...message, params: this.overrule(params["guid"], params) }
        : message;
      if (message.method === "Target.detachedFromTarget" && typeof params["sessionId"] === "string") {
        this.sessions.delete(params["sessionId"]);
        this.tabOf.delete(params["sessionId"]);
      }
      if (client) client.tell(told);
      else this.own.get(message.sessionId)?.(told);
      return;
    }
    switch (message.method) {
      case "Target.targetCreated":
      case "Target.targetInfoChanged": {
        const info = params["targetInfo"] as TargetInfo;
        this.targets.set(info.targetId, info);
        const owner = this.owners.get(info.targetId);
        if (owner !== undefined) {
          for (const client of this.clients) if (client.grant.grant === owner) client.changed(info);
          // a watched tab on a page refused now is watched no more
          if (info.url !== "about:blank" && !decide(info.url, this.policy()).allowed) this.casts.get(info.targetId)?.end("none");
          return;
        }
        // a popup of a launch's tab is that launch's, within its limits
        const opener = info.openerId === undefined ? undefined : this.owners.get(info.openerId);
        if (message.method === "Target.targetCreated" && info.type === "page" && opener !== undefined) {
          if (this.stopping || !this.roomFor(opener)) void this.pipe.send("Target.closeTarget", { targetId: info.targetId }).catch(() => {});
          else void this.adopt(info.targetId, opener).catch(() => {});
        }
        return;
      }
      case "Target.targetDestroyed": {
        const targetId = params["targetId"] as string;
        const owner = this.owners.get(targetId);
        this.targets.delete(targetId);
        this.pictures.delete(targetId);
        this.screens.delete(targetId);
        this.inputs.delete(targetId);
        this.owners.delete(targetId);
        this.closing.delete(targetId);
        this.casts.get(targetId)?.end();
        this.holds.drop(targetId);
        this.choosers.delete(targetId);
        rmSync(this.uploads(targetId), { recursive: true, force: true });
        if (owner !== undefined) for (const client of this.clients) if (client.grant.grant === owner) client.destroyed(targetId);
        return;
      }
      case "Browser.downloadWillBegin":
      case "Browser.downloadProgress":
        // the person's own browser tells of their own downloads too, which are never Ovis's to keep or cancel
        if (this.external === null) this.download(message.method, params);
        return;
      case "Target.attachedToTarget":
        this.onPage(params);
        return;
      case "Target.detachedFromTarget": {
        const sessionId = params["sessionId"] as string;
        // an agent's tab whose requests are no longer screened is not left to load anything
        const unscreened = this.screening.get(sessionId);
        this.screening.delete(sessionId);
        if (unscreened !== undefined && this.owners.has(unscreened)) void this.pipe.send("Target.closeTarget", { targetId: unscreened }).catch(() => {});
        const client = this.sessions.get(sessionId);
        this.sessions.delete(sessionId);
        this.tabOf.delete(sessionId);
        this.own.delete(sessionId);
        client?.detached(sessionId, params);
        return;
      }
    }
  }
}

/**
 * One tab watched live (server/browser-host/live.ts): the browser draws its pictures (`Page.startScreencast`) while at
 * least one viewer watches, at the smallest size and quality any viewer takes, and is told to draw the next
 * (`Page.screencastFrameAck`) only once a viewer can take one.
 */
class TabCast implements LiveSource {
  private readonly viewers = new Set<LiveViewer>();
  private session: Promise<string> | null = null;
  private starts: Promise<void> = Promise.resolve();
  private started: { quality: number; width: number } | null = null;
  private held: number | null = null;
  private last: Uint8Array | null = null;
  private quality = 0;
  private width = 0;

  constructor(private running: Running, private targetId: string) {}

  add(viewer: LiveViewer): LiveSource | "busy" {
    if (this.viewers.size >= MAX_VIEWERS) return "busy";
    this.viewers.add(viewer);
    viewer.controlled = this.running.holds.holder(this.targetId) !== null;
    const { quality, maxWidth } = this.limits();
    if (this.session === null || quality < this.quality || maxWidth < this.width) this.restart(quality, maxWidth);
    return this;
  }

  leave(viewer: LiveViewer): void {
    if (!this.viewers.delete(viewer)) return;
    if (this.viewers.size > 0) {
      // the viewers left may take larger pictures than the one that went
      const { quality, maxWidth } = this.limits(true);
      if (quality > this.quality || maxWidth > this.width) this.restart(quality, maxWidth);
      return;
    }
    this.running.casts.delete(this.targetId);
    void this.stop();
  }

  latest(): Uint8Array | null {
    return this.last;
  }

  ready(): void {
    if (this.held === null || this.session === null) return;
    const frame = this.held;
    this.held = null;
    void this.session.then((sessionId) => this.running.pipe.send("Page.screencastFrameAck", { sessionId: frame }, sessionId)).catch(() => {});
  }

  smaller(): boolean {
    // the quality first, then the width: a page full of text is over the relay's size at 960 px even at quality 20; at
    // 480 px and quality 20 such a page drawn in a wide face (DejaVu Sans) is still just over it, so the quality goes once more
    if (this.quality > 20) this.restart(this.quality - 10, this.width);
    else if (this.width > SMALLEST_WIDTH) this.restart(this.quality, Math.max(SMALLEST_WIDTH, this.width - 160));
    else if (this.quality > SMALLEST_QUALITY) this.restart(SMALLEST_QUALITY, this.width);
    else return false;
    return true;
  }

  /** a person took the tab or gave it back */
  controlled(held: boolean): void {
    for (const viewer of this.viewers) viewer.controlled = held;
  }

  /** the tab went away, or its page is refused now: every viewer is told */
  end(reason: LiveEndReason = "closed"): void {
    for (const viewer of [...this.viewers]) viewer.end(reason);
  }

  /** the smallest any viewer takes; a quality lowered for a picture too large is kept unless `anew` */
  private limits(anew = false): Pick<LiveLimits, "quality" | "maxWidth"> {
    const all = [...this.viewers].map((viewer) => viewer.limits);
    return { quality: Math.min(...all.map((each) => each.quality), anew ? Infinity : this.quality || Infinity), maxWidth: Math.min(...all.map((each) => each.maxWidth), anew ? Infinity : this.width || Infinity) };
  }

  /** the browser draws at these limits from now; one start after another, each with the limits asked for last */
  private restart(quality: number, maxWidth: number): void {
    this.quality = quality;
    this.width = maxWidth;
    this.held = null;
    this.session ??= this.running.pipe.send("Target.attachToTarget", { targetId: this.targetId, flatten: true }).then((answer) => {
      const sessionId = answer["sessionId"] as string;
      this.running.own.set(sessionId, (message) => this.heard(message));
      return sessionId;
    });
    const session = this.session;
    this.starts = this.starts.then(async () => {
      if (this.session !== session || (this.started?.quality === this.quality && this.started.width === this.width)) return;
      const sessionId = await session;
      const asked = { quality: this.quality, width: this.width };
      await this.running.pipe.send("Page.stopScreencast", {}, sessionId).catch(() => {});
      await this.running.pipe.send("Page.startScreencast", { format: "jpeg", quality: asked.quality, maxWidth: asked.width, maxHeight: asked.width, everyNthFrame: 1 }, sessionId);
      this.started = asked;
    }).catch(() => this.end());
  }

  private heard(message: CdpMessage): void {
    if (message.method !== "Page.screencastFrame") return;
    const params = message.params as { data: string; sessionId: number };
    const picture = Buffer.from(params.data, "base64");
    // held before any viewer takes it: a viewer without acks tells the browser to go on as it sends
    this.held = params.sessionId;
    this.last = picture;
    const taken = [...this.viewers].map((viewer) => viewer.offer(picture)).some(Boolean);
    // a viewer that can take the next one: the browser draws it now; else once one has taken this. One no viewer took
    // (too large) is not acked while the browser starts anew at a smaller size; at the smallest it is, so the viewers
    // see the pictures that are still too large and end the watch
    const smallest = this.quality <= SMALLEST_QUALITY && this.width <= SMALLEST_WIDTH;
    if (taken ? [...this.viewers].some((viewer) => viewer.waiting) : smallest) this.ready();
  }

  private async stop(): Promise<void> {
    const session = this.session;
    this.session = null;
    this.started = null;
    const sessionId = session === null ? null : await session.catch(() => null);
    if (sessionId === null) return;
    this.running.own.delete(sessionId);
    await this.running.pipe.send("Page.stopScreencast", {}, sessionId).catch(() => {});
    await this.running.pipe.send("Target.detachFromTarget", { sessionId }).catch(() => {});
  }
}

/** one connection: the tabs of one launch */
class Client implements CdpSession {
  private disposed = false;
  private discover = false;
  private autoAttach = false;
  /** this connection's sessions on its tabs: id -> target */
  private pageSessions = new Map<string, string>();
  /** where this connection asked downloads to go (Playwright's own folder), so it finds them there */
  private downloadPath: string | null = null;
  /** the sessions of frames and workers under this connection's pages: id -> tab */
  private childTabs = new Map<string, string>();

  constructor(private running: () => Promise<Running>, readonly grant: AgentGrant, private send: CdpSend, private still: () => boolean, private started: () => Promise<Running> | null) {}

  /** a command that waited for a person to give the tab back goes on only while its launch's token is still there */
  private mustStill(): void {
    if (!this.still()) throw refused("This agent's token for the Ovis browser was taken back.");
  }

  dispose(): void {
    this.disposed = true;
    // a connection that never sent a command started no browser: none is started (or asked to allow Ovis) for its end
    void this.started()?.then((running) => {
      running.clients.delete(this);
      for (const [sessionId, client] of [...running.sessions]) {
        if (client !== this) continue;
        running.sessions.delete(sessionId);
        running.tabOf.delete(sessionId);
        if (this.pageSessions.has(sessionId)) void running.pipe.send("Target.detachFromTarget", { sessionId }).catch(() => {});
      }
    }, () => {});
  }

  /** the tab a session of this connection is on, a frame's or worker's session by the page that has it */
  tabOf(sessionId: string): string | null {
    return this.pageSessions.get(sessionId) ?? this.childTabs.get(sessionId) ?? null;
  }

  /** a session the page's own debugger made under `parent` (a frame, a worker): on the tab its parent is on */
  child(sessionId: string, parent: string): void {
    const tab = this.tabOf(parent);
    if (tab !== null) this.childTabs.set(sessionId, tab);
  }

  /** a download of this launch is done: a copy where this connection asked downloads to go */
  received(file: string, guid: string): void {
    if (this.downloadPath === null) return;
    try {
      mkdirSync(this.downloadPath, { recursive: true });
      copyFileSync(file, join(this.downloadPath, guid));
    } catch {}
  }

  tell(message: CdpMessage): void {
    this.send({ method: message.method, params: message.params, sessionId: message.sessionId });
  }

  changed(info: TargetInfo): void {
    if (this.discover) this.send({ method: "Target.targetInfoChanged", params: { targetInfo: info } });
  }

  destroyed(targetId: string): void {
    for (const [sessionId, target] of [...this.pageSessions]) if (target === targetId) this.pageSessions.delete(sessionId);
    if (this.discover) this.send({ method: "Target.targetDestroyed", params: { targetId } });
  }

  detached(sessionId: string, params: Record<string, unknown>): void {
    this.pageSessions.delete(sessionId);
    this.send({ method: "Target.detachedFromTarget", params });
  }

  async adopted(info: TargetInfo): Promise<void> {
    if (this.discover) this.send({ method: "Target.targetCreated", params: { targetInfo: info } });
    if (this.autoAttach && ![...this.pageSessions.values()].includes(info.targetId)) await this.attach(await this.running(), info.targetId);
  }

  private own(running: Running, targetId: unknown): TargetInfo {
    const info = typeof targetId === "string" && running.owners.get(targetId) === this.grant.grant ? running.targets.get(targetId) : undefined;
    if (info === undefined) throw refused("No such target of yours.");
    return info;
  }

  /** a flat session of this connection's own on the tab: it enables its own domains and hears its own events */
  private async attach(running: Running, targetId: string): Promise<string> {
    const info = this.own(running, targetId);
    const { sessionId } = await running.pipe.send("Target.attachToTarget", { targetId, flatten: true }) as { sessionId: string };
    running.sessions.set(sessionId, this);
    running.tabOf.set(sessionId, targetId);
    this.pageSessions.set(sessionId, targetId);
    this.send({ method: "Target.attachedToTarget", params: { sessionId, targetInfo: { ...info, attached: true }, waitingForDebugger: false } });
    return sessionId;
  }

  async handle(command: CdpCommand): Promise<object> {
    const running = await this.running();
    // a connection that closed while the browser started is not one of its clients: it would keep it from going idle
    if (this.disposed) throw refused("The connection closed.");
    running.clients.add(this);
    if (command.sessionId !== undefined) return this.page(running, command);
    const params = command.params ?? {};
    switch (command.method) {
      case "Browser.getVersion":
      case "Target.getBrowserContexts":
        return running.pipe.send(command.method);
      case "Target.setDiscoverTargets":
        this.discover = params["discover"] === true;
        if (this.discover) for (const info of running.pagesOf(this.grant.grant)) this.send({ method: "Target.targetCreated", params: { targetInfo: info } });
        return {};
      case "Target.setAutoAttach":
        this.autoAttach = params["autoAttach"] === true;
        if (this.autoAttach) {
          const attached = new Set(this.pageSessions.values());
          // a tab that closed while the ones before it were attached (one of a launch whose token was taken back) is skipped, not the connection failed
          for (const info of running.pagesOf(this.grant.grant)) {
            if (!attached.has(info.targetId)) await this.attach(running, info.targetId).catch((error: unknown) => { if (running.owners.get(info.targetId) === this.grant.grant) throw error; });
          }
        }
        return {};
      case "Target.getTargets":
        return { targetInfos: running.pagesOf(this.grant.grant) };
      case "Target.getTargetInfo":
        return params["targetId"] === undefined ? running.pipe.send("Target.getTargetInfo") : { targetInfo: this.own(running, params["targetId"]) };
      case "Target.attachToTarget":
        return { sessionId: await this.attach(running, params["targetId"] as string) };
      case "Target.detachFromTarget": {
        const sessionId = params["sessionId"];
        if (typeof sessionId !== "string" || !this.pageSessions.has(sessionId)) throw refused(`No session ${String(sessionId)}.`);
        return running.pipe.send("Target.detachFromTarget", { sessionId });
      }
      case "Target.createTarget": {
        const url = typeof params["url"] === "string" && params["url"] !== "" ? params["url"] : "about:blank";
        if (params["browserContextId"] !== undefined) throw refused("The Ovis browser has one profile: open the tab without a browser context.");
        if (url !== "about:blank" && !decide(url, running.policy()).allowed) throw refused("That address is blocked or is not a web address.");
        // in the person's own browser each agent tab is a window of its own, never one among their tabs, and it loads
        // only once its requests are screened (ServerBrowser.ownSession)
        const external = running.external !== null;
        const targetId = await running.makeTab(this.grant.grant, async () => (await running.pipe.send("Target.createTarget", { url: external ? "about:blank" : url, ...(external ? { newWindow: true } : {}), ...(params["background"] === true ? { background: true } : {}) }) as { targetId: string }).targetId);
        if (external && url !== "about:blank") {
          const { errorText } = await running.pipe.send("Page.navigate", { url }, await screened(running, targetId)) as { errorText?: string };
          if (errorText) throw refused(`The page did not load: ${errorText}`);
        }
        return { targetId };
      }
      case "Target.closeTarget":
        this.own(running, params["targetId"]);
        // nor is a tab a person holds closed under them
        await running.holds.free(params["targetId"] as string);
        this.mustStill();
        return running.pipe.send("Target.closeTarget", { targetId: params["targetId"] });
      case "Browser.setDownloadBehavior":
        // the browser's own behaviour stays Ovis's; where this connection wants its downloads is remembered
        this.downloadPath = (params["behavior"] === "allow" || params["behavior"] === "allowAndName") && typeof params["downloadPath"] === "string" ? params["downloadPath"] : null;
        return {};
      case "Browser.getWindowForTarget":
        this.own(running, params["targetId"]);
        return running.pipe.send("Browser.getWindowForTarget", { targetId: params["targetId"] });
      default:
        if (CDP_NOOP.has(command.method)) return {};
        throw refused(`${command.method} is not offered by the Ovis browser.`, -32601);
    }
  }

  private async page(running: Running, command: CdpCommand): Promise<object> {
    const sessionId = command.sessionId!;
    if (running.sessions.get(sessionId) !== this) throw refused(`No session ${sessionId}.`);
    const params = command.params ?? {};
    const { method } = command;
    if (method === "Target.setDiscoverTargets" || method === "Page.setDownloadBehavior") return {};
    if (method.startsWith("Browser.") || (method.startsWith("Target.") && !PAGE_TARGET.has(method))) throw refused(`${method} is not offered on a tab of the Ovis browser.`);
    if ((method === "Target.attachToTarget" || method === "Target.getTargetInfo") && params["targetId"] !== undefined) this.own(running, params["targetId"]);
    if (running.external !== null && (PROFILE_WIDE.test(method) || (method === "Network.getCookies" && params["urls"] !== undefined) || (method === "Fetch.continueRequest" && params["url"] !== undefined))) {
      throw refused(`${method} is not offered on a tab of the person's own browser: it reaches past the tab.`);
    }
    // a person holds the tab: the command waits until they give it back (failing it would leave a client such as
    // Playwright believing the page gone); the client's own timeouts still apply. Only letting a frame or worker the
    // page made run goes at once: the client attached it paused, and held back it would freeze the person's page too
    const tab = running.tabOf.get(sessionId);
    // in the person's own browser nothing is sent to a tab before its requests are screened
    if (tab !== undefined && running.external !== null) await screened(running, tab);
    if (tab !== undefined && method !== "Runtime.runIfWaitingForDebugger") {
      await running.holds.free(tab);
      // what the person sent before giving it back lands first
      await running.inputs.get(tab);
      this.mustStill();
    }
    if (method === "Page.navigate" && params["url"] !== "about:blank" && !decide(String(params["url"]), running.policy()).allowed) {
      return { frameId: "", errorText: "net::ERR_BLOCKED_BY_CLIENT" };
    }
    return running.pipe.send(method, params, sessionId);
  }
}

export class ServerBrowser {
  readonly door: CdpDoor;
  private running: Promise<Running> | null = null;
  private closing: Promise<void> = Promise.resolve();
  /** the browser once it has started, while it runs */
  private current: Running | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly now: () => number;
  private readonly heldListeners = new Set<(tab: string, holder: object | null) => void>();
  private readonly chooserListeners = new Set<(tab: string, holder: object, chooser: Chooser) => void>();
  /** agents' windows in the person's browser when it let go of Ovis, to close once it lets Ovis in again */
  private leftOpen: { portFile: string; tabs: string[] } | null = null;
  /** the person's browser (its DevToolsActivePort file) the running launch is of; null for one Ovis starts */
  private runningFor: string | null = null;
  /**
   * The person's browser while Ovis connects to it: whether it still asks them to let Ovis in (its Allow prompt), since
   * when, and what stops the connecting when it is let go of
   */
  private attaching: { browser: OwnAttach; abort: AbortController; since: number; asking: boolean } | null = null;

  constructor(private options: ServerBrowserOptions) {
    this.now = options.now ?? Date.now;
    this.door = new CdpDoor(() => options.enabled() ? this.back() : null, options.tokensDir, join(options.dir, "cdp.json"));
  }

  /** whether its setting is on: the right panel shows its cards only then */
  get enabled(): boolean {
    return this.options.enabled();
  }

  /** the endpoint's port file, which the server's agent launches read (server/agent-launch.ts) */
  get portFile(): string {
    return join(this.options.dir, "cdp.json");
  }

  /** opens the endpoint; the browser itself starts when an agent first comes */
  async start(): Promise<void> {
    await this.door.start();
    this.timer ??= setInterval(() => void this.sweep(), SWEEP_MS);
    this.timer.unref?.();
  }

  /** closes the endpoint and the browser; settles once the browser's process ended (on Windows its profile is held till then) */
  stop(keep = true): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.door.stop(keep);
    return this.close();
  }

  get started(): boolean {
    return this.running !== null;
  }

  /** closes the browser (its tabs go with it); the next agent that comes starts it again. Settles once its process ended */
  close(): Promise<void> {
    const running = this.running;
    this.running = null;
    // the person's browser Ovis still connects to (asking them, or not answering yet) is not waited for: the next one chosen starts at once
    this.attaching?.abort.abort();
    this.ended(this.current);
    if (running === null) return this.closing;
    // the next start waits for it: the profile is this one's until its process ended
    this.closing = running.then(async (each) => {
      for (const tab of [...each.owners.keys()]) each.holds.drop(tab);
      // the person's own browser stays: only the agents' windows close, a popup they open meanwhile too
      each.stopping = true;
      // a browser that stops answering keeps none of this waiting: the next start waits on it
      if (each.external !== null) await Promise.race([Promise.allSettled([...each.owners.keys()].map((targetId) => each.pipe.send("Target.closeTarget", { targetId }))), new Promise((late) => setTimeout(late, CLOSE_MS))]);
      each.pipe.close();
      each.proxy?.stop();
      return each.pipe.exited;
    }, () => {});
    return this.closing;
  }

  /** the person's own browser Ovis holds a connection to now: its id and name; null for none */
  get attached(): { id: string; name: string } | null {
    const browser = this.current?.external?.browser;
    return browser === undefined ? null : { id: browser.id, name: browser.name };
  }

  /** brings an agent's window in the person's own browser to the front on the PC: false for no such tab, or a browser without windows */
  async front(targetId: string): Promise<boolean> {
    const running = await this.runningNow();
    if (!running || running.external === null || !running.owners.has(targetId)) return false;
    return running.pipe.send("Target.activateTarget", { targetId }).then(() => true, () => false);
  }

  /** the agents' tabs while the browser runs; none when it does not, which this never starts */
  async tabs(): Promise<ServerBrowserTab[]> {
    const running = await this.runningNow();
    if (!running) return [];
    return [...running.owners].flatMap(([targetId, grant]) => {
      const info = running.targets.get(targetId);
      if (info === undefined) return [];
      const decision = decide(info.url, running.policy());
      const owner = this.paneOf(grant);
      // before a page names itself the browser titles it by its whole address, query included, which may carry a token
      const title = info.title === info.url || info.title === info.url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "") ? "" : info.title;
      return [{ id: targetId, title, address: decision.allowed ? shownAddress(decision) : "", owner, agent: /^([a-z0-9-]+)-[0-9a-f]{32}$/.exec(grant)?.[1] ?? null }];
    });
  }

  /** the pane a launch's token is beside now */
  private paneOf(grant: string): string | null {
    try {
      return readFileSync(join(this.options.tokensDir, `${grant}.pane`), "utf8").trim() || null;
    } catch {
      return null;
    }
  }

  /** what the agents' tabs downloaded while the browser runs, newest first */
  async results(): Promise<ServerBrowserResult[]> {
    const running = await this.runningNow();
    return running ? [...running.downloads.values()].reverse().map(({ grant: _grant, ...result }) => result) : [];
  }

  /** where a finished download is, and its name; null for none */
  async resultFile(id: string): Promise<{ path: string; name: string } | null> {
    const running = await this.runningNow();
    const kept = running?.downloads.get(id);
    return running && kept?.done ? { path: join(running.downloadDir, id), name: kept.name } : null;
  }

  /** a small JPEG of an agent's tab as it is now, at most PICTURE_WIDTH wide; null for no such tab or no picture */
  async picture(targetId: string): Promise<Blob | null> {
    const running = await this.runningNow();
    const info = running?.targets.get(targetId);
    // a tab the list shows no address of (its page refused) is not pictured either; one picture of a tab at a time
    if (!running || !running.owners.has(targetId) || info === undefined || running.picturing.has(targetId)) return null;
    if (info.url !== "about:blank" && !decide(info.url, running.policy()).allowed) return null;
    const session = this.ownSession(running, targetId);
    // a tab that does not answer (its page busy in a long script) gives no picture: it is given up after PICTURE_WAIT_MS, never held as long as the request
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((done) => { timer = setTimeout(() => done(null), PICTURE_WAIT_MS); });
    running.picturing.add(targetId);
    const taking = this.takePicture(running, session);
    // the tab's next picture waits for this one's answer from the browser, however late
    void taking.then((picture) => {
      running.picturing.delete(targetId);
      // a session the browser ended (its renderer gone) is made anew for the next picture
      if (picture === null) this.dropOwnSession(running, targetId, session);
    });
    try {
      return await Promise.race([taking, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * A viewer of an agent's tab as it changes (server/browser-host/live.ts), within `limits`: it finds no tab when the
   * browser does not run, the tab is no agent's or its page is refused, and `busy` past MAX_VIEWERS.
   */
  viewer(tab: string, limits: LiveLimits): LiveViewer {
    return new LiveViewer(tab, limits, (viewer) => {
      const running = this.current;
      const info = running?.targets.get(tab);
      if (!running || !running.owners.has(tab) || info === undefined) return "none";
      if (info.url !== "about:blank" && !decide(info.url, running.policy()).allowed) return "none";
      let cast = running.casts.get(tab);
      if (cast === undefined) {
        cast = new TabCast(running, tab);
        running.casts.set(tab, cast);
      }
      return cast.add(viewer);
    });
  }

  /** someone took an agent's tab (its holder), or it was given back (null) */
  onHeld(listener: (tab: string, holder: object | null) => void): () => void {
    this.heldListeners.add(listener);
    return () => this.heldListeners.delete(listener);
  }

  /** `holder` takes an agent's tab from its agent: false while another holds it, null for no such tab */
  async take(targetId: string, holder: object): Promise<boolean | null> {
    const running = await this.runningNow();
    if (!running || !running.owners.has(targetId)) return null;
    return running.holds.take(targetId, holder);
  }

  async give(targetId: string, holder: object): Promise<void> {
    (await this.runningNow())?.holds.give(targetId, holder);
  }

  /** the holder's connection ended: every tab it held goes back to its agent */
  async leave(holder: object): Promise<void> {
    (await this.runningNow())?.holds.leave(holder);
  }

  /**
   * The holder's input in the tab, after its input before: false when it does not hold the tab. A copy answers the
   * tab's selected text.
   */
  async input(targetId: string, holder: object, input: BrowserInput): Promise<false | { copied?: string }> {
    const running = await this.runningNow();
    if (!running || !running.holds.touch(targetId, holder)) return false;
    const session = this.ownSession(running, targetId);
    const send = async (): Promise<{ copied?: string }> => {
      const sessionId = await session;
      if (input.kind === "copy") {
        const { result } = await running.pipe.send("Runtime.evaluate", { expression: SELECTED_TEXT, returnByValue: true }, sessionId) as { result: { value?: unknown } };
        return { copied: typeof result.value === "string" ? result.value : "" };
      }
      const { cssVisualViewport: view } = await running.pipe.send("Page.getLayoutMetrics", {}, sessionId) as { cssVisualViewport: { clientWidth: number; clientHeight: number } };
      const call = cdpInput(input, { width: view.clientWidth, height: view.clientHeight });
      await running.pipe.send(call.method, call.params, sessionId);
      return {};
    };
    const run = () => send().catch((error: unknown) => {
      // a session the browser ended (its renderer gone) is made anew for the next input
      this.dropOwnSession(running, targetId, session);
      throw error;
    });
    const done = (running.inputs.get(targetId) ?? Promise.resolve()).then(run);
    running.inputs.set(targetId, done.catch(() => {}));
    return done;
  }

  /** a page opened a file chooser while a person held its tab: their device is to send the files under its ticket */
  onChooser(listener: (tab: string, holder: object, chooser: Chooser) => void): () => void {
    this.chooserListeners.add(listener);
    return () => this.chooserListeners.delete(listener);
  }

  /** a chunk of a file for the tab's open file chooser, which keeps the tab held while it comes */
  async upload(targetId: string, ticket: string, chunk: { index: number; name: string; offset: number; bytes: Uint8Array }): Promise<ChunkRefusal | "no_chooser" | null> {
    const running = await this.runningNow();
    const chooser = running?.choosers.get(targetId);
    const holder = running?.holds.holder(targetId);
    if (!running || chooser?.ticket !== ticket || holder == null) return "no_chooser";
    running.holds.touch(targetId, holder);
    return chooser.write(chunk.index, chunk.name, chunk.offset, chunk.bytes);
  }

  /** gives the page the files sent under the ticket, each at the size named: "incomplete" while one is short */
  async choose(targetId: string, ticket: string, sizes: readonly number[]): Promise<"no_chooser" | "incomplete" | null> {
    const running = await this.runningNow();
    const chooser = running?.choosers.get(targetId);
    if (!running || chooser?.ticket !== ticket || running.holds.holder(targetId) === null) return "no_chooser";
    const files = chooser.paths(sizes);
    if (files === null) return "incomplete";
    await running.pipe.send("DOM.setFileInputFiles", { files, backendNodeId: chooser.backendNodeId }, await this.ownSession(running, targetId));
    chooser.delivered = true;
    running.choosers.delete(targetId);
    return null;
  }

  /** the server's own session on an agent's tab, made once while the tab lives, and anew after the browser ended it */
  private ownSession(running: Running, targetId: string): Promise<string> {
    let session = running.pictures.get(targetId);
    if (session === undefined) {
      session = running.pipe.send("Target.attachToTarget", { targetId, flatten: true }).then(async (answer) => {
        const sessionId = answer["sessionId"] as string;
        running.own.set(sessionId, (message) => this.ownEvent(running, targetId, message));
        // its page's dialogs and file choosers come to this session (ownEvent)
        await running.pipe.send("Page.enable", {}, sessionId);
        // one the page opened before (a popup's, at its first script) is told to no one: it is cancelled now
        void running.pipe.send("Page.handleJavaScriptDialog", { accept: false }, sessionId).catch(() => {});
        return sessionId;
      });
      running.pictures.set(targetId, session);
      session.catch(() => running.pictures.delete(targetId));
    }
    return session;
  }

  /** a session of the server's own the browser ended: forgotten and let go of, so only the one made anew answers the tab's dialogs */
  private dropOwnSession(running: Running, targetId: string, session: Promise<string>): void {
    if (running.pictures.get(targetId) !== session) return;
    running.pictures.delete(targetId);
    void session.then((sessionId) => {
      running.own.delete(sessionId);
      return running.pipe.send("Target.detachFromTarget", { sessionId });
    }).catch(() => {});
  }

  private ownEvent(running: Running, targetId: string, message: CdpMessage): void {
    if (message.method === "Page.javascriptDialogOpening") return this.answerDialog(running, message);
    if (this.screenEvent(running, targetId, message)) return;
    const holder = running.holds.holder(targetId);
    if (message.method !== "Page.fileChooserOpened" || holder === null) return;
    const params = message.params as { backendNodeId: number; mode: string };
    const before = running.choosers.get(targetId);
    if (before !== undefined && !before.delivered) before.remove();
    const chooser = new Chooser(params.backendNodeId, params.mode === "selectMultiple", running.uploads(targetId));
    running.choosers.set(targetId, chooser);
    for (const listener of this.chooserListeners) listener(targetId, holder, chooser);
  }

  /**
   * A page's dialog (an alert, a confirm, a prompt, a question before leaving it) is answered at once: nobody sees it on
   * the PC, and while it is up its agent's commands and the tab's pictures wait. An alert and a leave question are
   * accepted, a confirm and a prompt cancelled: never "OK" to a question like "Delete everything?". The agent's tool shows
   * it the dialog it met; the tool's instructions say it was answered (server/browser-cdp.ts BROWSER_INSTRUCTIONS).
   */
  private answerDialog(running: Running, message: CdpMessage): void {
    const { type } = message.params as { type: string };
    // the agent's own tool may have answered it first: then there is none to answer
    void running.pipe.send("Page.handleJavaScriptDialog", { accept: type === "alert" || type === "beforeunload" }, message.sessionId).catch(() => {});
  }

  /**
   * The session that screens every request of an agent's tab in the person's own browser (screenOn), made once while the
   * tab lives; a tab it cannot be set up on is closed, never driven unscreened.
   */
  private screenSession(running: Running, targetId: string): Promise<string> {
    let session = running.screens.get(targetId);
    if (session === undefined) {
      session = running.pipe.send("Target.attachToTarget", { targetId, flatten: true }).then(async (answer) => {
        const sessionId = answer["sessionId"] as string;
        running.own.set(sessionId, (message) => { this.screenEvent(running, targetId, message); });
        running.screening.set(sessionId, targetId);
        await this.screenOn(running, sessionId);
        return sessionId;
      });
      running.screens.set(targetId, session);
      session.catch(() => void running.pipe.send("Target.closeTarget", { targetId }).catch(() => {}));
    }
    return session;
  }

  /**
   * Screening on a session of an agent's tab in the person's own browser, as the proxy screens every request of a
   * browser Ovis started: each request pauses until it is decided (screen); the page's service worker is passed by, so
   * its requests are the page's own; and its frames in other processes and its workers come to this connection paused,
   * to be screened the same way before they run (screenChild).
   */
  private async screenOn(running: Running, sessionId: string): Promise<void> {
    await running.pipe.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] }, sessionId);
    await running.pipe.send("Network.enable", {}, sessionId);
    await running.pipe.send("Network.setBypassServiceWorker", { bypass: true }, sessionId);
    await running.pipe.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId);
  }

  /** an event of a screened session of `targetId` (screenOn): whether it was screening's */
  private screenEvent(running: Running, targetId: string, message: CdpMessage): boolean {
    const external = running.external;
    if (external === null) return false;
    const params = message.params ?? {};
    switch (message.method) {
      case "Fetch.requestPaused":
        this.screen(running, external.rules, message);
        return true;
      case "Target.attachedToTarget":
        void this.screenChild(running, targetId, params["sessionId"] as string, (params["targetInfo"] as TargetInfo).type);
        return true;
      case "Target.detachedFromTarget":
        running.own.delete(params["sessionId"] as string);
        return true;
      case "Network.webSocketCreated": {
        // a socket is neither paused nor refused by the browser for a debugger: one to a refused address closes the tab
        const url = String(params["url"]);
        void reach(url, external.rules).then((reached) => {
          if (typeof reached !== "string" || !running.owners.has(targetId)) return;
          console.warn(`The person's browser: an agent's tab opened a socket to a refused address (${reached}); the tab is closed`);
          return running.pipe.send("Target.closeTarget", { targetId });
        }).catch(() => {});
        return true;
      }
      default:
        return message.method?.startsWith("Network.") === true;
    }
  }

  /**
   * A frame or worker of an agent's tab, paused as it starts: screened as the tab is, then let run. One that cannot be
   * screened stays paused: it never runs unscreened.
   */
  private async screenChild(running: Running, targetId: string, sessionId: string, type: string): Promise<void> {
    running.own.set(sessionId, (message) => { this.screenEvent(running, targetId, message); });
    try {
      // a worker's requests are its page's (screened there), and it has no Fetch of its own: only its sockets are its own
      if (type === "worker") await running.pipe.send("Network.enable", {}, sessionId);
      else await this.screenOn(running, sessionId);
    } catch (error) {
      console.warn(`The person's browser: a frame or worker of an agent's tab could not be screened and is kept paused: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    await running.pipe.send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => {});
  }

  /**
   * A page the person's browser opened, paused before its first request (launch asks for every new page so): a popup
   * of an agent's tab is that agent's (Running.receive), so it is screened before it goes on; any other page, the
   * person's own or an agent's new tab (screened before it navigates), goes on at once and is let go of.
   */
  private async newPage(running: Running, params: Record<string, unknown>): Promise<void> {
    // every attach of this connection's own is told too: only a page paused as it starts is newPage's
    if (params["waitingForDebugger"] !== true) return;
    const sessionId = params["sessionId"] as string;
    const info = params["targetInfo"] as TargetInfo;
    try {
      if (info.openerId !== undefined && running.owners.has(info.openerId)) await this.screenSession(running, info.targetId);
    } catch {
      // not screened: it does not go on
      await running.pipe.send("Target.closeTarget", { targetId: info.targetId }).catch(() => {});
      return;
    }
    await running.pipe.send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => {});
    await running.pipe.send("Target.detachFromTarget", { sessionId }).catch(() => {});
  }

  /**
   * A request of an agent's tab in the person's own browser, decided as the proxy decides (proxy.ts reach): the block
   * list, an Ovis server, this PC's own addresses. Only requests that leave for the network are; the browser connects by
   * itself afterwards, so a name that resolves anew in between is not caught as the proxy catches it.
   */
  private screen(running: Running, rules: ProxyRules, message: CdpMessage): void {
    const { requestId, request } = message.params as { requestId: string; request: { url: string } };
    const decided = /^(https?|wss?):/i.test(request.url) ? reach(request.url, rules) : Promise.resolve(null);
    void decided.then((reached) => typeof reached === "string"
      ? running.pipe.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }, message.sessionId)
      : running.pipe.send("Fetch.continueRequest", { requestId }, message.sessionId)).catch(() => {});
  }

  /** while a person holds a tab its page's file choosers come to them, not to a dialog nobody sees on the PC */
  private async intercept(running: Running, targetId: string, held: boolean): Promise<void> {
    if (!held) {
      const chooser = running.choosers.get(targetId);
      if (chooser !== undefined && !chooser.delivered) chooser.remove();
      running.choosers.delete(targetId);
    }
    const sessionId = await this.ownSession(running, targetId);
    await running.pipe.send("Page.setInterceptFileChooserDialog", { enabled: held }, sessionId);
  }

  private async takePicture(running: Running, session: Promise<string>): Promise<Blob | null> {
    try {
      const sessionId = await session;
      const { cssVisualViewport: view } = await running.pipe.send("Page.getLayoutMetrics", {}, sessionId) as { cssVisualViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number } };
      const scale = Math.min(1, PICTURE_WIDTH / Math.max(1, view.clientWidth));
      const { data } = await running.pipe.send("Page.captureScreenshot", {
        format: "jpeg", quality: 50, optimizeForSpeed: true,
        clip: { x: view.pageX, y: view.pageY, width: view.clientWidth, height: view.clientHeight, scale },
      }, sessionId) as { data: string };
      return new Blob([Buffer.from(data, "base64")], { type: "image/jpeg" });
    } catch {
      return null;
    }
  }

  private back(): CdpBack {
    return {
      version: async () => {
        const version = await (await this.forAgent()).pipe.send("Browser.getVersion") as { product: string; userAgent: string; jsVersion: string };
        return { product: version.product, userAgent: version.userAgent, jsVersion: version.jsVersion };
      },
      open: (grant: AgentGrant, send: CdpSend) => new Client(() => this.forAgent(), grant, send, () => existsSync(join(this.options.tokensDir, `${grant.grant}.token`)), () => this.running),
      pages: async (grant: AgentGrant): Promise<CdpPage[]> => (await this.forAgent()).pagesOf(grant.grant).map((info) => ({ id: info.targetId, title: info.title, url: info.url })),
    };
  }

  /**
   * The browser running for what never starts one (the right panel's tabs and results, a tab's picture, a hold): null
   * while none runs, and while the person's browser still asks them to let Ovis in, which can take minutes
   */
  private runningNow(): Promise<Running | null> {
    return this.attaching !== null || this.running === null ? Promise.resolve(null) : this.running.catch(() => null);
  }

  /** whether `running` is the browser chosen for the agents now: the person's own one chosen, or the one Ovis starts */
  private chosen(running: Running): boolean {
    return (this.options.attach?.()?.portFile ?? null) === (running.external?.browser.portFile ?? null);
  }

  /**
   * The browser for an agent's command: one the person's browser has yet to let in (its Allow prompt) is told to the
   * agent after ALLOW_WAIT_MS, while the asking goes on for the next command to find
   */
  private async forAgent(): Promise<Running> {
    const running = this.ensure();
    const chosenNow = () => this.options.attach?.()?.portFile ?? null;
    // the browser this command is for: one chosen instead while it waited is not where it runs
    const forWhich = this.runningFor;
    // the ask of the browser chosen now, not of one let go of (it ends a moment later)
    const asked = () => this.attaching?.asking === true && this.attaching.browser.portFile === (this.options.attach?.()?.portFile ?? null) ? this.attaching : null;
    // a command queued behind one that waited for the answer already is told at once, not after a wait of its own
    const since = asked()?.since;
    const wait = Math.max(0, (this.options.allowWaitMs ?? ALLOW_WAIT_MS) - (since === undefined ? 0 : Date.now() - since));
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // a browser let go of for another chosen meanwhile fails with its own words: the call goes to the one chosen now
      const first = await Promise.race([running, new Promise<null>((late) => { timer = setTimeout(() => late(null), wait); })])
        .catch((error: unknown) => { throw forWhich !== chosenNow() ? refused(SWITCHED) : error; });
      if (first !== null) {
        if (this.chosen(first)) return first;
        throw refused(SWITCHED);
      }
    } finally {
      clearTimeout(timer);
    }
    if (forWhich !== chosenNow()) throw refused(SWITCHED);
    const asking = asked();
    if (asking !== null) throw refused(ownAsking(asking.browser.name));
    // the person's browser let Ovis in but has not answered yet: the command is refused, never run after its caller gave up
    const attach = this.options.attach?.() ?? null;
    if (attach !== null) throw refused(ownSilent(attach.name));
    return running;
  }

  private ensure(): Promise<Running> {
    // another browser was chosen meanwhile, also while this one still asks the person to let Ovis in: it is let go of,
    // and the chosen one is the next
    const wanted = this.options.attach?.()?.portFile ?? null;
    if (this.running !== null && this.runningFor !== wanted) void this.close();
    if (this.running === null) {
      this.runningFor = wanted;
      this.running = this.launch(this.options.attach?.() ?? null);
    }
    const running = this.running;
    // a start that failed is tried again by the next command
    running.catch(() => { if (this.running === running) this.running = null; });
    return running;
  }

  /**
   * Starts the browser chosen when it was asked for (`attach`, the person's own; null for one Ovis starts), whatever is
   * chosen while the one before still closes. The person's browser counts as connecting from this moment until it is
   * set up: what never starts one does not wait on it, and letting it go (close) stops it before it connects too
   */
  private async launch(attach: OwnAttach | null): Promise<Running> {
    const attaching = attach === null ? null : { browser: attach, abort: new AbortController(), since: Date.now(), asking: true };
    if (attaching !== null) this.attaching = attaching;
    try {
      return await this.startFor(attach, attaching);
    } finally {
      if (attaching !== null && this.attaching === attaching) this.attaching = null;
    }
  }

  private async startFor(attach: OwnAttach | null, attaching: { browser: OwnAttach; abort: AbortController; since: number; asking: boolean } | null): Promise<Running> {
    await this.closing;
    if (attaching?.abort.signal.aborted) throw refused(ownUnreachable(attaching.browser.name, "Ovis stopped waiting for it"));
    const program = attach === null ? this.options.program() : null;
    if (attach === null && program === null) throw refused("This PC has no Chrome or Edge for the Ovis browser: download Chrome for Testing in Ovis's Settings, under Browser.");
    const profile = join(this.options.dir, "profile");
    if (attach === null) mkdirSync(profile, { recursive: true, mode: 0o700 });
    // before anything starts: a folder that cannot be cleared fails the launch with nothing left running
    const downloads = join(this.options.dir, "downloads");
    // what a run before kept is no one's now: its list went with it
    rmSync(downloads, { recursive: true, force: true });
    mkdirSync(downloads, { recursive: true, mode: 0o700 });
    rmSync(join(this.options.dir, "uploads"), { recursive: true, force: true });
    let ports: number[] = [];
    const policy = (): BrowserPolicy => {
      const base = this.options.rules.policy();
      return { ...base, ovis: [...base.ovis, ...ports.map((port) => ({ host: "localhost", port }))] };
    };
    const rules: ProxyRules = { ...this.options.rules, policy };
    let pipe: CdpLink, proxy: PolicyProxy | null = null;
    let setup: ReturnType<typeof setTimeout> | undefined;
    if (attach !== null && attaching !== null) {
      ports = this.door.address === null ? [] : [this.door.address];
      if (!existsSync(attach.portFile)) throw refused(ownUnreachable(attach.name, "it is closed, or not opened to agents"));
      const connecting = attaching;
      let link: ChromeSocket;
      try {
        // let in, it asks no more: one that then does not answer is a browser not answering, not the person's ask
        link = await ChromeSocket.connect(attach.portFile, this.options.attachMs ?? ATTACH_MS, connecting.abort.signal, () => { connecting.asking = false; });
      } catch (error) {
        throw refused(ownUnreachable(attach.name, error instanceof Error ? error.message : String(error)));
      }
      // one that stops answering while it is set up below is let go of the same way: every command waiting fails
      // (also when it was let go of in the moment it let Ovis in), or that is not set up within START_MS
      if (connecting.abort.signal.aborted) link.close();
      else connecting.abort.signal.addEventListener("abort", () => link.close(), { once: true });
      setup = setTimeout(() => connecting.abort.abort(), START_MS);
      pipe = link;
    } else {
      proxy = new PolicyProxy(rules);
      const proxyPort = await proxy.start();
      ports = [proxyPort, ...(this.door.address === null ? [] : [this.door.address])];
      try {
        pipe = await ChromePipe.start({ program: program!, profile, proxyPort });
      } catch (error) {
        proxy.stop();
        throw refused(error instanceof Error ? error.message : String(error));
      }
    }
    const holds = new TabHolds((tab, holder) => {
      for (const listener of this.heldListeners) listener(tab, holder);
      running.casts.get(tab)?.controlled(holder !== null);
      if (running.targets.has(tab)) void this.intercept(running, tab, holder !== null).catch((error: unknown) => console.warn(`The server's browser could not ${holder === null ? "stop taking" : "take"} a tab's file choosers: ${error instanceof Error ? error.message : String(error)}`));
    });
    const running: Running = new Running(pipe, proxy, policy, holds, this.options.dir, this.now, downloads, (grant) => this.paneOf(grant), this.options.maxDownloadBytes ?? MAX_DOWNLOAD_BYTES, this.options.maxDownloads ?? MAX_DOWNLOADS);
    if (attach !== null) {
      running.external = { browser: attach, rules };
      // the person's pages open already are attached as the asking starts, not paused: let go of at once
      running.onPage = (params) => void pipe.send("Target.detachFromTarget", { sessionId: params["sessionId"] }).catch(() => {});
    }
    // the server's own session on each agent's tab from the start: it answers the page's dialogs (answerDialog); in the
    // person's own browser another one screens its requests first
    running.onAdopt = (targetId) => {
      if (running.external !== null) void this.screenSession(running, targetId).catch(() => {});
      void this.ownSession(running, targetId).catch(() => {});
    };
    void pipe.exited.then(() => {
      proxy?.stop();
      // the person's browser let go of Ovis (remote debugging turned off, the connection refused): its agents' windows
      // stay there unscreened, and are closed as soon as Ovis is let in again
      if (attach !== null && this.current === running) this.leftOpen = { portFile: attach.portFile, tabs: [...running.owners.keys()] };
      this.ended(running);
      if (this.running !== null) void this.running.then((current) => { if (current === running) this.running = null; }, () => {});
    });
    try {
      await pipe.send("Target.setDiscoverTargets", { discover: true });
      // the person's own browser keeps how it downloads: this setting is the whole browser's, their tabs' too. Each new
      // page in it waits for this connection before its first request (newPage), so an agent's popup is screened first
      if (attach === null) await pipe.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: downloads, eventsEnabled: true });
      else {
        await pipe.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "page" }] });
        running.onPage = (params) => void this.newPage(running, params);
        // kept until that same browser lets Ovis in again, whichever was chosen in between
        const left = this.leftOpen;
        if (left?.portFile === attach.portFile) {
          this.leftOpen = null;
          await Promise.allSettled(left.tabs.map((targetId) => pipe.send("Target.closeTarget", { targetId })));
        }
      }
    } catch (error) {
      clearTimeout(setup);
      // a browser that would not be set up goes (its proxy with it), and the profile is free once its process ended
      pipe.close();
      await pipe.exited;
      throw error;
    }
    clearTimeout(setup);
    this.current = running;
    return running;
  }

  /** the browser stopped: whoever watched one of its tabs is told */
  private ended(running: Running | null): void {
    if (running === null) return;
    if (this.current === running) this.current = null;
    for (const cast of [...running.casts.values()]) cast.end();
  }

  /**
   * Once in a while: the tabs of a launch whose token was taken back close; the browser closes once no tab or
   * connection was there for IDLE_MS, or when the setting was turned off; over MEMORY_CAP its heaviest tab closes.
   */
  async sweep(): Promise<void> {
    const launch = this.running;
    if (launch === null) return;
    // the person's browser Ovis still connects to is let go of once it is not the one chosen, with no agent's call
    const attaching = this.attaching;
    if (attaching !== null && (!this.options.enabled() || attaching.browser.portFile !== (this.options.attach?.()?.portFile ?? null))) return this.close();
    let running: Running;
    try {
      running = await launch;
    } catch {
      return;
    }
    // a browser started anew meanwhile is the next sweep's
    if (this.running !== launch) return;
    if (!this.options.enabled() || !this.chosen(running)) return this.close();
    // its owner stays until Chrome says the tab is gone (a popup opened meanwhile is still that launch's); a connection
    // made while it closes does not see it, and a tab that did not close is tried again by the next sweep
    for (const [targetId, grant] of [...running.owners]) {
      if (running.closing.has(targetId) || existsSync(join(this.options.tokensDir, `${grant}.token`))) continue;
      running.closing.add(targetId);
      await running.pipe.send("Target.closeTarget", { targetId }).catch(() => { running.closing.delete(targetId); });
    }
    const now = this.now();
    // a tab closing is not in use
    if (this.running !== launch) return;
    if (running.owners.size > running.closing.size || running.clients.size > 0) running.idleSince = now;
    // the person's own browser is never left for being idle: connecting again asks them to allow Ovis again
    else if (running.external === null && now - running.idleSince >= IDLE_MS) return this.close();
    const pid = running.pipe.pid;
    const used = pid === undefined ? null : await (this.options.memory ?? processTreeMemory)(pid);
    if (used !== null && used > MEMORY_CAP) await this.closeHeaviest(running, used);
  }

  private async closeHeaviest(running: Running, used: number): Promise<void> {
    let heaviest: { targetId: string; used: number } | null = null;
    for (const targetId of running.owners.keys()) {
      try {
        const { sessionId } = await running.pipe.send("Target.attachToTarget", { targetId, flatten: true }) as { sessionId: string };
        const { usedSize } = await running.pipe.send("Runtime.getHeapUsage", {}, sessionId) as { usedSize: number };
        await running.pipe.send("Target.detachFromTarget", { sessionId }).catch(() => {});
        if (heaviest === null || usedSize > heaviest.used) heaviest = { targetId, used: usedSize };
      } catch {}
    }
    if (heaviest === null) return;
    // its agent finds the tab gone: what closed it is said here
    console.warn(`The server's browser uses ${(used / 1024 ** 3).toFixed(1)} GiB, over its ${MEMORY_CAP / 1024 ** 3} GiB cap: it closes its heaviest tab`);
    await running.pipe.send("Target.closeTarget", { targetId: heaviest.targetId }).catch(() => {});
  }
}
