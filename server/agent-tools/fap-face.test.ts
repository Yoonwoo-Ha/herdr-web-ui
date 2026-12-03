import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FAP_CONTRACT, FAP_FACE, type HarnessToolSetting } from "../../shared/harness-tool.ts";
import type { PaneModelState } from "../../shared/pane-model.ts";
import type { Terminal } from "../herdr-core/hc-api.generated.ts";
import { AcpChildren } from "../acp/children.ts";
import { lineCall } from "../line-call.ts";
import { LineStream } from "./connections.ts";
import type { FapCore } from "./drivers/core.ts";
import type { ModelControl } from "./drivers/driver.ts";
import { callProblem, faceCall, faceEvents, type FacePort, watchCommand } from "./fap-face.ts";

it.skipIf(process.platform === "win32")("names a watch command that runs the ovis OVIS_CLI names where the shell's PATH has none", async () => {
  const folder = mkdtempSync(join(tmpdir(), "ovis watch "));
  try {
    writeFileSync(join(folder, "ovis"), "#!/bin/sh\nprintf '%s\\n' \"$@\"\n", { mode: 0o755 });
    const run = Bun.spawn(["/bin/sh", "-c", watchCommand("t1", "u'1")], { env: { PATH: "/usr/bin:/bin", OVIS_CLI: join(folder, "ovis") }, stdout: "pipe", stderr: "pipe" });
    expect([await new Response(run.stdout).text(), await run.exited]).toEqual([["agent", "call", "events", "--params", JSON.stringify({ thread: "t1", until_idle: true, from_turn: "u'1" }), ""].join("\n"), 0]);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

it("answers the spec's content blocks unsupported, naming the parameter, and any other unknown parameter invalid", () => {
  expect(callProblem("thread_send", { thread: "t1", content: [{ type: "text", text: "hi" }] })).toMatchObject({ error: { code: "unsupported", details: { op: "thread_send", param: "content" } } });
  expect(callProblem("thread_create", { harness: "claude", content: [] })).toMatchObject({ error: { code: "unsupported", details: { param: "content" } } });
  expect(callProblem("thread_send", { thread: "t1", colour: "red" })).toMatchObject({ error: { code: "invalid_arguments", details: { unknown: ["colour"] } } });
});
import { AgentToolHub } from "./hub.ts";

/** The FAP calls as the Sisyphus Labs spec names them, answered by Ovis's own (docs/fap.md). */
let dir: string, hub: AgentToolHub, token: string, runId: string, setting: HarnessToolSetting;
let offered: PaneModelState;
const terminals = new Map<string, Partial<Terminal>>();
const sent: string[] = [];
/** settles the next send the fake core takes, so a test awaits the queue's send instead of a time */
let onSend: (() => void) | null = null;
let makeHub: () => AgentToolHub;
const core: FapCore = {
  run: async spec => {
    const t = { address: `t${20 + terminals.size}`, labels: spec.labels ?? {}, reported: true, status: { state: "idle" }, turn: 0, finished_ms: null } as Partial<Terminal>;
    terminals.set(t.address!, t);
    return t as Terminal;
  },
  get: async address => (terminals.get(address) as Terminal | undefined) ?? null,
  send: async (_terminal, text) => { sent.push(text); onSend?.(); onSend = null; return { turn: 0, status: "idle", started: true }; },
  interrupt: async () => { throw new Error("not in this test"); },
  kill: async address => { const t = terminals.get(address); if (t) terminals.set(address, { ...t, finished_ms: 1 }); },
  events: () => () => {},
};
const control: ModelControl = {
  read: async () => offered,
  change: async change => { offered = { ...offered, current: { ...offered.current, ..."model" in change ? { model: change.model } : { effort: change.effort } } }; },
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fap-face-"));
  setting = { level: "start", depth: 1, harnesses: ["omo"] };
  offered = { via: "omo", models: [{ id: "anthropic/claude-haiku-4-5", label: "Haiku" }], efforts: [{ id: "low", label: "low" }, { id: "high", label: "high" }],
    current: { model: "anthropic/claude-haiku-4-5", effort: "low" } };
  sent.length = 0; terminals.clear();
  terminals.set("t1", { address: "t1", labels: { "herdr.space": "w1", "herdr.tab": "tab1" }, reported: true, status: { state: "idle" }, turn: 0, finished_ms: null });
  terminals.set("t5", { address: "t5", labels: { "ovis.fap": "c5" }, reported: true, status: { state: "idle" }, turn: 0, finished_ms: null });
  const acp = new AcpChildren(join(dir, "acp"));
  acp.versionOutput = async () => "omo 5.1.86 (engine: senpi 2026.11.23)";
  const make = makeHub = () => new AgentToolHub({ dir, setting: () => setting, acp, core, which: binary => binary === "omo" ? "/bin/omo" : null, modelControl: async pane => pane === "t5" ? control : null });
  const seed = make();
  const key = seed.runs.reserve();
  key.bind({ self: "t1", root: key.id, started_by: null, depth: 0, harness: "fixture" });
  token = readFileSync(key.tokenFile, "utf8"); runId = key.id;
  seed.close();
  writeFileSync(join(dir, "children.json"), JSON.stringify([
    { id: "c5", terminal: "t5", harness: "omo", parent: "t1", starter: runId, run: "r5", created: Date.now(), held: false, drive: "terminal", turns: [] },
    { id: "c6", terminal: "t6", harness: "omo", parent: "t9", starter: "someone-else", run: "r6", created: Date.now(), held: false, drive: "terminal", turns: [] },
  ]));
  hub = make();
  hub.listen();
});
afterEach(() => { hub.close(); rmSync(dir, { recursive: true, force: true }); });
const face = (verb: string, args: object = {}) => lineCall(hub.address, { contract: FAP_FACE, id: 1, token, verb, args }, 5000) as Promise<Record<string, any>>;

describe("the calls", () => {
  it("lists the spec's calls for what the run may do, and still answers fap/1 in its own envelope", async () => {
    expect(await face("scope")).toEqual({ kind: "ok", calls: ["harnesses", "devices", "thread_list", "thread_read", "thread_create", "thread_send", "thread_rename",
      "thread_interrupt", "thread_close", "models", "thread_set_model", "thread_set_reasoning"], stream: ["events"] });
    expect(await lineCall(hub.address, { contract: FAP_CONTRACT, id: 1, token, verb: "scope", args: {} }, 5000)).toMatchObject({ contract: "fap/1", kind: "scope" });
  });
  it("answers every refusal as the spec's error, with what to do next and Ovis's own code", async () => {
    expect(await face("thread_send", { thread: "t6", message: "x" })).toEqual({ kind: "error", error: { code: "scope_denied", message: "Not your child.",
      next_action: "Address a thread you created (thread_list).", details: { ovis_code: "not_owner" } } });
    expect(await face("thread_close", { thread: "t9" })).toMatchObject({ kind: "error", error: { code: "not_found", details: { ovis_code: "unknown_session" } } });
    expect(await face("thread_send", { thread: "t5" })).toMatchObject({ kind: "error", error: { code: "invalid_arguments" } });
    expect(await face("thread_send", { thread: "t5", message: "x", nope: 1 })).toMatchObject({ kind: "error", error: { code: "invalid_arguments",
      details: { unknown: ["nope"], accepted: expect.arrayContaining(["thread", "message", "delivery", "idempotency_key"]) } } });
    // a call Ovis does not offer is unsupported and named, and a parameter given as null counts as left out (spec: Schema)
    expect(await face("thread_retract", { thread: "t5", turn_id: "c5.q1" })).toMatchObject({ kind: "error", error: { code: "unsupported", details: { op: "thread_retract" } } });
    expect(await face("thread_send", { thread: "t6", message: "x", delivery: null })).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "not_owner" } } });
    // a person's device (POST /api/fap) is told the same
    const device = (verb: string, args: object) => hub.device({ contract: FAP_FACE, verb, args }, { id: "phone", role: "drive" }, new AbortController().signal);
    expect(await device("fleet", {})).toMatchObject({ kind: "error", error: { code: "unsupported", details: { op: "fleet" } } });
    expect(await device("devices", { wrong: 1 })).toMatchObject({ kind: "error", error: { code: "invalid_arguments", details: { unknown: ["wrong"], accepted: [] } } });
    expect(await face("thread_send", { thread: "t5", message: "x".repeat(32_769) })).toMatchObject({ kind: "error", error: { code: "message_too_large" } });
    expect(await face("thread_send", { thread: "t5", message: "x", expected_turn_id: "c5.1" })).toMatchObject({ kind: "error", error: { code: "unsupported" } });
    expect(await face("thread_send", { thread: "t5", message: "x", delivery: "steer" })).toMatchObject({ kind: "error", error: { code: "unsupported", details: { ovis_code: "unsupported" } } });
    expect(await face("thread_create", { harness: "omo", permission_preset: "auto" })).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "not_granted" } } });
    setting = { ...setting, level: "off" };
    hub.settingsChanged();
    expect(await face("thread_list")).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "tools_off" } } });
  });
  it("creates a thread whose prompt receipt wakes the caller, names it, and addresses it by that name", async () => {
    const made = await face("thread_create", { harness: "omo", wire: "terminal", cwd: dir, prompt: "Reply with exactly: pong", name: "pinger", idempotency_key: "k1" });
    expect(made).toMatchObject({ kind: "ok", thread: { name: "pinger", harness: "omo", permission_preset: "read-only", ovis: { session: { harness: "omo", drive: "terminal" } } } });
    const thread = made.thread.thread as string;
    expect(made.prompt).toMatchObject({ thread, delivery: "new_turn", ovis: { key: "k1", duplicate: false } });
    expect(made.prompt.watch_command).toBe(watchCommand(thread, made.prompt.turn_id));
    expect(made.prompt.result_path).toStartWith(join(dir, "fap", thread));
    expect(sent).toEqual(["Reply with exactly: pong"]);
    expect(await face("thread_create", { harness: "omo", wire: "terminal", cwd: dir, name: "pinger" })).toMatchObject({ kind: "error", error: { code: "name_conflict" } });
    expect(await face("thread_rename", { thread: "pinger", name: "ponger" })).toEqual({ kind: "ok", thread, name: "ponger" });
    expect(await face("thread_rename", { thread: "t5", name: "ponger" })).toMatchObject({ kind: "error", error: { code: "name_conflict" } });
    expect(await face("thread_rename", { thread: "t6", name: "mine" })).toMatchObject({ kind: "error", error: { code: "scope_denied" } });
    // a running turn ends only with force (spec: Thread setup, Closing)
    expect(await face("thread_close", { thread: "ponger" })).toMatchObject({ kind: "ok", thread, closed: false, reason: "turn_running" });
    expect(await face("thread_close", { thread: "ponger", force: true })).toMatchObject({ kind: "ok", thread, closed: true, reason: "closed" });
    expect(existsSync(join(dir, "fap", thread))).toBe(false);
  });
  it("names only a thread the run may still drive, never with a session's address, and finds it again under the same key", async () => {
    const made = await face("thread_create", { harness: "omo", wire: "terminal", cwd: dir, name: "pinger", idempotency_key: "k2" });
    expect(made).toMatchObject({ kind: "ok", thread: { name: "pinger" } });
    expect(await face("thread_create", { harness: "omo", wire: "terminal", cwd: dir, name: "pinger", idempotency_key: "k2" })).toMatchObject({ kind: "ok", thread: { thread: made.thread.thread, name: "pinger" } });
    expect(await face("thread_rename", { thread: "t5", name: "t6" })).toMatchObject({ kind: "error", error: { code: "name_conflict" } });
    setting = { ...setting, level: "view" };
    hub.settingsChanged();
    expect(await face("thread_rename", { thread: "t5", name: "quiet" })).toMatchObject({ kind: "error", error: { code: "scope_denied" } });
    // a parent may still close what it started after its grant shrinks, and an idle child closes without force
    expect(await face("thread_close", { thread: "pinger" })).toMatchObject({ kind: "ok", thread: made.thread.thread, closed: true });
  });
  it("sets an asked model before the first prompt goes, and says when the agent offered none", async () => {
    const made = await face("thread_create", { harness: "omo", wire: "terminal", cwd: dir, prompt: "after the model", model: "made-up" });
    expect(made).toMatchObject({ kind: "ok", prompt: { delivery: "new_turn" } });
    expect(made.warning).toContain("its model was not set");
    expect(sent).toEqual(["after the model"]);
  });
  it("queues a send to a terminal child that is working, and sends it once the child comes to rest", async () => {
    terminals.set("t5", { ...terminals.get("t5")!, status: { state: "working" } });
    const queued = await face("thread_send", { thread: "t5", message: "when you are done" });
    expect(queued).toMatchObject({ kind: "ok", delivery: "follow_up", turn_id: "c5.q1" });
    expect(sent).toEqual([]);
    // a caller of Ovis's earlier calls, which names no delivery, hears busy while a message waits
    expect(await lineCall(hub.address, { contract: FAP_CONTRACT, id: 1, token, verb: "send", args: { session: "t5", task: "legacy" } }, 5000)).toMatchObject({ error: { code: "busy" } });
    const went = new Promise<void>(done => { onSend = done; });
    terminals.set("t5", { ...terminals.get("t5")!, status: { state: "idle" } });
    hub.events.emit({ session: "t5", type: "state", state: { state: "idle", turn: 0 } });
    await went;
    expect(sent).toEqual(["when you are done"]);
  });
  it("keeps queued messages over a restart: one whose send was under way is refused, never sent again, and the rest go", async () => {
    hub.close();
    const rows = JSON.parse(readFileSync(join(dir, "children.json"), "utf8"));
    rows[0].queue = [{ id: "c5.q1", task: "maybe went", key: null, at: 1, started: null, sending: true }, { id: "c5.q2", task: "still waits", key: null, at: 2, started: null }];
    rows[0].queue_seq = 2;
    writeFileSync(join(dir, "children.json"), JSON.stringify(rows));
    const went = new Promise<void>(done => { onSend = done; });
    hub = makeHub();
    hub.listen();
    await went;
    expect(sent).toEqual(["still waits"]);
    expect(JSON.parse(readFileSync(join(dir, "fap", "t5", "turns", "c5.q1", "result.json"), "utf8"))).toMatchObject({ turn_id: "c5.q1", status: "error", ovis: { stop_reason: "refused" } });
  });
  it("switches a child's model and reasoning level to ones its agent offers, and says which it does not", async () => {
    expect(await face("thread_set_model", { thread: "t5", model: "claude-haiku-4-5", provider: "anthropic" })).toMatchObject({ kind: "ok", thread: "t5", model: "anthropic/claude-haiku-4-5" });
    expect(await face("thread_set_model", { thread: "t5", model: "made-up" })).toMatchObject({ kind: "error", error: { code: "model_not_found" } });
    expect(await face("thread_set_reasoning", { thread: "t5", level: "high" })).toMatchObject({ kind: "ok", reasoning: "high", ovis: { current: { effort: "high" } } });
    expect(await face("thread_set_reasoning", { thread: "t5", level: "max" })).toMatchObject({ kind: "error", error: { code: "thinking_level_unsupported" } });
  });
  it("lists a harness's models as the caller's running child of it offers them, and says when it runs none", async () => {
    expect(await face("models", { harness: "omo" })).toEqual({ kind: "ok", harness: "omo", default: "anthropic/claude-haiku-4-5",
      models: [{ id: "anthropic/claude-haiku-4-5", label: "Haiku" }], ovis: { from_thread: "t5", via: "omo" } });
    expect(await face("models", { harness: "claude" })).toMatchObject({ kind: "error", error: { code: "unsupported", details: { reason: "models_unlisted", harness: "claude" } } });
    offered = { ...offered, models: [] };
    expect(await face("models", { harness: "omo" })).toMatchObject({ kind: "ok", models: [] });
  });
  it("forks only the caller's own thread of the same harness, once its agent told a session", async () => {
    expect(await face("thread_create", { harness: "omo", cwd: dir, fork_from: "t6" })).toMatchObject({ kind: "error", error: { code: "not_found", details: { ovis_code: "unknown_session" } } });
    expect(await face("thread_create", { harness: "omo", wire: "terminal", cwd: dir, fork_from: "t5" })).toMatchObject({ kind: "error", error: { code: "unsupported" } });
    // a thread a person took over is theirs: its session is not the caller's to copy
    hub.personTyped("t5");
    expect(await face("thread_create", { harness: "omo", wire: "terminal", cwd: dir, fork_from: "t5" })).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "taken_over" } } });
    // a close of it, plain or forced, says it is a person's now, never that its turn runs
    terminals.set("t5", { ...terminals.get("t5")!, status: { state: "working" } });
    expect(await face("thread_close", { thread: "t5" })).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "taken_over" } } });
    expect(sent).toEqual([]);
  });
  it("hands a child back as it was when what a person sent never reached it, and never one a person held before", async () => {
    const fork = () => face("thread_create", { harness: "omo", wire: "terminal", cwd: dir, fork_from: "t5" });
    const handBack = hub.personTyped("t5");
    expect(await fork()).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "taken_over" } } });
    handBack();
    expect(await fork()).toMatchObject({ kind: "error", error: { code: "unsupported" } });

    hub.personTyped("t5");
    hub.personTyped("t5")();
    expect(await fork()).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "taken_over" } } });
  });
  it("keeps a child's events in its events file, and drops the file with the child", async () => {
    hub.events.emit({ session: "t5", type: "turn_started", turn_id: "c5.1" });
    const events = join(dir, "fap", "t5", "events.ndjson");
    expect(readFileSync(events, "utf8").trim().split("\n").map(line => JSON.parse(line))).toEqual([expect.objectContaining({ kind: "turn_started", thread: "t5", turn_id: "c5.1" })]);
    hub.events.emit({ session: "t6", type: "turn_started", turn_id: "c6.1" });
    expect(existsSync(join(dir, "fap", "t6", "events.ndjson"))).toBe(true);
    expect(await face("thread_close", { thread: "t5" })).toMatchObject({ kind: "ok" });
    expect(existsSync(join(dir, "fap", "t5"))).toBe(false);
  });
});

