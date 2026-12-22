import { afterEach, expect, it, mock, spyOn } from "bun:test";
import { EventEmitter } from "node:events";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PI_ASK_BRIDGE_DIRECTORY, PI_ASK_EVENTS } from "../../../packages/protocol/pi-ask-bridge.ts";
import type { HerdrPane, ServerMessage, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { answerPiAskUser, bindPiAsk, piAskUserPrompt } from "../agents/pi/pi-ask-bridge.ts";
import { piFollowUpKey } from "../agents/pi/pi-keys.ts";
import * as pi from "../agents/pi/pi.ts";
import { claudeShowing } from "../agents/claude/claude-box.fake.ts";
import * as claude from "../agents/claude/claude-sessions.ts";
import { forgetAbsentClaudePanes, selectedClaudePane } from "../agents/claude/claude-selection.ts";
import * as agy from "../panes/agy-selection.ts";
import { readOmoSnapshot } from "../agents/gjc/gjc-status.ts";
import { noteReportsAnswered } from "../herdr/report-clock.ts";
import * as receipts from "../agents/pi/pi-delivery.ts";
import { inputLedger, ovisWriter } from "../terminal/input-ledger.ts";
import { piHandoff } from "./pi-handoff.fake.ts";
import { holdingCore, PAINTS } from "./holding-core.fake.ts";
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

/**
 * `linked`: Pi's agent directory is reached through a symlink, as with a linked ~/.pi or a macOS temp folder.
 * `extension`: false runs Pi with no pi extension at all, so no socket answers for it.
 */
async function fixture(legacy = false, linked = false, extension = true) {
  const real = mkdtempSync(join(tmpdir(), "pb-"));
  const root = linked ? `${real}-alias` : real;
  if (linked) symlinkSync(real, root);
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
  cleanup.push(async () => { await bridge.stop(); rmSync(root, { recursive: true, force: true }); rmSync(real, { recursive: true, force: true }); });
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
  } else if (extension) await select(a);
  const processes = [{ pid: 41001, name: "pi", argv: ["pi"] }];
  const pane: HerdrPane = {
    pane_id: "p", terminal_id: "p", tab_id: "t", workspace_id: "w", focused: true, revision: 1,
    agent: "pi", cwd: root, agent_status: "working", agent_session: { agent: "pi", source: "herdr:pi", kind: "path", value: path },
  };
  // each answer brings its own report object, as herdr's does
  const snapshot = async () => ({ panes: [{ ...pane, agent_session: pane.agent_session && { ...pane.agent_session } }], agents: [{ ...pane }] }) as unknown as SessionSnapshot;
  spyOn(client, "sessionSnapshot").mockImplementation(snapshot);
  spyOn(birth, "processStartedAtAsync").mockResolvedValue(1000);
  spyOn(client, "paneProcessInfo").mockResolvedValue({ pane_id: "p", shell_pid: 41000, foreground_processes: processes });
  spyOn(client, "paneGet").mockImplementation(async () => { await f.reportRead("pane"); return f.lastRead(); });
  const resolve = pi.piTranscriptPath;
  let lookups = 0, beside = false;
  // the submission lookup's last round has asked herdr again (lookup 1's agentAfter)
  const roundAsked = Promise.withResolvers<void>();
  const f = { a, b, root, path, bus, select, pane, leaf: () => branch.at(-1)?.id,
    // the pane snapshots the delivery reads; after besideRound() they answer only once the submission lookup's round has
    // asked, so that lookup runs beside the admission snapshot and neither of their reads is ordered after the other
    snapshot: (): Promise<SessionSnapshot> => beside ? roundAsked.promise.then(snapshot) : snapshot(),
    besideRound: () => { beside = true; },
    missing: (value = true) => { missing = value; },
    add: (entry: { id: string }) => branch.push(entry), checked: false,
    // herdr's agent.get for the numbered lookup omits its session report while every other read keeps it
    reportless: (_lookup: number) => false, lookups: () => lookups,
    // the agent record the numbered lookup starts from (null: agent.get failed)
    agentAt: (call: number): HerdrPane | null => f.reportless(call) ? { ...pane, agent_session: null } : { ...pane },
    // herdr's pane as a later read of its report shows it (the numbered lookup's last agent read; pane.get with none)
    lastRead: (_lookup?: number): HerdrPane => ({ ...pane }),
    // each herdr record the numbered lookup hands over, as it hands it over
    told: (_lookup: number, _agent: HerdrPane) => {},
    // runs during every read of herdr's report (a lookup's first, its last before the branch proof, pane.get), and after each lookup
    reportRead: async (_phase: "start" | "again" | "pane") => {}, looked: (_lookup: number) => {}, wrote: (_write: string) => {},
    // runs as the numbered lookup reads the processes in front again
    after: async (_lookup: number) => {},
    // the processes in front as a lookup's foreground check reads them
    front: processes as readonly { pid: number; name: string; argv: string[] }[] };
  const lookupStarted = Promise.withResolvers<void>();
  const lookup = spyOn(pi, "piTranscriptPath").mockImplementation(async (id, dir, opts) => {
    lookupStarted.resolve();
    const call = ++lookups;
    await f.reportRead("start");
    const found = await resolve(id, dir, {
      ...opts, agent: f.agentAt(call), processes, environOf: () => [`PI_CODING_AGENT_DIR=${root}`],
      onAgent: agent => { opts?.onAgent?.(agent); f.told(call, agent as HerdrPane); },
      processesAfter: async () => { await f.after(call); return f.front; },
      agentAfter: async () => {
        if (call === 1) roundAsked.resolve();
        await f.reportRead("again");
        const now = f.lastRead(call);
        return f.reportless(call) ? { ...now, agent_session: null } : now;
      },
    } as Parameters<typeof resolve>[2]);
    f.looked(call);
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
  const clients = new Set([owner]);
  const delivery = createPendingDelivery({
    options: { submitDelayMs: 0 }, clients, attachments: new Map(),
    sight: (() => ({ facts: () => facts, write: () => {} })) as unknown as Parameters<typeof createPendingDelivery>[0]["sight"],
    // the test's snapshot stands for herdr's answer: its reports are marked as they arrive, as readOmoSnapshot marks them
    serialize, lastTyped: new Map(), submitText: submitText ?? (async () => { writes.push("unpinned composer"); }), authorizeSocket: () => {},
    clientSnapshot: async () => noteReportsAnswered(await clientSnapshot()),
    omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 45000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
  });
  // another page of the same browser: it claims the receipts its resume ID names
  const page = (receiptResumeId: string) => {
    const next = { ...owner, data: connectionData({ deviceId: undefined, readOnly: false }) } as unknown as Client;
    next.data.attached.set("p", { keepSize: false, receiptResumeId });
    clients.add(next);
    return next;
  };
  return { delivery, owner, frames, serialize, clients, page, block: (gate: Promise<void>) => { tail = gate; } };
}

const piBox = (text: string) => ({ text: `── ⠙ Working ${"─".repeat(60)}\n${text}\n${"─".repeat(60)}\n/tmp\n1.0% / 128k` }) as Awaited<ReturnType<typeof client.paneRead>>;

unix("queues inside Pi with Alt+Enter on a pinned working branch", async () => {
  const f = await fixture();
  const writes: string[] = [];
  const { delivery, owner } = writer(writes, f.snapshot);
  const read = spyOn(client, "paneRead").mockResolvedValue(piBox(""));
  spyOn(client, "paneSendText").mockImplementation(async (_id, text) => { writes.push(text); read.mockResolvedValue(piBox("later")); });
  spyOn(client, "paneSendKeys").mockImplementation(async (_id, keys) => { writes.push(...keys); });
  await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "later", payload: "later",
    delivery: "queue", queue_agent: "pi", agent_only: true });
  expect(writes).toEqual(["\u001b[200~later\u001b[201~", piFollowUpKey(false, { agentDir: f.root })]);
});

unix.each([
  ["Pi's own key", null, PAINTS.kittyEvents, '"\\u001b[13;3u" on the paste'],
  ["a key the user bound", "shift+enter", PAINTS.kittyEvents, '"\\u001b[13;2u" on the paste'],
  ["Pi's own key, no keyboard mode asked", null, PAINTS.legacy, '"\\u001b\\r" on the paste'],
  // no code of its own without a keyboard mode: a plain Enter would send the text into the turn
  ["a key without sure bytes", "ctrl+enter", PAINTS.legacy, "ctrl+enter by name on a changed box"],
] as const)("queues inside Pi on herdr-core right after the last check (%s)", async (_, bound, paint, reached) => {
  const f = await fixture();
  if (bound !== null) writeFileSync(join(f.root, "keybindings.json"), JSON.stringify({ "app.message.followUp": bound }));
  const { delivery, owner, frames } = writer([], f.snapshot);
  const read = spyOn(client, "paneRead").mockResolvedValue(piBox(""));
  using core = holdingCore(f.path, { paint, pasted: () => { read.mockResolvedValue(piBox("later")); } });
  await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "later", payload: "later",
    delivery: "queue", queue_agent: "pi", agent_only: true });
  expect(frames.find((frame) => frame.type === "submit-result")).toMatchObject({ ok: true });
  expect(core.input).toEqual([reached]);
});

