import { afterEach, expect, it, mock, spyOn } from "bun:test";
import { EventEmitter } from "node:events";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PI_ASK_BRIDGE_DIRECTORY, PI_ASK_EVENTS } from "../../../packages/protocol/pi-ask-bridge.ts";
import type { HerdrPane, ServerMessage, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { answerPiAskUser, bindPiAsk, piAskUserPrompt } from "../agents/pi/pi-ask-bridge.ts";
import * as pi from "../agents/pi/pi.ts";
import * as claude from "../agents/claude/claude-sessions.ts";
import { forgetAbsentClaudePanes, selectedClaudePane } from "../agents/claude/claude-selection.ts";
import * as agy from "../panes/agy-selection.ts";
import * as receipts from "../agents/pi/pi-delivery.ts";
import { piHandoff } from "./pi-handoff.fake.ts";
import * as client from "../herdr/client.ts";
import { createPiAskBridge } from "../integrations/pi-ask.ts";
import { ConversationUnavailable, paneConversation, toolOutput } from "../panes/conversation.ts";
import { readKnownPrompt } from "../panes/prompt-read.ts";
import * as live from "../dialogs/live.ts";
import questionnaire from "../fixtures/pi-questionnaire.json";
import { conversationImage } from "../panes/transcript-images.ts";
import * as birth from "../platform/process-start.ts";
import { connectionData, type Client } from "./connections.ts";
import { createPendingDelivery, FIRST_MESSAGE_OWNER } from "./pending.ts";
import { createSubmitText } from "./composer.ts";

const unix = it.skipIf(process.platform === "win32");
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  mock.restore();
  for (const finish of cleanup.splice(0)) await finish();
});
const line = (entry: unknown) => JSON.stringify(entry) + "\n";
const message = (id: string, parentId: string | null, role: string) =>
  ({ type: "message", id, parentId, message: { role, content: [{ type: "text", text: id }] } });

async function fixture(legacy = false) {
  const root = mkdtempSync(join(tmpdir(), "pb-"));
  mkdirSync(join(root, "sessions"));
  const path = join(root, "sessions", "test.jsonl");
  const bus = new EventEmitter();
  const bridge = createPiAskBridge({
    socketPath: join(root, PI_ASK_BRIDGE_DIRECTORY, "41001.sock"), pid: 41001,
    events: {
      on(key, cb) { bus.on(key, cb); return () => bus.off(key, cb); },
      emit(key, data) { bus.emit(key, data); },
    },
  });
  cleanup.push(async () => { await bridge.stop(); rmSync(root, { recursive: true, force: true }); });
  const prompt = message("prompt", null, "user");
  const a = message("A", "prompt", "assistant"), b = message("B", "prompt", "assistant");
  writeFileSync(path, [{ type: "session", version: 3, id: "header" }, prompt, a, b].map(line).join(""));
  let branch: Array<{ id: string }> = [];
  let missing = false;
  const select = async (...entries: Array<{ id: string }>) => {
    branch = entries.length ? [prompt, ...entries] : [];
    await bridge.start({ hasUI: true, sessionManager: { getSessionFile: () => path, getBranch: () => {
      if (missing) throw new Error("branch unavailable");
      return branch;
    } } });
  };
  let stopLegacy: (() => Promise<void>) | undefined;
  if (legacy) {
    mkdirSync(join(root, PI_ASK_BRIDGE_DIRECTORY), { mode: 0o700, recursive: true });
    const server = Bun.serve({ unix: join(root, PI_ASK_BRIDGE_DIRECTORY, "41001.sock"),
      fetch: () => Response.json({ version: 1, pid: 41001, sessionFile: path, flows: [], openCalls: [] }) });
    stopLegacy = () => server.stop(true);
    cleanup.unshift(stopLegacy);
  } else await select(a);
  const processes = [{ pid: 41001, name: "pi", argv: ["pi"] }];
  const pane: HerdrPane = {
    pane_id: "p", terminal_id: "p", tab_id: "t", workspace_id: "w", focused: true, revision: 1,
    agent: "pi", cwd: root, agent_status: "working", agent_session: { agent: "pi", source: "herdr:pi", kind: "path", value: path },
  };
  const snapshot = async () => ({ panes: [{ ...pane }], agents: [{ ...pane }] }) as unknown as SessionSnapshot;
  spyOn(client, "sessionSnapshot").mockImplementation(snapshot);
  spyOn(birth, "processStartedAtAsync").mockResolvedValue(1000);
  spyOn(client, "paneProcessInfo").mockResolvedValue({ pane_id: "p", shell_pid: 41000, foreground_processes: processes });
  const resolve = pi.piTranscriptPath;
  const f = { a, b, path, bus, select, pane, snapshot, leaf: () => branch.at(-1)?.id, missing: () => { missing = true; },
    add: (entry: { id: string }) => branch.push(entry), after: async () => {}, checked: false };
  const lookupStarted = Promise.withResolvers<void>();
  const lookup = spyOn(pi, "piTranscriptPath").mockImplementation(async (id, dir, opts) => {
    lookupStarted.resolve();
    const found = await resolve(id, dir, {
      ...opts, agent: pane, processes, environOf: () => [`PI_CODING_AGENT_DIR=${root}`],
      processesAfter: async () => { await f.after(); return processes; },
    });
    if (opts?.confirmExtensionSession && pane.agent_status === "idle") f.checked = true;
    return found;
  });
  return Object.assign(f, { lookup, lookupStarted: lookupStarted.promise, stopLegacy });
}

