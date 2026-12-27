import type { OtherPcTransport } from "../../apps/web/src/lib/relay/otherPc.ts";

/**
 * A WebSocket to a PC that is reached only in a moment: right after a start, or after the phone was in a pocket. `open`
 * gives the one it goes on as, until `signal`; where it gives none this one closes, and whoever opened it tries again, as
 * with any other. What is closed stays so, whatever becomes of the one behind it.
 */
export class LateSocket extends EventTarget {
  binaryType: BinaryType = "blob";
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: Event) => void) | null = null;
  #there: WebSocket | undefined;
  readonly #over = new AbortController();
  #closed = false;

  constructor(open: (signal: AbortSignal) => Promise<WebSocket>) {
    super();
    const none = (): void => { this.#tell("close", new CloseEvent("close", { code: 1006 })); };
    this.#over.signal.addEventListener("abort", () => { queueMicrotask(none); });
    open(this.#over.signal).then((there) => {
      // nobody waits for it any more
      if (this.#over.signal.aborted) { there.close(); return; }
      this.#there = there;
      there.binaryType = this.binaryType;
      for (const type of ["open", "message", "error", "close"] as const) there.addEventListener(type, (event) => { this.#tell(type, event); });
      // it ended before anybody could listen to it
      if (there.readyState === WebSocket.CLOSED) none();
    }, none);
  }

  get readyState(): number { return this.#closed ? WebSocket.CLOSED : this.#there?.readyState ?? (this.#over.signal.aborted ? WebSocket.CLOSING : WebSocket.CONNECTING); }
  get bufferedAmount(): number { return this.#there?.bufferedAmount ?? 0; }
  send(data: Parameters<WebSocket["send"]>[0]): void { if (!this.#closed) this.#there?.send(data); }
  close(code?: number, reason?: string): void { if (this.#there) this.#there.close(code, reason); else this.#over.abort(); }

  #tell(type: "open" | "message" | "error" | "close", event: Event): void {
    if (this.#closed) return;
    this.#closed = type === "close";
    this[`on${type}`]?.(event);
    // an event is dispatched once only, and this one was to the socket behind
    this.dispatchEvent(new (event.constructor as typeof Event)(type, event));
  }
}

/**
 * A connection that was away may go on where it was, with its sockets, as no browser's own does. `socket` is closed as it
 * goes: what is sent meanwhile is dropped without a word, and whoever typed it finds out only from a new one what the PC
 * has typed. And what was on its way before is sent when the connection goes on. What somebody typed and the PC has not
 * said to have typed (TerminalWord, next/protocol/v1.ts) is not to come that late: it keeps the connection from going on,
 * and a new one is made. That also holds once the socket is closed, until there is one.
 */
export function holdBack(transport: Pick<OtherPcTransport, "route" | "onRouteChange" | "onResumeCheck">, socket: WebSocket): void {
  let sent = 0, typed = 0, closed = false, gone = false;
  const send = socket.send.bind(socket), sure = (): boolean => typed >= sent;
  socket.send = (data) => {
    if (data instanceof Uint8Array) sent += data.length;
    send(data);
  };
  const tidy = (): void => {
    gone ||= transport.route === undefined;
    if (gone && !closed) { socket.close(); socket.dispatchEvent(new CloseEvent("close", { code: 1006 })); return; }
    if (closed && (sure() || (gone && transport.route !== undefined))) for (const stop of stops) stop?.();
  };
  const stops = [transport.onResumeCheck?.(sure), transport.onRouteChange?.(tidy)];
  socket.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
    if (typeof data !== "string") return;
    const word = JSON.parse(data) as { type: string; typed?: number | null; bytes?: number };
    // the PC counts on over the sockets of one viewer
    if (word.type === "here") sent = typed = word.typed ?? 0;
    if (word.type === "typed") typed = word.bytes!;
  });
  socket.addEventListener("close", () => { closed = true; gone = false; tidy(); }, { once: true });
}
