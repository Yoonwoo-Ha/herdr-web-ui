/**
 * A live watch of another PC's browser through this one (`/api/machines/<id>/browser/live`): a socket to that PC's
 * LIVE_PATH with its bridge token, whose messages pass both ways as they are. The pace and the limits are that PC's
 * (server/browser-host/live.ts); this one only carries the watch and ends it with either side.
 */
import { authenticatedWebSocket } from "../remote-websocket.ts";
import { LIVE_PATH, type LiveEnd, type LiveSocket } from "./live.ts";

/**
 * The other PC's live path for a watch asked for as `search`: a viewer that came through the relay is watched with the
 * relay's limits there too (`limits=relay`), as that PC sees only this one's bridge
 */
export function liveTarget(endpoint: string, search: string, relayed: boolean): string {
  const target = new URL(endpoint.replace("http:", "ws:") + LIVE_PATH);
  target.search = search;
  // acked by this PC as each reaches the viewer's socket: that PC draws no picture this one would drop
  if (relayed) for (const [name, value] of [["limits", "relay"], ["acks", "carrier"]] as const) target.searchParams.set(name, value);
  return target.href;
}

/** how soon a picture held back for a full socket is tried again */
const FLUSH_RETRY_MS = 100;

/** the viewer's words before the other PC answered: an ack and a resume at most */
const EARLY = 4;

export class LiveProxy implements LiveEnd {
  private upstream: WebSocket | null = null;
  private early: string[] = [];
  private closed = false;
  /** the newest picture while the viewer's socket still holds the one before: older ones are dropped, never queued */
  private picture: Uint8Array | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;

  /** `acks`: the viewer came through the relay and says nothing per picture, so this one acks each as it delivers it */
  constructor(private url: string, private token: string, private acks = false) {}

  open(socket: LiveSocket): void {
    const upstream = authenticatedWebSocket(this.url, this.token);
    upstream.binaryType = "arraybuffer";
    this.upstream = upstream;
    upstream.onopen = () => {
      for (const message of this.early) upstream.send(message);
      this.early = [];
    };
    upstream.onmessage = (event) => {
      if (typeof event.data === "string") socket.send(this.acks && event.data.startsWith('{"type":"hello"') ? JSON.stringify({ type: "hello", ack: false }) : event.data);
      else {
        this.picture = new Uint8Array(event.data as ArrayBuffer);
        this.flush(socket);
      }
    };
    upstream.onclose = (event) => {
      if (this.closed) return;
      this.closed = true;
      socket.close(1000, event.reason || "ended");
    };
  }

  /** a viewer says only words (an ack, a resume), passed on as text */
  message(raw: string | Uint8Array): void {
    const upstream = this.upstream;
    if (this.closed || upstream === null) return;
    const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
    if (upstream.readyState === WebSocket.OPEN) upstream.send(text);
    else if (this.early.length < EARLY) this.early.push(text);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.retry !== null) clearTimeout(this.retry);
    this.upstream?.close();
  }

  /** the other PC paces by its own link to this one: the viewer's socket, through the relay maybe, is paced here */
  private flush(socket: LiveSocket): void {
    if (this.closed || this.picture === null || this.retry !== null) return;
    if (socket.getBufferedAmount() > 0) {
      this.retry = setTimeout(() => { this.retry = null; this.flush(socket); }, FLUSH_RETRY_MS);
      return;
    }
    socket.send(this.picture);
    this.picture = null;
    if (this.acks && this.upstream?.readyState === WebSocket.OPEN) this.upstream.send(JSON.stringify({ type: "ack" }));
  }
}