describe("events until idle", () => {
  /** a port whose stream writes `lines`, and whose result read says whether the turn already ended */
  const port = (lines: object[], ended: boolean): FacePort => ({
    exec: async () => ended ? { contract: "fap/1", kind: "result", turn_id: "c5.1", stop_reason: "end_turn", end_from: "hook", turn_end: "strong" } : { contract: "fap/1", kind: "state", state: { state: "working", turn: 1 } },
    resolve: thread => thread, child: () => null, named: () => null, rename: () => null, files: () => null, epoch: () => "e1",
    stream: () => new LineStream(async (write, signal) => {
      for (const line of lines) write(line);
      if (!signal.aborted) await new Promise<void>(done => signal.addEventListener("abort", () => done(), { once: true }));
    }),
  });
  const collect = async (params: Record<string, unknown>, p: FacePort) => {
    const stream = await faceEvents(params, p);
    if (!(stream instanceof LineStream)) throw new Error(JSON.stringify(stream));
    const out: Record<string, unknown>[] = [];
    await stream.run(line => out.push(line as Record<string, unknown>), new AbortController().signal);
    return out;
  };
  const missed = { contract: "fap/1", kind: "missed", epoch: "e1", seq: 3, sessions: [{ session: "t5", state: { state: "working", turn: 1 }, turn_id: "c5.1" }] };
  it("ends at the named turn's end, with its status", async () => {
    const lines = await collect({ thread: "t5", until_idle: true, from_turn: "c5.1" }, port([missed,
      { contract: "fap/1", kind: "event", type: "turn_ended", session: "t5", turn_id: "c5.0", seq: 4, epoch: "e1", at: "x", stop_reason: "end_turn" },
      { contract: "fap/1", kind: "event", type: "turn_ended", session: "t5", turn_id: "c5.1", seq: 5, epoch: "e1", at: "x", stop_reason: "cancelled" }], false));
    expect(lines.map(line => [line.kind, line.turn_id, line.status])).toEqual([["missed", undefined, undefined], ["turn_ended", "c5.0", "success"], ["turn_ended", "c5.1", "interrupted"], ["idle", undefined, undefined]]);
  });
  it("ends at once when armed after the turn ended", async () => {
    const lines = await collect({ thread: "t5", until_idle: true, from_turn: "c5.1" }, port([missed], true));
    expect(lines.map(line => line.kind)).toEqual(["missed", "turn_ended", "idle"]);
    expect(lines[1]).toMatchObject({ thread: "t5", turn_id: "c5.1", status: "success" });
  });
  it("wakes the caller when the child waits on a person", async () => {
    const lines = await collect({ thread: "t5", until_idle: true, from_turn: "c5.1" }, port([missed,
      { contract: "fap/1", kind: "event", type: "state", session: "t5", seq: 4, epoch: "e1", at: "x", state: { state: "waiting_human", on: "approval", turn: 1 } }], false));
    expect(lines.at(-1)).toEqual({ kind: "idle", thread: "t5", ovis: { state: { state: "waiting_human", on: "approval", turn: 1 } } });
  });
  it("wakes the caller when the turn it watches already waits on a person as it subscribes", async () => {
    const waiting = { ...missed, sessions: [{ session: "t5", state: { state: "waiting_human", on: "approval", turn: 1 }, turn_id: "c5.1" }] };
    const lines = await collect({ thread: "t5", until_idle: true, from_turn: "c5.1" }, port([waiting], false));
    expect(lines.at(-1)).toMatchObject({ kind: "idle", ovis: { state: { state: "waiting_human" } } });
  });
  it("ends a replay at the thread's rest now, never at an end in its history", async () => {
    const history = { contract: "fap/1", kind: "event", type: "turn_ended", session: "t5", turn_id: "c5.0", seq: 2, epoch: "e1", at: "x", stop_reason: "end_turn" };
    const resting = { ...port([history], false), seq: () => 5, exec: async () => ({ contract: "fap/1", kind: "state", state: { state: "idle", turn: 1 } }) };
    const lines = await collect({ thread: "t5", until_idle: true, replay: true }, resting);
    expect(lines.map(line => line.kind)).toEqual(["turn_ended", "idle"]);
    expect(lines.at(-1)).toMatchObject({ ovis: { state: { state: "idle" } } });
  });
  it("needs a thread to end at its idle, and starts at from_seq itself, in the hub's epoch", async () => {
    expect(await faceEvents({ until_idle: true }, port([], false))).toMatchObject({ kind: "error", error: { code: "invalid_arguments" } });
    let asked: unknown;
    const p = { ...port([], false), stream: (args: Record<string, unknown>) => { asked = args; return { contract: "fap/1", kind: "refusal", error: { code: "rate_limited", message: "Too many open event streams." } }; } };
    expect(await faceEvents({ thread: "t5", from_seq: 7 }, p)).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "rate_limited" } } });
    // the event numbered from_seq is told too (spec: Receipts and watching, the cursor): Ovis's after is the one before it
    expect(asked).toEqual({ session: "t5", after: { epoch: "e1", seq: 6 } });
  });
});

