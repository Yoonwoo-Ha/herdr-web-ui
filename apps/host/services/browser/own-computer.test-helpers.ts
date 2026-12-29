/**
 * Another computer of the person's, for tests of what Ovis does in their own Chrome there: what ssh reaches of it (own-far.ts), and
 * Microsoft's extension as the real one was found to be (0.7.0). That comes to the door that Ovis has for it (own-extension.ts), with a
 * tab group for each connection, and closes nothing as that ends: the group is grey then, and the next one may take it up. Chrome keeps
 * a group whose last tab closes with a window.
 */
import type { Message } from "./chrome-cdp.ts";
import { EXTENSION, STORE } from "./own-extension.ts";
import { type Far, type FarOptions, NotReached } from "./own-far.ts";

const MANAGE = `chrome-extension://${EXTENSION}/manage.html`;
/** A site with a wrong certificate. */
export const WARNED = "https://warned.test/";
/** A tab group of the extension's, and its connection: none where it is grey. */
interface Group { ws?: WebSocket | undefined; readonly name: string | null; /** in the bar of their tabs */ readonly shown: boolean; /** it is in a window of its own */ readonly alone: boolean; /** another connection from there */ readonly shows: (url: URL, tab: Tab) => void }
interface Tab { readonly id: string; url: string; /** the name of what stands in it */ loaderId: string; /** Chrome tells where that comes from */ says?: boolean; /** a warning of Chrome's own stands there, which lets no extension in */ warns?: boolean; group: Group | undefined }
/** A connection of ssh. */
interface Line { /** that computer has ended it */ ends(): void; /** only this side has heard that it is over */ lost(): void; readonly heard: Set<() => void> }

export class Computer {
  /** what is so there now. `reached`: ssh gets there. `awake`: anything there answers */
  readonly is = { reached: true, awake: true, installed: true, open: true, screen: true, extension: "0.7.0" as string | undefined, key: "the-key-that-the-extension-has", profiles: ["Their own"], /** which address its Chrome gets to, whatever a name leads to for whoever looks */ gets: "93.184.215.14" };
  /** what was asked of it, and what its Chrome was handed */
  readonly asked: string[] = [];
  readonly handed: string[] = [];
  /** so many times somebody has typed or clicked in a tab of Ovis's */
  pressed = 0;
  private readonly tabs = new Map<string, Tab>();
  private readonly lines = new Map<string, Line>();
  private readonly late: (() => void)[] = [];
  /** so many groups Chrome shows beside their bookmarks from now on */
  kept = 0;
  /** by its name, where a tab is on its way to, and what is told once that has led somewhere, or nowhere */
  private readonly going = new Map<string, { url: string; ends: ((errorText?: string) => void) | undefined }>();
  private made = 0;
  /** is told before each thing that goes to and fro there */
  moment: (() => void) | undefined;
  /** whoever sits there presses "Allow", where that is asked of them */
  allows: (() => void) | undefined;

  constructor() { for (const url of ["https://their-mail.test/", "https://their-bank.test/"]) this.adds(url); }
  private adds(url: string, group?: Group): Tab {
    const tab: Tab = { id: `tab-${this.made += 1}`, url, loaderId: "the first", group };
    this.tabs.set(tab.id, tab);
    return tab;
  }
  /** what stands in the tabs of Ovis's groups, and in all others */
  ours(): string[] { return [...this.tabs.values()].filter(({ group }) => group).map(({ url }) => url); }
  theirs(): string[] { return [...this.tabs.values()].filter(({ group }) => !group).map(({ url }) => url); }
  /** how many connections of ssh it has open, and how many of the extension */
  open(): [number, number] { return [this.lines.size, new Set([...this.tabs.values()].flatMap(({ group }) => group?.ws ? [group] : [])).size]; }

  readonly far = async ({ host, socket, before }: Pick<FarOptions, "host" | "socket" | "before">): Promise<Far> => {
    const reached = (): boolean => this.is.reached && this.is.awake;
    if (!reached()) throw new NotReached("silent", `${host} says nothing`);
    this.lines.get(before ?? "")?.ends();
    const self = `${this.made += 1} since today`, ended = Promise.withResolvers<void>(), heard = new Set<() => void>();
    const line: Line = { heard, lost: () => { ended.resolve(); }, ends: () => { this.lines.delete(self); for (const hears of heard) hears(); ended.resolve(); } };
    this.lines.set(self, line);
    let over = false;
    const asks = async (what: string): Promise<void> => {
      this.moment?.();
      if (over || !reached() || !this.lines.has(self)) throw new NotReached("silent", "it says nothing");
      this.asked.push(what);
    };
    return {
      port: 4_711, self, ended: ended.promise, networks: () => ["192.168.0.7/24"], resolve: async (host) => [host === "near.test" ? "192.168.0.9" : "93.184.215.14"],
      close: () => { over = true; if (reached()) line.ends(); else line.lost(); },
      looks: async () => {
        await asks("look");
        const { installed: there, open, screen, extension, profiles } = this.is;
        return { mac: true, there, open, screen, version: 157, last: "Default", having: new Map(extension === undefined ? [] : [["Default", extension]]), profiles: new Map(profiles.map((name, nth) => [nth ? `Profile ${nth}` : "Default", name])) };
      },
      opens: async () => { await asks("open"); this.is.open = true; },
      hands: async (args) => {
        await asks("hand");
        this.handed.push(args.join(" "));
        const url = args.at(-1)!;
        if (url !== STORE) this.shows(new URL(url), socket, line, args.includes("--new-window"));
      },
    };
  };

