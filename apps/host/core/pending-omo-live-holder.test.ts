import { expect, it } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HcConnection } from "../../../packages/hc/connection.ts";
import { omoPanes, omoSessionFolder, omoSessionForPane } from "../agents/omo/omo.ts";
import { createOmoStatus } from "../agents/omo/omo-status.ts";
import { readOmoSnapshot } from "../agents/gjc/gjc-status.ts";
import { sessionSnapshot } from "../herdr/client.ts";
import { startCoreWire } from "../herdr-core/core-wire.ts";
import { processStartedAt } from "../platform/process-start.ts";
import { connectionData, type Client } from "./connections.ts";
import { createPendingDelivery } from "./pending.ts";

// Live PID start times and /proc/<pid>/environ holder ownership are Linux-only in this fixture.
it.skipIf(process.platform !== "linux")("holds queued OmO input when the live foreground process switched sessions even if terminal.list discovery still holds the old session", async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-omo-live-holder-"));
  const prevHome = process.env["HOME"];
  const prevSocket = process.env["HERDR_SOCKET"];
  const socketPath = join(root, "herdr.sock");
  process.env["HOME"] = root;
  process.env["HERDR_SOCKET"] = socketPath;

  const cwd = join(root, "work");
  const paneId = "t1";
  const sessionA = "session-aaaaaaaa";
  const sessionB = "session-bbbbbbbb";
  const sessionDir = join(root, ".omo", "agent", "sessions", omoSessionFolder(cwd));
  const sessionPath = (session: string) => join(sessionDir, `date_${session}.jsonl`);
  const line = (data: unknown) => `${JSON.stringify(data)}\n`;
  mkdirSync(cwd, { recursive: true });
  mkdirSync(sessionDir, { recursive: true });

  const worker = () => Bun.spawn(["/bin/sleep", "60"], {
    cwd,
    env: { HOME: root },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  const procP = worker();
  const procQ = worker();

  const hold = (proc: ReturnType<typeof worker>, session: string) => {
    const sub = join(sessionDir, "session-holders", session);
    mkdirSync(sub, { recursive: true });
    const file = join(sub, `${proc.pid}.json`);
    writeFileSync(file, line({ cwd, pid: proc.pid, processStartedAtMs: processStartedAt(proc.pid) }));
    return () => rmSync(file, { force: true });
  };
  const message = (role: "user" | "assistant") => line({
    type: "message",
    timestamp: new Date().toISOString(),
    message: { role, stopReason: role === "assistant" ? "stop" : undefined },
  });
  const header = (id: string) => line({ type: "session", cwd, id, timestamp: new Date().toISOString() });

  writeFileSync(sessionPath(sessionA), header(sessionA) + message("user"));
  const releaseA = hold(procP, sessionA);

  const term = (proc: ReturnType<typeof worker>) => ({
    address: paneId,
    state: "live",
    cwd,
    cols: 100,
    rows: 30,
    pid: process.pid,
    argv: ["/bin/bash"],
    foreground: { name: "node", pid: proc.pid, argv: ["node", "/opt/omo-ai/bin/omo"], cwd },
  });

  const writes: { pid: number; bytes: unknown }[] = [];
  let switching = false;
  let now = Date.now();
  let front = procP;
  const listed = Promise.withResolvers<void>();
  const releaseDoc = Promise.withResolvers<void>();
  const capture = (bytes: unknown) => { writes.push({ pid: front.pid, bytes }); };

  const hc = {
    hello: async () => ({ version: "0.1.23", core: { id: "fake", name: "fake" }, features: [], methods: [] }),
    async call(method: string, args: Record<string, unknown>, _timeout?: number, _cancel?: AbortSignal, begin?: () => void) {
      begin?.();
      switch (method) {
        case "terminal.list": {
          const terminals = [term(front)];
          if (switching) listed.resolve();
          return { terminals, hidden_finished: 0 };
        }
        case "doc.get":
          // Foreground switches back to P after terminal.list saw Q, before readCore finishes.
          if (switching) await releaseDoc.promise;
          return { value: null, version: 1 };
        case "terminal.get":
          return term(front);
        case "terminal.read":
          return { text: "", complete: true };
        case "terminal.keys":
          capture(args["keys"]);
          return { turn: 0 };
        default:
          throw new Error(`unexpected hc call: ${method}`);
      }
    },
    async open(method: string, _args: Record<string, unknown>, _handlers: unknown, _timeout?: number, begin?: () => void) {
      expect(method).toBe("terminal.attach");
      begin?.();
      return { result: { terminal: term(front) }, channel: { write: capture, writeAutomatic: capture, close: async () => {} } };
    },
  } as unknown as HcConnection;

  const adapter = startCoreWire(hc, socketPath);
  let delivery!: ReturnType<typeof createPendingDelivery>;
  const omo = createOmoStatus({
    now: () => now,
    discover: (panes) => omoPanes(panes, root),
    snapshot: sessionSnapshot,
    onChange: (pane, status, _bg, turn) => {
      if (turn) {
        delivery.pending.status(pane, status);
        delivery.drainPending(pane);
      }
    },
  });
  const snapshot = () => readOmoSnapshot(sessionSnapshot, omo);
  const client = {
    data: connectionData({ deviceId: undefined, readOnly: false }),
    getBufferedAmount: () => 0,
    send: (raw: string) => raw.length,
  } as unknown as Client;
  client.data.attached.set(paneId, { keepSize: false });

  let lane: Promise<unknown> = Promise.resolve();
  delivery = createPendingDelivery({
    options: {},
    clients: new Set([client]),
    attachments: new Map(),
    lastTyped: new Map(),
    clientSnapshot: snapshot,
    omo,
    submitText: async () => {},
    authorizeSocket: () => {},
    serialize: (_paneId, task) => {
      const next = lane.then(task, task);
      lane = next.catch(() => {});
      return next;
    },
    sight: () => ({
      origin: {},
      pty: {},
      claim: {},
      write: () => true,
      facts: () => ({ attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true, claimed: true, member: true, ready: true, held: false, currentHeld: false, mirror: false, cols: 100 }),
    }),
    SUBMIT_DEADLINE_MS: 5_000,
    SUBMIT_DELAY_MS: 1,
    TYPED_SETTLE_MS: 0,
  });

  try {
    const text = "queued for A only";
    await delivery.pendingFrames.submit(client, { type: "submit", id: 1, pane_id: paneId, agent_only: true, text, payload: text, delivery: "queue" } as never);
    const row = delivery.pending.list(client, paneId)[0];
    expect(row?.state).toBe("queued");
    const pinned = delivery.pending.get(client, paneId, row!.id)!.identity;
    expect(pinned.processPid).toBe(procP.pid);
    expect(pinned.omoSession).toBe(sessionA);
    expect(writes).toEqual([]);

    // A finishes and P switches to B while Q holds the released session A.
    appendFileSync(sessionPath(sessionA), message("assistant"));
    releaseA();
    writeFileSync(sessionPath(sessionB), header(sessionB) + message("user") + message("assistant"));
    hold(procP, sessionB);
    hold(procQ, sessionA);

    // Refresh sees Q in terminal.list, then P returns to foreground before doc.get completes.
    now += 6_000;
    front = procQ;
    switching = true;
    const reading = snapshot();
    await listed.promise;
    front = procP;
    switching = false;
    releaseDoc.resolve();
    const read = await reading;

    expect(read.panes[0]?.agent_status).toBe("idle");
    const live = await omoSessionForPane(paneId, cwd, read.panes, root);
    expect(live.path).toBe(sessionPath(sessionB));
    // Display tracker still caches Q/A from terminal.list, while the send path must check live P/B and HOLD.
    expect(omo.sessionOf(paneId)?.sessionId).toBe(sessionA);

    await lane;
    const held = delivery.pending.list(client, paneId)[0];
    expect(held?.state).toBe("held");
    expect(held?.error?.code).toBe("pending_target_changed");
    expect(writes).toEqual([]);
  } finally {
    omo.stop();
    await adapter.stop();
    procP.kill();
    procQ.kill();
    await Promise.all([procP.exited, procQ.exited]);
    if (prevHome === undefined) delete process.env["HOME"];
    else process.env["HOME"] = prevHome;
    if (prevSocket === undefined) delete process.env["HERDR_SOCKET"];
    else process.env["HERDR_SOCKET"] = prevSocket;
    rmSync(root, { recursive: true, force: true });
  }
});

it.skipIf(process.platform !== "linux")("holds right before writing when the live OmO process switches sessions during the final screen check", async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-omo-prewrite-"));
  const prevHome = process.env["HOME"];
  const prevSocket = process.env["HERDR_SOCKET"];
  const socketPath = join(root, "herdr.sock");
  process.env["HOME"] = root;
  process.env["HERDR_SOCKET"] = socketPath;

  const cwd = join(root, "work");
  const paneId = "t2";
  const sessionA = "session-aaaaaaaa";
  const sessionB = "session-bbbbbbbb";
  const sessionDir = join(root, ".omo", "agent", "sessions", omoSessionFolder(cwd));
  const sessionPath = (session: string) => join(sessionDir, `date_${session}.jsonl`);
  const line = (data: unknown) => `${JSON.stringify(data)}\n`;
  mkdirSync(cwd, { recursive: true });
  mkdirSync(sessionDir, { recursive: true });

  const procP = Bun.spawn(["/bin/sleep", "60"], {
    cwd,
    env: { HOME: root },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  const hold = (session: string) => {
    const sub = join(sessionDir, "session-holders", session);
    mkdirSync(sub, { recursive: true });
    const file = join(sub, `${procP.pid}.json`);
    writeFileSync(file, line({ cwd, pid: procP.pid, processStartedAtMs: processStartedAt(procP.pid) }));
    return () => rmSync(file, { force: true });
  };
  const message = (role: "user" | "assistant") => line({
    type: "message",
    timestamp: new Date().toISOString(),
    message: { role, stopReason: role === "assistant" ? "stop" : undefined },
  });
  const header = (id: string) => line({ type: "session", cwd, id, timestamp: new Date().toISOString() });

  writeFileSync(sessionPath(sessionA), header(sessionA) + message("user"));
  const releaseA = hold(sessionA);
  writeFileSync(sessionPath(sessionB), header(sessionB) + message("user") + message("assistant"));

  const term = {
    address: paneId,
    state: "live",
    cwd,
    cols: 100,
    rows: 30,
    pid: process.pid,
    argv: ["/bin/bash"],
    foreground: { name: "node", pid: procP.pid, argv: ["node", "/opt/omo-ai/bin/omo"], cwd },
  };
  const writes: unknown[] = [];
  let reads = 0;
  let switched = false;
  let delivering = false;
  let now = Date.now();
  const hc = {
    hello: async () => ({ version: "0.1.23", core: { id: "fake", name: "fake" }, features: [], methods: [] }),
    async call(method: string, args: Record<string, unknown>, _timeout?: number, _cancel?: AbortSignal, begin?: () => void) {
      begin?.();
      switch (method) {
        case "terminal.list":
          return { terminals: [term], hidden_finished: 0 };
        case "doc.get":
          return { value: null, version: 1 };
        case "terminal.get":
          return term;
        case "terminal.read":
          // Switch session on the final pre-paste noMaskedPrompt screen read (after pendingContext passed).
          if (delivering && ++reads === 2 && !switched) {
            switched = true;
            releaseA();
            hold(sessionB);
          }
          return { text: "", complete: true };
        case "terminal.keys":
          writes.push(args["keys"]);
          return { turn: 0 };
        default:
          throw new Error(`unexpected hc call: ${method}`);
      }
    },
    async open(_method: string, _args: Record<string, unknown>, _handlers: unknown, _timeout?: number, begin?: () => void) {
      begin?.();
      return { result: { terminal: term }, channel: { write: (b: unknown) => writes.push(b), writeAutomatic: (b: unknown) => writes.push(b), close: async () => {} } };
    },
  } as unknown as HcConnection;

  const adapter = startCoreWire(hc, socketPath);
  let delivery!: ReturnType<typeof createPendingDelivery>;
  const omo = createOmoStatus({
    now: () => now,
    discover: (panes) => omoPanes(panes, root),
    snapshot: sessionSnapshot,
    onChange: (pane, status, _bg, turn) => {
      if (turn) {
        delivery.pending.status(pane, status);
        delivery.drainPending(pane);
      }
    },
  });
  const snapshot = () => readOmoSnapshot(sessionSnapshot, omo);
  const client = {
    data: connectionData({ deviceId: undefined, readOnly: false }),
    getBufferedAmount: () => 0,
    send: () => 0,
  } as unknown as Client;
  client.data.attached.set(paneId, { keepSize: false });

  let lane: Promise<unknown> = Promise.resolve();
  delivery = createPendingDelivery({
    options: {},
    clients: new Set([client]),
    attachments: new Map(),
    lastTyped: new Map(),
    clientSnapshot: snapshot,
    omo,
    submitText: async () => {},
    authorizeSocket: () => {},
    serialize: (_paneId, task) => {
      const next = lane.then(task, task);
      lane = next.catch(() => {});
      return next;
    },
    sight: () => ({
      origin: {},
      pty: {},
      claim: {},
      write: () => true,
      facts: () => ({ attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true, claimed: true, member: true, ready: true, held: false, currentHeld: false, mirror: false, cols: 100 }),
    }),
    SUBMIT_DEADLINE_MS: 5_000,
    SUBMIT_DELAY_MS: 1,
    TYPED_SETTLE_MS: 0,
  });

  try {
    const text = "only for A before prewrite switch";
    await delivery.pendingFrames.submit(client, { type: "submit", id: 1, pane_id: paneId, agent_only: true, text, payload: text, delivery: "queue" } as never);
    expect(delivery.pending.list(client, paneId)[0]?.state).toBe("queued");

    delivering = true;
    appendFileSync(sessionPath(sessionA), message("assistant"));
    now += 6_000;
    await snapshot();
    await lane;

    expect(switched).toBe(true);
    const held = delivery.pending.list(client, paneId)[0];
    expect(held?.state).toBe("held");
    expect(held?.error?.code).toBe("pending_target_changed");
    expect(writes).toEqual([]);
  } finally {
    omo.stop();
    await adapter.stop();
    procP.kill();
    await procP.exited;
    if (prevHome === undefined) delete process.env["HOME"];
    else process.env["HOME"] = prevHome;
    if (prevSocket === undefined) delete process.env["HERDR_SOCKET"];
    else process.env["HERDR_SOCKET"] = prevSocket;
    rmSync(root, { recursive: true, force: true });
  }
});

type SwitchMode = "stable" | "ambiguous" | "gap" | "retry-ambiguous" | "retry-gap" | "display-mismatch" | "paste-get" | "paste-attach" | "enter-get" | "enter-attach";

async function runSamePidOmoTrial(mode: SwitchMode) {
  const root = mkdtempSync(join(tmpdir(), `ovis-omo-${mode}-`));
  const prevHome = process.env["HOME"];
  const prevSocket = process.env["HERDR_SOCKET"];
  const socketPath = join(root, "herdr.sock");
  process.env["HOME"] = root;
  process.env["HERDR_SOCKET"] = socketPath;

  const cwd = join(root, "work");
  const paneId = `t-${mode}`;
  const sessionA = "session-aaaaaaaa";
  const sessionB = "session-bbbbbbbb";
  const sessionDir = join(root, ".omo", "agent", "sessions", omoSessionFolder(cwd));
  const sessionPath = (session: string) => join(sessionDir, `date_${session}.jsonl`);
  const line = (data: unknown) => `${JSON.stringify(data)}\n`;
  mkdirSync(cwd, { recursive: true });
  mkdirSync(sessionDir, { recursive: true });

  const procP = Bun.spawn(["/bin/sleep", "60"], {
    cwd,
    env: { HOME: root },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  const hold = (session: string) => {
    const sub = join(sessionDir, "session-holders", session);
    mkdirSync(sub, { recursive: true });
    const file = join(sub, `${procP.pid}.json`);
    writeFileSync(file, line({ cwd, pid: procP.pid, processStartedAtMs: processStartedAt(procP.pid) }));
    return () => rmSync(file, { force: true });
  };
  const message = (role: "user" | "assistant") => line({
    type: "message",
    timestamp: new Date().toISOString(),
    message: { role, stopReason: role === "assistant" ? "stop" : undefined },
  });
  const header = (id: string) => line({ type: "session", cwd, id, timestamp: new Date().toISOString() });

  writeFileSync(sessionPath(sessionA), header(sessionA) + message("user"));
  const releaseA = hold(sessionA);
  writeFileSync(sessionPath(sessionB), header(sessionB) + message("user") + message("assistant"));

  const term = {
    address: paneId,
    state: "live",
    cwd,
    cols: 100,
    rows: 30,
    pid: process.pid,
    argv: ["/bin/bash"],
    foreground: { name: "node", pid: procP.pid, argv: ["node", "/opt/omo-ai/bin/omo"], cwd },
  };
  const writes: { owner: string; bytes: unknown }[] = [];
  const frames: { removed?: { outcome: string }[] }[] = [];
  let now = Date.now();
  let phase = false;
  let queuing = false;
  let queueGets = 0;
  let reads = 0;
  let gets = 0;
  let attaches = 0;
  let owner = sessionA;
  let switched = false;
  const switchToB = () => {
    if (switched) return;
    switched = true;
    releaseA();
    hold(sessionB);
    owner = sessionB;
  };
  const capture = (bytes: unknown) => { writes.push({ owner, bytes }); };

  const hc = {
    hello: async () => ({ version: "0.1.23", core: { id: "fake", name: "fake" }, features: [], methods: [] }),
    async call(method: string, args: Record<string, unknown>, _timeout?: number, _cancel?: AbortSignal, begin?: () => void) {
      begin?.();
      switch (method) {
        case "terminal.list":
          return { terminals: [term], hidden_finished: 0 };
        case "doc.get":
          return { value: null, version: 1 };
        case "terminal.get":
          if (queuing && ++queueGets === 2 && (mode === "retry-ambiguous" || mode === "retry-gap")) {
            if (mode === "retry-ambiguous") releaseA();
            else hold(sessionB);
            owner = sessionB;
            switched = true;
          }
          if (phase && ++gets === 2 && ((mode === "paste-get" && reads === 4) || (mode === "enter-get" && reads === 6))) {
            switchToB();
          }
          return term;
        case "terminal.read":
          if (phase) { reads++; gets = 0; }
          return { text: "", complete: true };
        case "terminal.keys":
          capture(args["keys"]);
          return { turn: 0 };
        default:
          throw new Error(`unexpected hc call: ${method}`);
      }
    },
    async open(method: string, args: Record<string, unknown>, _handlers: unknown, _timeout?: number, begin?: () => void) {
      expect(method).toBe("terminal.attach");
      begin?.();
      if (phase && args["observe"] !== true) {
        attaches++;
        if ((mode === "paste-attach" && attaches === 1) || (mode === "enter-attach" && attaches === 2)) {
          switchToB();
        }
      }
      return { result: { terminal: term }, channel: { write: capture, writeAutomatic: capture, close: async () => {} } };
    },
  } as unknown as HcConnection;

  const adapter = startCoreWire(hc, socketPath);
  let delivery!: ReturnType<typeof createPendingDelivery>;
  const omo = createOmoStatus({
    now: () => now,
    discover: (panes) => omoPanes(panes, root),
    snapshot: sessionSnapshot,
    onChange: (pane, status, _bg, turn) => {
      if (turn) {
        delivery.pending.status(pane, status);
        delivery.drainPending(pane);
      }
    },
  });
  const snapshot = () => readOmoSnapshot(sessionSnapshot, omo);
  const client = {
    data: connectionData({ deviceId: undefined, readOnly: false }),
    getBufferedAmount: () => 0,
    send: (raw: string) => { frames.push(JSON.parse(raw)); return raw.length; },
  } as unknown as Client;
  client.data.attached.set(paneId, { keepSize: false });

  let lane: Promise<unknown> = Promise.resolve();
  delivery = createPendingDelivery({
    options: {},
    clients: new Set([client]),
    attachments: new Map(),
    lastTyped: new Map(),
    clientSnapshot: snapshot,
    omo,
    submitText: async () => {},
    authorizeSocket: () => {},
    serialize: (_paneId, task) => {
      const next = lane.then(task, task);
      lane = next.catch(() => {});
      return next;
    },
    sight: () => ({
      origin: {},
      pty: {},
      claim: {},
      write: () => true,
      facts: () => ({ attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true, claimed: true, member: true, ready: true, held: false, currentHeld: false, mirror: false, cols: 100 }),
    }),
    SUBMIT_DEADLINE_MS: 5_000,
    SUBMIT_DELAY_MS: 1,
    TYPED_SETTLE_MS: 0,
  });

  try {
    const warm = await snapshot();
    expect(omo.sessionOf(paneId)?.sessionId).toBe(sessionA);
    expect(warm.panes[0]?.agent_status).toBe("working");

    if (mode === "ambiguous" || mode === "retry-ambiguous") hold(sessionB);
    if (mode === "gap" || mode === "retry-gap") releaseA();
    if (mode === "display-mismatch") switchToB();

    const text = "message for A only";
    queuing = true;
    await delivery.pendingFrames.submit(client, { type: "submit", id: 1, pane_id: paneId, agent_only: true, text, payload: text, delivery: "queue" } as never);
    queuing = false;
    const queuedRow = delivery.pending.list(client, paneId)[0];
    expect(queuedRow).toBeDefined();
    const pinned = delivery.pending.get(client, paneId, queuedRow!.id)!.identity;

    appendFileSync(sessionPath(sessionA), message("assistant"));
    if (mode === "ambiguous") { releaseA(); owner = sessionB; switched = true; }
    if (mode === "gap") { hold(sessionB); owner = sessionB; switched = true; }

    phase = true;
    now += 6_000;
    await snapshot();
    await lane;
    phase = false;

    const finalRow = delivery.pending.list(client, paneId)[0];
    const outcome = finalRow?.error?.code ?? frames.flatMap((frame) => frame.removed ?? []).at(-1)?.outcome;
    return { queuedState: queuedRow!.state, finalState: finalRow?.state, pinnedOmoSession: pinned.omoSession, writes, outcome, switched, sessionA, sessionB };
  } finally {
    omo.stop();
    await adapter.stop();
    procP.kill();
    await procP.exited;
    if (prevHome === undefined) delete process.env["HOME"];
    else process.env["HOME"] = prevHome;
    if (prevSocket === undefined) delete process.env["HERDR_SOCKET"];
    else process.env["HERDR_SOCKET"] = prevSocket;
    rmSync(root, { recursive: true, force: true });
  }
}

it.skipIf(process.platform !== "linux")("delivers queued OmO input normally when the single live holder stays on session A", async () => {
  const result = await runSamePidOmoTrial("stable");
  expect(result.queuedState).toBe("queued");
  expect(result.outcome).toBe("sent");
  expect(result.writes).toHaveLength(2);
  expect(result.writes.every((write) => write.owner === result.sessionA)).toBe(true);
});

it.skipIf(process.platform !== "linux")("holds instead of learning B when the same PID holds both A and B at enqueue (Q1 ambiguous)", async () => {
  const result = await runSamePidOmoTrial("ambiguous");
  expect(result.outcome).toBe("pending_target_changed");
  expect(result.finalState).toBe("held");
  expect(result.pinnedOmoSession).toBeNull();
  expect(result.writes).toEqual([]);
});

it.skipIf(process.platform !== "linux")("holds instead of learning B when the same PID holds neither session at enqueue (Q1 gap)", async () => {
  const result = await runSamePidOmoTrial("gap");
  expect(result.outcome).toBe("pending_target_changed");
  expect(result.finalState).toBe("held");
  expect(result.pinnedOmoSession).toBeNull();
  expect(result.writes).toEqual([]);
});

it.skipIf(process.platform !== "linux")("holds paste with zero writes when holder switches A->B on the second terminal.get after final screen read (Q2 paste-get)", async () => {
  const result = await runSamePidOmoTrial("paste-get");
  expect(result.switched).toBe(true);
  expect(result.outcome).toBe("pending_target_changed");
  expect(result.finalState).toBe("held");
  expect(result.writes).toEqual([]);
});

it.skipIf(process.platform !== "linux")("holds paste with zero writes when holder switches A->B during terminal.attach (Q2 paste-attach)", async () => {
  const result = await runSamePidOmoTrial("paste-attach");
  expect(result.switched).toBe(true);
  expect(result.outcome).toBe("pending_target_changed");
  expect(result.finalState).toBe("held");
  expect(result.writes).toEqual([]);
});

it.skipIf(process.platform !== "linux")("withholds Enter when holder switches A->B on the second terminal.get after pre-Enter screen read (Q2 enter-get)", async () => {
  const result = await runSamePidOmoTrial("enter-get");
  expect(result.switched).toBe(true);
  expect(result.outcome).toBe("pasted_not_sent");
  expect(result.writes).toHaveLength(1);
  expect(result.writes[0]?.owner).toBe(result.sessionA);
});

it.skipIf(process.platform !== "linux")("withholds Enter when holder switches A->B during Enter's terminal.attach (Q2 enter-attach)", async () => {
  const result = await runSamePidOmoTrial("enter-attach");
  expect(result.switched).toBe(true);
  expect(result.outcome).toBe("pasted_not_sent");
  expect(result.writes).toHaveLength(1);
  expect(result.writes[0]?.owner).toBe(result.sessionA);
});

it.skipIf(process.platform !== "linux")("keeps the first unverified ambiguous read at enqueue and holds instead of learning B on retry", async () => {
  const result = await runSamePidOmoTrial("retry-ambiguous");
  expect(result.switched).toBe(true);
  expect(result.queuedState).toBe("held");
  expect(result.outcome).toBe("pending_target_changed");
  expect(result.pinnedOmoSession).toBeNull();
  expect(result.writes).toEqual([]);
});

it.skipIf(process.platform !== "linux")("keeps the first unverified gap read at enqueue and holds instead of learning B on retry", async () => {
  const result = await runSamePidOmoTrial("retry-gap");
  expect(result.switched).toBe(true);
  expect(result.queuedState).toBe("held");
  expect(result.outcome).toBe("pending_target_changed");
  expect(result.pinnedOmoSession).toBeNull();
  expect(result.writes).toEqual([]);
});

it.skipIf(process.platform !== "linux")("holds at enqueue when the displayed OmO session is A but the live foreground already switched to B", async () => {
  const result = await runSamePidOmoTrial("display-mismatch");
  expect(result.switched).toBe(true);
  expect(result.queuedState).toBe("held");
  expect(result.outcome).toBe("pending_target_changed");
  expect(result.pinnedOmoSession).toBeNull();
  expect(result.writes).toEqual([]);
});
