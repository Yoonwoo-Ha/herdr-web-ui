import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import type { Machine, MachineEvent } from "../../../packages/protocol/machines.ts";
import { handleMachineRequest, machineEventsClock, machineEventsQueuedBytes } from "./machine-api.ts";
import type { MachineManager } from "../services/machines/machines.ts";
import { AccountPcError } from "../services/machines/account-pc-offer.ts";
import { requestIdContext } from "../platform/http.ts";

const STREAM_BYTES = 4 * 1024 * 1024;

it("logs the streamed PC pairing failure code and request ID without the ticket or error text", async () => {
  using info = spyOn(console, "info").mockImplementation(() => {});
  const manager = {
    async pairAccountPc() { throw new AccountPcError("refused", "private detail"); },
  } as unknown as MachineManager;
  const id = crypto.randomUUID();
  const response = await requestIdContext.run({ id, route: "unmatched" }, () => handleMachineRequest(new Request("https://app.example/api/machines/relay/account/pair", {
    method: "POST", headers: { origin: "https://app.example", "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" },
    body: JSON.stringify({ ticket: "private ticket" }),
  }), manager, { readOnly: false, owner: true }));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ error: { code: "account_pc_refused" } });
  expect(info.mock.calls.map(([line]) => JSON.parse(line))).toEqual([
    { time: expect.any(String), event: "relay.account_pc.failed", code: "account_pc_refused", request_id: id },
  ]);
});

it("T60: the machine router forwards only the records POST with the target PC credential", async () => {
  const calls: { method: string; path: string; authorization: string | null; body: unknown }[] = [];
  using target = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    calls.push({ method: request.method, path: new URL(request.url).pathname, authorization: request.headers.get("authorization"), body: await request.json() });
    return Response.json({ receipts: [] });
  } });
  const manager = {
    endpoint: (id: string) => id === "desk" ? { url: target.url.origin, token: "target" } : undefined,
    trackTerminal: () => () => {},
  } as unknown as MachineManager;
  const records = { records: [{ kind: "block", id: "signed-id" }] };
  const send = (method: string, suffix = "account/records", origin = "https://app.example", readOnly = false, owner = true) =>
    handleMachineRequest(new Request(`https://app.example/api/machines/desk/${suffix}`, {
      method, headers: { origin, "x-herdr-machine": "1", "content-type": "application/json", authorization: "Bearer caller" },
      body: method === "GET" ? null : JSON.stringify(records),
    }), manager, { readOnly, owner, accountOpensAll: true });

  expect((await send("POST", "account/records", "https://other.example")).status).toBe(403);
  expect((await send("POST", "account/records", "https://app.example", true)).status).toBe(403);
  expect((await send("GET")).status).toBe(404);
  expect((await send("POST", "account/records/extra")).status).toBe(403);
  const visitor = await send("POST", "account/records", "https://app.example", false, false);
  expect(visitor.status).toBe(403);
  expect(calls).toEqual([]);
  expect((await send("POST")).status).toBe(200);
  expect(calls).toEqual([{ method: "POST", path: "/api/account/records", authorization: "Bearer target", body: records }]);
});

it("G5: with the account release off, an owner's roster records POST is refused as on main and nothing is forwarded", async () => {
  let forwarded = 0;
  using target = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() { forwarded++; return Response.json({ results: [] }); } });
  const manager = {
    endpoint: (id: string) => id === "desk" ? { url: target.url.origin, token: "target" } : undefined,
    trackTerminal: () => () => {},
  } as unknown as MachineManager;
  const response = await handleMachineRequest(new Request("https://app.example/api/machines/desk/account/records", {
    method: "POST", headers: { origin: "https://app.example", "x-herdr-machine": "1", "content-type": "application/json" },
    body: JSON.stringify({ records: [] }),
  }), manager, { readOnly: false, owner: true, accountOpensAll: false });
  expect(response.status).toBe(403);
  expect(((await response.json()) as { error: { code: string } }).error.code).toBe("forbidden");
  expect(forwarded).toBe(0);
});

