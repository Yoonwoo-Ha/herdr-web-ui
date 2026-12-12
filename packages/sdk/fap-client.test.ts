import { describe, expect, it } from "bun:test";
import type { Delivered, EventVocabulary } from "../fap-link/link.ts";
import type { SocketHello } from "../fap-link/socket.ts";
import { AGENT_HELLO_MS } from "../protocol/agent-link.ts";
import { OvisError } from "./errors.ts";
import {
  FAP_HELLO_TIMEOUT_MS,
  type FapAnySocketPath,
  FAP_WIRE,
  LinkUnavailableError,
  StreamEndedError,
  createFapLink,
  createFapSupport,
} from "./fap-client.ts";
import type { OvisWebSocketLike } from "./transport.ts";

class FakeSocket implements OvisWebSocketLike {
  readonly CONNECTING = 0 as const;
  readonly OPEN = 1 as const;
  readonly CLOSING = 2 as const;
  readonly CLOSED = 3 as const;
  readyState: number = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onclose: ((event: { readonly code?: number; readonly reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly sent: Record<string, unknown>[] = [];
  closedWith: { code?: number; reason?: string } | undefined;

  constructor(private readonly onSend?: (frame: Record<string, unknown>, socket: FakeSocket) => void) {}

  open(): void {
    this.readyState = this.OPEN;
    this.onopen?.({});
  }

  receive(frame: object): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  receiveRaw(data: string): void {
    this.onmessage?.({ data });
  }

  send(data: string | ArrayBufferLike | ArrayBufferView): void {
    const raw = typeof data === "string" ? data : new TextDecoder().decode(ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data));
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    this.sent.push(parsed);
    this.onSend?.(parsed, this);
  }

  /** As a browser WebSocket does: script may close only with 1000 or 3000-4999. */
  close(code?: number, reason?: string): void {
    if (code !== undefined && code !== 1000 && (code < 3000 || code > 4999)) {
      throw new Error(`InvalidAccessError: close code ${code} is not allowed from script`);
    }
    this.serverClose(code, reason);
  }

  /** The peer (or network) ends the socket, with any code. */
  serverClose(code?: number, reason?: string): void {
    if (this.readyState === this.CLOSED) return;
    this.readyState = this.CLOSED;
    this.closedWith = { ...(code !== undefined ? { code } : {}), ...(reason !== undefined ? { reason } : {}) };
    this.onclose?.(this.closedWith);
  }
}

function makeHello(vocabularies?: readonly EventVocabulary[]): SocketHello {
  return {
    link: 1,
    wire: FAP_WIRE,
    ops: ["thread_list", "thread_create", "thread_send", "thread_read", "harnesses"],
    access: "operate",
    preset_ceiling: "auto",
    ...(vocabularies !== undefined ? { vocabularies } : {}),
  };
}

describe("createFapLink", () => {
  it("opens /ws/fap for local and refuses remote machineId cleanly with unsupported OvisError", async () => {
    const openedPaths: FapAnySocketPath[] = [];
    const open = (path: FapAnySocketPath) => {
      openedPaths.push(path);
      const ws = new FakeSocket((frame, s) => {
        if (frame["method"] === "hello") {
          s.receive({ jsonrpc: "2.0", id: frame["id"], result: makeHello([1, 2]) });
        }
      });
      queueMicrotask(() => ws.open());
      return ws;
    };

    const local = createFapLink(open);
    await local.hello();
    await local.close();

    const explicitLocal = createFapLink(open, { machineId: "local" });
    await explicitLocal.hello();
    await explicitLocal[Symbol.asyncDispose]();

    let caught: unknown;
    try {
      createFapLink(open, { machineId: "pc-east" });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(OvisError);
    expect(caught).toMatchObject({ kind: "unsupported", code: "remote_fap_unsupported" });
    expect(openedPaths).toEqual(["/ws/fap", "/ws/fap"]);
  });

  it("prefers vocabulary 2 when host advertises it and falls back to V1 when omitted", async () => {
    const seenSubscribeFrames: Record<string, unknown>[] = [];

    const runWithVocabs = async (vocabularies?: readonly EventVocabulary[]) => {
      const link = createFapLink(() => {
        const ws = new FakeSocket((frame, s) => {
          if (frame["method"] === "hello") {
            s.receive({ jsonrpc: "2.0", id: frame["id"], result: makeHello(vocabularies) });
          } else if (frame["method"] === "subscribe") {
            seenSubscribeFrames.push(frame["params"] as Record<string, unknown>);
            const sub = frame["id"] as number;
            s.receive({ jsonrpc: "2.0", id: sub, result: { sub } });
            s.receive({ jsonrpc: "2.0", method: "event", params: { sub, event: { kind: "cursor", seq: 0 } } });
            s.receive({ jsonrpc: "2.0", method: "end", params: { sub } });
          }
        });
        queueMicrotask(() => ws.open());
        return ws;
      });
      const events: Delivered[] = [];
      for await (const ev of link.subscribe({ thread: "t1" })) events.push(ev);
      expect(events).toEqual([{ kind: "cursor", seq: 0 }]);
      await link.close();
    };

    await runWithVocabs([1, 2]);
    await runWithVocabs([1]);
    await runWithVocabs(undefined);

    expect(seenSubscribeFrames[0]?.["vocabulary"]).toBe(2);
    expect(seenSubscribeFrames[1]?.["vocabulary"]).toBeUndefined();
    expect(seenSubscribeFrames[2]?.["vocabulary"]).toBeUndefined();
  });

  it("enforces 64/32 credit flow control across large streams", async () => {
    const credits: number[] = [];
    const totalEvents = 140;
    const backlog: Delivered[] = [
      { kind: "cursor", seq: 0 },
      ...Array.from({ length: totalEvents - 1 }, (_, i) => ({
        kind: "assistant" as const,
        seq: i + 1,
        turn_id: "turn-1",
        at: "2026-12-11T00:00:00Z",
        text: `chunk-${i + 1}`,
      })),
    ];

    let availableCredit = 0;
    let subId = 0;
    let socketRef: FakeSocket | undefined;

    const flush = () => {
      if (socketRef === undefined) return;
      while (backlog.length > 0 && availableCredit > 0) {
        availableCredit -= 1;
        const event = backlog.shift()!;
        socketRef.receive({ jsonrpc: "2.0", method: "event", params: { sub: subId, event } });
      }
      if (backlog.length === 0) {
        socketRef.receive({ jsonrpc: "2.0", method: "end", params: { sub: subId } });
      }
    };

    const link = createFapLink(() => {
      const ws = new FakeSocket((frame, s) => {
        if (frame["method"] === "hello") {
          s.receive({ jsonrpc: "2.0", id: frame["id"], result: makeHello([1, 2]) });
        } else if (frame["method"] === "subscribe") {
          subId = frame["id"] as number;
          s.receive({ jsonrpc: "2.0", id: subId, result: { sub: subId } });
        } else if (frame["method"] === "credit") {
          const n = (frame["params"] as { n: number }).n;
          credits.push(n);
          availableCredit += n;
          queueMicrotask(flush);
        }
      });
      socketRef = ws;
      queueMicrotask(() => ws.open());
      return ws;
    });

    const received: Delivered[] = [];
    for await (const ev of link.subscribe({ thread: "many" })) {
      received.push(ev);
    }
    await link.close();

    expect(received.length).toBe(totalEvents);
    expect(credits[0]).toBe(64);
    // Subsequent top-ups refill by 32 whenever remaining credit hits 32.
    expect(credits.slice(1).every((n) => n === 32)).toBe(true);
    expect(credits.length).toBeGreaterThanOrEqual(4);
  });

  it("supports explicit cancel() and rejects stream errors via StreamEndedError", async () => {
    let ws!: FakeSocket;
    let markCallSent: (() => void) | undefined;
    const callSent = new Promise<void>((resolve) => {
      markCallSent = resolve;
    });
    const link = createFapLink(() => {
      ws = new FakeSocket((frame, s) => {
        if (frame["method"] === "hello") {
          s.receive({ jsonrpc: "2.0", id: frame["id"], result: makeHello([1]) });
        } else if (frame["method"] === "call") {
          markCallSent?.();
        } else if (frame["method"] === "subscribe") {
          const sub = frame["id"] as number;
          s.receive({ jsonrpc: "2.0", id: sub, result: { sub } });
          s.receive({
            jsonrpc: "2.0",
            method: "end",
            params: { sub, error: { code: "cursor_stale", message: "Cursor expired", details: { seq: 42 } } },
          });
        }
      });
      queueMicrotask(() => ws.open());
      return ws;
    });

    await link.hello();
    // Call an op that stays pending, then cancel by id once the call frame has been sent (id 1 was hello, id 2 is this call).
    const pendingCall = link.call("thread_list", {});
    await callSent;
    link.cancel(2);
    const callRes = await pendingCall;
    expect(callRes.kind).toBe("error");
    expect(ws.sent.some((f) => f["method"] === "cancel" && (f["params"] as { id: number }).id === 2)).toBe(true);

    // Subscribe and expect StreamEndedError carrying full FapError.
    let caught: unknown;
    try {
      for await (const _ of link.subscribe({ thread: "stale" })) {
        // empty
      }
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(StreamEndedError);
    expect((caught as StreamEndedError).error.code).toBe("cursor_stale");
    await link.close();
  });

  it("refuses outdated wire version with LinkUnavailableError", async () => {
    const link = createFapLink(() => {
      const ws = new FakeSocket((frame, s) => {
        if (frame["method"] === "hello") {
          s.receive({ jsonrpc: "2.0", id: frame["id"], result: { ...makeHello(), wire: FAP_WIRE + 1 } });
        }
      });
      queueMicrotask(() => ws.open());
      return ws;
    });

    await expect(link.hello()).rejects.toBeInstanceOf(LinkUnavailableError);
    await link.close();
  });

  it("negotiates mode=read and fails closed when host answers operate access", async () => {
    const openedPaths: FapAnySocketPath[] = [];
    let readSocket!: FakeSocket;
    const okRead = createFapLink(
      (path) => {
        openedPaths.push(path);
        readSocket = new FakeSocket((frame, s) => {
          if (frame["method"] === "hello") {
            s.receive({
              jsonrpc: "2.0",
              id: frame["id"],
              result: { ...makeHello([1, 2]), access: "read", ops: ["thread_list", "thread_read", "harnesses"] },
            });
          }
        });
        queueMicrotask(() => readSocket.open());
        return readSocket;
      },
      { mode: "read" },
    );

    const negotiated = await okRead.hello();
    expect(negotiated.access).toBe("read");
    expect(openedPaths).toEqual(["/ws/fap?mode=read"]);
    await okRead.close();

    let downgradedSocket!: FakeSocket;
    const failClosed = createFapLink(
      (path) => {
        openedPaths.push(path);
        downgradedSocket = new FakeSocket((frame, s) => {
          if (frame["method"] === "hello") {
            // Misbehaving or legacy host ignores mode=read and answers operate.
            s.receive({ jsonrpc: "2.0", id: frame["id"], result: { ...makeHello([1, 2]), access: "operate" } });
          }
        });
        queueMicrotask(() => downgradedSocket.open());
        return downgradedSocket;
      },
      { fapMode: "read" },
    );

    await expect(failClosed.hello()).rejects.toMatchObject({
      kind: "forbidden",
      code: "read_mode_required",
    });
    expect(downgradedSocket.readyState).toBe(downgradedSocket.CLOSED);
    expect(openedPaths[1]).toBe("/ws/fap?mode=read");
  });

  it("closes socket with protocol error and settles pending waits on malformed or non-object JSON frames", async () => {
    // the last three are objects a wait could otherwise hang on: a reply with neither result nor error, a frame with
    // neither id nor method, a reply with a non-numeric id
    // and the notifications a wait could hang on: an event without params, an unknown method, an end without a sub
    for (const badPayload of ["{not-json", "null", "[]", "42", '"hello"', '{"jsonrpc":"2.0","id":2}', '{"jsonrpc":"2.0"}', '{"id":"2","result":{}}', '{"jsonrpc":"2.0","method":"event"}', '{"jsonrpc":"2.0","method":"bogus","params":{}}', '{"jsonrpc":"2.0","method":"end","params":{}}', '{"jsonrpc":"2.0","method":"end","params":{"sub":0}}', '{"jsonrpc":"2.0","method":"event","params":{"sub":1.5,"event":{}}}']) {
      let ws!: FakeSocket;
      let markCallSent!: () => void;
      const callSent = new Promise<void>((resolve) => {
        markCallSent = resolve;
      });
      const link = createFapLink(() => {
        ws = new FakeSocket((frame, s) => {
          if (frame["method"] === "hello") {
            s.receive({ jsonrpc: "2.0", id: frame["id"], result: makeHello([1]) });
          } else if (frame["method"] === "call") {
            markCallSent();
          }
        });
        queueMicrotask(() => ws.open());
        return ws;
      });

      await link.hello();
      const pending = link.call("thread_list", {});
      await callSent;

      ws.receiveRaw(badPayload);
      const result = await pending;
      expect(result.kind).toBe("error");
      if (result.kind === "error") {
        expect(result.error.details?.["reason"]).toBe("protocol_error");
      }
      expect(ws.readyState).toBe(ws.CLOSED);
      expect(ws.closedWith?.code).toBe(4002);
      expect(await link.ended).toEqual({ reason: "lost" });
    }

    // Also during hello() handshake:
    let helloWs!: FakeSocket;
    let markHelloSent!: () => void;
    const helloSent = new Promise<void>((resolve) => {
      markHelloSent = resolve;
    });
    const helloLink = createFapLink(() => {
      helloWs = new FakeSocket((frame) => {
        if (frame["method"] === "hello") markHelloSent();
      });
      queueMicrotask(() => helloWs.open());
      return helloWs;
    });
    const helloPromise = helloLink.hello();
    await helloSent;
    helloWs.receiveRaw("null");
    await expect(helloPromise).rejects.toBeInstanceOf(OvisError);
    expect(helloWs.closedWith?.code).toBe(4002);
  });

  it("fails the link on a hello whose fields have the wrong wire types, settling a pending call and subscription", async () => {
    const { ops: _ops, ...withoutOps } = makeHello([1]);
    const { link: _link, ...withoutLink } = makeHello([1]);
    const { preset_ceiling: _ceiling, ...withoutCeiling } = makeHello([1]);
    const badHellos: object[] = [
      withoutOps,
      withoutLink,
      withoutCeiling,
      { ...makeHello([1]), link: 2 },
      { ...makeHello([1]), preset_ceiling: "everything" },
      { ...makeHello(), vocabularies: { 2: true } },
      { ...makeHello([1]), access: undefined },
      { ...makeHello([1]), access: "admin" },
    ];
    for (const result of badHellos) {
      let ws!: FakeSocket;
      const link = createFapLink(() => {
        ws = new FakeSocket((frame, s) => {
          if (frame["method"] === "hello") s.receive({ jsonrpc: "2.0", id: frame["id"], result });
        });
        queueMicrotask(() => ws.open());
        return ws;
      });
      const call = link.call("thread_list", {});
      const stream = link.subscribe({ thread: "t1" })[Symbol.asyncIterator]().next();
      const answered = await call;
      expect(answered.kind).toBe("error");
      if (answered.kind === "error") expect(answered.error.details?.["reason"]).toBe("protocol_error");
      await expect(stream).rejects.toBeInstanceOf(StreamEndedError);
      expect(ws.closedWith?.code).toBe(4002);
    }
  });

  it("waits for a greeting at least as long as the host waits for its agent's", () => {
    expect(FAP_HELLO_TIMEOUT_MS).toBeGreaterThan(AGENT_HELLO_MS);
  });

  it("ends a link whose socket opens but never greets, settling the pending call", async () => {
    let ws!: FakeSocket;
    // time is the behavior under test: the deadline itself
    const link = createFapLink(() => {
      ws = new FakeSocket();
      queueMicrotask(() => ws.open());
      return ws;
    }, { helloTimeoutMs: 20 });
    const call = link.call("thread_list", {});
    await expect(link.hello()).rejects.toBeInstanceOf(LinkUnavailableError);
    expect((await call).kind).toBe("error");
    expect(ws.readyState).toBe(ws.CLOSED);
    expect(await link.ended).toEqual({ reason: "lost" });
  });

  it("refuses a caller that stopped before asking, even after the greeting, without closing the shared link", async () => {
    let ws!: FakeSocket;
    const link = createFapLink(() => {
      ws = new FakeSocket((frame, s) => {
        if (frame["method"] === "hello") s.receive({ jsonrpc: "2.0", id: frame["id"], result: makeHello([1]) });
        if (frame["method"] === "call") s.receive({ jsonrpc: "2.0", id: frame["id"], result: { kind: "ok" } });
      });
      queueMicrotask(() => ws.open());
      return ws;
    });
    await link.hello();
    const stopped = new AbortController();
    stopped.abort();
    await expect(link.hello(stopped.signal)).rejects.toBeInstanceOf(LinkUnavailableError);
    // the healthy caller on the same socket is unaffected
    expect(ws.readyState).toBe(ws.OPEN);
    expect(await link.call("thread_list", {})).toMatchObject({ kind: "ok" });
    await link.close();
  });
});

describe("createFapSupport", () => {
  it("remembers not_offered per bootId while connected and re-probes after boot change or disconnect", async () => {
    let opens = 0;
    let probes = 0;
    let connected = true;
    let allowOpen = false;

    const support = createFapSupport(
      () => {
        opens += 1;
        const ws = new FakeSocket((frame, s) => {
          if (frame["method"] === "hello") {
            s.receive({ jsonrpc: "2.0", id: frame["id"], result: makeHello([1, 2]) });
          }
        });
        queueMicrotask(() => {
          if (allowOpen) ws.open();
          else ws.serverClose(1006, "No upgrade");
        });
        return ws;
      },
      async () => {
        probes += 1;
        return 200;
      },
      () => connected,
    );

    const first = await support.connect("boot-1");
    expect("unavailable" in first && first.unavailable.reason).toBe("not_offered");
    expect(opens).toBe(1);
    expect(probes).toBe(1);

    // Cached for same bootId while connected -> no second socket open or probe.
    const second = await support.connect("boot-1");
    expect("unavailable" in second && second.unavailable.reason).toBe("not_offered");
    expect(opens).toBe(1);
    expect(probes).toBe(1);

    // New bootId probes again and succeeds when host upgraded.
    allowOpen = true;
    const upgraded = await support.connect("boot-2");
    expect("link" in upgraded).toBe(true);
    if ("link" in upgraded) await upgraded.link.close();

    // Disconnecting drops cached not_offered for boot-1.
    connected = false;
    const reconnected = await support.connect("boot-1");
    expect("link" in reconnected).toBe(true);
    if ("link" in reconnected) await reconnected.link.close();
  });

  it("probes an old host once for concurrent connects to one boot, and one waiter's stop does not end the other's", async () => {
    let probes = 0;
    const probeHeld = Promise.withResolvers<number>();
    const probeStarted = Promise.withResolvers<void>();
    const support = createFapSupport(
      () => {
        const ws = new FakeSocket();
        // an old host: no upgrade on /ws/fap
        queueMicrotask(() => ws.serverClose(1006, "No upgrade"));
        return ws;
      },
      () => {
        probes += 1;
        probeStarted.resolve();
        return probeHeld.promise;
      },
      () => true,
    );
    const stopped = new AbortController();
    const first = support.connect("boot-old", { signal: stopped.signal });
    const second = support.connect("boot-old");
    await probeStarted.promise;
    stopped.abort();
    expect(await first).toEqual({ unavailable: { reason: "closed" } });
    // the probe is still held open: the second waiter keeps waiting on the same one
    probeHeld.resolve(200);
    expect(await second).toEqual({ unavailable: { reason: "not_offered" } });
    expect(probes).toBe(1);
  });

  it("does not probe again for a connect refused after another connect cached the verdict", async () => {
    let probes = 0;
    const sockets: FakeSocket[] = [];
    const opened = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const support = createFapSupport(
      () => {
        const ws = new FakeSocket();
        opened[sockets.length]!.resolve();
        sockets.push(ws);
        return ws;
      },
      async () => {
        probes += 1;
        return 200;
      },
      () => true,
    );
    const first = support.connect("boot-old");
    const second = support.connect("boot-old");
    await opened[1]!.promise;
    // the first refusal is probed and cached before the second socket is refused
    sockets[0]!.serverClose(1006, "No upgrade");
    expect(await first).toEqual({ unavailable: { reason: "not_offered" } });
    sockets[1]!.serverClose(1006, "No upgrade");
    expect(await second).toEqual({ unavailable: { reason: "not_offered" } });
    expect(probes).toBe(1);
  });

  it("closes socket immediately and skips probe when signal aborts during unanswered hello()", async () => {
    let ws!: FakeSocket;
    let probes = 0;
    let markHelloSent!: () => void;
    const helloSent = new Promise<void>((resolve) => {
      markHelloSent = resolve;
    });

    const support = createFapSupport(
      () => {
        ws = new FakeSocket((frame) => {
          // Intentionally hold hello unanswered!
          if (frame["method"] === "hello") markHelloSent();
        });
        queueMicrotask(() => ws.open());
        return ws;
      },
      async () => {
        probes += 1;
        return 200;
      },
      () => true,
    );

    const controller = new AbortController();
    const pending = support.connect("boot-abort", { signal: controller.signal });
    await helloSent;
    expect(ws.readyState).toBe(ws.OPEN);

    controller.abort();
    // Socket must be closed immediately without answering hello.
    expect(ws.readyState).toBe(ws.CLOSED);
    const result = await pending;
    expect(result).toEqual({ unavailable: { reason: "closed" } });
    expect(probes).toBe(0);
  });

  it("skips socket open and probe for already-aborted signal and does not cache not_offered on pre-open abort", async () => {
    let opens = 0;
    let probes = 0;
    let connectingWs!: FakeSocket;
    let markOpened!: () => void;
    const socketCreated = new Promise<void>((resolve) => {
      markOpened = resolve;
    });
    let answerHello = false;

    const support = createFapSupport(
      () => {
        opens += 1;
        connectingWs = new FakeSocket((frame, s) => {
          if (frame["method"] === "hello" && answerHello) {
            s.receive({ jsonrpc: "2.0", id: frame["id"], result: makeHello([1, 2]) });
          }
        });
        markOpened();
        if (answerHello) queueMicrotask(() => connectingWs.open());
        return connectingWs;
      },
      async () => {
        probes += 1;
        return 200;
      },
      () => true,
    );

    // Already-aborted signal: neither opens socket nor calls probe.
    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    expect(await support.connect("boot-x", { signal: alreadyAborted.signal })).toEqual({
      unavailable: { reason: "closed" },
    });
    expect(opens).toBe(0);
    expect(probes).toBe(0);

    // Abort while socket is still CONNECTING (never opened): closes socket, skips probe, does not cache not_offered.
    const midConnect = new AbortController();
    const connecting = support.connect("boot-x", { signal: midConnect.signal });
    await socketCreated;
    expect(connectingWs.readyState).toBe(connectingWs.CONNECTING);
    midConnect.abort();
    expect(connectingWs.readyState).toBe(connectingWs.CLOSED);
    expect(await connecting).toEqual({ unavailable: { reason: "closed" } });
    expect(probes).toBe(0);

    // Subsequent connect for same bootId succeeds cleanly (nothing was cached as not_offered).
    answerHello = true;
    const ok = await support.connect("boot-x");
    expect("link" in ok).toBe(true);
    if ("link" in ok) await ok.link.close();
  });
});