function writer(writes: string[], clientSnapshot: () => Promise<SessionSnapshot>, submitText?: ReturnType<typeof createSubmitText>) {
  // Hold the synthetic Agy owner steady so only Pi evidence can veto the test writer.
  spyOn(agy, "agySelection").mockResolvedValue("owner");
  spyOn(client, "paneRead").mockResolvedValue({ text: "" } as Awaited<ReturnType<typeof client.paneRead>>);
  const frames: ServerMessage[] = [];
  const owner = {
    data: connectionData({ deviceId: undefined, readOnly: false }), getBufferedAmount: () => 0,
    send(value: string) { frames.push(JSON.parse(value)); return 1; },
  } as unknown as Client;
  owner.data.attached.set("p", { keepSize: false });
  const facts = { attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true,
    claimed: true, member: true, ready: true, held: false, currentHeld: false, mirror: false, cols: 120 };
  let tail: Promise<unknown> = Promise.resolve();
  const serialize = <T>(_pane: string, task: () => T | Promise<T>) => {
    const run = tail.catch(() => {}).then(task);
    tail = run;
    return run;
  };
  const delivery = createPendingDelivery({
    options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
    sight: (() => ({ facts: () => facts, write: () => {} })) as unknown as Parameters<typeof createPendingDelivery>[0]["sight"],
    serialize, lastTyped: new Map(), submitText: submitText ?? (async () => { writes.push("unpinned composer"); }), authorizeSocket: () => {}, clientSnapshot,
    omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 45000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
  });
  return { delivery, owner, frames, serialize, block: (gate: Promise<void>) => { tail = gate; } };
}

unix("queues inside Pi with Alt+Enter on a pinned working branch", async () => {
  const f = await fixture();
  const writes: string[] = [];
  const { delivery, owner } = writer(writes, f.snapshot);
  const line = "─".repeat(60);
  spyOn(client, "paneRead").mockResolvedValue({ text: `── ⠙ Working ${line}\n\n${line}\n/tmp\n1.0% / 128k` } as Awaited<ReturnType<typeof client.paneRead>>);
  spyOn(client, "paneSendText").mockImplementation(async (_id, text) => { writes.push(text); });
  spyOn(client, "paneSendKeys").mockImplementation(async (_id, keys) => { writes.push(...keys); });
  await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "later", payload: "later",
    delivery: "queue", queue_agent: "pi", agent_only: true });
  expect(writes).toEqual(["\u001b[200~later\u001b[201~", "alt+enter"]);
});

const routes = ["immediate", "queue", "working", "steer"] as const;
unix.each(routes.flatMap(route => ["stable", "switch", "ABA"].map(change => [route, change] as const)))(
  "Pi %s pins the branch before a slow roster and lane (%s)", async (route, change) => {
    const f = await fixture();
    f.pane.agent_status = route === "working" ? "working" : "idle";
    const writes: string[] = [];
    const roster = Promise.withResolvers<void>(), lane = Promise.withResolvers<void>();
    let seeding = route === "steer";
    const { delivery, owner, serialize, block } = writer(writes, async () => {
      if (!seeding) await roster.promise;
      return f.snapshot();
    });
    cleanup.push(piHandoff(f.path, { attach: async () => {}, write: enter => writes.push((enter ? "Enter:" : "paste:") + f.leaf()) }));
    const submit = (how: "hold" | "queue" | "immediate") => delivery.pendingFrames.submit(owner, {
      type: "submit", id: 1, pane_id: "p", text: "FOLLOWUP", payload: "FOLLOWUP", delivery: how,
    });
    let id = "";
    if (seeding) {
      // Send now is the first chance to choose a branch for a held, unpinned message.
      await f.select();
      await submit("hold");
      const held = delivery.pending.list(owner, "p")[0]!;
      expect(held.state).toBe("held");
      id = held.id;
      await f.select(f.a);
      f.lookup.mockClear();
      seeding = false;
    }
    block(lane.promise);
    const sending = route === "steer"
      ? delivery.pendingFrames["pending-action"](owner, { type: "pending-action", id: 2, pane_id: "p", pending_id: id, action: "steer" })
      : submit(route === "immediate" ? "immediate" : "queue");
    const early = await f.lookup.mock.results[0]?.value;
    if (change !== "stable") await f.select(f.b);
    if (change === "ABA") await f.select(f.a);
    roster.resolve();
    lane.resolve();
    await sending;
    if (route === "working") expect(delivery.pending.list(owner, "p")[0]?.state).toBe("queued");
    f.pane.agent_status = "idle";
    delivery.pending.status("p", "idle");
    delivery.drainPending("p");
    await serialize("p", () => {});
    await serialize("p", () => {});
    expect(writes).toEqual(change === "stable" ? ["paste:A", "Enter:A"] : []);
    if (change !== "stable") expect(early).toMatchObject({ selection: { leaf: "A" } });
  },
);