describe("an agent that speaks FAP itself", () => {
  let native: AgentToolHub, nativeToken: string, home: string, nativeLead: boolean;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "fap-face-native-"));
    const folder = join(home, "drivers"); mkdirSync(folder);
    writeFileSync(join(folder, "wire-test.json"), JSON.stringify({ fap: 1, id: "wire-test", label: "Wire fixture", wire: "fap", steer: true, resume: true,
      command: [process.execPath, join(import.meta.dir, "fap-agent.fake.ts")] }));
    nativeLead = true;
    native = new AgentToolHub({ dir: home, specsDir: folder, acp: new AcpChildren(join(home, "acp")), setting: () => ({ level: "start", depth: 1, harnesses: [], lead: nativeLead }) });
    const key = native.runs.reserve();
    key.bind({ self: "parent1", harness: "fixture", started_by: null, depth: 0, root: key.id });
    nativeToken = readFileSync(key.tokenFile, "utf8");
    native.listen();
  });
  afterEach(() => { native.close(); rmSync(home, { recursive: true, force: true }); });
  const call = (verb: string, args: object) => lineCall(native.address, { contract: FAP_FACE, id: 1, token: nativeToken, verb, args }, 5000) as Promise<Record<string, any>>;
  /** every line of one events stream, until the hub ends it */
  const stream = (args: object) => new Promise<Record<string, any>[]>((done, failed) => {
    const lines: Record<string, any>[] = [];
    let buffer = "";
    const s = createConnection(native.address);
    s.setEncoding("utf8");
    s.on("connect", () => s.write(`${JSON.stringify({ contract: FAP_FACE, id: 1, token: nativeToken, verb: "events", args })}\n`));
    s.on("data", (chunk: string) => { buffer += chunk; const parts = buffer.split("\n"); buffer = parts.pop()!; lines.push(...parts.map(line => JSON.parse(line))); });
    s.on("close", () => done(lines));
    s.on("error", failed);
  });
  it("hands model, reasoning and preset over at launch, wakes the caller at the turn's end, and keeps its result", async () => {
    const made = await call("thread_create", { harness: "wire-test", cwd: home, prompt: "first", permission_preset: "auto", model: "model-x", reasoning: "low" });
    expect(made).toMatchObject({ kind: "ok", thread: { harness: "wire-test", permission_preset: "auto", model: "model-x" }, prompt: { delivery: "new_turn" } });
    const thread = made.thread.thread as string, turn = made.prompt.turn_id as string;
    const lines = await stream({ thread, until_idle: true, from_turn: turn });
    expect(lines.at(-2)).toMatchObject({ kind: "turn_ended", thread, turn_id: turn, status: "success" });
    expect(lines.at(-1)).toEqual({ kind: "idle", thread });
    const read = await call("thread_read", { thread });
    expect(read).toMatchObject({ kind: "ok", turn: { turn_id: turn, status: "success", cost_usd: 0.004, ovis: { end_from: "fap", turn_end: "strong", fidelity: "exact" } } });
    expect(JSON.parse(read.turn.response)).toMatchObject({ task: "first", model: "model-x", preset: "auto", reasoning: "low" });
    expect(JSON.parse(readFileSync(made.prompt.result_path, "utf8"))).toMatchObject({ turn_id: turn, status: "success" });
    expect(await call("thread_close", { thread })).toMatchObject({ kind: "ok", closed: true });
  });
  it("refuses as the spec names it: a long prompt, an unknown turn, a changed spec file, a turn-scoped level", async () => {
    expect(await call("thread_create", { harness: "wire-test", cwd: home, prompt: "\u00e9".repeat(16_385) })).toMatchObject({ kind: "error", error: { code: "message_too_large" } });
    const made = await call("thread_create", { harness: "wire-test", cwd: home, prompt: "first" });
    const thread = made.thread.thread as string;
    expect(await call("thread_read", { thread, wait_ms: 3000 })).toMatchObject({ turn: { status: "success" } });
    expect(await call("thread_interrupt", { thread, turn_id: `${made.prompt.turn_id}9` })).toMatchObject({ kind: "error", error: { code: "not_found", details: { reason: "no_turn" } } });
    expect(await call("thread_set_reasoning", { thread, level: "low", scope: "turn" })).toMatchObject({ kind: "error", error: { code: "unsupported", details: { reason: "turn_scope_unsupported" } } });
    writeFileSync(join(home, "drivers", "wire-test.json"), JSON.stringify({ fap: 1, id: "wire-test", label: "Changed", wire: "fap", command: [process.execPath, join(import.meta.dir, "fap-agent.fake.ts")] }));
    expect(await call("thread_send", { thread, message: "again" })).toMatchObject({ kind: "error", error: { code: "driver_changed", details: { reason: "driver_changed" } } });
    expect(await call("thread_close", { thread })).toMatchObject({ kind: "ok", closed: true });
  });
  it("queues nothing more once the spec file changed, also behind a running turn", async () => {
    const made = await call("thread_create", { harness: "wire-test", cwd: home, prompt: "hold" });
    const thread = made.thread.thread as string;
    expect(await call("thread_send", { thread, message: "next", delivery: "follow_up" })).toMatchObject({ kind: "ok", delivery: "follow_up" });
    writeFileSync(join(home, "drivers", "wire-test.json"), JSON.stringify({ fap: 1, id: "wire-test", label: "Changed", wire: "fap", command: [process.execPath, join(import.meta.dir, "fap-agent.fake.ts")] }));
    expect(await call("thread_send", { thread, message: "one more", delivery: "follow_up" })).toMatchObject({ kind: "error", error: { code: "driver_changed" } });
    expect(await call("thread_close", { thread, force: true })).toMatchObject({ kind: "ok", closed: true });
  });
  it("queues sends behind a running turn, steers it meanwhile, and runs the queued ones in order once it ends", async () => {
    const made = await call("thread_create", { harness: "wire-test", cwd: home, prompt: "hold" });
    const thread = made.thread.thread as string, turn = made.prompt.turn_id as string;
    const first = await call("thread_send", { thread, message: "first queued", delivery: "follow_up" });
    const second = await call("thread_send", { thread, message: "second queued", delivery: "follow_up", idempotency_key: "k2" });
    const firstId = String(first.turn_id), secondId = String(second.turn_id), secondPath = String(second.result_path);
    expect([first.kind, first.delivery, second.kind, second.delivery]).toEqual(["ok", "follow_up", "ok", "follow_up"]);
    expect(firstId).toMatch(/\.q1$/);
    expect(secondId).toMatch(/\.q2$/);
    expect(await call("thread_send", { thread, message: "second queued", delivery: "follow_up", idempotency_key: "k2" })).toMatchObject({ kind: "ok", turn_id: secondId, ovis: { duplicate: true } });
    expect(await call("thread_read", { thread, turn: secondId })).toMatchObject({ kind: "ok", thread: { queued: 2 }, turn: { turn_id: secondId, status: "queued" } });
    // a queued turn has nothing running to stop yet
    expect(await call("thread_interrupt", { thread, turn_id: secondId })).toMatchObject({ kind: "ok", interrupted: false, turn_id: secondId, ovis: { outcome: "already_ended" } });
    // auto steers an agent that said steer: true; a keyed auto send still queues with its turn id
    expect(await call("thread_send", { thread, message: "adjust" })).toMatchObject({ kind: "ok", turn_id: turn, delivery: "steer" });
    expect(await call("thread_send", { thread, message: "adjust", delivery: "steer" })).toMatchObject({ kind: "ok", turn_id: turn, delivery: "steer" });
    expect(await call("thread_send", { thread, message: "second queued", idempotency_key: "k2" })).toMatchObject({ kind: "ok", turn_id: secondId, delivery: "follow_up", ovis: { duplicate: true } });
    const watched = stream({ thread, until_idle: true, from_turn: secondId });
    expect(await call("thread_interrupt", { thread, turn_id: turn })).toMatchObject({ kind: "ok", interrupted: true, ovis: { outcome: "stopped" } });
    const lines = await watched;
    expect(lines.at(-2)).toMatchObject({ kind: "turn_ended", thread, status: "success" });
    expect(lines.at(-1)).toEqual({ kind: "idle", thread });
    const one = await call("thread_read", { thread, turn: firstId }), two = await call("thread_read", { thread, turn: secondId });
    expect(JSON.parse(one.turn.response)).toMatchObject({ task: "first queued" });
    expect(JSON.parse(two.turn.response)).toMatchObject({ task: "second queued" });
    expect(two.thread.queued).toBe(0);
    // a retry of a queued key, after the message went, still answers with the id its first receipt named
    expect(await call("thread_send", { thread, message: "second queued", delivery: "follow_up", idempotency_key: "k2" })).toMatchObject({ kind: "ok", turn_id: secondId, ovis: { duplicate: true } });
    // the queued receipt's file is where it said, under the queued turn id, and the turn ran after the first one
    const result = JSON.parse(readFileSync(secondPath, "utf8"));
    expect(result).toMatchObject({ turn_id: secondId, status: "success" });
    expect(one.turn.turn_id).toBe(firstId);
    expect(Number(result.ovis.sent_as.split(".").at(-1))).toBeGreaterThan(Number(one.turn.ovis.sent_as.split(".").at(-1)));
    expect(await call("thread_send", { thread, message: "nothing runs", delivery: "steer" })).toMatchObject({ kind: "error", error: { code: "unsupported" } });
    expect(await call("thread_close", { thread })).toMatchObject({ kind: "ok" });
  });
  it("ends a queued message as refused, never sending it, once the grant it needs is gone", async () => {
    const made = await call("thread_create", { harness: "wire-test", cwd: home, prompt: "hold" });
    const thread = made.thread.thread as string, turn = made.prompt.turn_id as string;
    const queued = await call("thread_send", { thread, message: "after the grant", delivery: "follow_up" });
    expect(queued).toMatchObject({ kind: "ok", delivery: "follow_up" });
    const watched = stream({ thread, until_idle: true, from_turn: queued.turn_id });
    nativeLead = false;
    native.settingsChanged();
    expect(await call("thread_interrupt", { thread, turn_id: turn })).toMatchObject({ kind: "ok", interrupted: true });
    const lines = await watched;
    expect(lines.at(-2)).toMatchObject({ kind: "turn_ended", turn_id: queued.turn_id, status: "error" });
    expect(JSON.parse(readFileSync(queued.result_path, "utf8"))).toMatchObject({ status: "error", ovis: { stop_reason: "refused" } });
    await call("thread_close", { thread });
  });
  it("asks for the schema's block, and returns the answer's JSON as the turn's structured output or says why there is none", async () => {
    const schema = { type: "object", properties: { task: { type: "string" } }, required: ["task"] };
    const made = await call("thread_create", { harness: "wire-test", cwd: home, prompt: "first", json_schema: schema });
    expect(made).toMatchObject({ kind: "ok" });
    const asked = JSON.parse(made.prompt?.turn?.response ?? (await call("thread_read", { thread: made.thread.thread, wait_ms: 3000 })).turn.response).task as string;
    expect(asked).toStartWith("first (End your answer with one fenced JSON block that matches this JSON Schema:");
    const read = await call("thread_read", { thread: made.thread.thread, wait_ms: 3000 });
    expect(read.turn).toMatchObject({ status: "success", structured_output: { task: asked } });
    const strict = await call("thread_create", { harness: "wire-test", cwd: home, prompt: "second", json_schema: { ...schema, required: ["missing"] } });
    const second = await call("thread_read", { thread: strict.thread.thread, wait_ms: 3000 });
    expect(second.turn).toMatchObject({ status: "success", structured_error: "The answer's last JSON block does not match the schema: $.missing is missing." });
    expect(second.turn.structured_output).toBeUndefined();
    expect(await call("thread_create", { harness: "wire-test", cwd: home, json_schema: { type: "object", properties: { a: { $ref: "#/a" } } } }))
      .toMatchObject({ kind: "error", error: { code: "invalid_arguments", details: { path: "$.properties.a.$ref" } } });
    await call("thread_close", { thread: made.thread.thread }); await call("thread_close", { thread: strict.thread.thread });
  });
  it("holds at most eight queued messages, and drops them with the thread", async () => {
    const made = await call("thread_create", { harness: "wire-test", cwd: home, prompt: "hold" });
    const thread = made.thread.thread as string;
    for (let n = 1; n <= 8; n++) expect(await call("thread_send", { thread, message: `queued ${n}`, delivery: "follow_up" })).toMatchObject({ kind: "ok", delivery: "follow_up" });
    expect(await call("thread_send", { thread, message: "one too many", delivery: "follow_up" })).toMatchObject({ kind: "error", error: { code: "unsupported", details: { ovis_code: "queue_full" } } });
    const watched = stream({ thread, until_idle: true });
    expect(await call("thread_close", { thread })).toMatchObject({ kind: "ok", closed: false, reason: "turn_running" });
    expect(await call("thread_close", { thread, force: true })).toMatchObject({ kind: "ok", closed: true });
    expect((await watched).at(-1)).toEqual({ kind: "idle", thread });
    expect(await call("thread_send", { thread, message: "after close" })).toMatchObject({ kind: "error", error: { code: "not_found" } });
  });
});