unix.each([
  ["types into its box", "later, no"],
  ["empties its box", ""],
])("sends Pi no queue key once another client %s, while the key's attach opens on herdr-core", async (_, box) => {
  const f = await fixture();
  const { delivery, owner, frames } = writer([], f.snapshot);
  const read = spyOn(client, "paneRead").mockResolvedValue(piBox(""));
  using core = holdingCore(f.path, { pasted: () => { read.mockResolvedValue(piBox("later")); }, painted: () => { read.mockResolvedValue(piBox(box)); } });
  await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "later", payload: "later",
    delivery: "queue", queue_agent: "pi", agent_only: true });
  expect(core.input).toEqual([]);
  expect(frames.find((frame) => frame.type === "submit-result")).toMatchObject({ ok: false, code: "pasted_not_sent" });
});

unix.each([
  ["our paste alone", "[paste #1 +20 lines]", true],
  ["another long paste in its place", "[paste #2 +31 lines]", false],
  ["another long paste behind it", "[paste #1 +20 lines] [paste #2 +31 lines]", false],
])("reads Pi's sign for a long message before its queue key on herdr-core: %s", async (_, box, sent) => {
  const f = await fixture();
  const { delivery, owner, frames } = writer([], f.snapshot);
  const text = Array.from({ length: 20 }, (_, row) => `row number ${row + 1}`).join("\n");
  const read = spyOn(client, "paneRead").mockResolvedValue(piBox(""));
  using core = holdingCore(f.path, { pasted: () => { read.mockResolvedValue(piBox("[paste #1 +20 lines]")); }, painted: () => { read.mockResolvedValue(piBox(box)); } });
  await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text, payload: text,
    delivery: "queue", queue_agent: "pi", agent_only: true });
  expect(core.input).toHaveLength(sent ? 1 : 0);
  expect(frames.find((frame) => frame.type === "submit-result")).toMatchObject(sent ? { ok: true } : { ok: false, code: "pasted_not_sent" });
});

unix("sends Pi no queue key once something was typed through this server after the last look at its box", async () => {
  const f = await fixture();
  const { delivery, owner, frames } = writer([], f.snapshot);
  const read = spyOn(client, "paneRead").mockResolvedValue(piBox(""));
  using core = holdingCore(f.path, { pasted: () => { read.mockResolvedValue(piBox("later")); },
    painted: () => { read.mockImplementation(async () => { inputLedger.record("p", ovisWriter("http")); return piBox("later"); }); } });
  await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "later", payload: "later",
    delivery: "queue", queue_agent: "pi", agent_only: true });
  expect(core.input).toEqual([]);
  expect(frames.find((frame) => frame.type === "submit-result")).toMatchObject({ ok: false, code: "pasted_not_sent" });
});

// hc names no process of another machine's terminal and reports no Pi session, so no session is proven there and every way
// into that Pi ends before the paste. If one is opened, Pi's queue key must be the one of that machine's platform:
// piFollowUpKey reads this machine's, and Pi takes Ctrl+Q on Windows, Alt+Enter elsewhere.
unix.each([["a Windows PC", "C:\\src"], ["a Linux PC", "/home/me/src"]])("types nothing into Pi on another machine of herdr-core, where its queue key would be a guess (%s)", async (_, cwd) => {
  const root = mkdtempSync(join(tmpdir(), "pb-"));
  cleanup.push(async () => { rmSync(root, { recursive: true, force: true }); });
  const pane: HerdrPane = { pane_id: "p", terminal_id: "p", tab_id: "t", workspace_id: "w", focused: true, revision: 1, agent: "pi", cwd, agent_status: "working", agent_session: null };
  spyOn(client, "sessionSnapshot").mockImplementation(async () => ({ panes: [{ ...pane }], agents: [{ ...pane }] }) as unknown as SessionSnapshot);
  spyOn(client, "agentGet").mockImplementation(async () => ({ ...pane }) as never);
  spyOn(client, "paneGet").mockImplementation(async () => ({ ...pane }));
  spyOn(client, "paneProcessInfo").mockResolvedValue({ pane_id: "p", other_machine: true, shell_pid: null, foreground_processes: [] });
  const { delivery, owner, frames } = writer([], async () => ({ panes: [{ ...pane }], agents: [{ ...pane }] }) as unknown as SessionSnapshot);
  const read = spyOn(client, "paneRead").mockResolvedValue(piBox(""));
  let pastes = 0;
  using core = holdingCore(join(root, "core"), { pasted: () => { pastes++; read.mockResolvedValue(piBox("later")); } });
  const submit = { type: "submit", pane_id: "p", text: "later", payload: "later" } as const;
  await delivery.pendingFrames.submit(owner, { ...submit, id: 1, delivery: "queue", queue_agent: "pi", agent_only: true });
  await delivery.pendingFrames.submit(owner, { ...submit, id: 2, delivery: "queue", queue_agent: "pi" });
  await delivery.pendingFrames.submit(owner, { ...submit, id: 3, delivery: "immediate" });
  await delivery.pendingFrames.submit(owner, { ...submit, id: 4, delivery: "hold" });
  for (const row of delivery.pending.list(owner, "p")) await delivery.pendingFrames["pending-action"](owner, { type: "pending-action", id: 5, pane_id: "p", pending_id: row.id, action: "steer" });
  expect(frames.flatMap((frame) => frame.type === "submit-result" || frame.type === "pending-result" ? [[frame.id, frame.ok ? "kept" : frame.code]] : []))
    .toEqual([[1, "agent_not_ready"], [2, "invalid_delivery"], [3, "input_not_ready"], [4, "kept"], [5, "input_not_ready"]]);
  expect(pastes).toBe(0);
  expect(core.input).toEqual([]);
});

unix("sends Pi no queue key on Herdr 1 once another client typed after our paste", async () => {
  const f = await fixture();
  const writes: string[] = [];
  const { delivery, owner, frames } = writer(writes, f.snapshot);
  const read = spyOn(client, "paneRead").mockResolvedValue(piBox(""));
  spyOn(client, "paneSendText").mockImplementation(async (_id, text) => { writes.push(text); read.mockResolvedValue(piBox("later, no")); });
  spyOn(client, "paneSendKeys").mockImplementation(async (_id, keys, _socket, _guard, confirm) => {
    if (await confirm?.() === false) throw new client.HerdrError("cancelled", "the write was withdrawn");
    writes.push(...keys);
  });
  await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "later", payload: "later",
    delivery: "queue", queue_agent: "pi", agent_only: true });
  expect(writes).toEqual(["\u001b[200~later\u001b[201~"]);
  expect(frames.find((frame) => frame.type === "submit-result")).toMatchObject({ ok: false, code: "pasted_not_sent" });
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
      return { text: writes.length ? claudeShowing("\u001b[200~x\u001b[201~") : "" } as Awaited<ReturnType<typeof client.paneRead>>;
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

const directRoutes = ["queue", "immediate"] as const;

function checkHeld(route: "queue" | "immediate", result: Awaited<ReturnType<typeof deliver>>) {
  const { delivery, owner, frames } = result;
  if (route === "immediate") {
    expect(frames.find(frame => frame.type === "submit-result")).toMatchObject({ ok: false, code: "pending_target_changed" });
  } else {
    expect(delivery.pending.list(owner, "p")[0]).toMatchObject({ state: "held", error: { code: "pending_target_changed" } });
  }
}

// hc has no Pi report. Once herdr has named a session, losing its report stops the next write.
const losses = ["stable", "hc", "appears", "paste", "Enter", "snapshot only", "receipt", "receipt anchor"] as const;
unix.each(directRoutes.flatMap(route => losses.map(lost => [route, lost] as const)))(
  "Pi %s checks the session report at attach and receipt (%s)", async (route, lost) => {
    const f = await fixture();
    const report = f.pane.agent_session!;
    if (lost === "hc" || lost === "appears") f.pane.agent_session = null;
    if (lost === "snapshot only") {
      f.reportless = call => call === 1;
      f.besideRound();
    }
    f.wrote = write => {
      if (!write.startsWith("paste") || !lost.startsWith("receipt")) return;
      const after = f.lookups() + (lost === "receipt" ? 1 : 2);
      f.reportless = call => call === after;
    };
    const result = await deliver(f, route, step => {
      if (lost === "appears") f.pane.agent_session = report;
      if (lost === step || (lost === "snapshot only" && step === "paste")) f.pane.agent_session = null;
    });
    const atPaste = lost === "paste" || lost === "snapshot only";
    const atEnter = lost === "Enter" || lost.startsWith("receipt");
    expect(result.writes).toEqual(atPaste ? [] : atEnter ? ["paste:A"] : ["paste:A", "Enter:A"]);
    expect(result.attaches).toBe(atPaste || lost.startsWith("receipt") ? 1 : 2);
    if (atPaste) checkHeld(route, result);
    if (route === "queue" && atEnter) expect(result.delivery.pending.list(result.owner, "p")[0]?.state).toBe("uncertain");
  },
);

