import type { Socket } from "node:net";
import { FAP_FACE, HARNESS_LIMITS, LEGACY_CONTRACT, isRecord, refuse } from "../../shared/harness-tool.ts";
import { fromRefusal } from "./fap-errors.ts";

/** A refusal in the envelope of the request it answers: an ovis-harness/0 caller drops any other as unanswered. */
const refuseIn = (request: unknown, code: string, message: string) => {
  const reply = refuse(code, message);
  if (!isRecord(request)) return reply;
  return request.contract === LEGACY_CONTRACT ? { ...reply, contract: LEGACY_CONTRACT } : request.contract === FAP_FACE ? fromRefusal(reply) : reply;
};

/**
 * An answer that is a stream of lines (`events`): its connection stays open past a call's deadline, and no longer holds
 * one of the active call slots, until the stream ends or the caller leaves (`signal`).
 */
export class LineStream {
  constructor(readonly run: (write: (line: object) => void, signal: AbortSignal) => Promise<void>) {}
}

/** what a stream may have waiting for a slow reader before the connection is ended */
const STREAM_BUFFER_BYTES = 1024 * 1024;
/** Includes base64 and the JSON envelope; shared by incomplete and active requests. */
const REQUEST_BYTES = 64 * 1024 * 1024;

/** A connection and an operation have separate lifetimes: an accepted launch may finish
 * after disconnect. It retains its work slot until it actually settles. */
export class HubConnections {
  private readonly sockets = new Set<Socket>();
  private active = 0;
  private requestBytes = 0;
  close(): void { for (const s of this.sockets) s.destroy(); }
  receive(s: Socket, call: (body: unknown, signal: AbortSignal, socket: Socket) => Promise<object>): void {
    if (this.sockets.size >= 64) { s.destroy(); return; }
    this.sockets.add(s);
    const chunks: string[] = [];
    let bytes = 0, running = false;
    const releaseBytes = () => { this.requestBytes -= bytes; bytes = 0; chunks.length = 0; };
    const controller = new AbortController();
    const end = () => { controller.abort(); s.destroy(); };
    const deadline = setTimeout(end, HARNESS_LIMITS.wait_seconds * 1000 + 50);
    const header = setTimeout(end, 2000);
    s.on("error", end);
    s.once("close", () => { controller.abort(); clearTimeout(deadline); clearTimeout(header); this.sockets.delete(s); if (!running) releaseBytes(); });
    s.setEncoding("utf8");
    const data = (chunk: string) => {
      const at = chunk.indexOf("\n");
      const piece = at < 0 ? chunk : chunk.slice(0, at);
      const size = Buffer.byteLength(piece);
      if (this.requestBytes + size > REQUEST_BYTES) { end(); return; }
      bytes += size;
      this.requestBytes += size;
      chunks.push(piece);
      if (at < 0) return;
      clearTimeout(header); s.off("data", data);
      let request: unknown;
      try { request = JSON.parse(chunks.join("")); } catch { s.end(`${JSON.stringify(refuse("bad_request", "Invalid JSON."))}\n`); return; }
      chunks.length = 0;
      if (bytes > 65536 && !(isRecord(request) && request.contract === FAP_FACE
        && (request.verb === "thread_create" || request.verb === "thread_send") && isRecord(request.args) && Array.isArray(request.args.content))) { end(); return; }
      if (this.active >= 32) { s.end(`${JSON.stringify(refuseIn(request, "rate_limited", "Too many active calls."))}\n`); return; }
      running = true; this.active++;
      let counted = true;
      const release = () => { if (counted) { counted = false; this.active--; running = false; releaseBytes(); } };
      void call(request, controller.signal, s).catch(() => refuseIn(request, "unavailable", "The requested session is unavailable.")).then(async reply => {
        if (controller.signal.aborted) return;
        if (reply instanceof LineStream) {
          clearTimeout(deadline); release();
          // a reader that stopped reading is let go, rather than buffered for without end
          await reply.run(line => { if (!s.destroyed) s.write(`${JSON.stringify(line)}\n`); if (s.writableLength > STREAM_BUFFER_BYTES) end(); }, controller.signal);
          s.end();
          return;
        }
        const text = JSON.stringify(reply);
        s.end(`${Buffer.byteLength(text) <= 262144 ? text : JSON.stringify(refuseIn(request, "unavailable", "This response is too large."))}\n`);
      }).finally(release);
    };
    s.on("data", data);
  }
}
