import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FAP_CONTRACT, FAP_FACE } from "../../shared/harness-tool.ts";
import type { ConversationTurn, HerdrPane } from "../../shared/protocol.ts";
import type { Terminal } from "../herdr-core/hc-api.generated.ts";
import * as herdr from "../herdr/client.ts";
import { AcpChildren } from "../acp/children.ts";
import { lineCall } from "../line-call.ts";
import type { FapCore } from "./drivers/core.ts";
import { AgentToolHub } from "./hub.ts";

let dir: string, hub: AgentToolHub, token: string, snapshot: { mockRestore(): void }, clock: number;
const terminals = new Map<string, Partial<Terminal>>();
const sent: { terminal: string; text: string }[] = [];
let transcript: ConversationTurn[] = [];
const pressed: string[] = [];
const killed: string[] = [];
// the next send finds a dialog hc reports after the checks (it refuses a blocked program)
let blockNext = false;
// what core.inputEmpty answers for a pane's agent box: drawn and empty, or not (a dialog in its place)
let boxEmpty: boolean | null = true;
const core: FapCore = {
  run: async () => { throw new Error("not in this test"); },
  get: async address => (terminals.get(address) as Terminal | undefined) ?? null,
  send: async (terminal, text) => {
    if (blockNext) { blockNext = false; throw new Error(`terminal ${terminal} is blocked`); }
    sent.push({ terminal, text }); return { turn: 0, status: "working", started: true };
  },
  interrupt: async terminal => { pressed.push(terminal); return { key: "esc", outcome: "stopped" }; },
  kill: async terminal => { killed.push(terminal); },
  events: () => () => {},
};
const pane = (pane_id: string, agent: string | null): HerdrPane => ({ pane_id, terminal_id: pane_id, agent, tab_id: "tab", workspace_id: "ws", focused: false, revision: 1, agent_status: "idle" }) as HerdrPane;
const drive = { id: "phone", role: "drive" as const }, laptop = { id: "laptop", role: "drive" as const }, watch = { id: "tablet", role: "watch" as const };
const device = (who: typeof drive | typeof watch, verb: string, args: object = {}) => hub.device({ contract: FAP_CONTRACT, verb, args }, who, new AbortController().signal) as Promise<Record<string, any>>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fap-device-"));
  clock = Date.now(); transcript = [];
  terminals.clear(); sent.length = 0; pressed.length = 0; killed.length = 0; blockNext = false; boxEmpty = true;
  // a person's Claude Code pane, and an agent's terminal child
  terminals.set("t7", { address: "t7", labels: { "ovis.owner": "user" }, reported: true, status: { state: "idle" }, turn: 0, finished_ms: null });
  terminals.set("t5", { address: "t5", labels: { "ovis.fap": "c5" }, reported: true, status: { state: "idle" }, turn: 0, finished_ms: null });
  const seed = new AgentToolHub({ dir, setting: () => ({ level: "start", depth: 1, harnesses: ["claude"] }), acp: new AcpChildren(join(dir, "acp")), core });
  const key = seed.runs.reserve();
  key.bind({ self: "t1", root: key.id, started_by: null, depth: 0, harness: "fixture" });
  token = readFileSync(key.tokenFile, "utf8");
  writeFileSync(join(dir, "children.json"), JSON.stringify([{ id: "c5", terminal: "t5", harness: "claude", parent: "t1", starter: key.id, run: "r5", created: Date.now(), held: false, drive: "terminal", turns: [] }]));
  seed.close();
  hub = new AgentToolHub({ dir, setting: () => ({ level: "start", depth: 1, harnesses: ["claude"] }), acp: new AcpChildren(join(dir, "acp")), core, which: () => null, now: () => clock, conversation: async () => transcript,
    inputEmpty: async () => boxEmpty });
  hub.listen();
  snapshot = spyOn(herdr, "sessionSnapshot").mockResolvedValue({ protocol: 22, version: "fixture", agents: [], workspaces: [], tabs: [], layouts: [], panes: [pane("t7", "claude"), pane("t5", "claude"), pane("t9", null)] } as never);
});
afterEach(() => { snapshot.mockRestore(); hub.close(); rmSync(dir, { recursive: true, force: true }); });

