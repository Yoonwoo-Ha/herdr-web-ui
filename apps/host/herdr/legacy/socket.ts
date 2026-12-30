import { makeLineReader } from "../../../../packages/hc/line-reader.ts";
import { type Admission, checkedHerdrSocket, type EventFrame, type HandOff, HerdrError, type HerdrSubscription, isRecord, LARGE_REPLY_BYTES, LARGE_REPLY_METHODS, LINE_BYTES, refuseLiveHerdr, type SubscribeHandlers, type Subscription } from "../channel.ts";

/**
 * The client of herdr's own socket: legacy herdr, the runtime herdr-core replaces. The runtime selector
 * (apps/host/herdr/runtime-select.ts) dials here an address no runtime of this process serves. No other non-test code
 * imports or names a path into this folder (apps/host/legacy-herdr.conventions.test.ts), so it can go as one piece.
 */

/**
 * On Windows herdr.sock is a marker file (`pid:start`), and the server listens on a named
 * pipe of the same name: `\\.\pipe\C:\Users\…\herdr.sock` (live-verified, herdr 0.9.3).
 */
export function socketAddress(socketPath: string): string {
  refuseLiveHerdr(socketPath);
  const checked = checkedHerdrSocket(socketPath);
  return process.platform === "win32" && !checked.startsWith("\\\\.\\pipe\\") ? `\\\\.\\pipe\\${checked}` : checked;
}

type Reply = { result: unknown } | { error: { code: string; message: string } };

/** Every response, including an error, must echo this request's id and contain exactly one of result and error. */
function readReply(frame: unknown, id: string): Reply | string {
  if (!isRecord(frame)) return "not an object";
  if (frame["id"] !== id) return "reply to another request";
  const hasResult = Object.hasOwn(frame, "result");
  const hasError = Object.hasOwn(frame, "error");
  if (hasResult === hasError) return hasResult ? "both result and error" : "neither result nor error";
  if (hasResult) return { result: frame["result"] };
  const error = frame["error"];
  if (!isRecord(error) || typeof error["code"] !== "string" || typeof error["message"] !== "string") return "malformed error";
  return { error: { code: error["code"], message: error["message"] } };
}

/**
 * herdr drops a connection that has sent no request for 5 s, and on a busy PC the checks before a write
 * (admission, `confirm`) can take that long. Until they are done, a fresh connection takes an idle one's place well
 * before that, so the write still follows the checks at once, with no dial between them.
 */
const IDLE_DIAL_MS = 2_000;

/**
 * One request over herdr's socket, for herdrRpc (client.ts): one request, one connection. The herdr server closes the
 * connection after a single response, so a pooled or reused socket would never see a second reply. `connected` is
 * told once the first connect has settled with a socket. `handOff` is admitted at the pane's write gate before the first byte
 * (the sender's authority is asked after that wait), begins once the request's last byte, its newline, is written,
 * when herdr can act on it, and ends when the call settles: herdr may still be typing until it answers.
 */