unix.each(["immediate", "queue"] as const)("never sends an unpinned %s to a Pi hidden by the roster", async route => {
  const f = await fixture();
  f.pane.agent_status = "idle";
  const writes: string[] = [];
  const { delivery, owner, frames } = writer(writes, async () => {
    const snapshot = await f.snapshot();
    return { ...snapshot, panes: [{ ...f.pane, agent: route === "queue" ? "agy" : null, agent_session: null }] };
  });
  cleanup.push(piHandoff(f.path, { attach: async () => {}, write: enter => writes.push(enter ? "Enter" : "paste") }));
  await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "FOLLOWUP", payload: "FOLLOWUP", delivery: route });
  expect(writes).toEqual([]);
  expect(frames.find(frame => frame.type === "submit-result")).toMatchObject({ ok: false, code: "pending_target_changed" });
});

unix.each(["missing", "changed"] as const)("holds an immediate Pi send when its writer is %s", async state => {
  const f = await fixture();
  const writes: string[] = [];
  const lane = Promise.withResolvers<void>();
  const { delivery, owner, frames, block } = writer(writes, async () => ({
    ...await f.snapshot(), panes: [{ ...f.pane, agent: state === "missing" ? null : "codex", agent_session: null }],
  }));
  block(lane.promise);
  if (state === "missing") f.lookup.mockResolvedValue(null);
  const sending = delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "x", payload: "x" });
  const seen = await f.lookup.mock.results[0]?.value;
  if (state === "changed") expect(seen).toMatchObject({ selection: { leaf: "A" } });
  spyOn(client, "paneProcessInfo").mockResolvedValue({ pane_id: "p", shell_pid: 41000,
    foreground_processes: state === "missing" ? [] : [{ pid: 41002, name: "codex", argv: ["codex"] }] });
  lane.resolve();
  await sending;
  expect(writes).toEqual([]);
  expect(frames.find(frame => frame.type === "submit-result")).toMatchObject({ ok: false, code: "pending_target_changed" });
});

unix.each((["immediate", "queue"] as const).flatMap(route => ["empty", "node", "replacement"].map(front => [route, front] as const)))(
  "holds the %s send for a stale label during late Pi discovery (%s)", async (route, front) => {
    const f = await fixture();
    f.pane.agent_status = "idle";
    const writes: string[] = [];
    const lane = Promise.withResolvers<void>(), opened = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    f.after = async () => { opened.resolve(); await release.promise; };
    const { delivery, owner, block, frames } = writer(writes, async () => ({
      ...await f.snapshot(), panes: [{ ...f.pane, agent: "agy", agent_session: null }],
    }));
    spyOn(client, "paneProcessInfo").mockResolvedValue({ pane_id: "p", shell_pid: 41000, foreground_processes:
      front === "empty" ? [] : front === "node" ? [{ pid: 41001, name: "node", argv: ["node"] }] : [{ pid: 41002, name: "agy", argv: ["agy"] }] });
    cleanup.push(piHandoff(f.path, { attach: async () => {}, write: enter => writes.push(enter ? "Enter" : "paste") }));
    block(lane.promise);
    const sending = delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "x", payload: "x", delivery: route });
    await f.select(f.b);
    await opened.promise;
    lane.resolve();
    // Hold the extension's last foreground check until the competing writer has tried to proceed.
    await Promise.race([sending, Bun.sleep(200)]);
    const early = [...writes];
    release.resolve();
    await sending;
    expect(early).toEqual([]);
    expect(writes).toEqual([]);
    expect(frames.find(frame => frame.type === "submit-result")).toMatchObject({ ok: false, code: "pending_target_changed" });
  },
);

unix("retains the first Pi message when the roster has not yet named the launched process", async () => {
  const f = await fixture();
  const writes: string[] = [];
  const { delivery, owner, serialize } = writer(writes, async () => ({
    ...await f.snapshot(), panes: [{ ...f.pane, agent: null, agent_session: null }],
  }));
  cleanup.push(piHandoff(f.path, { attach: async () => {}, write: enter => writes.push(enter ? "Enter" : "paste") }));
  const first = await delivery.queueFirstMessage("p", "FIRST", "pi", owner.data.connectionId, 41001);
  await serialize("p", () => {});
  expect(first).toMatchObject({ text: "FIRST", state: "held" });
  expect(writes).toEqual([]);
});

unix.each(["learning", "binding"])("holds a first message when Pi replaces the launched program during %s", async step => {
  const f = await fixture();
  f.lookup.mockResolvedValue(null);
  const writes: string[] = [];
  let snapshots = 0;
  const { delivery, owner, serialize } = writer(writes, async () => {
    snapshots++;
    return { ...await f.snapshot(), panes: [{ ...f.pane, agent: "gjc", agent_session: null }] };
  });
  spyOn(client, "paneProcessInfo").mockImplementation(async () => {
    // The roster still names the launch. Pi takes over on the first or second lookup after enqueue.
    const name = snapshots >= (step === "learning" ? 2 : 3) ? "pi" : "gjc";
    return { pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name, argv: [name] }] };
  });
  cleanup.push(piHandoff(f.path, { attach: async () => {}, write: enter => writes.push(enter ? "Enter" : "paste") }));
  delivery.pending.status("p", "idle");
  const first = await delivery.queueFirstMessage("p", "FIRST", "gjc", owner.data.connectionId, 41001);
  expect(first.state).toBe("queued");
  await serialize("p", () => {});
  expect(delivery.pending.list(FIRST_MESSAGE_OWNER, "p")[0]).toMatchObject({
    id: first.id, state: "held", error: { code: "pending_target_changed" },
  });
  expect(writes).toEqual([]);
});