it("lists an attached agent with what its spec says, and the spec files that failed to load", async () => {
  const port: FacePort = {
    exec: async () => ({ contract: "fap/1", kind: "harnesses", rejected: [{ file: "/d/bad.json", reason: "fap: Ovis speaks version 1" }], harnesses: [
      { kind: "claude", installed: true, version: "2.1.330", signed_in: null, tier: "B", capabilities: { resume: false, model_switch: "none" } },
      { kind: "wire-test", installed: true, version: null, signed_in: null, tier: "A", capabilities: { resume: true, model_switch: "launch" }, fap: { label: "Wire fixture", steer: true, usage: "tokens" } },
      { kind: "codex", installed: true, version: "0.171.0", signed_in: null, tier: "A", capabilities: { resume: true, model_switch: "session" } },
    ] }),
    resolve: thread => thread, child: () => null, named: () => null, rename: () => null, files: () => null, epoch: () => "e1",
    // the hub's word (structuredOn): Codex on its own server holds the schema itself
    structured: harness => harness === "codex" ? { mode: "native", strict: true } : { mode: "prompted", strict: false },
  };
  const listed = await faceCall("harnesses", {}, port);
  expect(listed).toMatchObject({ kind: "ok", device: "local", rejected: [{ path: "/d/bad.json", file: "/d/bad.json" }], harnesses: [
    { id: "claude", origin: "builtin", available: true, capabilities: { steer: false, presets: ["read-only"] } },
    { id: "wire-test", label: "Wire fixture", origin: "external", available: true, capabilities: { steer: true, resume: true, usage: "tokens", presets: ["full-access", "auto", "accept-edits", "read-only"] } },
    { id: "codex", capabilities: { structured_output: "native", strict_schema: true } },
  ] });
  // strict_schema is said only where it is enforced
  expect((listed as Record<string, any>).harnesses.map((h: Record<string, any>) => [h.capabilities.structured_output, h.capabilities.strict_schema])).toEqual([["prompted", undefined], ["prompted", undefined], ["native", true]]);
});

it("closes at once for a device, as a person does, and refuses a device's graceful close as before", async () => {
  const calls: unknown[] = [];
  const port: FacePort = {
    exec: async (verb, args) => { calls.push([verb, args]); return { contract: "fap/1", kind: "closed", session: "t7", closed: true }; },
    resolve: thread => thread, child: () => null, named: () => null, rename: () => null, files: () => null, epoch: () => "e1",
  };
  expect(await faceCall("thread_close", { thread: "t7", graceful: true }, port)).toMatchObject({ kind: "error", error: { code: "unsupported" } });
  expect(await faceCall("thread_close", { thread: "t7" }, port)).toMatchObject({ kind: "ok", thread: "t7", closed: true, reason: "closed" });
  expect(calls).toEqual([["close", { session: "t7" }]]);
});