const TOTAL_BYTES = 32 * 1024 * 1024;
const CEILING_BYTES = 64 * 1024 * 1024;
const STALL_MS = 30_000;

const realNow = machineEventsClock.now;
let clock = 0;
beforeEach(() => { clock = 0; machineEventsClock.now = () => clock; });
afterEach(() => { machineEventsClock.now = realNow; });

function managerStandIn(initial?: MachineEvent) {
  const listeners = new Set<(event: MachineEvent) => void>();
  const manager = {
    subscribe(listener: (event: MachineEvent) => void) {
      listeners.add(listener);
      if (initial) listener(initial);
      return () => { listeners.delete(listener); };
    },
    ownWindowDrives: () => false,
  } as unknown as MachineManager;
  return {
    manager, emit: (event: MachineEvent) => { for (const listener of [...listeners]) listener(event); }, listening: () => listeners.size,
    newest: () => { const listener = [...listeners].at(-1); return () => listener !== undefined && listeners.has(listener); },
    group: () => { const now = [...listeners]; return () => now.filter((listener) => listeners.has(listener)).length; },
  };
}

const status = (index: number): MachineEvent => ({
  type: "machine-message", machine_id: "local",
  message: { type: "pane-status", pane_id: `p${index}`, agent_status: "working", finish_epoch: "e", finish_id: 0 },
});
const large = (bytes: number): MachineEvent => ({
  type: "machine-message", machine_id: "local",
  message: { type: "pane-status", pane_id: "x".repeat(bytes), agent_status: "idle", finish_epoch: "e", finish_id: 0 },
});
const frameBytes = (event: MachineEvent): number => Buffer.byteLength(`data: ${JSON.stringify(event)}\n\n`);
/** Fill the real SSE queue to a byte boundary. The burst test separately checks ordering of many small frames. */
const sized = (bytes: number): MachineEvent => large(bytes - frameBytes(large(0)));
const MiB = 1024 * 1024;
const ROSTER_BYTES = 5_339_058; // a 5,000-pane roster

async function open(manager: MachineManager, onRevoke?: (end: () => void) => () => void) {
  const abort = new AbortController();
  const response = await handleMachineRequest(new Request("http://127.0.0.1:7317/api/machines/events", { signal: abort.signal }), manager, { onRevoke });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events: MachineEvent[] = [];
  const readUntil = async (count: number): Promise<"open" | "ended" | "failed"> => {
    while (events.length < count) {
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      try { chunk = await reader.read(); } catch { return "failed"; }
      if (chunk.done) return "ended";
      buffer += decoder.decode(chunk.value, { stream: true });
      for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (frame.startsWith("data: ")) events.push(JSON.parse(frame.slice(6)) as MachineEvent);
      }
    }
    return "open";
  };
  const close = async () => { abort.abort(); await reader.cancel().catch(() => undefined); };
  const leave = () => abort.abort();
  return { events, readUntil, close, leave, [Symbol.asyncDispose]: close };
}