unix.each(["omp", "codex", "agy"])("a confirmed %s writer does not wait for the Pi extension", async agent => {
  const f = await fixture();
  const gate = Promise.withResolvers<null>();
  f.lookup.mockReturnValue(gate.promise);
  const writes: string[] = [];
  const { delivery, owner } = writer(writes, async () => ({
    ...await f.snapshot(), panes: [{ ...f.pane, agent, agent_session: null }],
  }));
  spyOn(client, "paneProcessInfo").mockResolvedValue({ pane_id: "p", shell_pid: 41000,
    foreground_processes: [{ pid: 41002, name: agent, argv: [agent] }] });
  try {
    await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "x", payload: "x" });
    expect(writes).toEqual(["unpinned composer"]);
    expect(f.lookup).toHaveBeenCalledTimes(1);
  } finally { gate.resolve(null); }
});

for (const route of ["immediate", "queue"] as const) {
  unix.each(["stable", "paste", "Enter"] as const)(route + " rechecks the foreground after Claude's last dialog read at %s", async step => {
    const f = await fixture();
    const discovery = Promise.withResolvers<null>();
    f.lookup.mockReturnValue(discovery.promise);
    const writes: string[] = [];
    let program = "claude", attached = "";
    const session = crypto.randomUUID();
    spyOn(claude, "claudeForegroundSession").mockResolvedValue(session);
    spyOn(client, "paneProcessInfo").mockImplementation(async () => ({
      pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: program === "claude" ? 41002 : 41001, name: program, argv: [program] }],
    }));
    const selected = await selectedClaudePane({ ...f.pane, agent: "claude", agent_status: "idle", agent_session: null });
    spyOn(client, "paneGet").mockResolvedValue(selected);
    spyOn(client, "paneScrollInfo").mockResolvedValue(null);
    const submit = createSubmitText({ options: { submitDelayMs: 0 }, attachments: new Map(), lastTyped: new Map(),
      terminalAttach: async () => true, SUBMIT_DEADLINE_MS: 45000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
      DRAFT_CLEAR_WAIT_MS: 0, DRAFT_CLEAR_POLL_MS: 1 });
    const { delivery, owner, block } = writer(writes, async () => ({ ...await f.snapshot(), panes: [selected] }), submit);
    const lane = Promise.withResolvers<void>(), reading = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    block(lane.promise);
    spyOn(client, "paneRead").mockImplementation(async () => {
      if (attached === step) { reading.resolve(); await resume.promise; }
      return { text: "" } as Awaited<ReturnType<typeof client.paneRead>>;
    });
    cleanup.push(piHandoff(f.path, {
      async attach() { attached = writes.length ? "Enter" : "paste"; },
      write(enter) { writes.push((enter ? "Enter:" : "paste:") + program); attached = ""; },
    }));
    try {
      const sending = delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "x", payload: "x", delivery: route });
      await f.select(f.b);
      lane.resolve();
      if (step !== "stable") {
        await reading.promise;
        program = "pi";
        resume.resolve();
      }
      await sending;
      expect(writes).toEqual(step === "stable" ? ["paste:claude", "Enter:claude"] : step === "paste" ? [] : ["paste:claude"]);
    } finally {
      discovery.resolve(null);
      resume.resolve();
      forgetAbsentClaudePanes([]);
    }
  });
}