export function socketCall(socketPath: string, id: string, method: string, params: object, timeoutMs: number, guard: (() => boolean) | undefined, confirm: (() => Promise<boolean>) | undefined, connected: () => void, handOff?: HandOff): Promise<unknown> {
  return new Promise<unknown>((resolve, reject) => {
  let settled = false;
  let socket: { end: () => void; write: (data: Uint8Array) => number } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let request: Buffer | null = null;
  let written = 0;
  let handedOver: (() => void) | undefined;
  let admission: Admission | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let replaced = false;
  const retired = new WeakSet<object>();

  /** `answered`: herdr's own answer settled it; anything else after the whole request went leaves its outcome unknown */
  const finish = (fn: () => void, answered = false) => {
    if (settled) return;
    settled = true;
    const lost = handedOver !== undefined && !answered;
    handedOver?.();
    if (lost) admission?.unsure(); else admission?.leave();
    if (timer) clearTimeout(timer);
    clearTimeout(idle);
    try {
      socket?.end();
    } catch {
    }
    fn();
  };

  const startTimer = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(
      () => finish(() => reject(new HerdrError("timeout", `herdr ${method} timed out after ${timeoutMs}ms`))),
      timeoutMs,
    );
  };
  startTimer();

  // A reply that breaks the protocol fails this request alone, as `bad_frame`: it says nothing
  // about whether herdr is running. The message names the method, the reason and the size,
  // never the reply's text.
  const invalid = (reason: string, bytes: number) =>
    finish(() => reject(new HerdrError("bad_frame", `herdr sent an invalid reply to ${method} (${reason}, ${bytes} bytes)`)));

  const handleLine = (line: string, bytes: number) => {
    if (settled) return;
    let frame: unknown;
    try {
      frame = JSON.parse(line);
    } catch {
      invalid("unparseable frame", bytes);
      return;
    }
    const reply = readReply(frame, id);
    if (typeof reply === "string") invalid(reply, bytes);
    else if ("error" in reply) finish(() => reject(new HerdrError(reply.error.code, reply.error.message, true)), true);
    else finish(() => resolve(reply.result), true);
  };

  const limit = LARGE_REPLY_METHODS.has(method) ? LARGE_REPLY_BYTES : LINE_BYTES;
  const onData = makeLineReader(limit, handleLine, (bytes) => invalid(`over the ${limit}-byte line limit`, bytes));
  const connectFailed = (err: Error) => finish(() =>
    reject(new HerdrError("connect_failed", `cannot reach herdr at ${socketPath}: ${err.message}`)));
  let writing = false;
  const writeRequest = async () => {
    if (writing || settled || socket === null || request !== null && written === request.length) return;
    writing = true;
    try {
      if (handOff && admission === undefined) {
        admission = await handOff.admit();
        if (settled) { admission.leave(); return; }
      }
      // The sender's authority is asked before every write. Before the first byte a revoked
      // sender cancels. Once a frame has started it is never changed or replayed; if authority
      // lapses mid-frame the connection ends with the frame cut short, which herdr cannot act
      // on, and the outcome is reported as uncertain rather than as not sent
      const confirmed = confirm ? await confirm() : true;
      if (settled) return;
      if (!confirmed || (guard && !guard())) {
        finish(() => reject(written === 0
          ? new HerdrError("cancelled", `herdr ${method} was not sent: the sender may no longer send`)
          : new HerdrError("socket_error", `herdr ${method} was cut short: the sender lost the right to send mid-request`)));
        return;
      }
      clearTimeout(idle);
      // checks that slow leave herdr its own time to answer
      if (replaced && request === null) startTimer();
      request ??= Buffer.from(`${JSON.stringify({ id, method, params })}\n`);
      // Bun sockets are unbuffered: a partial write (or zero) leaves the suffix for drain.
      // Offsets are UTF-8 bytes, never string indices; -1 means this connection is closed.
      const accepted = socket.write(request.subarray(written));
      if (accepted === -1) {
        finish(() => reject(new HerdrError("closed", `herdr closed the connection before answering ${method}`)));
        return;
      }
      written += accepted;
      if (written === request.length && admission) handedOver = admission.begin();
    } catch (error) {
      // A connected failure must not be mistaken for proof that no request was sent:
      // prompt answers treat connect_failed as permission to retry the same asking.
      finish(() => reject(new HerdrError("socket_error", (error as Error)?.message ?? "herdr socket error")));
    } finally {
      writing = false;
    }
  };

  const dial = (fresh = false) => void Bun.connect({
    unix: socketAddress(socketPath),
    socket: {
      data(sock, chunk) {
        if (!retired.has(sock)) onData(chunk);
      },
      drain(sock) {
        if (!retired.has(sock)) void writeRequest();
      },
      error(sock, err) {
        if (!retired.has(sock)) finish(() => reject(new HerdrError("socket_error", err?.message ?? "herdr socket error")));
      },
      close(sock) {
        if (!retired.has(sock)) finish(() => reject(new HerdrError("closed", `herdr closed the connection before answering ${method}`)));
      },
    },
  })
    .then((sock) => {
      if (!fresh) connected();
      // the call ended, or its request is already on the connection this one was to replace
      const unused = settled || request !== null;
      const left = unused ? sock : socket;
      if (!unused) socket = sock;
      if (left !== null) {
        retired.add(left);
        try {
          left.end();
        } catch {
        }
      }
      if (unused) return;
      replaced = fresh;
      if (confirm || handOff) idle = setTimeout(() => dial(true), IDLE_DIAL_MS);
      if (!fresh) void writeRequest();
      // a replacement that cannot be had leaves the call to the connection it has
    }, fresh ? () => {} : connectFailed);
  dial();
});
}

