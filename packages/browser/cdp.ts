/**
 * Chrome over its DevTools Protocol, whatever carries that: calls that it answers, and events that it tells. The agent's browser
 * has it on a pipe, and the person's own in an extension of theirs.
 */

/** A message of the DevTools Protocol that answers nothing: an event of the browser, or with `sessionId` of a session. */
export interface CdpEvent { readonly method: string; readonly params: Record<string, unknown>; readonly sessionId?: string }
/** Chrome's answer to a call, as it gave it. */
export type CdpReply = { readonly result: Record<string, unknown> } | { readonly error: { readonly code: number; readonly message: string; readonly data?: unknown } };

export const CALL_WAIT_MS = 30_000;
/** How long an agent's own call waits (agent-cdp.ts): its tool sets its own waits, which may be longer than this server's. */
export const AGENT_CALL_WAIT_MS = 10 * 60_000;

/** Waits for what Chrome or a page says, but only so long: it may never say it. */
export async function inTime<T>(given: Promise<T>, ms: number): Promise<T> {
  const { promise: late, reject } = Promise.withResolvers<never>(), timer = setTimeout(() => reject(new Error("it was not said in time")), ms);
  try { return await Promise.race([given, late]); } finally { clearTimeout(timer); }
}

/** Chrome changes nothing about its tabs while somebody drags one of them, and says so. It is asked for that again until they have let go of it, or for `ms`: without that for no longer than somebody waits for an answer. */
const DRAGS = /^Tabs cannot be edited right now/, DRAGS_MS = 25_000, ASKS_AGAIN_MS = 500;
export async function onceDropped<T>(asks: () => Promise<T>, ms = DRAGS_MS): Promise<T> {
  for (const until = Date.now() + ms; ;) {
    try { return await asks(); } catch (error) { if (Date.now() > until || !(error instanceof Error && DRAGS.test(error.message))) throw error; }
    await new Promise((goes) => { setTimeout(goes, ASKS_AGAIN_MS); });
  }
}

/** Does what nobody waits for. A server ends of a failure that nobody hears of: one of these is said, and it goes on. */
export function aside(does: () => unknown): void {
  (async () => does())().catch((error: unknown) => { console.warn(`Something of a page failed that nobody waits for: ${error instanceof Error ? error.message : String(error)}`); });
}

/** What goes on with something that was begun before, and begins nothing itself. */
const GOES_ON = /^(?:mouseMoved|mouseReleased|mouseWheel|keyUp|touchMove|touchEnd|touchCancel)$/;
/** Whether such a call begins something in the page that has it. */
export const begins = (method: string, { type }: Record<string, unknown>): boolean => method.startsWith("Input.") && !GOES_ON.test(String(type));

/** What one end says to the other: a call, its answer, or an event. */
export interface Message { id?: number; /** whether that is wanted still, though it was said before (bridge.ts, LATE) */ sure?: number | false; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { code?: number; message: string; data?: unknown }; sessionId?: string }
type Listener = (params: Record<string, unknown>) => void;

/** An event is heard by its session. */
export class Cdp {
  private next = 0;
  private readonly waiting = new Map<number, { answer(message: Message): void; timer: ReturnType<typeof setTimeout> | undefined; sessionId: string | undefined }>();
  private readonly listeners = new Map<string, Set<Listener>>();
  /** what hears every event, whatever its session (PageWire.listen) */
  private readonly taps = new Set<(event: CdpEvent) => void>();
  private ended: Error | null = null;

  constructor(/** has a message go to the browser */ private readonly sends: (message: Message) => void, /** told of a call for whose answer nobody waits any more */ private readonly forgets: (id: number) => void = () => undefined) {}

  /** A message has come from the browser, as JSON. */
  hears(text: string): void {
    let message: Message;
    // Chrome is trusted, but one bad message must not take the host down: it is left out
    try { message = JSON.parse(text) as Message; } catch { return; }
    this.takes(message);
  }

  /** A message has come. */
  takes(message: Message): void {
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

  /** Sends a call; `answer` hears its answer, or the error that stands for one, as soon as it comes, or after `waitMs`, which may be Infinity. Its number, or null. */
  private send(method: string, params: Record<string, unknown>, sessionId: string | undefined, waitMs: number, answer: (message: Message) => void): number | null {
    if (this.ended) {
      answer({ error: { message: this.ended.message } });
      return null;
    }
    const id = ++this.next;
    const timer = waitMs === Infinity ? undefined : setTimeout(() => {
      this.waiting.delete(id);
      this.forgets(id);
      answer({ error: { message: `${method} got no answer` } });
    }, waitMs);
    this.waiting.set(id, { answer, timer, sessionId });
    this.sends({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) });
    return id;
  }

  /** A call to the browser, or with `sessionId` to that page. */
  call(method: string, params: Record<string, unknown> = {}, sessionId?: string, waitMs = CALL_WAIT_MS): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => this.send(method, params, sessionId, waitMs, (message) => {
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result ?? {});
    }));
  }

  /**
   * An agent's own call (PageWire.forward), or one that is to last until it is answered: Chrome's answer as it gave it,
   * heard before the events that follow it, as a client of Chrome's own would hear them. The function returned drops the
   * call, its wait with it.
   */
  forward(method: string, params: Record<string, unknown>, sessionId: string | undefined, answer: (reply: CdpReply) => void, waitMs = AGENT_CALL_WAIT_MS): () => void {
    const id = this.send(method, params, sessionId, waitMs, ({ error, result }) => answer(error
      ? { error: { code: error.code ?? -32000, message: error.message, ...(error.data === undefined ? {} : { data: error.data }) } }
      : { result: result ?? {} }));
    return () => {
      const call = id === null ? undefined : this.waiting.get(id);
      if (id === null || call === undefined) return;
      clearTimeout(call.timer);
      this.waiting.delete(id);
      this.forgets(id);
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
    return () => { if (set.delete(listener) && set.size === 0) this.listeners.delete(key); };
  }

  /** What waits for an answer has none to wait for: all of it, or what a session was asked that is over. */
  private drop({ message }: Error, sessionId?: string): void {
    for (const [id, call] of this.waiting) {
      if (sessionId !== undefined && call.sessionId !== sessionId) continue;
      clearTimeout(call.timer);
      this.waiting.delete(id);
      this.forgets(id);
      call.answer({ error: { message } });
    }
  }

  /** The session is over: Chrome says nothing of what it was asked last. */
  leave(sessionId: string): void { this.drop(new Error("the window closed"), sessionId); }

  end(error: Error): void {
    this.ended ??= error;
    this.drop(error);
  }
}