unix.each(["prompt", "node", "pi", "fallback paste", "fallback Enter", "late evidence", "settled lookup", "resend", "stable prompt", "stable fallback", "agy refusal"] as const)(
  "checks the immediate writer at %s while Pi discovery is pending", async change => {
    const f = await fixture();
    const discovery = Promise.withResolvers<null>();
    let observed: (() => void) | undefined;
    f.lookup.mockImplementation(async (_id, _dir, options) => {
      observed = options?.onForegroundPi;
      return discovery.promise;
    });
    // Agy refuses fallback outright. Exercise the generic paste and Enter on a writer that uses them.
    const agent = ["prompt", "stable prompt", "agy refusal", "node", "pi"].includes(change) ? "agy" : "gjc";
    let name: string = agent;
    const pane = { ...f.pane, agent, agent_session: null, agent_status: "idle" as const };
    const writes: string[] = [];
    const submit = createSubmitText({ options: { submitDelayMs: 0 }, attachments: new Map(), lastTyped: new Map(),
      terminalAttach: async () => true, SUBMIT_DEADLINE_MS: 45000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
      DRAFT_CLEAR_WAIT_MS: 0, DRAFT_CLEAR_POLL_MS: 1 });
    const { delivery, owner, frames } = writer(writes, async () => ({ ...await f.snapshot(), panes: [pane] }), submit);
    spyOn(client, "paneProcessInfo").mockImplementation(async () => ({
      pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name, argv: [name] }],
    }));
    spyOn(client, "paneGet").mockImplementation(async () => {
      if (change === "node" || change === "pi") name = change;
      return pane;
    });
    spyOn(client, "agentPrompt").mockImplementation(async (_id, _text, _socket, guard, _hand, confirm) => {
      if (change === "prompt") name = "node";
      if ((confirm && !await confirm()) || (guard && !guard())) throw new client.HerdrError("cancelled", "writer changed");
      if (change === "prompt" || change === "stable prompt") writes.push("prompt");
      else throw new client.HerdrError("agent_not_ready", "no longer ready", true);
    });
    cleanup.push(piHandoff(f.path, {
      async attach() {
        if (change === "resend" || change === (writes.length ? "fallback Enter" : "fallback paste")) name = "node";
      },
      write: enter => {
        writes.push(enter ? "Enter" : "paste");
        if (!enter && change === "late evidence") observed!();
        if (!enter && change === "settled lookup") { name = "node"; discovery.resolve(null); }
      },
    }));
    try {
      await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "x", payload: "x",
        ...(change === "resend" ? { resend_id: "saved-copy" } : {}) });
      const reply = frames.find(frame => frame.type === "submit-result");
      const partial = change === "fallback Enter" || change === "late evidence" || change === "settled lookup";
      const expected = change === "stable prompt" ? ["prompt"] : change === "stable fallback" ? ["paste", "Enter"] : partial ? ["paste"] : [];
      expect(writes).toEqual(expected);
      expect(reply).toMatchObject(change.startsWith("stable") ? { ok: true }
        : { ok: false, code: partial ? "submit_partial" : change === "agy refusal" ? "agent_not_ready" : "pending_target_changed" });
    } finally { discovery.resolve(null); }
  },
);

unix.each(["before", "after"] as const)("retries a held copy only if Pi appeared before any paste (switch %s paste)", async when => {
  const f = await fixture();
  const discovery = Promise.withResolvers<null>();
  let observed: (() => void) | undefined;
  f.lookup.mockImplementation(async (_id, _dir, options) => {
    observed = options?.onForegroundPi;
    return discovery.promise;
  });
  const pane = { ...f.pane, agent: "gjc", agent_session: null, agent_status: "idle" as const };
  const writes: string[] = [];
  const submit = createSubmitText({ options: { submitDelayMs: 0 }, attachments: new Map(), lastTyped: new Map(),
    terminalAttach: async () => true, SUBMIT_DEADLINE_MS: 45000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    DRAFT_CLEAR_WAIT_MS: 0, DRAFT_CLEAR_POLL_MS: 1 });
  const { delivery, owner, frames } = writer(writes, async () => ({ ...await f.snapshot(), panes: [pane] }), submit);
  spyOn(client, "paneProcessInfo").mockResolvedValue({
    pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "gjc", argv: ["gjc"] }],
  });
  spyOn(client, "paneGet").mockResolvedValue(pane);
  spyOn(client, "agentPrompt").mockImplementation(async (_id, _text, _socket, guard, _hand, confirm) => {
    if ((confirm && !await confirm()) || (guard && !guard())) throw new client.HerdrError("cancelled", "writer changed");
    throw new client.HerdrError("agent_not_ready", "no longer ready", true);
  });
  let retry = false;
  cleanup.push(piHandoff(f.path, {
    async attach() { if (!retry && when === "before") observed!(); },
    write: enter => {
      writes.push(enter ? "Enter" : "paste");
      if (!retry && !enter && when === "after") observed!();
    },
  }));
  try {
    const msg = { type: "submit", pane_id: "p", text: "x", payload: "x" } as const;
    await delivery.pendingFrames.submit(owner, { ...msg, id: 1, delivery: "hold" });
    const item = delivery.pending.list(owner, "p")[0]!;
    expect(item.state).toBe("held");
    await delivery.pendingFrames.submit(owner, { ...msg, id: 2, resend_id: item.id });
    const pasted = when === "after";
    expect(writes).toEqual(pasted ? ["paste"] : []);
    expect(delivery.pending.list(owner, "p")[0]?.state).toBe(pasted ? "uncertain" : "held");
    expect(frames.find(frame => frame.type === "submit-result" && frame.id === 2)).toMatchObject({
      ok: false, code: pasted ? "submit_partial" : "pending_target_changed",
    });

    // A new generation bypasses the cached reply for the first attempt.
    retry = true;
    await delivery.pendingFrames.submit(owner, { ...msg, id: 3, resend_id: item.id, resend_generation: 1 });
    expect(frames.find(frame => frame.type === "submit-result" && frame.id === 3)).toMatchObject(
      pasted ? { ok: false, code: "pending_uncertain" } : { ok: true },
    );
    expect(writes).toEqual(pasted ? ["paste"] : ["paste", "Enter"]);
  } finally { discovery.resolve(null); }
});

