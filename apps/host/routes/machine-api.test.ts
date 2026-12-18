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
const frameBytes = (event: MachineEvent): number => `data: ${JSON.stringify(event)}\n\n`.length;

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
  return { events, readUntil, close, leave };
}

describe("the machine events stream", () => {
  it("keeps a browser that reads on through a burst of status frames written before it caught up", async () => {
    const { manager, emit } = managerStandIn();
    const stream = await open(manager);
    try {
      for (let index = 0; index < 300; index++) emit(status(index));
      expect(await stream.readUntil(300)).toBe("open");
      expect(stream.events.map((event) => event.type === "machine-message" && event.message.type === "pane-status" ? event.message.pane_id : null))
        .toEqual(Array.from({ length: 300 }, (_, index) => `p${index}`));
      emit(status(300));
      expect(await stream.readUntil(301)).toBe("open");
    } finally {
      await stream.close();
    }
  });

  it("keeps a stream open after a frame larger than its allowance, as a roster of thousands of panes is", async () => {
    const { manager, emit } = managerStandIn();
    const stream = await open(manager);
    try {
      emit(large(STREAM_BYTES + 1024));
      for (let index = 0; index < 20; index++) emit(status(index));
      expect(await stream.readUntil(21)).toBe("open");
      emit(status(20));
      expect(await stream.readUntil(22)).toBe("open");
    } finally {
      await stream.close();
    }
  });

  it("gives a stream that opens with a roster larger than every stream's budget that roster and what follows it", async () => {
    const { manager, emit } = managerStandIn();
    const stream = await open(manager);
    try {
      emit(large(TOTAL_BYTES + 1024 * 1024));
      for (let index = 0; index < 20; index++) emit(status(index));
      expect(await stream.readUntil(21)).toBe("open");
    } finally {
      await stream.close();
    }
  });

  it("gives seven browsers opening together a 5,000-pane roster each, ending none of them", async () => {
    const { manager, emit, listening } = managerStandIn();
    const streams = await Promise.all(Array.from({ length: 7 }, () => open(manager)));
    try {
      emit(large(5_339_058));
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

  it("ends a stream that stopped reading past 4 MiB, and drops what waited for it", async () => {
    const { manager, emit, listening } = managerStandIn();
    const stream = await open(manager);
    try {
      const within = Math.floor(STREAM_BYTES / frameBytes(status(0)));
      for (let sent = 0; sent < within; sent++) emit(status(0));
      expect(listening()).toBe(1);
      emit(status(0));
      expect(listening()).toBe(0);
      expect(await stream.readUntil(1)).toBe("failed");
      expect(stream.events).toEqual([]);
      expect(machineEventsQueuedBytes()).toBe(0);
    } finally {
      await stream.close();
    }
  });

  it("gives a large frame room only while it waits: once read, the stream is held to 4 MiB again", async () => {
    const { manager, emit, listening } = managerStandIn();
    const stream = await open(manager);
    try {
      emit(large(2 * STREAM_BYTES));
      expect(await stream.readUntil(1)).toBe("open");
      const within = Math.floor(STREAM_BYTES / frameBytes(status(0)));
      for (let sent = 0; sent < within; sent++) emit(status(0));
      expect(listening()).toBe(1);
      emit(status(0));
      emit(status(0));
      expect(listening()).toBe(0);
    } finally {
      await stream.close();
    }
  });

  it("ends a stream that stopped reading with a second large frame waiting behind the first", async () => {
    const { manager, emit, listening } = managerStandIn();
    const stream = await open(manager);
    try {
      emit(large(STREAM_BYTES + 1024));
      expect(listening()).toBe(1);
      emit(large(TOTAL_BYTES + 1024));
      expect(listening()).toBe(0);
      expect(machineEventsQueuedBytes()).toBe(0);
    } finally {
      await stream.close();
    }
  });

  it("ends the streams that stopped reading, the one holding the most first, never one sent its frames just now", async () => {
    const { manager, emit, listening, group, newest } = managerStandIn();
    const size = frameBytes(status(0));
    const more = await Promise.all(Array.from({ length: 5 }, () => open(manager)));
    const moreListen = group();
    for (let sent = 0; sent < Math.floor(0.9 * 1024 * 1024 / size); sent++) emit(status(0));
    const less = await Promise.all(Array.from({ length: 5 }, () => open(manager)));
    for (let sent = 0; sent < Math.floor(3.0 * 1024 * 1024 / size); sent++) emit(status(0));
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

  it("holds every stream together to 64 MiB while none has stopped reading, and to 32 MiB once they have", async () => {
    const { manager, emit, listening } = managerStandIn();
    const stalled = await Promise.all(Array.from({ length: 12 }, () => open(manager)));
    try {
      const frames = Math.floor(3.5 * 1024 * 1024 / frameBytes(status(0)));
      for (let sent = 0; sent < frames; sent++) {
        emit(status(0));
        expect(machineEventsQueuedBytes()).toBeLessThanOrEqual(CEILING_BYTES);
      }
      expect(listening()).toBe(12);
      clock += STALL_MS;
      emit(status(0));
      expect(machineEventsQueuedBytes()).toBeLessThanOrEqual(TOTAL_BYTES);
      expect(listening()).toBeLessThan(12);
      expect(listening()).toBeGreaterThan(0);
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

  it("counts large frames in the total: 128 browsers sent a 5.3 MB roster each hold 64 MiB at once, 32 MiB once stopped", async () => {
    const { manager, emit, listening } = managerStandIn();
    const streams = await Promise.all(Array.from({ length: 128 }, () => open(manager)));
    try {
      emit(large(5_339_058));
      expect(machineEventsQueuedBytes()).toBeLessThanOrEqual(CEILING_BYTES);
      expect(listening()).toBeLessThan(128);
      expect(listening()).toBeGreaterThan(0);
      clock += STALL_MS;
      emit(status(0));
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
    const mib = Math.floor(1024 * 1024 / frameBytes(status(0)));
    try {
      for (let sent = 0; sent < 2 * mib; sent++) emit(status(0));
      for (let second = 0; second < 31; second++) {
        clock += 1000;
        for (let sent = 0; sent < mib; sent++) emit(status(0));
        expect(await steady.readUntil(steady.events.length + mib)).toBe("open");
      }
      const fresh = await Promise.all(Array.from({ length: 11 }, () => open(manager)));
      try {
        for (let step = 0; step < 6; step++) {
          for (let sent = 0; sent < mib / 2; sent++) emit(status(0));
          expect(await steady.readUntil(steady.events.length + Math.floor(mib / 2))).toBe("open");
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

  it("lets every stream together reach 64 MiB and no further while none has stopped reading", async () => {
    const { manager, emit } = managerStandIn();
    const streams = await Promise.all(Array.from({ length: 20 }, () => open(manager)));
    try {
      let most = 0;
      for (let sent = 0; sent < Math.floor(3.9 * 1024 * 1024 / frameBytes(status(0))); sent++) {
        emit(status(0));
        most = Math.max(most, machineEventsQueuedBytes());
      }
      expect(most).toBeLessThanOrEqual(CEILING_BYTES);
      expect(most).toBeGreaterThan(CEILING_BYTES - 1024);
    } finally {
      await Promise.all(streams.map((stream) => stream.close()));
    }
  });

  it("drops what waited for a browser that went away, so the streams opened after it get the whole total", async () => {
    const { manager, emit, listening } = managerStandIn();
    const gone = await open(manager);
    const size = frameBytes(status(0));
    for (let sent = 0; sent < Math.floor(3.9 * 1024 * 1024 / size); sent++) emit(status(0));
    gone.leave();
    expect(listening()).toBe(0);
    expect(machineEventsQueuedBytes()).toBe(0);
    expect(await gone.readUntil(1)).toBe("failed");
    const next = await Promise.all(Array.from({ length: 8 }, () => open(manager)));
    try {
      for (let sent = 0; sent < Math.floor(3.9 * 1024 * 1024 / size); sent++) emit(status(0));
      clock += STALL_MS;
      emit(status(0));
      expect(listening()).toBe(8);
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
