/** Chrome over its DevTools Protocol (chrome-pipe.ts): a call or an event is the browser's, or with `sessionId` that of a page or a frame. */
export interface Chrome {
  call(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<Record<string, unknown>>;
  on(method: string, listener: (params: Record<string, unknown>) => void, sessionId?: string): () => void;
}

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
