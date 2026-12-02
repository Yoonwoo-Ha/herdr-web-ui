/**
 * The built-in browser's agent tabs behind a Chrome DevTools Protocol endpoint of this PC, for the browser tool an agent
 * already has (Playwright MCP, which Ovis gives it, or its own: Puppeteer-based servers, omowright). It is not Chromium's
 * own `--remote-debugging-port`, which would hand every page of the app, the Ovis window's included, to whoever reaches
 * it: it is a browser-level CDP facade the app answers itself, and each page command goes to the tab's own in-process
 * debugger (webContents.debugger). The address, the token and the refusals are the endpoint's front, shared with the
 * browser a server runs itself (shared/browser-cdp-door.ts); this is its back: a connection sees only its launch's agent
 * tabs, and a tab it creates is an agent tab of that launch, so it shows in the right panel.
 */
import { join } from "node:path";
import type { WebContents } from "electron";
import { CDP_NOOP, CdpDoor, type AgentGrant, type CdpBack, type CdpCommand, type CdpSend, type CdpSession } from "../../../shared/browser-cdp-door.ts";
import type { BrowserTab, BrowserTabs } from "./browserTabs.ts";

/** Where the endpoint's port is written while it is open; none on Windows, where agents have no way in yet. */
export function doorPath(userData: string, platform: string): string | null {
  return platform === "win32" ? null : join(userData, "browser", "cdp.json");
}

const BROWSER_TARGET = "ovis-built-in-browser";
/** the one context every agent tab is in (Playwright asserts a page has one; it is not among Target.getBrowserContexts, so clients take it for the default) */
const AGENT_CONTEXT = "ovis-agent-tabs";
/**
 * The Target methods a tab's own session may take: attaching to its own frames and workers, and reading itself. A tab's
 * in-process debugger is trusted by Chromium, so its discovery and attach-by-id reach every page of the app (the Ovis
 * window, the person's own tabs, another launch's): those never pass.
 */
const PAGE_TARGET = new Set(["Target.setAutoAttach", "Target.detachFromTarget", "Target.getTargetInfo"]);

/** one CDP client: the tabs of one launch, each attached under a session of its own */
class CdpClient implements CdpSession {
  /** our page sessions: id -> tab */
  private pages = new Map<string, number>();
  /** sessions the page's own debugger made (its frames, workers): id -> tab */
  private children = new Map<string, number>();
  private known = new Set<number>();
  private discover = false;
  private autoAttach = false;
  private listeners = new Map<number, { contents: WebContents; message: (event: unknown, method: string, params: Record<string, unknown>, child?: string) => void; detach: () => void; release: () => void }>();
  private unlisten: () => void;
  /** each tab's own target id in Chromium, which clients take for its main frame's id (Playwright does) */
  private ids = new Map<number, string>();
  private syncing: Promise<void> = Promise.resolve();
  /** commands waiting for the person to hand a tab back, woken when the connection ends */
  private waiting = new Set<() => void>();
  private disposed = false;

  constructor(private tabs: BrowserTabs, private grant: AgentGrant, private send: CdpSend) {
    this.unlisten = tabs.listen(() => this.sync());
    for (const tab of this.own()) this.known.add(tab.id);
  }

  dispose(): void {
    this.disposed = true;
    for (const wake of [...this.waiting]) wake();
    this.unlisten();
    // the tab's own debugger keeps a session (and what it enabled, request interception included) until it is detached
    for (const [sessionId, id] of this.pages) {
      const contents = this.tabs.agentContents(this.grant.grant, id);
      if (contents !== null && contents.debugger.isAttached()) void contents.debugger.sendCommand("Target.detachFromTarget", { sessionId }).catch(() => {});
    }
    this.pages.clear();
    this.children.clear();
    for (const { contents, message, detach, release } of this.listeners.values()) {
      contents.debugger.off("message", message as never);
      contents.debugger.off("detach", detach);
      release();
    }
    this.listeners.clear();
  }

  private own(): BrowserTab[] {
    return this.tabs.ownTabs(this.grant.grant);
  }

  private info(tab: BrowserTab, targetId = this.targetId(tab.id)): object {
    return { targetId, type: "page", title: tab.title, url: tab.address, attached: [...this.pages.values()].includes(tab.id), canAccessOpener: false, browserContextId: AGENT_CONTEXT };
  }

  private targetId(id: number): string {
    return this.ids.get(id) ?? `ovis-tab-${id}`;
  }

  private tabOfTarget(targetId: unknown): number | null {
    for (const [id, target] of this.ids) if (target === targetId) return id;
    const match = typeof targetId === "string" ? /^ovis-tab-(\d+)$/.exec(targetId) : null;
    return match ? Number(match[1]) : null;
  }

  private async ensure(id: number): Promise<void> {
    if (this.ids.has(id)) return;
    const contents = this.tabs.agentContents(this.grant.grant, id);
    if (contents === null) return;
    if (!contents.debugger.isAttached()) contents.debugger.attach("1.3");
    const { targetInfo } = await contents.debugger.sendCommand("Target.getTargetInfo") as { targetInfo: { targetId: string } };
    this.ids.set(id, targetInfo.targetId);
  }