unix.each(["same", "report lost", "branch B"] as const)("Pi resends a held copy only to its pinned session (%s)", async change => {
  const f = await fixture();
  f.pane.agent_status = "idle";
  const writes: string[] = [];
  const { delivery, owner, frames, serialize, clients, page } = writer(writes, f.snapshot);
  const resume = crypto.randomUUID();
  owner.data.attached.set("p", { keepSize: false, receiptResumeId: resume });
  cleanup.push(piHandoff(f.path, { attach: async () => {}, write: enter => writes.push(`${enter ? "Enter" : "paste"}:${f.leaf()}`) }));
  const frame = { type: "submit", pane_id: "p", text: "FOLLOWUP", payload: "FOLLOWUP" } as const;
  await delivery.pendingFrames.submit(owner, { ...frame, id: 1, delivery: "hold" });
  const held = delivery.pending.list(owner, "p")[0];
  expect(held?.state).toBe("held");
  clients.delete(owner);
  delivery.closeConnection(owner);
  if (change === "report lost") f.pane.agent_session = null;
  if (change === "branch B") await f.select(f.b);
  const next = page(resume);
  delivery.attached(next, "p");
  await delivery.pendingFrames.submit(next, { ...frame, id: 2, delivery: "immediate", resend_id: held!.id, resend_generation: 0 });
  await serialize("p", () => {});
  expect(writes).toEqual(change === "same" ? ["paste:A", "Enter:A"] : []);
  expect(frames.find(reply => reply.type === "submit-result" && reply.id === 2))
    .toMatchObject(change === "same" ? { ok: true } : { ok: false, code: "pending_target_changed" });
});

/** One message through the real lane and hc handoff; `attach` runs at each write's attach with the step it is for. */
async function deliver(f: Awaited<ReturnType<typeof fixture>>, route: "queue" | "immediate",
  attach: (step: "paste" | "Enter") => void | Promise<void> = () => {}, snapshot = f.snapshot, queued = true, agentOnly = false) {
  const writes: string[] = [];
  const { delivery, owner, frames, serialize } = writer(writes, snapshot);
  let attaches = 0;
  cleanup.push(piHandoff(f.path, {
    attach: async () => { attaches++; await attach(writes.length ? "Enter" : "paste"); },
    write: enter => { writes.push(`${enter ? "Enter" : "paste"}:${f.leaf()}`); f.wrote(writes.at(-1)!); },
  }));
  if (route === "immediate") f.pane.agent_status = "idle";
  await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "FOLLOWUP", payload: "FOLLOWUP", delivery: route,
    ...(agentOnly ? { agent_only: true } : {}) });
  if (route === "queue") {
    if (queued) expect(delivery.pending.list(owner, "p")[0]?.state).toBe("queued");
    f.pane.agent_status = "idle";
    delivery.pending.status("p", "idle");
    delivery.drainPending("p");
  }
  await serialize("p", () => {});
  await serialize("p", () => {});
  return { writes, delivery, owner, frames, serialize, attaches };
}

// herdr reports the path as Pi wrote it; the lookup resolves the file it authorizes. Both name one session.
unix.each(directRoutes)("Pi %s sends to a session whose store is reached through a symlink", async route => {
  const f = await fixture(false, true);
  const { writes } = await deliver(f, route);
  expect(writes).toEqual(["paste:A", "Enter:A"]);
});

// Three lookups precede each write. The fourth after paste checks the receipt before Enter.
// The fourth after Enter only reads a receipt for a message already submitted.
const lookupsAfterAttach = (step: "paste" | "Enter") => step === "paste" ? [1, 2, 3, 4] : [1, 2, 3];

// A file put in the transcript's place while the last lookup read herdr's record is not the file the message was pinned to.
unix.each(directRoutes.flatMap(route => (["paste", "Enter"] as const).flatMap(step => lookupsAfterAttach(step).map(k => [route, step, k] as const))))(
  "Pi %s %s holds when the transcript is replaced at herdr record reread %d after attach", async (route, step, k) => {
    const f = await fixture();
    let armed = false, rereads = 0, written = 0, atReplace = -1;
    f.wrote = () => { written++; };
    f.reportRead = async phase => {
      if (!armed || phase !== "again" || ++rereads !== k) return;
      const copy = `${f.path}.copy`;
      copyFileSync(f.path, copy);
      renameSync(copy, f.path);
      atReplace = written;
    };
    const { writes } = await deliver(f, route, at => { if (at === step) armed = true; });
    // nothing is written once another file stands at the pinned path
    expect(writes.length).toBe(atReplace);
  },
);

// After the last lookup's reread of herdr's record, no write goes on: another Pi in front, a report required at submit that
// one read of that lookup missed, or a transcript emptied in place.
unix.each(directRoutes.flatMap(route => (["paste", "Enter"] as const).flatMap(step => (["another Pi in front", "required report gap", "transcript emptied"] as const)
  .flatMap(change => lookupsAfterAttach(step).map(k => [route, step, change, k] as const)))))(
  "Pi %s %s writes nothing after %s at lookup %d after attach", async (route, step, change, k) => {
    const f = await fixture();
    let armed = false, rereads = 0, written = 0, atChange = -1;
    f.wrote = () => { written++; };
    const agentAt = f.agentAt;
    let gap = -1;
    f.agentAt = call => call === gap ? { ...f.pane, agent_session: null } : agentAt(call);
    f.reportRead = async phase => {
      if (!armed || phase !== "start" || ++rereads !== k) return;
      atChange = written;
      // herdr's first read of this lookup misses the report; its reread before the branch proof sees it again
      if (change === "required report gap") gap = f.lookups();
    };
    const reread = f.lastRead;
    f.lastRead = () => {
      if (atChange >= 0 && change === "another Pi in front" && f.front[0]?.pid !== 41002) {
        f.front = [{ pid: 41002, name: "pi", argv: ["pi"] }];
        spyOn(client, "paneProcessInfo").mockResolvedValue({ pane_id: "p", shell_pid: 41000, foreground_processes: [...f.front] });
      }
      if (atChange >= 0 && change === "transcript emptied") truncateSync(f.path, 0);
      return reread();
    };
    const { writes } = await deliver(f, route, at => { if (at === step) armed = true; });
    expect(writes.length).toBe(atChange);
  },
);

// A report herdr gives only at the submission lookup's last read is evidence the message keeps: losing it later holds.
unix.each(directRoutes)(
  "Pi %s keeps a report first seen at the submission's last read", async route => {
    const f = await fixture();
    const report = f.pane.agent_session!;
    f.pane.agent_session = null;
    f.lastRead = () => ({ ...f.pane, agent_session: f.lookups() === 1 ? report : null });
    const { writes } = await deliver(f, route, undefined, f.snapshot, false);
    expect(writes).toEqual([]);
  },
);

// The last round reads herdr's record together with the Pi in front: a report lost or changed at a foreground read before
// that round is not missed by a record read that finished earlier. A change during the round itself is the window left
// (herdr cannot compare and write in one call), so no read inside it is asserted here.
unix.each(directRoutes.flatMap(route => (["paste", "Enter"] as const).flatMap(step => (["lost", "changed"] as const)
  .flatMap(change => [1, 2, 3, 4, 5].map(k => [route, step, change, k] as const)))))(
  "Pi %s %s writes nothing after its report is %s at foreground read %d after attach", async (route, step, change, k) => {
    const f = await fixture();
    let armed = false, reads = 0;
    f.after = async () => {
      if (!armed || ++reads !== k) return;
      f.pane.agent_session = change === "lost" ? null : { ...f.pane.agent_session!, value: `${f.path}.other` };
    };
    const result = await deliver(f, route, at => { if (at === step) armed = true; });
    expect(reads).toBeGreaterThanOrEqual(k);
    expect(result.writes).toEqual(step === "paste" ? [] : ["paste:A"]);
    expect(result.attaches).toBe(step === "paste" ? 1 : 2);
    if (step === "paste") checkHeld(route, result);
    else if (route === "queue") expect(result.delivery.pending.list(result.owner, "p")[0]?.state).toBe("uncertain");
  },
);

/** A message held without herdr's report, then sent by Send now or as a saved copy from a new page of the same browser. */
async function heldSend(f: Awaited<ReturnType<typeof fixture>>, how: "send now" | "resend", before: () => void = () => {},
  attach: (step: "paste" | "Enter") => void = () => {}, attempts = 1, between: () => void = () => {}, agentOnly = false) {
  f.pane.agent_status = "idle";
  const writes: string[] = [];
  const { delivery, owner, frames, serialize, clients, page } = writer(writes, f.snapshot);
  const resume = crypto.randomUUID();
  owner.data.attached.set("p", { keepSize: false, receiptResumeId: resume });
  cleanup.push(piHandoff(f.path, {
    attach: async () => { attach(writes.length ? "Enter" : "paste"); },
    write: enter => { writes.push(`${enter ? "Enter" : "paste"}:${f.leaf()}`); f.wrote(writes.at(-1)!); },
  }));
  const frame = { type: "submit", pane_id: "p", text: "FOLLOWUP", payload: "FOLLOWUP", ...(agentOnly ? { agent_only: true as const } : {}) } as const;
  await delivery.pendingFrames.submit(owner, { ...frame, id: 1, delivery: "hold" });
  const held = delivery.pending.list(owner, "p")[0];
  expect(held?.state).toBe("held");
  // a retry is a new Send now, or a saved copy's next generation (a generation's first reply is replayed)
  let next: typeof owner | undefined;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) between();
    if (how === "send now") {
      if (attempt === 0) before();
      await delivery.pendingFrames["pending-action"](owner, { type: "pending-action", id: 2 + attempt, pane_id: "p", pending_id: held!.id, action: "steer",
        ...(attempt > 0 ? { resend_generation: attempt } : {}) });
    } else {
      if (next === undefined) {
        clients.delete(owner);
        delivery.closeConnection(owner);
        next = page(resume);
        delivery.attached(next, "p");
        before();
      }
      await delivery.pendingFrames.submit(next, { ...frame, id: 2 + attempt, delivery: "immediate", resend_id: held!.id, resend_generation: attempt });
    }
    await serialize("p", () => {});
  }
  return { writes, frames };
}
const sendRoutes = ["queue", "immediate", "send now", "resend"] as const;