unix.each(["first", "steer", "ready queue"] as const)("checks the %s writer at attach while Pi discovery is pending", async route => {
  const f = await fixture();
  const discovery = Promise.withResolvers<null>();
  f.lookup.mockReturnValue(discovery.promise);
  let name = "agy";
  const writes: string[] = [];
  f.pane.agent_status = "idle";
  const { delivery, owner, serialize } = writer(writes, async () => ({
    ...await f.snapshot(), panes: [{ ...f.pane, agent: "agy", agent_session: null }],
  }));
  spyOn(client, "paneProcessInfo").mockImplementation(async () => ({
    pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name, argv: [name] }],
  }));
  cleanup.push(piHandoff(f.path, { attach: async () => { name = "node"; }, write: enter => writes.push(enter ? "Enter" : "paste") }));
  try {
    if (route === "first") {
      await delivery.queueFirstMessage("p", "FIRST", "agy", owner.data.connectionId, 41001);
      delivery.pending.status("p", "idle");
      delivery.drainPending("p");
    } else {
      await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "x", payload: "x", delivery: route === "steer" ? "hold" : "queue" });
      if (route === "steer") {
        const item = delivery.pending.list(owner, "p")[0]!;
        await delivery.pendingFrames["pending-action"](owner, { type: "pending-action", id: 2, pane_id: "p", pending_id: item.id, action: "steer" });
      }
    }
    await serialize("p", () => {});
    await serialize("p", () => {});
    expect(name).toBe("node");
    expect(writes).toEqual([]);
  } finally { discovery.resolve(null); }
});

unix.each(["drain", "paste", "Enter", "stable"])("rechecks the non-Pi foreground while discovery is pending at %s", async change => {
  const f = await fixture();
  const discovery = Promise.withResolvers<null>();
  f.lookup.mockReturnValue(discovery.promise);
  // The same PID and birth remain in front. Only the executable changes.
  let name = "agy";
  spyOn(client, "paneProcessInfo").mockImplementation(async () => ({
    pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name, argv: [name] }],
  }));
  const writes: string[] = [];
  const { delivery, owner, serialize } = writer(writes, async () => ({
    ...await f.snapshot(), panes: [{ ...f.pane, agent: "agy", agent_session: null }],
  }));
  cleanup.push(piHandoff(f.path, {
    async attach() {
      if (change === (writes.length ? "Enter" : "paste")) name = "node";
    },
    write: enter => writes.push(enter ? "Enter" : "paste"),
  }));
  try {
    await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "x", payload: "x", delivery: "queue" });
    expect(delivery.pending.list(owner, "p")[0]?.state).toBe("queued");
    if (change === "drain") name = "node";
    await f.select(f.b);
    f.pane.agent_status = "idle";
    delivery.pending.status("p", "idle");
    delivery.drainPending("p");
    await serialize("p", () => {});
    expect(writes).toEqual(change === "stable" ? ["paste", "Enter"] : change === "Enter" ? ["paste"] : []);
    expect(delivery.pending.list(owner, "p")[0]?.state).toBe(change === "stable" ? undefined : change === "Enter" ? "uncertain" : "held");
  } finally { discovery.resolve(null); }
});

unix("holds a replacement writer when Pi appears after enqueue and branch discovery is still pending", async () => {
  const f = await fixture();
  const writes: string[] = [];
  const pending = Promise.withResolvers<null>();
  const foreground = Promise.withResolvers<() => void>();
  f.lookup.mockImplementation(async (_id, _dir, options) => {
    if (options?.onForegroundPi) foreground.resolve(options.onForegroundPi);
    return pending.promise;
  });
  spyOn(client, "paneProcessInfo").mockResolvedValue({ pane_id: "p", shell_pid: 41000,
    foreground_processes: [{ pid: 41002, name: "agy", argv: ["agy"] }] });
  const { delivery, owner, serialize } = writer(writes, async () => ({
    ...await f.snapshot(), panes: [{ ...f.pane, agent: "agy", agent_session: null }],
  }));
  cleanup.push(piHandoff(f.path, { attach: async () => {}, write: enter => writes.push(enter ? "Enter" : "paste") }));
  try {
    await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "x", payload: "x", delivery: "queue" });
    expect(delivery.pending.list(owner, "p")[0]?.state).toBe("queued");
    (await foreground.promise)();
    f.pane.agent_status = "idle";
    delivery.pending.status("p", "idle");
    delivery.drainPending("p");
    await serialize("p", () => {});
    expect(writes).toEqual([]);
    expect(delivery.pending.list(owner, "p")[0]?.state).toBe("held");
  } finally { pending.resolve(null); }
});

unix("an admission that proves Pi after enqueue still vetoes the replacement writer", async () => {
  const f = await fixture();
  const writes: string[] = [];
  const pending = Promise.withResolvers<void>();
  // Delay the foreground observation itself, so the row exists before any Pi evidence arrives.
  const lookup = f.lookup.getMockImplementation()!;
  f.lookup.mockImplementationOnce(async (...args) => {
    await pending.promise;
    return lookup(...args);
  });
  spyOn(client, "paneProcessInfo").mockResolvedValue({ pane_id: "p", shell_pid: 41000,
    foreground_processes: [{ pid: 41002, name: "gjc", argv: ["gjc"] }] });
  const { delivery, owner, serialize } = writer(writes, async () => ({
    ...await f.snapshot(), panes: [{ ...f.pane, agent: "gjc", agent_session: null }],
  }));
  cleanup.push(piHandoff(f.path, { attach: async () => {}, write: enter => writes.push(enter ? "Enter" : "paste") }));
  await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "x", payload: "x", delivery: "queue" });
  expect(delivery.pending.list(owner, "p")[0]?.state).toBe("queued");
  pending.resolve();
  await f.lookup.mock.results[0]?.value;
  f.pane.agent_status = "idle";
  delivery.pending.status("p", "idle");
  delivery.drainPending("p");
  await serialize("p", () => {});
  expect(writes).toEqual([]);
  expect(delivery.pending.list(owner, "p")[0]).toMatchObject({ state: "held", error: { code: "pending_target_changed" } });
});

