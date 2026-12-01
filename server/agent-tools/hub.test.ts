import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import * as herdr from "../herdr/client.ts";
import * as prompts from "../prompt.ts";
import * as conversation from "../conversation.ts";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FAP_CONTRACT, FAP_FACE, LEGACY_CONTRACT, harnessToolSetting, type HarnessToolSetting } from "../../shared/harness-tool.ts";
import { AcpChildren } from "../acp/children.ts";
import { lineCall } from "../line-call.ts";
import { PreferenceStore } from "../preferences.ts";
import type { Terminal } from "../herdr-core/hc-api.generated.ts";
import type { FapCore } from "./drivers/core.ts";
import { AgentToolHub } from "./hub.ts";

let dir: string, hub: AgentToolHub, token: string;
let setting: HarnessToolSetting;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ath-"));
  setting = harnessToolSetting(new PreferenceStore(dir).get().settings.agentHarnessTool);
  hub = new AgentToolHub({ dir, setting: () => setting, acp: new AcpChildren(join(dir, "acp")) });
  const key = hub.runs.reserve();
  key.bind({ self: "t1", root: key.id, started_by: null, depth: 0, harness: "fixture" });
  token = readFileSync(key.tokenFile, "utf8");
  hub.listen();
});
afterEach(() => { hub.close(); rmSync(dir, { recursive: true, force: true }); });
const call = (verb: string, args: object = {}, credential = token) =>
  lineCall(hub.address, { id: 1, contract: LEGACY_CONTRACT, token: credential, verb, args }, 2000);
const fap = (verb: string, args: object = {}, credential = token) =>
  lineCall(hub.address, { id: 1, contract: FAP_CONTRACT, token: credential, verb, args }, 2000);
const start = () => { setting = { level: "start", depth: 1, harnesses: ["gjc"] }; };