// herdr's report, once any read of this message's delivery saw it, must be there at every later read: none at submit,
// seen at the paste's checks, gone after the paste, and the Enter is withheld.
unix.each(sendRoutes)(
  "Pi %s withholds Enter once a report first seen during delivery is gone (symlinked store)", async route => {
    const f = await fixture(false, true);
    const report = f.pane.agent_session!;
    f.pane.agent_session = null;
    const attach = (step: "paste" | "Enter") => { if (step === "paste") f.pane.agent_session = report; };
    f.wrote = write => { if (write.startsWith("paste")) f.pane.agent_session = null; };
    const { writes } = route === "queue" || route === "immediate" ? await deliver(f, route, attach) : await heldSend(f, route, undefined, attach);
    expect(writes).toEqual(["paste:A"]);
  },
);

// A read that came before the report's first sighting is not judged by it: the send's own lookup missed it at its first
// read, the pane read after it names it, and the message goes.
unix.each(sendRoutes)(
  "Pi %s delivers when a report appears after its lookup's first read (symlinked store)", async route => {
    const f = await fixture(false, true);
    const report = f.pane.agent_session!;
    f.pane.agent_session = null;
    let first = 0;
    const agentAt = f.agentAt;
    f.agentAt = call => call === first ? { ...f.pane, agent_session: null } : agentAt(call);
    const appear = () => { first = f.lookups() + 1; f.pane.agent_session = report; };
    const { writes } = route === "queue" || route === "immediate"
      ? (appear(), await deliver(f, route))
      : await heldSend(f, route, appear);
    expect(writes).toEqual(["paste:A", "Enter:A"]);
  },
);

// --- herdr's report as evidence: every read timed, judged by one rule (EVIDENCE-DESIGN.md T2-T9) ---

// T2: the admission snapshot alone saw the report; a later lookup misses it at both reads.
unix.each(directRoutes.flatMap(route => [2, 3].map(k => [route, k] as const)))(
  "Pi %s holds when only the admission snapshot saw the report and lookup %d misses it", async (route, k) => {
    const f = await fixture();
    f.reportless = call => call === 1 || call === k;
    f.besideRound();
    const result = await deliver(f, route, undefined, f.snapshot, false);
    expect(result.writes).toEqual([]);
    checkHeld(route, result);
  },
);

// T2, ordered: the submission lookup's round asks after the admission snapshot answered with the report, and misses it.
unix.each(directRoutes)("Pi %s refuses at admission when the submission lookup's round misses a report the snapshot answered first", async route => {
  const f = await fixture();
  f.reportless = call => call === 1;
  const { writes, delivery, owner, frames } = await deliver(f, route, undefined, f.snapshot, false);
  expect(writes).toEqual([]);
  expect(frames.find(frame => frame.type === "submit-result")).toMatchObject({ ok: false, code: "pending_target_changed" });
  expect(delivery.pending.list(owner, "p")).toEqual([]);
});

// T3: a held copy whose only sighting was its snapshot; every read of the later send misses it.
unix.each(["send now", "resend"] as const)("Pi %s refuses a held copy whose only sighting was its snapshot", async how => {
  const f = await fixture();
  // the hold's own lookup and the send's: a later lookup that misses it too is no loss at all
  f.reportless = call => call <= 2;
  f.besideRound();
  const { writes } = await heldSend(f, how);
  expect(writes).toEqual([]);
});

// T4: a lookup first saw the report; the pane read right after the paste misses it; it is back by the receipt lookup.
unix.each(sendRoutes)(
  "Pi %s withholds Enter when the snapshot before Enter misses a report a lookup first saw", async route => {
    const f = await fixture();
    const report = f.pane.agent_session!;
    f.pane.agent_session = null;
    let armed = false, pasted = false, restored = false;
    f.agentAt = () => ({ ...f.pane, agent_session: armed ? report : null });
    f.lastRead = () => ({ ...f.pane, agent_session: armed ? report : null });
    const attach = (step: "paste" | "Enter") => { if (step === "paste") { armed = true; f.pane.agent_session = report; } };
    f.wrote = write => { if (write.startsWith("paste")) { pasted = true; f.pane.agent_session = null; } };
    f.reportRead = async phase => { if (phase === "start" && pasted && !restored) { restored = true; f.pane.agent_session = report; } };
    if (route === "queue" || route === "immediate") {
      const { writes, delivery, owner } = await deliver(f, route, attach);
      expect(writes).toEqual(["paste:A"]);
      if (route === "queue") expect(delivery.pending.list(owner, "p")[0]?.state).toBe("uncertain");
    } else expect((await heldSend(f, route, undefined, attach)).writes).toEqual(["paste:A"]);
  },
);

// T5: agent-only sends read the pane again in front of each write; that read counts as one of herdr's report.
unix.each(directRoutes.flatMap(route => (["names another file", "shows a report no lookup sees, then none"] as const)
  .flatMap(change => [1, 2, 3].map(k => [route, change, k] as const))))(
  "Pi agent-only %s writes nothing after the foreground snapshot %s (snapshot %d after the paste's attach)", async (route, change, k) => {
    const f = await fixture();
    const report = f.pane.agent_session!;
    if (change !== "names another file") f.pane.agent_session = null;
    let armed = false, shots = 0, written = 0, atChange: number | null = null;
    f.wrote = () => { written++; };
    const snapshot = async () => {
      const shot = await f.snapshot();
      if (!armed || ++shots !== k) return shot;
      atChange = written;
      const shown = change === "names another file" ? { ...report, value: `${f.path}.other` } : report;
      return { ...shot, panes: [{ ...f.pane, agent_session: shown }] } as SessionSnapshot;
    };
    const { writes } = await deliver(f, route, step => { if (step === "paste") armed = true; }, snapshot, true, true);
    if (atChange === null) expect(writes).toEqual(["paste:A", "Enter:A"]);
    else expect(writes.length).toBe(atChange);
  },
);

// T6: a refused saved-copy generation saw the report; the next generation still requires it, and delivers once it is back.
unix.each(["still gone", "back"] as const)("Pi resend keeps what a refused generation saw (%s)", async after => {
  const f = await fixture();
  const report = f.pane.agent_session!;
  f.pane.agent_session = null;
  const agentAt = f.agentAt, lastRead = f.lastRead;
  let gen0 = 0;
  const { writes, replies } = await resendHeld(f, () => {
    gen0 = f.lookups() + 1;
    f.agentAt = call => call === gen0 ? { ...f.pane, agent_session: report } : agentAt(call);
    f.lastRead = () => f.lookups() === gen0 ? { ...f.pane, agent_session: report } : lastRead();
  }, f.snapshot, 2, () => { if (after === "back") f.pane.agent_session = report; });
  if (after === "still gone") {
    expect(writes).toEqual([]);
    expect(replies.map(reply => reply.code)).toEqual(["pending_target_changed", "pending_target_changed"]);
  } else expect(writes).toEqual(["paste:A", "Enter:A"]);
});

// T7: a pinned message's lookup saw the report and lost it at its round, so it confirmed nothing; what it saw stays.
unix.each((["send now", "resend"] as const).flatMap(how => (["still gone", "back"] as const).map(after => [how, after] as const)))(
  "Pi %s keeps a failed lookup's sighting (%s)", async (how, after) => {
    const f = await fixture();
    const report = f.pane.agent_session!;
    f.pane.agent_session = null;
    let first = 0;
    const agentAt = f.agentAt;
    f.agentAt = call => call === first ? { ...f.pane, agent_session: report } : agentAt(call);
    const { writes } = await heldSend(f, how, () => { first = f.lookups() + 1; }, undefined, 2,
      () => { if (after === "back") f.pane.agent_session = report; });
    expect(writes).toEqual(after === "still gone" ? [] : ["paste:A", "Enter:A"]);
  },
);

