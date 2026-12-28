/**
 * Chrome over its DevTools Protocol, whatever carries that: calls that it answers, and events that it tells. The agent's browser
 * has it on a pipe (overPipe).
 */
import type { Readable, Writable } from "node:stream";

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

/** Does what nobody waits for. A server ends of a failure that nobody hears of: one of these is said, and it goes on. */
export function aside(does: () => unknown): void {
  (async () => does())().catch((error: unknown) => { console.warn(`Something of a page failed that nobody waits for: ${error instanceof Error ? error.message : String(error)}`); });
}

/** What one end says to the other: a call, its answer, or an event. */
export interface Message { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { code?: number; message: string; data?: unknown }; sessionId?: string }
type Listener = (params: Record<string, unknown>) => void;

/** An event is heard by its session. */
export class Cdp {
  private next = 0;
  private readonly waiting = new Map<number, { answer(message: Message): void; timer: ReturnType<typeof setTimeout> | undefined; sessionId: string | undefined }>();
  private readonly listeners = new Map<string, Set<Listener>>();
  /** what hears every event, whatever its session (PageWire.listen) */
  private readonly taps = new Set<(event: CdpEvent) => void>();
  private ended: Error | null = null;

  constructor(/** has a message go to the browser */ private readonly sends: (message: Message) => void) {}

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

/** Chrome on the pipe that it opens on two of its file descriptors: each message is ended by a NUL byte. */
export function overPipe(output: Writable, input: Readable): Cdp {
  // a write to a browser that is already gone fails. Its end, heard next, is what refuses the calls: the failed write
  // is no error of the host's own
  output.on("error", () => undefined);
  const cdp = new Cdp((message) => { output.write(`${JSON.stringify(message)}\0`); });
  let buffer = "";
  input.setEncoding("utf8");
  input.on("data", (chunk: string) => {
    buffer += chunk;
    for (let at = buffer.indexOf("\0"); at >= 0; at = buffer.indexOf("\0")) {
      const text = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      cdp.hears(text);
    }
  });
  return cdp;
}
