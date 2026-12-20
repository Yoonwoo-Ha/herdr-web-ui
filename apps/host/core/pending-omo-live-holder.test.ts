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
type SwitchMode = "stale-list" | "prewrite" | "stable" | "ambiguous" | "gap" | "retry-ambiguous" | "retry-gap" | "display-mismatch" | "paste-get" | "paste-attach" | "enter-get" | "enter-attach";

async function runOmoTrial(mode: SwitchMode) {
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

  const worker = () => Bun.spawn(["/bin/sleep", "60"], {
    cwd,
    env: { HOME: root },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  const procP = worker();
  const procQ = mode === "stale-list" ? worker() : null;
  let front = procP;
  const hold = (session: string, proc = procP) => {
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
  const releaseA = hold(sessionA);
  const writeB = () => writeFileSync(sessionPath(sessionB), header(sessionB) + message("user") + message("assistant"));
  if (!procQ) writeB();

  const term = () => ({
    address: paneId,
    state: "live",
    cwd,
    cols: 100,
    rows: 30,
    pid: process.pid,
    argv: ["/bin/bash"],
    foreground: { name: "node", pid: front.pid, argv: ["node", "/opt/omo-ai/bin/omo"], cwd },
  });
  const listed = Promise.withResolvers<void>();
  const releaseDoc = Promise.withResolvers<void>();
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
          if (front === procQ) listed.resolve();
          return { terminals: [term()], hidden_finished: 0 };
        case "doc.get":
          if (front === procQ) await releaseDoc.promise;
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
          return term();
        case "terminal.read":
          if (phase) {
            reads++;
            gets = 0;
            // The second screen read is the last masked-prompt check before paste.
            if (mode === "prewrite" && reads === 2) switchToB();
          }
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
      return { result: { terminal: term() }, channel: { write: capture, writeAutomatic: capture, close: async () => {} } };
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
  let failedReceipt = false;
  const client = {
    data: connectionData({ deviceId: undefined, readOnly: false }),
    getBufferedAmount: () => 0,
    send(raw: string) {
      // A failed reply to the browser must not release the queued input.
      if (mode === "prewrite") {
        failedReceipt = true;
        throw new Error("disconnected");
      }
      frames.push(JSON.parse(raw));
      return raw.length;
    },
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
    if (mode !== "prewrite" && !procQ) {
      const warm = await snapshot();
      expect(omo.sessionOf(paneId)?.sessionId).toBe(sessionA);
      expect(warm.panes[0]?.agent_status).toBe("working");
    }

    if (mode === "ambiguous" || mode === "retry-ambiguous") hold(sessionB);
    if (mode === "gap" || mode === "retry-gap") releaseA();
    if (mode === "display-mismatch") switchToB();

    const text = "message for A only";
    queuing = true;
    await delivery.pendingFrames.submit(client, { type: "submit", id: 1, pane_id: paneId, agent_only: true, text, payload: text, delivery: "queue" });
    queuing = false;
    const queuedRow = delivery.pending.list(client, paneId)[0];
    expect(queuedRow).toBeDefined();
    const pinned = delivery.pending.get(client, paneId, queuedRow!.id)!.identity;
    if (mode === "prewrite" || procQ) {
      expect(queuedRow?.state).toBe("queued");
      expect(pinned.processPid).toBe(procP.pid);
      expect(pinned.omoSession).toBe(sessionA);
      expect(writes).toEqual([]);
    }

    appendFileSync(sessionPath(sessionA), message("assistant"));
    if (mode === "ambiguous") { releaseA(); owner = sessionB; switched = true; }
    if (mode === "gap") { hold(sessionB); owner = sessionB; switched = true; }

    phase = true;
    now += 6_000;
    if (procQ) {
      // terminal.list sees Q holding A. Before the snapshot completes, P returns on B.
      writeB();
      switchToB();
      hold(sessionA, procQ);
      front = procQ;
      const reading = snapshot();
      await listed.promise;
      front = procP;
      releaseDoc.resolve();
      const read = await reading;
      expect(read.panes[0]?.agent_status).toBe("idle");
      const live = await omoSessionForPane(paneId, cwd, read.panes, root);
      expect(live.path).toBe(sessionPath(sessionB));
      expect(omo.sessionOf(paneId)?.sessionId).toBe(sessionA);
    } else {
      await snapshot();
    }
    await lane;
    phase = false;

    if (mode === "prewrite") expect(failedReceipt).toBe(true);
    const finalRow = delivery.pending.list(client, paneId)[0];
    const outcome = finalRow?.error?.code ?? frames.flatMap((frame) => frame.removed ?? []).at(-1)?.outcome;
    return { queuedState: queuedRow!.state, finalState: finalRow?.state, pinnedOmoSession: pinned.omoSession, writes, outcome, switched, sessionA };
  } finally {
    releaseDoc.resolve();
    omo.stop();
    await adapter.stop();
    procP.kill();
    procQ?.kill();
    await Promise.all([procP.exited, procQ?.exited]);
    if (prevHome === undefined) delete process.env["HOME"];
    else process.env["HOME"] = prevHome;
    if (prevSocket === undefined) delete process.env["HERDR_SOCKET"];
    else process.env["HERDR_SOCKET"] = prevSocket;
    rmSync(root, { recursive: true, force: true });
  }
}

it.skipIf(process.platform !== "linux")("delivers queued OmO input normally when the single live holder stays on session A", async () => {
  const result = await runOmoTrial("stable");
  expect(result.queuedState).toBe("queued");
  expect(result.outcome).toBe("sent");
  expect(result.writes).toHaveLength(2);
  expect(result.writes.every((write) => write.owner === result.sessionA)).toBe(true);
});

for (const mode of ["ambiguous", "gap", "retry-ambiguous", "retry-gap", "display-mismatch"] as const) {
  it.skipIf(process.platform !== "linux")(`never learns a new OmO session from an unverified enqueue (${mode})`, async () => {
    const result = await runOmoTrial(mode);
    expect(result.switched).toBe(true);
    if (mode === "ambiguous" || mode === "gap") expect(result.finalState).toBe("held");
    else expect(result.queuedState).toBe("held");
    expect(result.outcome).toBe("pending_target_changed");
    expect(result.pinnedOmoSession).toBeNull();
    expect(result.writes).toEqual([]);
  });
}

for (const mode of ["stale-list", "prewrite", "paste-get", "paste-attach"] as const) {
  it.skipIf(process.platform !== "linux")(`holds queued input when the live OmO holder switches before paste (${mode})`, async () => {
    const result = await runOmoTrial(mode);
    expect(result.switched).toBe(true);
    expect(result.outcome).toBe("pending_target_changed");
    expect(result.finalState).toBe("held");
    expect(result.writes).toEqual([]);
  });
}

for (const mode of ["enter-get", "enter-attach"] as const) {
  it.skipIf(process.platform !== "linux")(`withholds Enter when the live OmO holder switches after paste (${mode})`, async () => {
    const result = await runOmoTrial(mode);
    expect(result.switched).toBe(true);
    expect(result.outcome).toBe("pasted_not_sent");
    expect(result.writes).toHaveLength(1);
    expect(result.writes[0]?.owner).toBe(result.sessionA);
  });
}