// T8: a first message's creation snapshot and its submission lookup, ordered in time, are judged against each other.
unix.each(["lookup saw, snapshot missed", "snapshot saw, round missed", "stable"] as const)(
  "First Pi message holds when its creation snapshot and submission lookup disagree in time (%s)", async change => {
    const f = await fixture();
    f.pane.agent_status = "idle";
    const writes: string[] = [];
    const looked = Promise.withResolvers<void>(), answered = Promise.withResolvers<void>();
    f.looked = call => { if (call === 1) looked.resolve(); };
    let shots = 0;
    const snapshot = async () => {
      const first = ++shots === 1;
      const shot = await f.snapshot();
      if (first) queueMicrotask(() => answered.resolve());
      return first && change === "lookup saw, snapshot missed" ? { ...shot, panes: [{ ...f.pane, agent_session: null }] } as SessionSnapshot : shot;
    };
    if (change === "snapshot saw, round missed") {
      // lookup 1 reads no report at all, and asks for its round only once the creation snapshot (which names it) has answered
      f.agentAt = call => call === 1 ? { ...f.pane, agent_session: null } : { ...f.pane };
      f.lastRead = () => f.lookups() === 1 ? { ...f.pane, agent_session: null } : { ...f.pane };
      let waited = false;
      f.after = async () => { if (!waited && f.lookups() === 1) { waited = true; await answered.promise; } };
    }
    const { delivery, owner, serialize, block } = writer(writes, snapshot);
    cleanup.push(piHandoff(f.path, { attach: async () => {}, write: enter => writes.push(`${enter ? "Enter" : "paste"}:${f.leaf()}`) }));
    // the creation snapshot is asked for only once the submission lookup has answered
    if (change === "lookup saw, snapshot missed") block(looked.promise);
    await delivery.queueFirstMessage("p", "FIRST", "pi", owner.data.connectionId, 41001);
    delivery.pending.status("p", "idle");
    delivery.drainPending("p");
    await serialize("p", () => {});
    await serialize("p", () => {});
    if (change === "stable") expect(writes).toEqual(["paste:A", "Enter:A"]);
    else {
      expect(writes).toEqual([]);
      expect(delivery.pending.list(FIRST_MESSAGE_OWNER, "p")[0]).toMatchObject({ state: "held", error: { code: "pending_target_changed" } });
    }
  },
);

// T9: a write check tells each herdr record as it arrives and when its round asked, also when the round then fails, and
// names the file as Pi wrote it (on a store reached through a symlink, not the resolved path).
unix.each(["holds", "fails"] as const)("a Pi write check tells its records and its round, and names the file as written (round %s)", async round => {
  const f = await fixture(false, true);
  if (round === "fails") f.lastRead = () => ({ ...f.pane, agent_session: { ...f.pane.agent_session!, value: `${f.path}.other` } });
  const told: unknown[] = [];
  let rounds = 0;
  const found = await pi.piTranscriptPath("p", undefined, { confirmExtensionSession: true, requireBranch: true,
    onAgent: agent => { told.push(agent); }, onRound: () => { rounds++; } } as Parameters<typeof pi.piTranscriptPath>[2]);
  expect([told.length, rounds]).toEqual([2, 1]);
  if (round === "fails") expect(found).toBeNull();
  else {
    expect(found).toMatchObject({ named: f.path });
    expect(found && "path" in found ? found.path : null).not.toBe(f.path);
  }
});

// --- round 8 plumbing: when reads are stamped, whether they reach the pin, and old reads never judged again ---

const refusals = (frames: ServerMessage[]) => frames.filter((frame): frame is Extract<ServerMessage, { type: "submit-result" | "pending-result" }> =>
  frame.type === "submit-result" || frame.type === "pending-result").map(frame => frame.ok ? "ok" : frame.code);

// P1: herdr answers the delivery snapshot with the report, which is lost while that snapshot's status projection still runs
// (omo discovery); the submission lookup's round, asked after herdr's answer, misses it. The snapshot counts from herdr's answer.
unix.each(directRoutes)("Pi %s holds when the report is lost after herdr answered the snapshot, before its projection resolved", async route => {
  const f = await fixture();
  const report = f.pane.agent_session!;
  f.pane.agent_session = null;
  const agentAt = f.agentAt, done = Promise.withResolvers<void>();
  f.agentAt = call => { const record = agentAt(call); if (call === 1) f.pane.agent_session = report; return record; };
  f.looked = call => { if (call === 1) { f.pane.agent_session = report; done.resolve(); } };
  let shots = 0;
  const projected = () => ++shots > 1 ? f.snapshot() : readOmoSnapshot(f.snapshot,
    { refresh: async () => { f.pane.agent_session = null; await done.promise; }, apply: (shot: SessionSnapshot) => shot } as never);
  const { writes, frames } = await deliver(f, route, undefined, projected, false);
  expect(writes).toEqual([]);
  expect(refusals(frames)).toEqual(["pending_target_changed"]);
});

// P1 control: a report that appears while herdr answers the snapshot, after the lookup's reads that missed it, is no loss.
unix.each(directRoutes)("Pi %s delivers when the report appears by herdr's answer to the snapshot, after a lookup missed it", async route => {
  const f = await fixture();
  const report = f.pane.agent_session!;
  f.pane.agent_session = null;
  const done = Promise.withResolvers<void>();
  f.looked = call => { if (call === 1) { f.pane.agent_session = report; done.resolve(); } };
  let shots = 0;
  const projected = () => ++shots > 1 ? f.snapshot()
    : readOmoSnapshot(async () => { await done.promise; return f.snapshot(); }, { refresh: async () => {}, apply: (shot: SessionSnapshot) => shot } as never);
  const { writes } = await deliver(f, route, undefined, projected, false);
  expect(writes).toEqual(["paste:A", "Enter:A"]);
});

// P2: a generation refused before its pin was checked still leaves what its reads saw on the held message's pin.
unix.each((["send now", "resend"] as const).flatMap(how => (["process birth unreadable", "agent not ready", "label missing", "agent blocked"] as const)
  .map(why => [how, why] as const)))("Pi %s keeps the report an early-refused generation saw (%s)", async (how, why) => {
  const f = await fixture();
  const report = f.pane.agent_session!;
  f.pane.agent_session = null;
  let first = 0, refusing = false;
  const looked = Promise.withResolvers<void>();
  f.looked = call => { if (call === first) looked.resolve(); };
  const snapshot = f.snapshot;
  f.snapshot = async () => {
    if (!refusing) return snapshot();
    await looked.promise;
    if (why === "process birth unreadable") spyOn(birth, "processStartedAtAsync").mockResolvedValue(null);
    if (why === "agent not ready") spyOn(client, "paneProcessInfo").mockResolvedValue({ pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "node", argv: ["node"] }] });
    const pane = { ...f.pane, agent_session: why === "label missing" || why === "agent blocked" ? null : report,
      ...(why === "agent blocked" ? { agent_status: "blocked" as const } : {}) };
    return { ...await snapshot(), panes: [pane] } as SessionSnapshot;
  };
  const agentAt = f.agentAt;
  f.agentAt = call => call !== first ? agentAt(call) : { ...f.pane, agent_session: report, ...(why === "label missing" ? { agent: null } : {}) };
  f.lastRead = () => ({ ...f.pane, agent_session: f.lookups() === first && why !== "agent blocked" ? report : null });
  const { writes } = await heldSend(f, how, () => { refusing = true; first = f.lookups() + 1; }, undefined, 2, () => {
    refusing = false;
    spyOn(birth, "processStartedAtAsync").mockResolvedValue(1000);
    spyOn(client, "paneProcessInfo").mockResolvedValue({ pane_id: "p", shell_pid: 41000, foreground_processes: [...f.front] });
  }, true);
  expect(writes).toEqual([]);
});

// P3: every launch snapshot of a first message is judged, the one that binds it too, also while the process birth is unreadable.
unix.each(([2, 3, 4, 5] as const).flatMap(k => (["names another file", "misses the report", "misses it, birth unreadable"] as const).map(change => [k, change] as const)))(
  "First Pi message writes nothing after launch snapshot %d %s", async (k, change) => {
    const f = await fixture();
    f.pane.agent_status = "idle";
    const writes: string[] = [];
    let shots = 0, atChange: number | null = null;
    const snapshot = async () => {
      const shot = await f.snapshot();
      if (++shots === k) {
        atChange = writes.length;
        shot.panes[0]!.agent_session = change === "names another file" ? { ...f.pane.agent_session!, value: `${f.path}.other` } : null;
        if (change === "misses it, birth unreadable") spyOn(birth, "processStartedAtAsync").mockResolvedValue(null);
      } else if (shots === k + 1) spyOn(birth, "processStartedAtAsync").mockResolvedValue(1000);
      return shot;
    };
    const { delivery, owner, serialize } = writer(writes, snapshot);
    cleanup.push(piHandoff(f.path, { attach: async () => {}, write: enter => writes.push(`${enter ? "Enter" : "paste"}:${f.leaf()}`) }));
    await delivery.queueFirstMessage("p", "FIRST", "pi", owner.data.connectionId, 41001);
    delivery.pending.status("p", "idle");
    delivery.drainPending("p");
    await serialize("p", () => {});
    await serialize("p", () => {});
    expect(writes.length).toBe(atChange ?? 2);
  },
);

