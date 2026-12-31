import { frameScript } from "../../../../packages/browser/read-scripts.ts";
import { nothingScript, type Script, WORLD } from "../../../../packages/browser/page-scripts.ts";

/** Chrome over its DevTools Protocol (chrome-cdp.ts): a call or an event is the browser's, or with `sessionId` that of a page or a frame. */
export interface Chrome {
  call(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<Record<string, unknown>>;
  on(method: string, listener: (params: Record<string, unknown>) => void, sessionId?: string): () => void;
}

/** A frame that the page shows: where it is asked, and what it stands in, as the `nth` that the latest read there has found. */
export interface Framed { readonly frameId: string; readonly on: string; readonly around: Framed | undefined; readonly nth: number }

interface Joined { readonly sessionId: string; /** the session that told of it */ readonly under: string | undefined; readonly offs: readonly (() => void)[] }

/**
 * Where the frames of a page are asked. One of another site runs in a process of its own: it is on a session of its own
 * alone, and so is each of another site that stands in it. Any other one is asked where the frame around it is.
 */
export class Frames {
  /** by the frame that each is of, the page's own among them */
  private readonly joined = new Map<string, Joined>();

  constructor(readonly chrome: Chrome, /** its own frame */ readonly page: string, sessionId: string, /** what hears each of its sessions, until all that it returns are called */ private readonly hears: (sessionId: string) => readonly (() => void)[]) { this.joins(page, sessionId); }

  session(frameId: string): string | undefined { return this.joined.get(frameId)?.sessionId; }

  /** The frame that a read of `around`, or of the page itself, has found in that place, or that the last look for something has (`looked`); undefined where it has gone, or nobody can ask it. */
  async within(around: Framed | undefined, nth: number, looked = false): Promise<Framed | undefined> {
    const { chrome, page } = this, { frameId, on } = around ?? { frameId: page, on: this.session(page)! };
    const { executionContextId: contextId } = await chrome.call("Page.createIsolatedWorld", { frameId, worldName: WORLD }, on);
    const { objectId } = ((await chrome.call("Runtime.evaluate", { expression: frameScript(nth, looked), contextId, returnByValue: false }, on))["result"] ?? {}) as { objectId?: string };
    if (objectId === undefined) return undefined;
    const { frameId: its } = (await chrome.call("DOM.describeNode", { objectId }, on))["node"] as { frameId?: string };
    return its === undefined ? undefined : { frameId: its, on: this.session(its) ?? on, around, nth };
  }

  /** Over once each frame of another site has answered too: what came of a press in one is told on its own session, which the page's answer does not wait for. */
  async answered(): Promise<void> {
    const others = [...this.joined].filter(([frameId]) => frameId !== this.page);
    await Promise.all(others.map(([, { sessionId }]) => this.chrome.call("Runtime.evaluate", { expression: nothingScript, returnByValue: true }, sessionId).catch(() => undefined)));
  }

  /** Runs that in Ovis's world of the page and of each frame of another site: whichever has the keyboard finds that itself. */
  async everywhere(script: Script): Promise<void> {
    await Promise.all([...this.joined].map(async ([frameId, { sessionId }]) => {
      const { executionContextId: contextId } = await this.chrome.call("Page.createIsolatedWorld", { frameId, worldName: WORLD }, sessionId);
      await this.chrome.call("Runtime.evaluate", { expression: script, contextId, returnByValue: true }, sessionId);
    }).map((one) => one.catch(() => undefined)));
  }

  ends(): void { for (const { offs } of this.joined.values()) for (const off of offs) off(); }

  private joins(frameId: string, sessionId: string, under?: string): void {
    const { chrome } = this;
    this.joined.set(frameId, { sessionId, under, offs: [
      ...this.hears(sessionId),
      chrome.on("Target.attachedToTarget", ({ sessionId: its, targetInfo }) => this.joins((targetInfo as { targetId: string }).targetId, its as string, sessionId), sessionId),
      chrome.on("Target.detachedFromTarget", ({ sessionId: its }) => this.leaves(its as string), sessionId),
    ] });
    void chrome.call("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: "iframe" }] }, sessionId).catch(() => undefined);
  }

  private leaves(gone: string): void {
    for (const [frameId, { sessionId, under, offs }] of this.joined) {
      if (sessionId === gone) { this.joined.delete(frameId); for (const off of offs) off(); }
      if (under === gone) this.leaves(sessionId);
    }
  }
}