  /** The page of the extension by which Ovis has it come. One with a wrong key says so to whoever looks at it, and to nobody else. */
  private shows({ searchParams: given }: URL, socket: string, line: Line, alone: boolean, tab = this.adds("connect")): void {
    const key = given.get("token");
    // it is in no group from now on
    if (tab.group) {
      this.lets(tab.group, tab.id);
      tab.group = undefined;
    }
    const connects = (): void => {
      const name = given.get("tabGroupTitle"), grey = new Set([...this.tabs.values()].flatMap(({ group }) => group && !group.ws && group.name === name ? [group] : [])), [only] = grey, before = given.has("resumeSession") && grey.size === 1 ? only : undefined;
      const group = before ?? { name, alone, shown: given.get("tabGroup") !== "false", shows: (url, tab) => { this.shows(url, socket, line, alone, tab); } };
      if (before) this.tabs.delete(tab.id); else Object.assign(tab, { url: "about:blank", group });
      const ws = new WebSocket(`ws+unix://${socket}:${new URL(given.get("mcpRelayUrl")!).pathname}`, { headers: { origin: `chrome-extension://${EXTENSION}` } } as unknown as string[]);
      const gone = (): void => {
        if (group.ws !== ws) return;
        group.ws = undefined;
        if (given.get("closeTabsOnDisconnect") === "true") for (const { id, group: its } of [...this.tabs.values()]) if (its === group) this.closes(id);
      };
      group.ws = ws;
      line.heard.add(gone);
      // what is cut on the way is not heard of there
      ws.onclose = () => { if (this.is.reached && this.is.awake) gone(); };
      ws.onmessage = ({ data }) => {
        const takes = (): void => { this.takes(group, JSON.parse(data as string) as Message); };
        if (this.is.awake) takes(); else this.late.push(takes);
      };
    };
    if (key === null) this.allows = () => {
      this.allows = undefined;
      connects();
    };
    else if (key === this.is.key) connects();
  }

  private says({ ws }: Group, message: Message): void {
    this.moment?.();
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  }
  private comes(group: Group, { id, url }: Tab): void { this.says(group, { method: "Target.attachedToTarget", params: { sessionId: `on ${id}`, targetInfo: { targetId: id, type: "page", url }, waitingForDebugger: false } }); }
  private lets(group: Group, targetId: string): void { this.says(group, { method: "Target.detachedFromTarget", params: { sessionId: `on ${targetId}`, targetId } }); }

  /** Chrome names what is to come, and asks before it fetches that. */
  private goes(group: Group, { id: frameId }: Tab, url: string, ends?: (loaderId: string, errorText?: string) => void): void {
    const name = `document-${this.made += 1}`, sessionId = `on ${frameId}`;
    this.going.set(name, { url, ends: ends?.bind(undefined, name) });
    this.says(group, { method: "Page.frameStartedNavigating", params: { frameId, url, loaderId: name, navigationType: "differentDocument" }, sessionId });
    this.says(group, { method: "Fetch.requestPaused", params: { requestId: name, frameId, request: { url, headers: { "Upgrade-Insecure-Requests": "1" } } }, sessionId });
  }