// P5: a launch snapshot that holds the first message teaches it nothing: a Send now once Pi's own file is back delivers.
unix("First Pi message keeps no session from a launch snapshot naming another file, and sends once Pi's file is back", async () => {
  const f = await fixture();
  f.pane.agent_status = "idle";
  const report = f.pane.agent_session!;
  f.pane.agent_session = null;
  const writes: string[] = [];
  let shots = 0;
  const snapshot = async () => {
    const shot = await f.snapshot();
    if (++shots === 2) shot.panes[0]!.agent_session = { ...report, value: `${f.path}.other` };
    return shot;
  };
  const { delivery, owner, serialize } = writer(writes, snapshot);
  cleanup.push(piHandoff(f.path, { attach: async () => {}, write: enter => writes.push(`${enter ? "Enter" : "paste"}:${f.leaf()}`) }));
  const first = await delivery.queueFirstMessage("p", "FIRST", "pi", owner.data.connectionId, 41001);
  delivery.pending.status("p", "idle");
  delivery.drainPending("p");
  await serialize("p", () => {});
  await serialize("p", () => {});
  const held = delivery.pending.get(FIRST_MESSAGE_OWNER, "p", first.id)!;
  expect([held.message.state, held.identity.session ?? null]).toEqual(["held", null]);
  f.pane.agent_session = report;
  await delivery.pendingFrames["pending-action"](owner, { type: "pending-action", id: 2, pane_id: "p", pending_id: first.id, action: "steer" });
  await serialize("p", () => {});
  expect(writes).toEqual(["paste:A", "Enter:A"]);
});

// P4: a read is judged once. A message held by a miss after its admission snapshot saw the report sends once the report is back.
unix.each(["lookups miss", "lookups and snapshots miss"] as const)("Pi queue Send now delivers once the report is back after the drain's %s", async miss => {
  const f = await fixture();
  // the admission (lookup 1, its snapshot) sees the report; the drain's reads do not
  f.reportless = call => call >= 2;
  let recovered = false;
  // the drain runs once the pane is idle; the admission read the pane while it worked
  const snapshot = async () => {
    const shot = await f.snapshot();
    const missing = !recovered && miss !== "lookups miss" && f.pane.agent_status === "idle";
    return missing ? { ...shot, panes: [{ ...f.pane, agent_session: null }] } as SessionSnapshot : shot;
  };
  const { writes, delivery, owner, frames, serialize } = await deliver(f, "queue", undefined, snapshot);
  const held = delivery.pending.list(owner, "p")[0]!;
  expect([writes, held.state]).toEqual([[], "held"]);
  recovered = true;
  f.reportless = () => false;
  for (const generation of [0, 1, 2]) {
    if (writes.length) break;
    await delivery.pendingFrames["pending-action"](owner, { type: "pending-action", id: 2 + generation, pane_id: "p", pending_id: held.id, action: "steer", resend_generation: generation });
    await serialize("p", () => {});
  }
  expect([writes, refusals(frames).at(-1)]).toEqual([["paste:A", "Enter:A"], "ok"]);
});

// P4: held while reported; the first send's lookups miss it; the next, with the report back, delivers (a resend from a new
// page, whose admission snapshot is fresh, is the control).
unix.each(["send now", "resend"] as const)("Pi %s delivers a message held while reported once the report is back after a send's lookups missed it", async how => {
  const f = await fixture();
  let first = 0;
  f.reportless = call => call === first;
  const { writes } = await heldSend(f, how, () => { first = f.lookups() + 1; }, undefined, 3, () => { first = 0; });
  expect(writes).toEqual(["paste:A", "Enter:A"]);
});

// --- round 9: every read reaches the shared pin as it is answered; a loss any send finds holds every send under way ---

const sendHows = ["send now", "resend"] as const;

// Q1: an early-refused generation's lookup, still running, already saw the report: that sighting counts for the next
// generation at once, and the loss the next one reads holds it.
unix.each(sendHows.flatMap(how => (["first", "round"] as const).flatMap(read => (["after the retry", "during the retry, A back", "A restored"] as const)
  .map(timing => [how, read, timing] as const))))("Pi %s: a refused generation's lookup that saw the report at its %s read counts at once (%s)", async (how, read, timing) => {
  const f = await fixture();
  const report = f.pane.agent_session!;
  f.pane.agent_session = null;
  let first = 0, gen = -1, waited = false, shots = 0, fronts = 0, toldA = false, atStall = false;
  const stalled = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), finished = Promise.withResolvers<void>();
  const ready = () => { if (toldA && atStall) stalled.resolve(); };
  const agentAt = f.agentAt, lastRead = f.lastRead;
  f.agentAt = call => call === first ? { ...f.pane, agent_session: read === "first" ? report : null } : agentAt(call);
  f.lastRead = call => call === first ? { ...f.pane, agent_session: read === "round" ? report : null } : lastRead(call);
  f.told = (call, agent) => { if (call === first && agent.agent_session) { toldA = true; ready(); } };
  f.after = async call => {
    if (call !== first || ++fronts !== (read === "first" ? 1 : 2)) return;
    atStall = true;
    ready();
    await release.promise;
  };
  f.looked = call => { if (call === first) finished.resolve(); };
  const snapshot = f.snapshot;
  f.snapshot = async () => {
    if (gen === 0 && !waited) {
      waited = true;
      await stalled.promise;
      spyOn(birth, "processStartedAtAsync").mockResolvedValue(null);
    }
    if (gen === 1 && ++shots === 2 && timing === "during the retry, A back") {
      f.pane.agent_session = report;
      release.resolve();
      await finished.promise;
    }
    return snapshot();
  };
  const { writes } = await heldSend(f, how, () => { gen = 0; first = f.lookups() + 1; }, undefined, 2, () => {
    gen = 1;
    if (timing === "A restored") f.pane.agent_session = report;
    spyOn(birth, "processStartedAtAsync").mockResolvedValue(1000);
  });
  release.resolve();
  await finished.promise;
  expect(writes).toEqual(timing === "A restored" ? ["paste:A", "Enter:A"] : []);
});

// Q2: a send of the held message waiting for the pane's lane is registered with its pin from its arrival: what its lookup
// reads counts for the send under way.
unix.each(sendHows.flatMap(how => (["second sees A", "second sees A, then loses it", "all silent", "appears and stays"] as const).map(mode => [how, mode] as const)))(
  "Pi %s: a concurrent send's lookup counts for the send under way (%s)", async (how, mode) => {
    const f = await fixture();
    f.pane.agent_status = "idle";
    const report = f.pane.agent_session!;
    f.pane.agent_session = null;
    let restored = false, armed = false, appeared = false;
    const atSnapshot = Promise.withResolvers<void>(), secondDone = Promise.withResolvers<void>();
    const shows = (present: boolean) => ({ ...f.pane, agent_session: present ? report : null });
    // the second send's lookup (3) sees the report; once it appeared to stay, every later read sees it too
    f.agentAt = call => {
      if (call === 3 && mode === "appears and stays") appeared = true;
      return shows(call === 3 ? mode !== "all silent" : restored || appeared);
    };
    f.lastRead = call => shows(call === 3 ? mode === "second sees A" || mode === "appears and stays" : restored || appeared);
    f.looked = call => { if (call === 3) secondDone.resolve(); };
    const snapshot = async () => {
      if (armed) {
        armed = false;
        atSnapshot.resolve();
        await secondDone.promise;
        restored = mode === "appears and stays";
        f.pane.agent_session = restored ? report : null;
      }
      return f.snapshot();
    };
    const writes: string[] = [];
    const { delivery, owner, serialize, clients, page } = writer(writes, snapshot);
    const resume = crypto.randomUUID();
    owner.data.attached.set("p", { keepSize: false, receiptResumeId: resume });
    cleanup.push(piHandoff(f.path, { attach: async () => {}, write: enter => writes.push(`${enter ? "Enter" : "paste"}:${f.leaf()}`) }));
    const frame = { type: "submit", pane_id: "p", text: "FOLLOWUP", payload: "FOLLOWUP" } as const;
    await delivery.pendingFrames.submit(owner, { ...frame, id: 1, delivery: "hold" });
    const held = delivery.pending.list(owner, "p")[0]!;
    expect(held.state).toBe("held");
    let next = owner;
    if (how === "resend") {
      clients.delete(owner);
      delivery.closeConnection(owner);
      next = page(resume);
      delivery.attached(next, "p");
    }
    const send = (generation: number) => how === "resend"
      ? delivery.pendingFrames.submit(next, { ...frame, id: 2 + generation, delivery: "immediate", resend_id: held.id, resend_generation: generation })
      : delivery.pendingFrames["pending-action"](owner, { type: "pending-action", id: 2 + generation, pane_id: "p", pending_id: held.id, action: "steer", resend_generation: generation });
    // the first send's first pane read waits for the second send's lookup (lookup 3; the hold's is 1, the first send's 2)
    armed = true;
    const firstSend = send(0);
    await atSnapshot.promise;
    await Promise.all([firstSend, send(1)]);
    await serialize("p", () => {});
    expect(writes).toEqual(mode === "all silent" || mode === "appears and stays" ? ["paste:A", "Enter:A"] : []);
  },
);