it("a device's role decides its calls: one that watches only views, and none opens through FAP", async () => {
  expect(await device(watch, "scope")).toMatchObject({ verbs: ["machines", "harnesses", "ls", "read"] });
  expect(await device(drive, "scope")).toMatchObject({ verbs: ["machines", "harnesses", "ls", "read", "send", "interrupt", "close"] });
  expect(await device(watch, "send", { session: "t7", task: "hi" })).toMatchObject({ error: { code: "not_granted" } });
  expect(await device(drive, "open", { harness: "claude" })).toMatchObject({ error: { code: "unsupported" } });
  expect(await hub.device({ verb: "scope" }, drive, new AbortController().signal)).toMatchObject({ error: { code: "bad_request" } });
  expect(sent).toEqual([]);
});

it("a driving device sends to a person's pane as the person, with a turn id and a receipt, and reads that turn's end", async () => {
  // a person may type what an agent caller may not: Claude's `!` shell escape
  const accepted = await device(drive, "send", { session: "t7", task: "! git status" });
  expect(accepted).toMatchObject({ kind: "accepted", receipt: { verb: "send", via: "terminal", delivery: "started" } });
  expect(sent).toEqual([{ terminal: "t7", text: "! git status" }]);
  const audit = readFileSync(join(dir, "audit.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  expect(audit.at(-1)).toMatchObject({ verb: "send", principal: "device", child: "t7", run: "device:phone" });
  expect(await device(drive, "read", { session: "t7", what: "result", turn: accepted.turn_id })).toMatchObject({ kind: "state" });
  // the pane stays the person's: no agent reaches it through the row
  expect(await lineCall(hub.address, { id: 1, contract: FAP_CONTRACT, token, verb: "send", args: { session: "t7", task: "hi" } }, 2000)).toMatchObject({ error: { code: "not_owner" } });
  expect(await device(drive, "ls")).toMatchObject({ kind: "sessions" });
});

it("a person drives their own Antigravity pane as before, while agents see it as a person's only", async () => {
  terminals.set("t8", { address: "t8", labels: { "ovis.owner": "user", "ovis.agent": "agy" }, reported: true, status: { state: "idle" }, turn: 0, finished_ms: null });
  (snapshot as ReturnType<typeof spyOn>).mockResolvedValue({ protocol: 22, version: "fixture", agents: [], workspaces: [], tabs: [], layouts: [], panes: [pane("t8", "agy")] } as never);
  const listed = await lineCall(hub.address, { id: 1, contract: FAP_FACE, token, verb: "thread_list", args: {} }, 2000) as Record<string, any>;
  expect(listed.threads).toEqual([expect.objectContaining({ thread: "t8", harness: "agy",
    ovis: expect.objectContaining({ person_only: { reason: expect.stringContaining("Gemini API key"), see: expect.stringContaining("discuss.ai.google.dev") } }) })]);
  // an agent's send is refused as on any person's pane, and says why this one stays a person's
  expect(await lineCall(hub.address, { id: 1, contract: FAP_CONTRACT, token, verb: "send", args: { session: "t8", task: "hi" } }, 2000))
    .toMatchObject({ error: { code: "not_owner", message: expect.stringContaining("Gemini API key") } });
  // another PC's agent calls as itself in fap/1 only: the face would act as the person
  expect(await hub.device({ contract: FAP_FACE, caller: { run: "r1" }, verb: "thread_send", args: { thread: "t8", message: "hi" } }, drive, new AbortController().signal))
    .toMatchObject({ error: { code: "bad_request" } });
  expect(sent).toEqual([]);
  expect(await device(drive, "send", { session: "t8", task: "hi" })).toMatchObject({ kind: "accepted", receipt: { verb: "send" } });
  expect(sent).toEqual([{ terminal: "t8", text: "hi" }]);
});

it("types the model switch's line into a person's Claude only where its own box is drawn and empty and Claude still runs there", async () => {
  terminals.set("t7", { ...terminals.get("t7"), foreground: { argv: ["claude"], cwd: "/", name: "claude", pid: 7 } });
  boxEmpty = false;
  expect(await hub.typeCommand("t7", "claude", "/model claude-sonnet-5-5", async () => true)).toMatchObject({ error: { code: "busy" } });
  boxEmpty = null;
  expect(await hub.typeCommand("t7", "claude", "/model claude-sonnet-5-5", async () => true)).toMatchObject({ error: { code: "busy" } });
  boxEmpty = true;
  expect(await hub.typeCommand("t7", "claude", "/model claude-sonnet-5-5", async () => false)).toMatchObject({ error: { code: "busy" } });
  expect(sent).toEqual([]);
  expect(await hub.typeCommand("t7", "claude", "/model claude-sonnet-5-5", async () => true)).toBeNull();
  expect(sent).toEqual([{ terminal: "t7", text: "/model claude-sonnet-5-5" }]);
});

it("types nothing for a model switch that waited in the pane's queue while the hub closed", async () => {
  terminals.set("t7", { ...terminals.get("t7"), foreground: { argv: ["claude"], cwd: "/", name: "claude", pid: 7 } });
  let release = (): void => {};
  const entered = Promise.withResolvers<void>();
  const first = hub.typeCommand("t7", "claude", "/effort high", () => { entered.resolve(); return new Promise<boolean>((resolve) => { release = () => resolve(false); }); });
  const second = hub.typeCommand("t7", "claude", "/model claude-sonnet-5-5", async () => true);
  // the first holds the pane's queue in its checks, the second waits behind it, then the hub closes
  await entered.promise;
  hub.close();
  release();
  expect([await first, await second]).toMatchObject([{ error: { code: "busy" } }, { error: { code: "unavailable" } }]);
  expect(sent).toEqual([]);
});

const audit = () => readFileSync(join(dir, "audit.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));

it("a person's Stop presses the key while the agent works, also on a turn not kept here, and never at rest", async () => {
  expect(await device(drive, "interrupt", { session: "t7" })).toMatchObject({ outcome: "already_ended" });
  expect(pressed).toEqual([]);
  // a turn typed in the terminal itself: no FAP turn, but hc says it runs
  terminals.set("t7", { ...terminals.get("t7"), status: { state: "working" } });
  expect(await device(drive, "interrupt", { session: "t7" })).toMatchObject({ kind: "interrupted", outcome: "stopped", receipt: { verb: "interrupt" } });
  expect(pressed).toEqual(["t7"]);
});

it("each device's act on a pane is written as its own", async () => {
  await device(drive, "send", { session: "t7", task: "count" });
  terminals.set("t7", { ...terminals.get("t7"), status: { state: "working" } });
  await device(laptop, "interrupt", { session: "t7" });
  expect(audit().filter(row => row.verb !== "turn").map(row => `${row.verb}:${row.run}`)).toEqual(["send:device:phone", "interrupt:device:laptop"]);
});

it("a send to an agent's child takes it over, and the device reads its own turn there by its id", async () => {
  const mine = await device(drive, "send", { session: "t5", task: "mine now" });
  expect(mine).toMatchObject({ kind: "accepted" });
  expect(await device(drive, "read", { session: "t5", what: "result", turn: mine.turn_id })).toMatchObject({ kind: "state" });
  expect(await lineCall(hub.address, { id: 1, contract: FAP_CONTRACT, token, verb: "send", args: { session: "t5", task: "x" } }, 2000)).toMatchObject({ error: { code: "taken_over" } });
});

it("the chat's own sends become turns in the order typed, and a line that starts no turn ends once the agent rests", async () => {
  expect(hub.chatSent("t7", "claude", "fix the build", "window", clock)).toMatchObject({ turn_id: expect.stringMatching(/\.1$/), receipt: { verb: "send", via: "terminal" } });
  expect(hub.chatSent("t7", "claude", "/clear", "window", clock)).toMatchObject({ turn_id: expect.stringMatching(/\.2$/) });
  expect(sent).toEqual([]);
  expect(await device(drive, "send", { session: "t7", task: "next" })).toMatchObject({ error: { code: "busy" } });
  clock += 16_000;
  expect(await device(drive, "send", { session: "t7", task: "next" })).toMatchObject({ kind: "accepted" });
});

it("a chat turn whose start the agent told before it was written still ends on the agent's own end", async () => {
  hub.hookTurn("t7", { turn: "began", prompt: "h1" });
  const typed = hub.chatSent("t7", "claude", "fix the build", "window", clock)!;
  await Promise.resolve();
  hub.hookTurn("t7", { turn: "ended", prompt: "h1" });
  transcript = [{ role: "user", ts: new Date(clock + 10).toISOString(), parts: [{ kind: "text", text: "fix the build" }] }, { role: "assistant", ts: null, parts: [{ kind: "text", text: "fixed" }] }] as ConversationTurn[];
  terminals.set("t7", { ...terminals.get("t7"), status: { state: "done" }, turn: 1 });
  expect(await device(drive, "read", { session: "t7", what: "result", turn: typed.turn_id })).toMatchObject({ stop_reason: "end_turn", end_from: "hook", turn_end: "strong", final_message: { text: "fixed" } });
});

it("closes a person's pane and tells it on the device's events", async () => {
  const lines: Record<string, any>[] = [];
  const stop = new AbortController();
  const following = hub.deviceEvents("phone", undefined, () => true, line => lines.push(line as Record<string, any>), stop.signal);
  await device(drive, "send", { session: "t7", task: "hi" });
  expect(await device(drive, "close", { session: "t7" })).toMatchObject({ kind: "closed", receipt: { verb: "close" } });
  expect(killed).toEqual(["t7"]);
  stop.abort(); await following;
  expect(lines.map(line => line.kind === "event" ? `${line.type}:${line.session}` : line.kind)).toEqual(["missed", "turn_started:t7", "session_closed:t7"]);
});

it("an agent's child a person closes in Ovis is written as their close and leaves the agent's list at once", async () => {
  const lines: Record<string, any>[] = [];
  const stop = new AbortController();
  const following = hub.deviceEvents("phone", undefined, () => true, line => lines.push(line as Record<string, any>), stop.signal);
  // the pane was closed already (POST /api/pane/close): nothing is killed again here
  hub.personClosed("t5", "phone");
  expect(killed).toEqual([]);
  expect(audit().at(-1)).toMatchObject({ verb: "close", principal: "device", run: "device:phone", child: "t5", parent: "t1" });
  expect(JSON.parse(readFileSync(join(dir, "children.json"), "utf8"))).toEqual([]);
  expect(await lineCall(hub.address, { id: 1, contract: FAP_CONTRACT, token, verb: "send", args: { session: "t5", task: "x" } }, 2000)).toMatchObject({ error: { code: "unknown_session" } });
  // a person's own pane holds no child: closing it writes nothing
  hub.personClosed("t7", "phone");
  expect(audit().filter(row => row.verb === "close").map(row => row.child)).toEqual(["t5"]);
  stop.abort(); await following;
  expect(lines.filter(line => line.kind === "event").map(line => `${line.type}:${line.session}`)).toEqual(["session_closed:t5"]);
});

it("a closed child whose audit cannot be written still leaves the agent's list, its token and its event", async () => {
  rmSync(join(dir, "audit.jsonl"), { force: true });
  mkdirSync(join(dir, "audit.jsonl"));
  const lines: Record<string, any>[] = [];
  const stop = new AbortController();
  const following = hub.deviceEvents("phone", undefined, () => true, line => lines.push(line as Record<string, any>), stop.signal);
  expect(() => hub.personClosed("t5", "phone")).toThrow();
  expect(JSON.parse(readFileSync(join(dir, "children.json"), "utf8"))).toEqual([]);
  expect(await lineCall(hub.address, { id: 1, contract: FAP_CONTRACT, token, verb: "send", args: { session: "t5", task: "x" } }, 2000)).toMatchObject({ error: { code: "unknown_session" } });
  stop.abort(); await following;
  expect(lines.filter(line => line.kind === "event").map(line => `${line.type}:${line.session}`)).toEqual(["session_closed:t5"]);
});

it("a Stop naming a turn that is over presses nothing, though a newer turn typed in the terminal runs", async () => {
  const typed = hub.chatSent("t7", "claude", "fix the build", "window", clock)!;
  clock += 16_000;
  expect(await device(drive, "read", { session: "t7", what: "result", turn: typed.turn_id })).toMatchObject({ kind: "result" });
  terminals.set("t7", { ...terminals.get("t7"), status: { state: "working" } });
  expect(await device(drive, "interrupt", { session: "t7", turn: typed.turn_id })).toMatchObject({ outcome: "already_ended" });
  expect(pressed).toEqual([]);
});

it("two devices sending to one pane at once never get the same turn", async () => {
  const both = await Promise.all([device(drive, "send", { session: "t7", task: "one" }), device(laptop, "send", { session: "t7", task: "two" })]);
  const accepted = both.filter(reply => reply.kind === "accepted").map(reply => reply.turn_id);
  expect(new Set(accepted).size).toBe(accepted.length);
  expect(sent).toHaveLength(accepted.length);
});

it("a device's send that types nothing leaves an agent's child the agent's", async () => {
  expect(await device(drive, "send", { session: "t5", task: "two\nlines" })).toMatchObject({ error: { code: "bad_request" } });
  expect(await lineCall(hub.address, { id: 1, contract: FAP_CONTRACT, token, verb: "send", args: { session: "t5", task: "x" } }, 2000)).not.toMatchObject({ error: { code: "taken_over" } });
});

it("a device's send whose request already ended types nothing", async () => {
  const ended = new AbortController();
  ended.abort();
  expect(await hub.device({ contract: FAP_CONTRACT, verb: "send", args: { session: "t7", task: "late" } }, drive, ended.signal)).toMatchObject({ error: { code: "unavailable" } });
  expect(sent).toEqual([]);
});

it("a device's send a dialog stopped can go again with its key once the dialog is answered", async () => {
  blockNext = true;
  expect(await device(drive, "send", { session: "t7", task: "go", key: "k1" })).toMatchObject({ error: { code: "waiting_human" } });
  expect(await device(drive, "send", { session: "t7", task: "go", key: "k1" })).toMatchObject({ kind: "accepted", duplicate: false });
  expect(sent).toEqual([{ terminal: "t7", text: "go" }]);
});

it("a device's send never shares a turn number with a chat turn typed while it was checked", async () => {
  // a check of the send's that awaits: the chat types its own turn meanwhile
  const options = (hub as unknown as { terminal: { options: { guards?: { send: unknown[] } } } }).terminal.options;
  options.guards = { send: [{ id: "chat-meanwhile", stage: "after", check: async () => { hub.chatSent("t7", "claude", "from the chat", "window", clock); return null; } }] };
  try {
    expect(await device(drive, "send", { session: "t7", task: "from the phone" })).toMatchObject({ error: { code: "busy" } });
    expect(sent).toEqual([]);
  } finally { delete options.guards; }
});

it("an agent's child a device's send may have reached stays the person's", async () => {
  const realSend = core.send;
  core.send = async () => { core.send = realSend; throw new Error("the answer was lost"); };
  expect(await device(drive, "send", { session: "t5", task: "maybe went" })).toMatchObject({ error: { code: "unavailable" } });
  expect(await lineCall(hub.address, { id: 1, contract: FAP_CONTRACT, token, verb: "send", args: { session: "t5", task: "x" } }, 2000)).toMatchObject({ error: { code: "taken_over" } });
});