  private async ensureAll(): Promise<void> {
    for (const tab of this.own()) await this.ensure(tab.id);
  }

  /** tabs come and go (a page's window.open, the person closing one): told as CDP's target events, one change at a time */
  private sync(): Promise<void> {
    this.syncing = this.syncing.then(() => this.syncNow()).catch(() => {});
    return this.syncing;
  }

  private async syncNow(): Promise<void> {
    await this.ensureAll();
    const now = new Map(this.own().map((tab) => [tab.id, tab]));
    for (const [id, tab] of now) {
      if (this.known.has(id)) {
        if (this.discover) this.send({ method: "Target.targetInfoChanged", params: { targetInfo: this.info(tab) } });
        continue;
      }
      this.known.add(id);
      if (this.discover) this.send({ method: "Target.targetCreated", params: { targetInfo: this.info(tab) } });
      if (this.autoAttach) await this.attach(id);
    }
    for (const id of [...this.known]) {
      if (now.has(id)) continue;
      this.known.delete(id);
      this.detachTab(id);
      if (this.discover) this.send({ method: "Target.targetDestroyed", params: { targetId: this.targetId(id) } });
    }
  }

  /**
   * A session of this client's own on the tab: a flat child session of the tab's in-process debugger on the tab itself, so
   * each client (and the app's own browser tools) has its own domains enabled and is told its own execution contexts.
   */
  private async attach(id: number): Promise<string | null> {
    await this.ensure(id);
    const contents = this.tabs.agentContents(this.grant.grant, id);
    const tab = this.own().find((each) => each.id === id);
    const targetId = this.ids.get(id);
    if (contents === null || tab === undefined || targetId === undefined) return null;
    const existing = [...this.pages].find(([, tabId]) => tabId === id)?.[0];
    if (existing) return existing;
    if (!this.listeners.has(id)) {
      const message = (_event: unknown, method: string, params: Record<string, unknown>, child?: string) => {
        if (!child || (this.pages.get(child) ?? this.children.get(child)) !== id) return;
        if (method === "Target.attachedToTarget" && typeof params["sessionId"] === "string") this.children.set(params["sessionId"], id);
        if (method === "Target.detachedFromTarget" && typeof params["sessionId"] === "string") this.children.delete(params["sessionId"]);
        this.send({ method, params, sessionId: child });
      };
      const detach = () => this.detachTab(id);
      contents.debugger.on("message", message as never);
      contents.debugger.on("detach", detach);
      this.listeners.set(id, { contents, message, detach, release: this.tabs.drive(id) });
    }
    const { sessionId } = await contents.debugger.sendCommand("Target.attachToTarget", { targetId, flatten: true }) as { sessionId: string };
    if (this.disposed) {
      void contents.debugger.sendCommand("Target.detachFromTarget", { sessionId }).catch(() => {});
      return null;
    }
    this.pages.set(sessionId, id);
    this.send({ method: "Target.attachedToTarget", params: { sessionId, targetInfo: { ...this.info(tab), attached: true }, waitingForDebugger: false } });
    return sessionId;
  }

  private detachTab(id: number): void {
    for (const [sessionId, tabId] of [...this.pages]) {
      if (tabId !== id) continue;
      this.pages.delete(sessionId);
      const contents = this.tabs.agentContents(this.grant.grant, id);
      if (contents !== null && contents.debugger.isAttached()) void contents.debugger.sendCommand("Target.detachFromTarget", { sessionId }).catch(() => {});
      this.send({ method: "Target.detachedFromTarget", params: { sessionId, targetId: this.targetId(id) } });
    }
    for (const [sessionId, tabId] of [...this.children]) if (tabId === id) this.children.delete(sessionId);
    const listener = this.listeners.get(id);
    if (listener) {
      listener.contents.debugger.off("message", listener.message as never);
      listener.contents.debugger.off("detach", listener.detach);
      listener.release();
      this.listeners.delete(id);
    }
  }