  private takes(group: Group, { id, method, params = {}, sessionId }: Message): void {
    this.moment?.();
    const answers = (result: Record<string, unknown> = {}): void => { this.says(group, { id: id!, result }); };
    if (sessionId === undefined) {
      if (method === "Target.setAutoAttach") for (const one of this.tabs.values()) if (one.group === group) this.comes(group, one);
      if (method === "Target.closeTarget") this.closes(params["targetId"] as string);
      if (method !== "Target.createTarget") return answers();
      const made = this.adds(params["url"] as string, group);
      this.comes(group, made);
      return answers({ targetId: made.id });
    }
    const tab = this.tabs.get(sessionId.slice(3));
    if (!tab) return;
    if (tab.warns) return this.says(group, { id: id!, error: { code: -32_000, message: "Cannot attach to this target." } });
    if (method?.startsWith("Input.")) this.pressed += 1;
    const tells = (method: string, params: Record<string, unknown>): void => { this.says(group, { method, params, sessionId }); };
    switch (method ?? "") {
      case "Page.navigate": {
        const url = params["url"] as string;
        if (url.startsWith("chrome-extension:")) {
          answers({ frameId: tab.id, loaderId: url });
          return group.shows(new URL(url), tab);
        }
        return this.goes(group, tab, url, (loaderId, errorText) => { answers({ frameId: tab.id, loaderId, ...errorText !== undefined && { errorText } }); });
      }
      case "Network.enable":
      case "Network.disable":
        tab.says = method === "Network.enable";
        return answers();
      case "Fetch.failRequest":
      case "Fetch.continueRequest": {
        const loaderId = params["requestId"] as string, one = this.going.get(loaderId);
        answers();
        if (!one || !this.going.delete(loaderId)) return;
        if (method === "Fetch.failRequest") return one.ends?.("net::ERR_ACCESS_DENIED");
        if (one.url === WARNED) {
          tab.warns = true;
          return one.ends?.("net::ERR_CERT_AUTHORITY_INVALID");
        }
        const { url } = Object.assign(tab, { url: one.url, loaderId });
        if (tab.says) tells("Network.responseReceived", { type: "Document", frameId: tab.id, loaderId, response: { url, remoteIPAddress: this.is.gets, remotePort: Number(new URL(url).port || (url.startsWith("https:") ? 443 : 80)) } });
        one.ends?.();
        tells("Page.frameNavigated", { frame: { id: tab.id, loaderId, url }, type: "Navigation" });
        tells("Page.loadEventFired", {});
        return tells("Page.frameStoppedLoading", { frameId: tab.id });
      }
      case "Page.getFrameTree": return answers({ frameTree: { frame: { id: tab.id, loaderId: tab.loaderId, url: tab.url } } });
      case "Target.getTargetInfo": return answers({ targetInfo: { type: "page", title: "its title", url: tab.url } });
      case "Page.getNavigationHistory": return answers({ currentIndex: 0, entries: [{ id: 1, url: tab.url }] });
      case "Page.captureScreenshot": return answers({ data: "iVBORw0KGgo=" });
      case "Runtime.evaluate": return answers({ result: { value: tab.url === MANAGE ? this.is.key : [tab.url, "its title"] } });
      default: return answers();
    }
  }

  /** they open a link while Ovis's window is in front: it comes into the group that is there */
  opensOne(url: string): void {
    const group = [...this.tabs.values()].findLast(({ group }) => group?.ws)!.group!;
    this.comes(group, this.adds(url, group));
  }
  /** the newest page of Ovis's goes on by itself */
  leads(url: string): void {
    const tab = [...this.tabs.values()].findLast(({ group }) => group?.ws)!;
    this.goes(tab.group!, tab, url);
  }
  /** somebody closes the first tab with that in it */
  closesOne(url: string): void { this.closes([...this.tabs.values()].find((tab) => tab.url === url)!.id); }
  private closes(id: string): void {
    const tab = this.tabs.get(id), group = tab?.group;
    this.tabs.delete(id);
    if (!group) return;
    this.lets(group, id);
    if (group.shown && group.alone && ![...this.tabs.values()].some((one) => one.group === group)) this.kept += 1;
  }
  /** they close Ovis's window, with all that is in it */
  closesWindow(): void { for (const { id, group } of [...this.tabs.values()]) if (group) this.closes(id); }
  /** the way there is cut: this side has heard it, and that one has not */
  loses(): void {
    this.is.reached = false;
    for (const line of this.lines.values()) line.lost();
  }
  sleeps(): void { this.is.awake = false; }
  wakes(): void {
    this.is.awake = true;
    for (const takes of this.late.splice(0)) takes();
  }
  /** its Chrome is closed */
  quits(): void {
    this.is.open = false;
    const open = new Set([...this.tabs.values()].flatMap(({ group }) => group?.ws ?? []));
    this.tabs.clear();
    for (const ws of open) ws.close(4_001);
  }
  /** "Cancel" in Chrome's bar about being debugged: it lets go of all tabs, which stay */
  cancels(): void {
    for (const tab of this.tabs.values()) {
      const { group } = tab;
      tab.group = undefined;
      if (group) this.lets(group, tab.id);
    }
  }
  /** "Disconnect" on the extension's own page */
  disconnects(): void { for (const { group } of this.tabs.values()) group?.ws?.close(1_000, "User disconnected"); }
}

/** Waits until it is so. */
export async function until<T>(is: () => T | undefined | false, ms = 10_000): Promise<T> {
  for (const end = Date.now() + ms; ;) {
    const value = is();
    if (value !== undefined && value !== false) return value;
    if (Date.now() > end) throw new Error(`it never was so: ${is.toString()}`);
    await Bun.sleep(2);
  }
}