it("fap/1 offers the five calls and /0 its own verbs, each in its own envelope", async () => {
  start();
  expect(await fap("scope")).toEqual({ contract: "fap/1", kind: "scope", verbs: ["machines", "harnesses", "ls", "open", "send", "read", "interrupt", "close", "model", "events"] });
  expect(await call("scope")).toEqual({ contract: "ovis-harness/0", kind: "scope", verbs: ["machines", "harnesses", "ls", "read", "start", "send", "wait", "answer", "result", "ask", "stop"] });
  expect(await lineCall(hub.address, { id: 1, contract: "ovis-harness/9", token, verb: "scope", args: {} }, 2000)).toMatchObject({ contract: "fap/1", error: { code: "unknown_contract" } });
  // each contract knows only its own verbs
  expect(await fap("start", { harness: "gjc" })).toMatchObject({ contract: "fap/1", error: { code: "bad_request" } });
  expect(await call("open", { harness: "gjc" })).toMatchObject({ contract: "ovis-harness/0", error: { code: "bad_request" } });
});
it("fap/1 send takes a task or an answer, never both, and a key only with a task", async () => {
  start();
  for (const args of [{ session: "t9" }, { session: "t9", task: "x", answer: { question_id: "q" } }, { session: "t9", answer: { question_id: "q" }, key: "k" },
    { session: "t9", answer: { question_id: "q", choice: "1" } }, { session: "t9", answer: { question_id: "q", other: 1 } }]) {
    expect(await fap("send", args)).toMatchObject({ error: { code: "bad_request" } });
  }
  expect(await fap("send", { session: "t9", answer: { question_id: "q", choices: [0, 2] } })).toMatchObject({ error: { code: "unknown_session" } });
  expect(await fap("open", { harness: "gjc", wait_s: 5 })).toMatchObject({ error: { code: "bad_request" } });
  expect(await fap("read", { session: "t9", what: "screen", wait_s: 5 })).toMatchObject({ error: { code: "bad_request" } });
});
it("fap/1 says unsupported, not unavailable, for a wire or place this child cannot have", async () => {
  start();
  // what this PC has installed does not decide it: gjc has an ACP launch here, and no agent a terminal program
  hub.close();
  hub = new AgentToolHub({ dir, setting: () => setting, acp: new AcpChildren(join(dir, "acp")), resolve: () => ({ argv: ["/bin/true"] }), which: () => null });
  hub.listen();
  expect(await fap("open", { harness: "gjc", wire: "terminal" })).toMatchObject({ error: { code: "unsupported" } });
  // an agent that runs everything unasked has no mode that asks: not even read-only is a preset its ACP wire holds
  setting = { level: "start", depth: 1, harnesses: ["prime-agent"] };
  expect(await fap("open", { harness: "prime-agent", wire: "acp", permission_preset: "read-only" })).toMatchObject({ error: { code: "unsupported", message: expect.stringContaining("holds no permission preset") } });
  setting = { level: "start", depth: 1, harnesses: ["gjc"] };
  expect(await fap("open", { harness: "gjc", place: { workspace: "w1" } })).toMatchObject({ error: { code: "unsupported" } });
  expect(await fap("open", { harness: "gjc", place: { in: "elsewhere" } })).toMatchObject({ error: { code: "bad_request" } });
  expect(await fap("open", { harness: "gjc", place: { in: "parent", workspace: "w1" } })).toMatchObject({ error: { code: "bad_request" } });
});
it("no agent opens Antigravity, even where a person ticked it: its own run, a lead, a start elsewhere, another PC's agent", async () => {
  hub.close();
  setting = { level: "start", depth: 1, harnesses: ["agy"], lead: true };
  // every catalog agent installed here at a measured version
  const detector = { state: async () => ({ installed: true, version: "1.5.16" }), pathProblem: () => null } as never;
  hub = new AgentToolHub({ dir, setting: () => setting, acp: new AcpChildren(join(dir, "acp")), resolve: () => ({ argv: ["/bin/true"] }), which: () => null, detector });
  hub.listen();
  // both programs on PATH, whatever this PC has installed: agy's ACP launch resolves, so only person_only takes it out
  const bin = join(dir, "bin");
  mkdirSync(bin);
  for (const program of ["agy", "gjc"]) writeFileSync(join(bin, program), "#!/bin/sh\n", { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = bin;
  const listed = await lineCall(hub.address, { id: 1, contract: FAP_FACE, token, verb: "harnesses", args: {} }, 2000).finally(() => { process.env.PATH = path; }) as Record<string, any>;
  const row = (id: string) => listed.harnesses.find((h: Record<string, any>) => h.id === id);
  expect(row("agy")).toMatchObject({ available: false, ovis: { tier: "A", person_only: { reason: expect.stringContaining("personal Google sign-in"), see: expect.stringContaining("discuss.ai.google.dev") } } });
  expect(row("gjc")).toMatchObject({ available: true });
  expect(row("gjc").ovis).not.toHaveProperty("person_only");
  const refused = { error: { code: "person_only", message: expect.stringContaining("Gemini API key") } };
  expect(await fap("open", { harness: "agy", task: "x" })).toMatchObject(refused);
  expect(await call("start", { harness: "agy" })).toMatchObject(refused);
  expect(await fap("open", { harness: "agy", on: "desk", key: "k1" })).toMatchObject(refused);
  expect(await lineCall(hub.address, { id: 1, contract: FAP_FACE, token, verb: "thread_create", args: { harness: "agy", prompt: "x" } }, 2000))
    .toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "person_only" } } });
  const peer = { contract: FAP_CONTRACT, caller: { run: "r1" }, verb: "open", args: { harness: "agy", task: "x" } };
  expect(await hub.device(peer, { id: "a1b2c3d4e5f60718", role: "drive" }, new AbortController().signal)).toMatchObject(refused);
});
it("no agent reaches Antigravity under another name: a harness or FAP spec whose program is agy's", async () => {
  const bin = join(dir, "bin"), specs = join(dir, "drivers"), link = join(dir, "relay");
  mkdirSync(bin); mkdirSync(specs);
  writeFileSync(join(bin, "agy"), "#!/bin/sh\n", { mode: 0o755 });
  symlinkSync(join(bin, "agy"), link);
  writeFileSync(join(specs, "relay.json"), JSON.stringify({ fap: 1, id: "relay", label: "Relay", wire: "fap", command: [link] }));
  hub.close();
  setting = { level: "start", depth: 1, harnesses: ["opencode", "relay"], lead: true };
  const detector = { state: async () => ({ installed: false, version: null }), pathProblem: () => null } as never;
  hub = new AgentToolHub({ dir, specsDir: specs, setting: () => setting, acp: new AcpChildren(join(dir, "acp")), resolve: kind => kind === "opencode" ? { argv: [link, "acp"] } : null, which: () => null, detector });
  hub.listen();
  const path = process.env.PATH;
  process.env.PATH = bin;
  try {
    for (const harness of ["opencode", "relay"]) expect(await fap("open", { harness, task: "x" })).toMatchObject({ error: { code: "person_only" } });
    const listed = await lineCall(hub.address, { id: 1, contract: FAP_FACE, token, verb: "harnesses", args: {} }, 2000) as Record<string, any>;
    expect(listed.harnesses.find((h: Record<string, any>) => h.id === "relay")).toMatchObject({ available: false, ovis: { person_only: { see: expect.stringContaining("discuss.ai.google.dev") } } });
  } finally { process.env.PATH = path; }
});
it("a version manager's shim other agents share is not agy's, but a program asked for by agy's name through it is", async () => {
  const bin = join(dir, "bin"), specs = join(dir, "drivers"), shim = join(dir, "shim");
  mkdirSync(bin); mkdirSync(specs);
  writeFileSync(shim, "#!/bin/sh\n", { mode: 0o755 });
  for (const program of ["agy", "gjc", "AGY.EXE"]) symlinkSync(shim, join(bin, program));
  writeFileSync(join(specs, "relay.json"), JSON.stringify({ fap: 1, id: "relay", label: "Relay", wire: "fap", command: [join(bin, "agy")] }));
  // a name is the same whatever its case, as Windows finds programs
  writeFileSync(join(specs, "upper.json"), JSON.stringify({ fap: 1, id: "upper", label: "Upper", wire: "fap", command: [join(bin, "AGY.EXE")] }));
  hub.close();
  setting = { level: "start", depth: 1, harnesses: ["gjc", "relay"], lead: true };
  hub = new AgentToolHub({ dir, specsDir: specs, setting: () => setting, acp: new AcpChildren(join(dir, "acp")), resolve: kind => kind === "gjc" ? { argv: [join(bin, "gjc"), "--mode", "acp"] } : null, which: () => null });
  hub.listen();
  const path = process.env.PATH;
  process.env.PATH = bin;
  try {
    for (const harness of ["relay", "upper"]) expect(await fap("open", { harness, task: "x" })).toMatchObject({ error: { code: "person_only" } });
    expect(await fap("open", { harness: "gjc", wire: "terminal" })).not.toMatchObject({ error: { code: "person_only" } });
  } finally { process.env.PATH = path; }
});
it("an agent's Antigravity child from before takes no more tasks, settings or queued messages, and is still read and closed", async () => {
  const run = hub.runs.verify(token)!.id;
  hub.close();
  writeFileSync(join(dir, "children.json"), JSON.stringify([{ id: "c5", terminal: "t5", harness: "agy", parent: "t1", starter: run, run: "r5", created: Date.now(), held: false, drive: "terminal", turns: [],
    queue: [{ id: "c5.q1", task: "later", key: null, at: Date.now(), started: null, run }] }]));
  const sent: string[] = [];
  const core: FapCore = {
    run: async () => { throw new Error("not in this test"); },
    get: async address => (address === "t5" ? { address, labels: { "ovis.fap": "c5" }, reported: true, status: { state: "idle" }, turn: 0, finished_ms: null } : null) as Terminal | null,
    send: async (_terminal, text) => { sent.push(text); return { turn: 0, status: "working", started: true }; },
    interrupt: async () => ({ key: "esc", outcome: "stopped" }), kill: async () => {}, events: () => () => {},
  };
  setting = { level: "start", depth: 1, harnesses: ["agy"] };
  hub = new AgentToolHub({ dir, setting: () => setting, acp: new AcpChildren(join(dir, "acp")), core });
  hub.listen();
  const refused = { error: { code: "person_only", message: expect.stringContaining("Gemini API key") } };
  expect(await fap("send", { session: "t5", task: "more" })).toMatchObject(refused);
  expect(await fap("model", { session: "t5", model: "gemini-3-pro" })).toMatchObject(refused);
  // the queued message is looked at in its sender's queue; an interrupt, in the same queue, then waits behind it
  hub.settingsChanged();
  await fap("interrupt", { session: "t5" });
  const [kept] = JSON.parse(readFileSync(join(dir, "children.json"), "utf8"));
  expect(kept.queue).toEqual([expect.objectContaining({ id: "c5.q1", started: null, refused: expect.stringContaining("Gemini API key") })]);
  expect(sent).toEqual([]);
  expect(await fap("read", { session: "t5", what: "state" })).toMatchObject({ kind: "state" });
  expect(await fap("close", { session: "t5" })).toMatchObject({ kind: "closed" });
});
it("a view policy refuses open and owner reads, and interrupt and close still need a child", async () => {
  setting = { level: "view", depth: 1, harnesses: ["gjc"] };
  expect(await fap("open", { harness: "gjc" })).toMatchObject({ error: { code: "not_granted" } });
  expect(await fap("read", { session: "t9", what: "state", wait_s: 1 })).toMatchObject({ error: { code: "not_granted" } });
  expect(await fap("interrupt", { session: "t9" })).toMatchObject({ error: { code: "unknown_session" } });
  expect(await fap("close", { session: "t9" })).toMatchObject({ error: { code: "unknown_session" } });
  expect(await fap("scope")).toMatchObject({ verbs: ["machines", "harnesses", "ls", "read"] });
});
it("the MCP relay lists the FAP calls and still answers Ovis's fap/1 and ovis-harness/0 tool names", async () => {
  start();
  const relay = Bun.spawn([process.execPath, join(import.meta.dir, "mcp.ts"), "--socket", hub.address, "--token-file", join(dir, "agent-tools-token")], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  const key = hub.runs.verify(token);
  if (!key) throw new Error("missing run");
  await Bun.write(join(dir, "agent-tools-token"), token);
  const calls = [["agent_stop", { session: "t9" }], ["agent_close", { session: "t9" }], ["thread_close", { thread: "t9" }], ["thread_retract", { thread: "t9", turn_id: "c9.q1" }]] as const;
  relay.stdin.write([{ jsonrpc: "2.0", id: 1, method: "tools/list" }, ...calls.map(([name, args], at) => ({ jsonrpc: "2.0", id: at + 2, method: "tools/call", params: { name, arguments: args } }))].map(m => `${JSON.stringify(m)}\n`).join(""));
  relay.stdin.end();
  const replies = (await new Response(relay.stdout).text()).trim().split("\n").map(line => JSON.parse(line)).sort((a, b) => a.id - b.id);
  expect(await relay.exited).toBe(0);
  expect(replies[0].result.tools.map((tool: { name: string }) => tool.name)).toEqual(["harnesses", "devices", "thread_list", "thread_read", "thread_create", "thread_send", "thread_rename",
    "thread_interrupt", "thread_close", "models", "thread_set_model", "thread_set_reasoning"]);
  expect(replies[1].result.structuredContent).toMatchObject({ contract: "ovis-harness/0", error: { code: "unknown_session" } });
  expect(replies[2].result.structuredContent).toMatchObject({ contract: "fap/1", error: { code: "unknown_session" } });
  expect(replies[3].result).toMatchObject({ isError: true, structuredContent: { kind: "error", error: { code: "not_found", details: { ovis_code: "unknown_session" } } } });
  expect(replies[4].result).toMatchObject({ isError: true, structuredContent: { kind: "error", error: { code: "unsupported", details: { op: "thread_retract" } } } });
});

it("a pane registry that cannot be written does not stop a token run", async () => {
  mkdirSync(join(dir, "pane-runs.json"));
  expect(await call("scope")).toMatchObject({ kind: "scope" });
});

it("never consults a plain shell's prompt or contents for agent read", async () => {
  const snapshot = spyOn(herdr, "sessionSnapshot").mockResolvedValue({ protocol: 22, version: "fixture", agents: [], workspaces: [], tabs: [], layouts: [],
    panes: [{ pane_id: "shell", terminal_id: "term", agent: null, tab_id: "tab", workspace_id: "ws", focused: false, revision: 1, agent_status: "unknown" }] });
  const prompt = spyOn(prompts, "readPrompt").mockRejectedValue(new Error("unexpected content read"));
  try {
    expect(await call("ls")).toMatchObject({ sessions: [] });
    expect(await call("read", { session: "shell", what: "state" })).toMatchObject({ error: { code: "unknown_session" } });
    expect(prompt).not.toHaveBeenCalled();
  } finally { snapshot.mockRestore(); prompt.mockRestore(); }
});
it("drops a terminal result when its agent returns to work during the read", async () => {
  start();
  const pane = { pane_id:"agent", terminal_id:"term", agent:"claude", tab_id:"tab", workspace_id:"ws", focused:false, revision:1, agent_status:"done" as const };
  const snapshot = { protocol:22,version:"fixture",agents:[],workspaces:[],tabs:[],layouts:[],panes:[pane] };
  const snap = spyOn(herdr,"sessionSnapshot").mockResolvedValue(snapshot);
  const info = {agent:"claude",status:"done",prompt:null,pane,panes:[pane],snapshot};
  const prompt = spyOn(prompts,"readPrompt").mockResolvedValueOnce(info).mockResolvedValueOnce({...info,status:"working"});
  const history = spyOn(conversation,"paneConversation").mockResolvedValue({source:"claude-transcript",turns:[],metadata:{model:null,reasoning_effort:null},cursor:null,history_id:"fixture",version:"1"});
  try {
    const reply = await call("read",{session:"agent",what:"result"});
    expect(reply).toMatchObject({kind:"state",state:{state:"working"}});
    expect(reply).not.toHaveProperty("final_message");
  } finally { history.mockRestore(); prompt.mockRestore(); snap.mockRestore(); }
});

it("defaults to local delegation after an unrelated preference is saved and reloaded", async () => {
  new PreferenceStore(dir).set({ settings: { theme: "dark" } });
  setting = harnessToolSetting(new PreferenceStore(dir).get().settings.agentHarnessTool);
  expect(setting).toEqual({ level: "start", depth: 1, harnesses: ["claude", "codex", "copilot", "opencode", "agy", "gjc", "gemini", "kiro", "kimi", "qwen", "omo", "omp"] });
  expect(await call("scope")).toMatchObject({ verbs: expect.arrayContaining(["start", "send"]) });
});

it("a saved view policy still refuses start, send, wait, result and ask after restart", async () => {
  new PreferenceStore(dir).set({ settings: { agentHarnessTool: { level: "view", depth: 1, harnesses: ["gjc"] } } });
  setting = harnessToolSetting(new PreferenceStore(dir).get().settings.agentHarnessTool);
  for (const verb of ["start", "send", "wait", "result", "ask"]) expect(await call(verb)).toMatchObject({ error: { code: "not_granted" } });
  expect(await call("stop", { session: "other" })).toMatchObject({ error: { code: "unknown_session" } });
  expect(await call("scope")).toMatchObject({ verbs: ["machines", "harnesses", "ls", "read"] });
});
it("refuses a start on another machine without starting it", async () => {
  start();
  expect(await call("start", { on: "other", harness: "gjc" })).toMatchObject({ error: { code: "approval_required" } });
});
it("start takes no mode, args, model or env", async () => {
  start();
  for (const name of ["mode", "args", "model", "env"]) expect(await call("start", { harness: "gjc", [name]: "x" })).toMatchObject({ error: { code: "bad_request" } });
});
it("a send to oneself is refused", async () => {
  start();
  expect(await call("send", { session: "t1", task: "ignored" })).toMatchObject({ error: { code: "self_target" } });
});
it("tool discovery during session opening confers no data access; the depth ceiling also applies to RPC", async () => {
  start();
  const parent = hub.runs.verify(token);
  if (!parent) throw new Error("missing parent");
  const child = hub.runs.reserve(1);
  const secret = readFileSync(child.tokenFile, "utf8");
  expect(await call("scope", {}, secret)).toMatchObject({ verbs: ["machines","harnesses","ls","read"] });
  expect(await call("machines", {}, secret)).toMatchObject({ error: { code: "not_granted" } });
  child.bind({ self: "child", harness: "gjc", started_by: parent.id, root: parent.id, depth: 1 });
  expect(await call("send", { session: "other", task: "hello" }, secret)).toMatchObject({ error: { code: "not_granted" } });
  expect(await call("stop", { session: "other" }, secret)).toMatchObject({ error: { code: "unknown_session" } });
});
it.each([1,2,3] as const)("a run at depth %d cannot start, even with the local harness granted", async depth => {
  setting = { level: "start", depth, harnesses: ["gjc"] };
  const parent = hub.runs.verify(token);
  if (!parent) throw new Error("missing parent");
  let starter = parent.id;
  let leaf = "";
  for (let i = 1; i <= depth; i++) {
    const r = hub.runs.reserve();
    r.bind({ self: `child-${i}`, root: parent.id, depth: i, started_by: starter, harness: "gjc" });
    leaf = readFileSync(r.tokenFile, "utf8");
    starter = r.id;
  }
  expect(await call("start", { harness: "gjc" }, leaf)).toMatchObject({ error: { code: "depth_exceeded" } });
});
it("neither an unticked harness nor an approval verb can act", async () => {
  start();
  expect(await call("start", { harness: "other" })).toMatchObject({ error: { code: "not_granted" } });
  expect(await call("approve", { session: "t1" })).toMatchObject({ error: { code: "bad_request" } });
  expect(await call("scope", {}, "ordinary-http-token")).toMatchObject({ error: { code: "not_granted" } });
});
it("the 31st call in a minute is refused", async () => {
  for (let i = 0; i < 30; i++) expect(await call("scope")).toMatchObject({ kind: "scope" });
  hub.close();
  hub = new AgentToolHub({ dir, setting: () => setting, acp: new AcpChildren(join(dir, "acp")) });
  hub.listen();
  expect(await call("scope")).toMatchObject({ error: { code: "rate_limited" } });
});
it("the off switch rejects every verb and revokes credentials already issued", async () => {
  setting = { ...setting, level: "off" };
  hub.settingsChanged();
  expect(await call("read")).toMatchObject({ error: { code: "tools_off" } });
  expect(await call("stop", { session: "other" })).toMatchObject({ error: { code: "tools_off" } });
  start();
  expect(await call("scope")).toMatchObject({ error: { code: "not_granted" } });
});
it("depth holds from another process that uses the child's token", async () => {
  start();
  const parent = hub.runs.verify(token);
  if (!parent) throw new Error("missing parent");
  const child = hub.runs.reserve();
  child.bind({ self: "t2", root: parent.id, started_by: parent.id, depth: 1, harness: "gjc" });
  const relay = Bun.spawn([process.execPath, join(import.meta.dir, "mcp.ts"), "--socket", hub.address, "--token-file", child.tokenFile], {
    stdin: new Response(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "agent_start", arguments: { harness: "gjc" } } })}\n`),
    stdout: "pipe", stderr: "inherit",
  });
  const response = JSON.parse(await new Response(relay.stdout).text());
  expect(await relay.exited).toBe(0);
  expect(response.result.structuredContent).toMatchObject({ error: { code: "depth_exceeded" } });
  expect(await call("send", { session: "t1", task: "x" }, readFileSync(child.tokenFile, "utf8"))).toMatchObject({ error: { code: "ancestor_target" } });
});