// Q3: a snapshot's report is kept before anything after it can refuse the send (its foreground read failing).
unix.each(sendHows.flatMap(how => (["pane_not_found", "connect_failed", "no report", "report back"] as const).map(issue => [how, issue] as const)))(
  "Pi %s keeps a snapshot's report when the send then fails reading the foreground (%s)", async (how, issue) => {
    const f = await fixture();
    const report = f.pane.agent_session!;
    f.pane.agent_session = null;
    let gen = -1, first = 0, once = false;
    const done = Promise.withResolvers<void>();
    f.looked = call => { if (call === first) done.resolve(); };
    const snapshot = f.snapshot;
    f.snapshot = async () => {
      if (gen !== 0 || once) return snapshot();
      once = true;
      await done.promise;
      const shot = await snapshot();
      if (issue !== "no report") shot.panes[0]!.agent_session = { ...report };
      const code = issue === "connect_failed" ? issue : "pane_not_found";
      spyOn(client, "paneProcessInfo").mockImplementationOnce(async () => { throw new client.HerdrError(code, "transient read error"); });
      return shot;
    };
    const { writes } = await heldSend(f, how, () => { gen = 0; first = f.lookups() + 1; }, undefined, 2, () => {
      gen = 1;
      if (issue === "report back") f.pane.agent_session = report;
    });
    expect(writes).toEqual(issue === "no report" || issue === "report back" ? ["paste:A", "Enter:A"] : []);
  },
);

// Q3: a launch snapshot that names Pi's file while the shell is back in front is kept before the launch counts as ended.
unix.each(([2, 3] as const).flatMap(k => (["shell back", "shell back without A", "shell back, A on Send now"] as const).map(shift => [k, shift] as const)))(
  "First Pi message keeps launch snapshot %d's report before it counts the launch ended (%s)", async (k, shift) => {
    const f = await fixture();
    f.pane.agent_status = "idle";
    const report = f.pane.agent_session!;
    f.pane.agent_session = null;
    let shots = 0;
    const snapshot = async () => {
      const shot = await f.snapshot();
      const change = ++shots === k;
      spyOn(client, "paneProcessInfo").mockResolvedValue({ pane_id: "p", shell_pid: 41000,
        foreground_processes: change ? [{ pid: 41000, name: "bash", argv: ["bash"] }] : [...f.front] });
      if (change && shift !== "shell back without A") shot.panes[0]!.agent_session = { ...report };
      return shot;
    };
    const writes: string[] = [];
    const { delivery, owner, serialize } = writer(writes, snapshot);
    cleanup.push(piHandoff(f.path, { attach: async () => {}, write: enter => writes.push(`${enter ? "Enter" : "paste"}:${f.leaf()}`) }));
    const first = await delivery.queueFirstMessage("p", "FIRST", "pi", owner.data.connectionId, 41001);
    delivery.pending.status("p", "idle");
    delivery.drainPending("p");
    await serialize("p", () => {});
    await serialize("p", () => {});
    expect([writes, delivery.pending.get(FIRST_MESSAGE_OWNER, "p", first.id)?.message.state]).toEqual([[], "held"]);
    if (shift === "shell back, A on Send now") f.pane.agent_session = report;
    await delivery.pendingFrames["pending-action"](owner, { type: "pending-action", id: 2, pane_id: "p", pending_id: first.id, action: "steer" });
    await serialize("p", () => {});
    expect(writes).toEqual(shift === "shell back" ? [] : ["paste:A", "Enter:A"]);
  },
);

// Q4: an unreadable process birth leaves process continuity open, never another terminal or agent.
unix.each(([2, 3] as const).flatMap(k => (["another terminal", "another agent", "nothing else"] as const).map(shift => [k, shift] as const)))(
  "First Pi message holds when launch snapshot %d, its birth unreadable, shows %s", async (k, shift) => {
    const f = await fixture();
    f.pane.agent_status = "idle";
    f.pane.agent_session = null;
    let shots = 0;
    const snapshot = async () => {
      const shot = await f.snapshot();
      const pane = shot.panes[0]!;
      const change = ++shots === k;
      spyOn(birth, "processStartedAtAsync").mockResolvedValue(change ? null : 1000);
      spyOn(client, "paneProcessInfo").mockResolvedValue({ pane_id: "p", shell_pid: 41000,
        foreground_processes: change && shift === "another agent" ? [{ pid: 41001, name: "gjc", argv: ["gjc"] }] : [...f.front] });
      if (change && shift === "another terminal") pane.terminal_id = "q";
      if (change && shift === "another agent") pane.agent = "gjc";
      return shot;
    };
    const writes: string[] = [];
    const { delivery, owner, serialize } = writer(writes, snapshot);
    cleanup.push(piHandoff(f.path, { attach: async () => {}, write: enter => writes.push(`${enter ? "Enter" : "paste"}:${f.leaf()}`) }));
    const first = await delivery.queueFirstMessage("p", "FIRST", "pi", owner.data.connectionId, 41001);
    delivery.pending.status("p", "idle");
    delivery.drainPending("p");
    await serialize("p", () => {});
    await serialize("p", () => {});
    if (shift === "nothing else") expect(writes).toEqual(["paste:A", "Enter:A"]);
    else expect([writes, delivery.pending.get(FIRST_MESSAGE_OWNER, "p", first.id)?.message.state]).toEqual([[], "held"]);
  },
);

// --- final: a loss on the shared pin holds the sends under way, never one arriving after it ---

// Another send of the held message reads the report lost while a write is under way (as its attach opens); a send arriving
// after that loss, with the report there, delivers. (The synchronous gate itself: target-guard.test.ts.)
async function lossDuringWrite(how: (typeof sendHows)[number]) {
  const step = "paste";
  const f = await fixture();
  f.pane.agent_status = "idle";
  const writes: string[] = [];
  const { delivery, owner, serialize, clients, page } = writer(writes, f.snapshot);
  const resume = crypto.randomUUID();
  owner.data.attached.set("p", { keepSize: false, receiptResumeId: resume });
  let lossCall = 0, armed = false, other: Promise<unknown> | undefined;
  const told = Promise.withResolvers<void>(), lossDone = Promise.withResolvers<void>();
  const agentAt = f.agentAt, lastRead = f.lastRead;
  f.agentAt = call => call === lossCall ? { ...f.pane, agent_session: null } : agentAt(call);
  f.lastRead = call => call === lossCall ? { ...f.pane, agent_session: null } : lastRead(call);
  f.told = call => { if (call === lossCall) told.resolve(); };
  f.looked = call => { if (call === lossCall) lossDone.resolve(); };
  const frame = { type: "submit", pane_id: "p", text: "FOLLOWUP", payload: "FOLLOWUP" } as const;
  await delivery.pendingFrames.submit(owner, { ...frame, id: 1, delivery: "hold" });
  const held = delivery.pending.list(owner, "p")[0]!;
  expect(held.state).toBe("held");
  let next = owner;
  if (how === "resend") {
    clients.delete(owner);
    delivery.closeConnection(owner);
    next = page(resume);
    delivery.attached(next, "p");
  }
  const send = (generation: number) => how === "resend"
    ? delivery.pendingFrames.submit(next, { ...frame, id: 2 + generation, delivery: "immediate", resend_id: held.id, resend_generation: generation })
    : delivery.pendingFrames["pending-action"](owner, { type: "pending-action", id: 2 + generation, pane_id: "p", pending_id: held.id, action: "steer", resend_generation: generation });
  cleanup.push(piHandoff(f.path, {
    opening: async () => {
      if (!armed || (writes.length ? "Enter" : "paste") !== step) return;
      armed = false;
      // the other send's lookup, registered with the held pin as it arrives, reads no report
      lossCall = f.lookups() + 1;
      other = send(1);
      await told.promise;
    },
    attach: async () => {},
    write: enter => writes.push(`${enter ? "Enter" : "paste"}:${f.leaf()}`),
  }));
  armed = true;
  await send(0);
  await other;
  await serialize("p", () => {});
  const held2 = writes.length;
  // the loss is over (the other send's lookup, both its reads, finished) before the next send arrives
  await lossDone.promise;
  await send(2);
  await serialize("p", () => {});
  return { held: held2, writes };
}
unix.each(sendHows)("Pi %s: a send arriving after another send recorded a loss delivers", async how => {
  const { held, writes } = await lossDuringWrite(how);
  expect([held, writes]).toEqual([0, ["paste:A", "Enter:A"]]);
});

// herdr's report of the extension's own file may appear during a lookup; one naming another file holds.
unix.each(directRoutes.flatMap(route => (["same file", "another file"] as const).map(named => [route, named] as const)))(
  "Pi %s takes herdr's report appearing during the last lookup only for the same file (%s)", async (route, named) => {
    const f = await fixture();
    const report = { ...f.pane.agent_session!, ...(named === "another file" ? { value: `${f.path}.other` } : {}) };
    f.pane.agent_session = null;
    let armed = false;
    f.reportRead = async phase => { if (armed && phase === "again") { armed = false; f.pane.agent_session = report; } };
    const { writes } = await deliver(f, route, at => { if (at === "paste") armed = true; });
    expect(writes).toEqual(named === "same file" ? ["paste:A", "Enter:A"] : []);
  },
);

// The branch proof is the last await before a write: a switch to B during any later read of herdr's report never lands on B.
unix.each(directRoutes.flatMap(route => (["paste", "Enter"] as const).flatMap(step => [1, 2, 3, 4, 5, 6].map(k => [route, step, k] as const))))(
  "Pi %s %s: a branch switch at herdr report read %d after attach writes nothing to B", async (route, step, k) => {
    const f = await fixture();
    let armed = false, reads = 0;
    f.reportRead = async () => { if (armed && ++reads === k) { armed = false; await f.select(f.b); } };
    const { writes } = await deliver(f, route, at => { if (at === step) armed = true; });
    expect(writes.filter(write => write.endsWith(":B"))).toEqual([]);
    expect(writes.slice(0, step === "paste" ? 0 : 1)).toEqual(step === "paste" ? [] : ["paste:A"]);
  },
);