  async handle(command: CdpCommand): Promise<object> {
    if (command.sessionId !== undefined) return this.page(command);
    const params = command.params ?? {};
    if (command.method.startsWith("Target.")) await this.ensureAll();
    switch (command.method) {
      case "Browser.getVersion":
        return { protocolVersion: "1.3", revision: "", ...version() };
      case "Target.setDiscoverTargets":
        this.discover = params["discover"] === true;
        if (this.discover) for (const tab of this.own()) this.send({ method: "Target.targetCreated", params: { targetInfo: this.info(tab) } });
        return {};
      case "Target.setAutoAttach":
        this.autoAttach = params["autoAttach"] === true;
        if (this.autoAttach) for (const tab of this.own()) await this.attach(tab.id);
        return {};
      case "Target.getTargets":
        return { targetInfos: this.own().map((tab) => this.info(tab)) };
      case "Target.getTargetInfo": {
        if (params["targetId"] === undefined) return { targetInfo: { targetId: BROWSER_TARGET, type: "browser", title: "", url: "", attached: true, canAccessOpener: false } };
        const tab = this.own().find((each) => each.id === this.tabOfTarget(params["targetId"]));
        if (!tab) throw new Error("No such target of yours.");
        return { targetInfo: this.info(tab) };
      }
      case "Target.getBrowserContexts":
        return { browserContextIds: [] };
      case "Target.attachToTarget": {
        await this.ensureAll();
        const id = this.tabOfTarget(params["targetId"]);
        const sessionId = id === null ? null : await this.attach(id);
        if (sessionId === null) throw new Error("No such target of yours.");
        return { sessionId };
      }
      case "Target.detachFromTarget": {
        const id = typeof params["sessionId"] === "string" ? this.pages.get(params["sessionId"]) : undefined;
        if (id !== undefined) this.detachTab(id);
        return {};
      }
      case "Target.createTarget": {
        const url = typeof params["url"] === "string" && params["url"] !== "" ? params["url"] : "about:blank";
        const id = url === "about:blank" ? await this.tabs.openBlankFor(this.grant) : await this.tabs.openFor(this.grant, url);
        if (id === null) throw new Error("That address was not opened: it is blocked, not a web address, failed to load, or you have the most tabs there may be.");
        await this.sync();
        return { targetId: this.targetId(id) };
      }
      case "Target.closeTarget": {
        const id = this.tabOfTarget(params["targetId"]);
        if (id === null || !this.own().some((tab) => tab.id === id)) return { success: false };
        if (this.tabs.heldBy(this.grant.grant, id)) throw new Error("The person has taken control of this tab: it closes once they hand it back, or they close it.");
        this.tabs.close(id);
        return { success: true };
      }
      case "Browser.getWindowForTarget":
        return { windowId: 1, bounds: { left: 0, top: 0, width: 1280, height: 800, windowState: "normal" } };
      default:
        if (CDP_NOOP.has(command.method)) return {};
        throw Object.assign(new Error(`${command.method} is not offered by the Ovis built-in browser.`), { code: -32601 });
    }
  }

  private async page(command: CdpCommand): Promise<object> {
    const sessionId = command.sessionId!;
    const id = this.pages.get(sessionId) ?? this.children.get(sessionId);
    if (id === undefined) throw new Error(`No session ${sessionId}.`);
    const ownTarget = command.method !== "Target.getTargetInfo" || command.params?.["targetId"] === undefined || command.params["targetId"] === this.ids.get(id);
    if (command.method.startsWith("Browser.") || (command.method.startsWith("Target.") && (!PAGE_TARGET.has(command.method) || !ownTarget))) throw new Error(`${command.method} is not offered on a tab of the Ovis built-in browser.`);
    let tab = this.tabs.agentTab(this.grant.grant, id);
    // the person holds the tab: the command waits until they hand it back (failing it would leave a client such as
    // Playwright believing the page's context gone); the client's own timeouts still apply
    while (typeof tab === "string" && this.tabs.heldBy(this.grant.grant, id) && !this.disposed) {
      await new Promise<void>((changed) => {
        const wake = () => { off(); this.waiting.delete(wake); changed(); };
        const off = this.tabs.listen(wake);
        this.waiting.add(wake);
      });
      tab = this.tabs.agentTab(this.grant.grant, id);
    }
    if (this.disposed) throw new Error("The connection ended.");
    if (typeof tab === "string") throw new Error(tab);
    const run = () => tab.contents.debugger.sendCommand(command.method, command.params ?? {}, sessionId) as Promise<object>;
    return command.method.startsWith("Input.") ? this.tabs.asAgentInput(id, run) : run();
  }
}

const version = () => ({ product: `Chrome/${process.versions.chrome}`, userAgent: `Mozilla/5.0 Chrome/${process.versions.chrome} Ovis`, jsVersion: process.versions.v8 });

/** the app's agent tabs as the endpoint's back: each page command goes to the tab's own in-process debugger */
function desktopBack(tabs: BrowserTabs): CdpBack {
  return {
    version: async () => version(),
    open: (grant, send) => new CdpClient(tabs, grant, send),
    pages: async (grant) => {
      const pages = [];
      for (const tab of tabs.ownTabs(grant.grant)) {
        const contents = tabs.agentContents(grant.grant, tab.id);
        if (contents === null) continue;
        if (!contents.debugger.isAttached()) contents.debugger.attach("1.3");
        const { targetInfo } = await contents.debugger.sendCommand("Target.getTargetInfo") as { targetInfo: { targetId: string } };
        pages.push({ id: targetInfo.targetId, title: tab.title, url: tab.address });
      }
      return pages;
    },
    seen: (grant) => tabs.reown(grant),
    revoked: (alive) => tabs.closeRevokedGrants(alive),
  };
}

/** the endpoint of the app's built-in browser, answering while it is on (`tabs` not null) */
export class BrowserCdpDoor extends CdpDoor {
  constructor(tabs: () => BrowserTabs | null, tokensDir: string, portFile: string) {
    super(() => {
      const open = tabs();
      return open === null ? null : desktopBack(open);
    }, tokensDir, portFile);
  }
}