unix.each(["paste", "Enter", "ABA", "active receipt", "abandoned receipt", "early switch", "during paste",
  "admission", "admission ABA", "cold", "connected paste", "connected Enter", "connected Enter ABA",
  "capture retry", "append after capture", "append at final check", "append before Enter", "sibling last",
  "immediate admission", "immediate connected paste", "immediate connected Enter", "immediate stable", "immediate cold"])(
  "queued Pi %s", async (mode) => {
    const f = await fixture();
    const immediate = mode.startsWith("immediate");
    if (mode.endsWith("cold")) await f.select();
    const writes: string[] = [];
    const { delivery, owner, frames, serialize, block } = writer(writes, f.snapshot);
    let switched = false;
    const navigate = async () => {
      switched = true;
      await f.select(f.b);
      if (mode.endsWith("ABA")) await f.select(f.a);
    };
    let advanced = false;
    const advance = message("C", "A", "assistant");
    if (mode === "capture retry" || mode === "append after capture") {
      const capture = receipts.capturePiDeliveryAnchorRetrying;
      spyOn(receipts, "capturePiDeliveryAnchorRetrying").mockImplementation(async path => {
        if (advanced) return capture(path);
        if (mode === "append after capture") {
          const anchor = await capture(path);
          appendFileSync(path, line(advance));
          f.add(advance);
          advanced = true;
          return anchor;
        }
        appendFileSync(path, line(advance).slice(0, -1));
        const run = capture(path);
        queueMicrotask(() => { appendFileSync(path, "\n"); f.add(advance); advanced = true; });
        return run;
      });
    }
    spyOn(client, "paneRead").mockImplementation(async () => {
      if (f.checked && (mode === "append at final check" && !writes.length || mode === "append before Enter" && writes.length === 1)) {
        f.after = async () => {
          if (!advanced) { appendFileSync(f.path, line(advance)); f.add(advance); advanced = true; }
        };
      }
      if (!switched && f.checked && (mode === "paste" && !writes.length || (mode === "Enter" || mode === "ABA") && writes.length === 1)) {
        await navigate();
      }
      f.checked = false;
      return { text: "" } as Awaited<ReturnType<typeof client.paneRead>>;
    });
    const append = mode.startsWith("append") || mode === "capture retry";
    const track = append || mode.endsWith("receipt") || mode === "sibling last";
    cleanup.push(piHandoff(f.path, {
      async attach() {
        if (mode.includes("connected paste") && !writes.length || mode.includes("connected Enter") && writes.length === 1) await navigate();
      },
      write(enter) {
        writes.push(`${enter ? "Enter" : "paste"}:${f.leaf()}`);
        if (!enter && mode === "during paste") void f.select(f.b);
        if (!enter || !track) return;
        const entry = message("FOLLOWUP", mode === "abandoned receipt" ? "B" : f.leaf() ?? null, "user");
        appendFileSync(f.path, line(entry));
        if (mode !== "abandoned receipt") f.add(entry);
        if (mode === "sibling last") appendFileSync(f.path, line(message("other", "B", "assistant")));
      },
    }));
    const submit = () => delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "FOLLOWUP",
      payload: "FOLLOWUP", delivery: immediate ? "immediate" : "queue" });
    if (mode.includes("admission") || mode.endsWith("cold")) {
      const gate = Promise.withResolvers<void>();
      block(gate.promise);
      const pending = submit();
      // Finish the actual submission lookup while the serialized writer is blocked.
      await f.lookupStarted;
      expect(f.lookup).toHaveBeenCalled();
      await f.lookup.mock.results[0]?.value;
      await navigate();
      gate.resolve();
      await pending;
    } else {
      await submit();
      if (!immediate) expect(delivery.pending.list(owner, "p")[0]?.state).toBe("queued");
    }
    if (mode === "early switch") await f.select(f.b);
    f.pane.agent_status = "idle";
    delivery.pending.status("p", "idle");
    delivery.drainPending("p");
    await serialize("p", () => {});
    await serialize("p", () => {});
    if (track || mode === "immediate stable") {
      if (append) expect(advanced).toBe(true);
      expect(writes).toHaveLength(2);
      if (!append) expect(writes).toEqual(["paste:A", "Enter:A"]);
      await delivery.reconcilePiDeliveries("p");
      if (mode === "append after capture") {
        expect(writes).toEqual(["paste:A", "Enter:C"]);
        const errors = frames.flatMap(frame => frame.type === "pending-messages" ? frame.messages.map(row => row.error?.code) : []);
        expect(errors).not.toContain("pi_transcript_target_changed");
      }
      const outcomes = frames.flatMap(frame => frame.type === "pending-messages" ? (frame.removed ?? []).map(x => x.outcome) : []);
      expect(outcomes.includes("consumed")).toBe(track && mode !== "abandoned receipt");
    } else {
      if (mode !== "early switch" && mode !== "during paste") expect(switched).toBe(true);
      expect(writes).toEqual(mode.includes("Enter") || mode === "ABA" || mode === "during paste" ? ["paste:A"] : []);
    }
  },
);