/** An events subscription over herdr's socket, for subscribeEvents (client.ts). */
export function socketSubscribe(socketPath: string, id: string, subscriptions: HerdrSubscription[], handlers: SubscribeHandlers): Subscription {
  let closed = false;
  let socket: { end: () => void } | null = null;
  let started = false;

  // A frame that breaks the protocol ends this subscription, reported once as `bad_frame` and
  // then closed; it is no proof that herdr stopped.
  const invalid = (reason: string, bytes: number) => {
    if (closed) return;
    closed = true;
    try {
      handlers.onError?.(new HerdrError("bad_frame", `herdr sent an invalid events.subscribe frame (${reason}, ${bytes} bytes)`));
    } finally {
      // a throwing onError must still end the socket and report the close, or a subscriber that
      // reopens on close never does
      try {
        socket?.end();
      } catch {
      }
      handlers.onClose?.();
    }
  };

  const onData = makeLineReader(LINE_BYTES, (line, bytes) => {
    if (closed) return;
    let frame: unknown;
    try {
      frame = JSON.parse(line);
    } catch {
      invalid("unparseable frame", bytes);
      return;
    }
    // herdr's answer to the subscribe request itself: an error, or the acknowledgement. Once
    // started, a frame with a string `event` is an event whatever else it carries (an extra
    // `error: null` included); only a frame without one can be an error reply.
    const isEvent = started && isRecord(frame) && typeof frame["event"] === "string";
    if (!started || (!isEvent && isRecord(frame) && Object.hasOwn(frame, "error"))) {
      const reply = readReply(frame, id);
      if (typeof reply === "string") invalid(reply, bytes);
      else if ("error" in reply) handlers.onError?.(new HerdrError(reply.error.code, reply.error.message, true));
      else if (started || !isRecord(reply.result) || reply.result["type"] !== "subscription_started") invalid("unexpected acknowledgement", bytes);
      else {
        started = true;
        handlers.onStarted?.();
      }
      return;
    }
    // events carry no request id: an object with a string `event` and an object `data`
    if (!isRecord(frame) || typeof frame["event"] !== "string" || !isRecord(frame["data"])) {
      invalid("malformed event", bytes);
      return;
    }
    handlers.onEvent(frame as EventFrame);
  }, (bytes) => invalid(`over the ${LINE_BYTES}-byte line limit`, bytes));

  Bun.connect({
    unix: socketAddress(socketPath),
    socket: {
      data(_sock, chunk) {
        onData(chunk);
      },
      error(_sock, err) {
        if (!closed) handlers.onError?.(new HerdrError("socket_error", err?.message ?? "herdr socket error"));
      },
      close() {
        if (!closed) {
          closed = true;
          handlers.onClose?.();
        }
      },
    },
  })
    .then((sock) => {
      socket = sock;
      if (closed) {
        try {
          sock.end();
        } catch {
        }
        return;
      }
      sock.write(`${JSON.stringify({ id, method: "events.subscribe", params: { subscriptions } })}\n`);
    })
    .catch((err: Error) => {
      handlers.onError?.(new HerdrError("connect_failed", err.message));
      // a connect that never opened never closes either: report it as closed, or a
      // subscriber that retries on close (the status collector) waits forever after
      // one failed reconnect, e.g. while herdr restarts
      if (!closed) {
        closed = true;
        handlers.onClose?.();
      }
    });

  return {
    close() {
      if (closed) return;
      closed = true;
      try {
        socket?.end();
      } catch {
      }
    },
  };
}

/** Whether herdr may be listening on its socket (herdrMayListen, runtime-select.ts); sends no request. */
export function socketMayListen(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const settle = (listening: boolean) => { clearTimeout(timer); resolve(listening); };
    const timer = setTimeout(() => settle(true), 1000);
    const failed = (error: Error) => settle(!new Set(["ECONNREFUSED", "ENOENT"]).has((error as NodeJS.ErrnoException).code ?? ""));
    Bun.connect({ unix: socketAddress(socketPath), socket: { open(socket) { socket.end(); settle(true); }, data() {}, connectError(_socket, error) { failed(error); } } })
      .catch(failed);
  });
}

/** Whether this account can connect to herdr's socket (herdrAcceptsConnection, runtime-select.ts). */
export async function socketAccepts(socketPath: string): Promise<boolean> {
  try {
    const socket = await Bun.connect({ unix: socketAddress(socketPath), socket: { data() {} } });
    socket.end();
    return true;
  } catch { return false; }
}

/**
 * On Linux and macOS a herdr that was killed, or lost to a reboot, leaves its socket file
 * behind, and the kernel refuses a connection to it (live-verified, herdr 0.9.0 and 0.9.3;
 * `herdr server` starts over such a file). Any other failure, a daemon that is slow or a
 * file that may not be read, is not proof that the daemon is gone.
 */
export async function refusedSocket(path: string): Promise<boolean> {
  try { (await Bun.connect({ unix: path, socket: { data() {} } })).end(); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ECONNREFUSED"; }
}