describe("the machine events stream", () => {
  it("keeps a browser that reads on through a burst of status frames written before it caught up", async () => {
    const { manager, emit } = managerStandIn();
    await using stream = await open(manager);
    const burst = Array.from({ length: 300 }, (_, index) => status(index));
    for (const event of burst) emit(event);
    expect(await stream.readUntil(burst.length)).toBe("open");
    expect(stream.events).toEqual(burst);
    emit(status(300));
    expect(await stream.readUntil(301)).toBe("open");
  });

  it.each([STREAM_BYTES, TOTAL_BYTES])("delivers a roster exceeding %i bytes and the status frames that follow", async budget => {
    const { manager, emit } = managerStandIn();
    await using stream = await open(manager);
    emit(sized(budget + 1));
    emit(status(0));
    emit(status(1));
    expect(await stream.readUntil(3)).toBe("open");
    expect(stream.events.slice(1)).toEqual([status(0), status(1)]);
    emit(status(2));
    expect(await stream.readUntil(4)).toBe("open");
    expect(stream.events[3]).toEqual(status(2));
  });

  it("gives seven browsers opening together a 5,000-pane roster each, ending none of them", async () => {
    const { manager, emit, listening } = managerStandIn();
    const streams = await Promise.all(Array.from({ length: 7 }, () => open(manager)));
    try {
      emit(sized(ROSTER_BYTES));
      emit(status(0));
      expect(listening()).toBe(7);
      for (const stream of streams) expect(await stream.readUntil(2)).toBe("open");
    } finally {
      await Promise.all(streams.map((stream) => stream.close()));
    }
  });

  it("releases the subscription if the stream ends during registration", async () => {
    const { manager, listening } = managerStandIn();
    let released = 0;
    const stream = await open(manager, end => {
      end();
      return () => { released++; };
    });
    expect(await stream.readUntil(1)).toBe("ended");
    await stream.close();
    expect(released).toBe(1);
    expect(listening()).toBe(0);
  });

  it("unsubscribes when the relay refuses the initial roster before subscribe returns", async () => {
    const { manager, listening } = managerStandIn({ type: "machines", machines: [] });
    const request = new Request("http://127.0.0.1:7317/api/machines/events");
    let refused = 0;
    const response = await handleMachineRequest(request, manager, {
      relayBudget: { reserve(bytes) { refused += bytes; return false; }, release() {} },
    });
    const reader = response.body!.getReader();
    try {
      expect(refused).toBeGreaterThan(0);
      await expect(reader.read()).rejects.toThrow("machine events: stream ended");
      expect(listening()).toBe(0);
      expect(machineEventsQueuedBytes()).toBe(0);
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  });

  it("ends a revoked device's stream cleanly while it keeps up, and drops what waits for one that stopped reading", async () => {
    const { manager, emit } = managerStandIn();
    const revokes: (() => void)[] = [];
    const onRevoke = (end: () => void) => { revokes.push(end); return () => undefined; };
    const reading = await open(manager, onRevoke);
    const stalled = await open(manager, onRevoke);
    try {
      emit(status(0));
      expect(await reading.readUntil(1)).toBe("open");
      for (let index = 1; index < 100; index++) emit(status(index));
      expect(await reading.readUntil(100)).toBe("open");
      for (const revoke of revokes) revoke();
      expect(await reading.readUntil(101)).toBe("ended");
      expect(await stalled.readUntil(1)).toBe("failed");
    } finally {
      await Promise.all([reading.close(), stalled.close()]);
    }
  });

  it.each([false, true])("drops a stalled stream only past 4 MiB (oversized roster already read %p)", async afterRoster => {
    const { manager, emit, listening } = managerStandIn();
    await using stream = await open(manager);
    if (afterRoster) {
      emit(sized(2 * STREAM_BYTES));
      expect(await stream.readUntil(1)).toBe("open");
    }
    emit(sized(STREAM_BYTES - frameBytes(status(0))));
    emit(status(0));
    expect(machineEventsQueuedBytes()).toBe(STREAM_BYTES);
    expect(listening()).toBe(1);
    emit(status(1));
    expect(listening()).toBe(0);
    expect(await stream.readUntil(stream.events.length + 1)).toBe("failed");
    expect(stream.events).toHaveLength(afterRoster ? 1 : 0);
    expect(machineEventsQueuedBytes()).toBe(0);
  });

  it("ends a stalled stream with a second oversized frame behind the first", async () => {
    const { manager, emit, listening } = managerStandIn();
    await using stream = await open(manager);
    emit(sized(STREAM_BYTES + 1));
    expect(listening()).toBe(1);
    emit(sized(TOTAL_BYTES + 1));
    expect(listening()).toBe(0);
    expect(machineEventsQueuedBytes()).toBe(0);
    expect(await stream.readUntil(1)).toBe("failed");
  });

  it("ends the streams that stopped reading, the one holding the most first, never one sent its frames just now", async () => {
    const { manager, emit, listening, group, newest } = managerStandIn();
    const more = await Promise.all(Array.from({ length: 5 }, () => open(manager)));
    const moreListen = group();
    emit(sized(Math.floor(0.9 * MiB)));
    const less = await Promise.all(Array.from({ length: 5 }, () => open(manager)));
    emit(sized(3 * MiB));
    try {
      expect(listening()).toBe(10);
      clock += STALL_MS;
      const late = await open(manager);
      const lateListens = newest();
      try {
        emit(status(0));
        expect(listening()).toBe(10);
        expect(moreListen()).toBe(4);
        expect(lateListens()).toBe(true);
        expect(machineEventsQueuedBytes()).toBeLessThanOrEqual(TOTAL_BYTES);
      } finally {
        await late.close();
      }
    } finally {
      await Promise.all([...more, ...less].map((stream) => stream.close()));
    }
  });

  it("trims queued events to 32 MiB at 30 seconds of inactivity, leaving readers room", async () => {
    const { manager, emit, listening } = managerStandIn();
    const stalled = await Promise.all(Array.from({ length: 12 }, () => open(manager)));
    try {
      emit(sized(3.5 * MiB));
      expect(machineEventsQueuedBytes()).toBe(42 * MiB);
      expect(listening()).toBe(12);
      clock = STALL_MS - 1;
      emit(status(0));
      expect(listening()).toBe(12);
      clock++;
      emit(status(1));
      expect(machineEventsQueuedBytes()).toBeLessThanOrEqual(TOTAL_BYTES);
      expect(listening()).toBe(9);

      const healthy = await open(manager);
      try {
        for (let index = 0; index < 300; index++) emit(status(index));
        expect(await healthy.readUntil(300)).toBe("open");
        expect(machineEventsQueuedBytes()).toBeLessThanOrEqual(TOTAL_BYTES);
      } finally {
        await healthy.close();
      }
    } finally {
      await Promise.all(stalled.map((stream) => stream.close()));
    }
    expect(machineEventsQueuedBytes()).toBe(0);
  });

  it("counts every oversized roster towards the ceiling and towards the lower limit after a stall", async () => {
    const { manager, emit, listening } = managerStandIn();
    const fits = Math.floor(CEILING_BYTES / ROSTER_BYTES);
    const streams = await Promise.all(Array.from({ length: fits + 1 }, () => open(manager)));
    try {
      emit(sized(ROSTER_BYTES));
      expect(listening()).toBe(fits);
      expect(machineEventsQueuedBytes()).toBe(fits * ROSTER_BYTES);
      expect(await streams[fits]!.readUntil(1)).toBe("failed");
      clock += STALL_MS;
      emit(status(0));
      expect(listening()).toBe(Math.floor(TOTAL_BYTES / (ROSTER_BYTES + frameBytes(status(0)))));
      expect(machineEventsQueuedBytes()).toBeLessThanOrEqual(TOTAL_BYTES);
    } finally {
      await Promise.all(streams.map((stream) => stream.close()));
    }
    expect(machineEventsQueuedBytes()).toBe(0);
  });

  it("never ends a browser that reads on, however much it has waiting, while fresh streams fill the total", async () => {
    const { manager, emit, listening, newest } = managerStandIn();
    const steady = await open(manager);
    const steadyListens = newest();
    const half = sized(MiB / 2);
    try {
      for (let frame = 0; frame < 4; frame++) emit(half);
      for (let second = 0; second < 31; second++) {
        clock += 1000;
        emit(half);
        emit(half);
        expect(await steady.readUntil(steady.events.length + 2)).toBe("open");
      }
      const fresh = await Promise.all(Array.from({ length: 11 }, () => open(manager)));
      try {
        for (let step = 0; step < 6; step++) {
          emit(half);
          expect(await steady.readUntil(steady.events.length + 1)).toBe("open");
        }
        expect(machineEventsQueuedBytes()).toBeGreaterThan(TOTAL_BYTES);
        expect(steadyListens()).toBe(true);
        expect(listening()).toBe(12);
      } finally {
        await Promise.all(fresh.map((stream) => stream.close()));
      }
    } finally {
      await steady.close();
    }
  });

  it("accepts exactly 64 MiB across fresh streams and drops only the next one over budget", async () => {
    const { manager, emit, listening } = managerStandIn();
    const streams = await Promise.all(Array.from({ length: 32 }, () => open(manager)));
    try {
      emit(sized(2 * MiB));
      expect(machineEventsQueuedBytes()).toBe(CEILING_BYTES);
      expect(listening()).toBe(32);
      emit(status(0));
      expect(listening()).toBe(31);
      expect(machineEventsQueuedBytes()).toBe(31 * (2 * MiB + frameBytes(status(0))));
    } finally {
      await Promise.all(streams.map(stream => stream.close()));
    }
  });

  it("drops what waited for a browser that went away, so the streams opened after it get the whole total", async () => {
    const { manager, emit, listening } = managerStandIn();
    await using gone = await open(manager);
    emit(sized(4 * MiB - frameBytes(status(0))));
    gone.leave();
    expect(listening()).toBe(0);
    expect(machineEventsQueuedBytes()).toBe(0);
    expect(await gone.readUntil(1)).toBe("failed");
    const next = await Promise.all(Array.from({ length: 8 }, () => open(manager)));
    try {
      emit(sized(4 * MiB - frameBytes(status(0))));
      clock += STALL_MS;
      emit(status(0));
      expect(listening()).toBe(8);
      expect(machineEventsQueuedBytes()).toBe(TOTAL_BYTES);
    } finally {
      await Promise.all(next.map((stream) => stream.close()));
    }
  });

  it("emits a named SSE heartbeat event without interfering with unnamed data events", async () => {
    const { manager, emit } = managerStandIn();
    const realHeartbeat = machineEventsClock.heartbeat;
    let tick: (() => void) | undefined;
    machineEventsClock.heartbeat = (send) => {
      tick = send;
      return setInterval(() => {}, 60_000);
    };
    const abort = new AbortController();
    try {
      const response = await handleMachineRequest(new Request("http://127.0.0.1:7317/api/machines/events", { signal: abort.signal }), manager);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      tick!();
      emit(status(1));
      let raw = "";
      while (!raw.includes('"pane_id":"p1"')) {
        const chunk = await reader.read();
        if (chunk.done) break;
        raw += decoder.decode(chunk.value, { stream: true });
      }
      const frames = raw.split("\n\n").filter(Boolean);
      expect(frames[0]).toBe("event: heartbeat\ndata: {}");
      expect(frames[1]!.startsWith("data: ")).toBe(true);
      expect(JSON.parse(frames[1]!.slice(6))).toEqual(status(1));
      await reader.cancel();
    } finally {
      abort.abort();
      machineEventsClock.heartbeat = realHeartbeat;
    }
  });
});

it("answers every roster read, the verified one too, without a PC's own agent_refs or a value herdr's rows hide", async () => {
  const snapshot = { version: "test", protocol: 22, workspaces: [], tabs: [], layouts: [],
    panes: [{ pane_id: "pA", terminal_id: "tA", workspace_id: "w1", tab_id: "w1:t1", focused: false, revision: 1, agent_status: "idle" }],
    agents: [{ pane_id: "pA", agent: "codex", agent_status: "working", tokens: { quota: "SECRET" } }],
    agent_refs: [{ pane_id: "pA", agent: "codex", agent_status: "done", tokens: { quota: "SECRET" } }] };
  const remote = { id: "remote", name: "Away", kind: "ssh", enabled: true, state: "connected", error: null, snapshot } as unknown as Machine;
  const manager = { list: () => [remote], verifySourceBoot: async () => ({ boot_id: "R" }), ownWindowDrives: () => false } as unknown as MachineManager;
  const rows = { rows: [{ name: "quota", rules: [{ equals: "SECRET", hide: true }] }], by_agent: {} };
  const herdrSidebar = { get: () => rows, subscribe: () => () => {} };
  for (const query of ["", "?compact_agents=1", "?verify_source_boot=remote"]) {
    const response = await handleMachineRequest(new Request(`http://127.0.0.1/api/machines${query}`), manager, { readOnly: false, herdrSidebar });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect({ query, marker: text.includes("agent_refs"), hidden: text.includes("SECRET") }).toEqual({ query, marker: false, hidden: false });
  }
});