unix("Chat does not bind a file-tail questionnaire when a legacy Pi bridge names only the file", async () => {
  const f = await fixture(true);
  appendFileSync(f.path, line({ type: "message", id: "call", parentId: "B", message: {
    role: "assistant", content: [{ type: "toolCall", id: "q", name: "questionnaire", arguments: questionnaire.single }],
  } }));
  f.pane.agent_status = "blocked";
  spyOn(live, "liveScreen").mockImplementation(async () => {
    // The socket can disappear before the separate key-safety check.
    await f.stopLegacy?.();
    return questionnaire.screens.single;
  });
  await expect(paneConversation("p")).rejects.toBeInstanceOf(ConversationUnavailable);
  expect((await readKnownPrompt("p", f.pane, "pi")).prompt).toBeNull();
});

unix("Chat switch during foreground check of final lookup", async () => {
  const f = await fixture();
  let reads = 0;
  f.after = async () => { if (++reads === 2) await f.select(f.b); };
  const page = await paneConversation("p");
  expect(page.turns.at(-1)?.parts.at(-1)).toMatchObject({ text: "B" });
});

unix("Chat expanded tool output follows the selected leaf", async () => {
  const f = await fixture();
  const call = { type: "message", id: "call", parentId: "A", message: { role: "assistant", stopReason: "toolUse",
    content: [{ type: "toolCall", id: "read1", name: "read", arguments: { path: "demo" } }] } };
  const result = { type: "message", id: "result", parentId: "call", message: {
    role: "toolResult", toolCallId: "read1", toolName: "read", content: [
      { type: "text", text: "selected output" }, { type: "image", mimeType: "image/png", data: "iVBORw0KGgoAAAAN" },
    ],
  } };
  appendFileSync(f.path, [call, result, message("other", "B", "assistant")].map(line).join(""));
  await f.select(f.a, call, result);
  await paneConversation("p");
  expect(await toolOutput("p", "read1")).toBe("selected output");
  expect((await conversationImage("p", "pi:read1:0"))?.mediaType).toBe("image/png");
  await f.select(f.b);
  expect(await toolOutput("p", "read1")).toBeNull();
  expect(await conversationImage("p", "pi:read1:0")).toBeNull();
});

unix("A-B-A and replay of identical started event invalidates the old Pi card", async () => {
  const f = await fixture();
  const call = { type: "message", id: "open", parentId: "A", message: { role: "assistant", stopReason: "toolUse",
    content: [{ type: "toolCall", id: "ask1", name: "ask_user" }] } };
  appendFileSync(f.path, line(call));
  await f.select(f.a, call);
  const started = { version: 1, flowId: "form", createdAt: 111, toolCallId: "ask1", source: "tool",
    questions: [{ id: "q", prompt: "Proceed?", options: [{ value: "yes", label: "Yes" }] }] };
  f.bus.emit(PI_ASK_EVENTS.started, started);
  const transcript = await pi.piTranscriptPath("p");
  const bound = transcript && "path" in transcript && await bindPiAsk("p", transcript);
  if (!bound) throw new Error("Missing Pi card");
  const card = piAskUserPrompt("p", f.path, bound);
  await f.select(f.b);
  await f.select(f.a, call);
  f.bus.emit(PI_ASK_EVENTS.started, started);
  const sent: unknown[] = [];
  f.bus.on(PI_ASK_EVENTS.submit, ({ requestId, response }) => {
    sent.push(response);
    f.bus.emit(PI_ASK_EVENTS.submitResult, { requestId, ok: true });
  });
  const reply = await answerPiAskUser("p", card, { pane_id: "p", prompt_id: card.id, option_index: 0 }, new AbortController().signal);
  expect(sent).toEqual([]);
  expect(reply.response.status).toBe(409);
  // The switch could also occur after the host's rebind but before the socket receives the request.
  const submit = async (generation?: string) => (await fetch("http://localhost/v1/submit", {
    unix: bound.socket, method: "POST", body: JSON.stringify({
      flowId: started.flowId, createdAt: started.createdAt, sessionFile: bound.sessionFile, generation, response: { kind: "cancel" },
    }),
  })).json();
  expect(await submit(bound.generation)).toMatchObject({ ok: false, error: "flow_not_found" });
  expect(await submit()).toMatchObject({ ok: false, error: "flow_not_found" });
  expect(sent).toEqual([]);
  const current = await pi.piTranscriptPath("p");
  if (!current || !("path" in current) || !current.selection) throw new Error("Missing live selection");
  expect(await submit(current.selection.generation)).toEqual({ ok: true });
  expect(sent).toEqual([{ kind: "cancel" }]);
  await f.select(f.b);
  await f.select(f.a, call);
  f.bus.emit(PI_ASK_EVENTS.started, started);
  f.missing();
  expect(await submit()).toMatchObject({ ok: false, error: "flow_not_found" });
  expect(sent).toHaveLength(1);
});