// One rule for herdr's report, whichever capture saw it: its last read must name the pinned file, in the pinned terminal.
unix.each(directRoutes.flatMap(route => (["other session", "other terminal", "snapshot only, lookup omits", "snapshot names another file"] as const)
  .map(change => [route, change] as const)))("Pi %s holds when herdr's report disagrees with the pin (%s)", async (route, change) => {
  const f = await fixture();
  const other = { ...f.pane.agent_session!, value: `${f.path}.other` };
  // the snapshot the message is pinned from saw the report beside the submission's own agent.get, which omits it
  if (change === "snapshot only, lookup omits") {
    f.reportless = call => call === 1;
    f.besideRound();
  }
  // agent.get never names a report while the snapshot names another file than the extension's: held from the start
  if (change === "snapshot names another file") {
    f.pane.agent_session = other;
    f.reportless = () => true;
  }
  const { writes } = await deliver(f, route, step => {
    if (step !== "Enter") return;
    if (change === "other session") f.lastRead = () => ({ ...f.pane, agent_session: other });
    if (change === "other terminal") f.lastRead = () => ({ ...f.pane, terminal_id: "q" });
    if (change === "snapshot only, lookup omits") f.reportless = () => true;
  }, f.snapshot, change !== "snapshot names another file");
  expect(writes).toEqual(change === "snapshot names another file" ? [] : ["paste:A"]);
});

// A snapshot that never names the report agent.get named is a read of herdr's report that lost it: held from the start.
unix.each(directRoutes)("Pi %s refuses at admission when the snapshot misses a report agent.get named before it", async route => {
  const f = await fixture();
  const snapshot = async () => ({ ...await f.snapshot(), panes: [{ ...f.pane, agent_session: null }] }) as SessionSnapshot;
  const { writes, delivery, owner, frames } = await deliver(f, route, undefined, snapshot, false);
  expect(writes).toEqual([]);
  expect(frames.find(frame => frame.type === "submit-result")).toMatchObject({ ok: false, code: "pending_target_changed" });
  expect(delivery.pending.list(owner, "p")).toEqual([]);
});

// A receipt lookup after the paste that cannot confirm the pinned target, whatever the reason, withholds Enter.
unix.each(directRoutes.flatMap(route => (["other session", "other agent", "agent.get failed", "no report, no branch"] as const)
  .map(change => [route, change] as const)))("Pi %s withholds Enter when a receipt lookup fails (%s)", async (route, change) => {
  const f = await fixture();
  let receipt = 0;
  const agentAt = f.agentAt;
  f.agentAt = call => {
    if (call !== receipt) return agentAt(call);
    if (change === "other session") return { ...f.pane, agent_session: { ...f.pane.agent_session!, value: `${f.path}.other` } };
    if (change === "other agent") return { ...f.pane, agent: "bash" };
    if (change === "agent.get failed") return null;
    f.missing();
    return { ...f.pane, agent_session: null };
  };
  f.looked = call => { if (call === receipt) f.missing(false); };
  // the first lookup after the paste is the receipt's
  f.wrote = write => { if (write.startsWith("paste")) receipt = f.lookups() + 1; };
  const { writes, delivery, owner } = await deliver(f, route);
  expect(receipt).toBeGreaterThan(0);
  expect(writes).toEqual(["paste:A"]);
  if (route === "queue") expect(delivery.pending.list(owner, "p")[0]?.state).toBe("uncertain");
});

/** A held message's saved copy, sent again from a new page of the same browser after `change`. */
async function resendHeld(f: Awaited<ReturnType<typeof fixture>>, change: () => void | Promise<void>, snapshot = f.snapshot, attempts = 1,
  between: () => void = () => {}) {
  f.pane.agent_status = "idle";
  const writes: string[] = [];
  const { delivery, owner, frames, serialize, clients, page } = writer(writes, snapshot);
  const resume = crypto.randomUUID();
  owner.data.attached.set("p", { keepSize: false, receiptResumeId: resume });
  cleanup.push(piHandoff(f.path, { attach: async () => {}, write: enter => writes.push(`${enter ? "Enter" : "paste"}:${f.leaf()}`) }));
  const frame = { type: "submit", pane_id: "p", text: "FOLLOWUP", payload: "FOLLOWUP" } as const;
  await delivery.pendingFrames.submit(owner, { ...frame, id: 1, delivery: "hold" });
  const held = delivery.pending.list(owner, "p")[0];
  expect(held?.state).toBe("held");
  clients.delete(owner);
  delivery.closeConnection(owner);
  await change();
  const next = page(resume);
  delivery.attached(next, "p");
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) between();
    await delivery.pendingFrames.submit(next, { ...frame, id: 2 + attempt, delivery: "immediate", resend_id: held!.id, resend_generation: attempt });
    await serialize("p", () => {});
  }
  const replies = frames.filter((reply): reply is Extract<ServerMessage, { type: "submit-result" }> => reply.type === "submit-result" && reply.id >= 2);
  return { writes, replies };
}

unix("Pi resend keeps report evidence captured at the resend, not only the held pin", async () => {
  const f = await fixture();
  f.pane.agent_session = null;
  const report = { agent: "pi", source: "herdr:pi", kind: "path", value: f.path };
  // only the resend's own agent.get sees the report; the snapshot never does, and the report is gone by the paste
  const snapshot = async () => ({ ...await f.snapshot(), panes: [{ ...f.pane, agent_session: null }] }) as SessionSnapshot;
  let resending = false;
  f.agentAt = () => ({ ...f.pane, agent_session: resending ? report : null });
  f.lastRead = () => ({ ...f.pane, agent_session: resending ? report : null });
  f.looked = () => { if (resending) resending = false; };
  const { writes, replies } = await resendHeld(f, () => { resending = true; }, snapshot);
  expect(writes).toEqual([]);
  expect(replies[0]).toMatchObject({ ok: false, code: "pending_target_changed" });
});

unix("Pi resend refuses a held copy once a shell replaced Pi in the pane (no herdr report)", async () => {
  const f = await fixture();
  f.pane.agent_session = null;
  const { writes, replies } = await resendHeld(f, () => {
    f.pane.agent = null;
    spyOn(client, "paneProcessInfo").mockResolvedValue({ pane_id: "p", shell_pid: 41000,
      foreground_processes: [{ pid: 41000, name: "bash", argv: ["bash"] }] });
  });
  expect(writes).toEqual([]);
  expect(replies[0]).toMatchObject({ ok: false, code: "pending_target_changed" });
});

unix("Pi resend that failed a report read before writing stays retryable", async () => {
  const f = await fixture();
  let failing = false;
  const { writes, replies } = await resendHeld(f, () => {
    failing = true;
    const lastRead = f.lastRead;
    f.lastRead = () => {
      if (!failing) return lastRead();
      failing = false;
      throw new client.HerdrError("timeout", "herdr did not answer");
    };
  }, f.snapshot, 2);
  expect(replies.map(reply => [reply.ok, reply.code])).toEqual([[false, expect.any(String)], [true, undefined]]);
  expect(replies[0]?.code).not.toBe("pending_uncertain");
  expect(writes).toEqual(["paste:A", "Enter:A"]);
});

// #6965: herdr reports Pi's session file, but with no pi extension (not installed, or Pi started before it was) nothing
// proves the branch, so every Chat send is refused or held. The refusal says so and what to do; an extension that answers
// without proving a branch keeps the general words.
unix.each((["immediate", "queue", "send now"] as const).flatMap(how => (["no extension", "an extension proving no branch"] as const).map(bridge => [how, bridge] as const)))(
  "Pi %s with %s refuses the message and says why", async (how, bridge) => {
    const legacy = bridge !== "no extension";
    const f = await fixture(legacy, false, legacy);
    const message = legacy ? "Pi's session could not be confirmed; review the saved message before sending it"
      : "The web UI's pi extension does not answer for this Pi, so its session could not be confirmed. Install it on the PC that runs Pi and restart Pi (https://github.com/ovis-sh/ovis/blob/main/docs/guide.md#supported-agents), then review the saved message before sending it";
    if (how === "immediate") {
      const { writes, frames } = await deliver(f, how);
      expect(writes).toEqual([]);
      expect(frames.find(frame => frame.type === "submit-result")).toMatchObject({ ok: false, code: "input_not_ready", message });
    } else if (how === "queue") {
      const { writes, delivery, owner } = await deliver(f, how, undefined, f.snapshot, false);
      expect(writes).toEqual([]);
      expect(delivery.pending.list(owner, "p")).toMatchObject([{ state: "held", error: { code: "input_not_ready", message } }]);
    } else {
      const { writes, frames } = await heldSend(f, "send now");
      expect(writes).toEqual([]);
      expect(frames.find(frame => frame.type === "pending-result")).toMatchObject({ ok: false, code: "input_not_ready", message });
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
