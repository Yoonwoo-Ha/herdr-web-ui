import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpChildren } from "../../acp/children.ts";
import { lineCall } from "../../line-call.ts";
import { AgentToolHub } from "../hub.ts";
import { loadFapSpecs, type AcpSpec, type NativeSpec } from "../fap-specs.ts";
import { isRecord, type HarnessToolSetting } from "../../../shared/harness-tool.ts";

let dir: string, folder: string, token: string, hub: AgentToolHub, level: HarnessToolSetting["level"], lead: boolean, granted: string[];
const spec: NativeSpec = { fap: 1, id: "wire-test", label: "Wire fixture", wire: "fap", command: [process.execPath, join(import.meta.dir, "..", "fap-agent.fake.ts")], steer: true, resume: true };
const put = (name: string, value: object) => writeFileSync(join(folder, name), JSON.stringify(value));
const startHub = () => new AgentToolHub({ dir, specsDir: folder, acp: new AcpChildren(join(dir, "acp")), setting: () => ({ level, depth: 1, harnesses: granted, lead }) });
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fw-")); folder = join(dir, "drivers"); mkdirSync(folder); put("test.json", spec); level = "start"; lead = true; granted = [];
  hub = startHub();
  const key = hub.runs.reserve();
  key.bind({ self: "parent1", harness: "fixture", started_by: null, depth: 0, root: key.id });
  token = readFileSync(key.tokenFile, "utf8"); hub.listen();
});
afterEach(() => { hub.close(); rmSync(dir, { force: true, recursive: true }); });
const call = (verb: string, args: object, credential = token) => lineCall(hub.address, { id: 1, contract: "fap/1", token: credential, verb, args }, 4000);
const open = (args: object = {}) => call("open", { harness: spec.id, cwd: dir, ...args });
const result = (session: string) => call("read", { session, what: "result", wait_s: 2 });
function text(reply: unknown, path: string): string {
  let value = reply;
  for (const key of path.split(".")) value = isRecord(value) ? value[key] : undefined;
  if (typeof value !== "string") throw new Error(`Missing ${path} in ${JSON.stringify(reply)}`);
  return value;
}

it("boots only at send, stops at idle, and resumes the agent's id and file in a new process", async () => {
  const made = await open({ task: "first", wait_s: 2, model: "model-x", permission_preset: "read-only", reasoning: "low" });
  expect(made).toMatchObject({ kind: "session", session: { drive: "fap", real_tui: "none" }, result: { end_from: "fap", answer_from: "fap", fidelity: "exact", turn_end: "strong",
    usage: { tokens: 17, cost: { amount: 0.004, currency: "USD" } } } });
  const one = JSON.parse(text(made, "result.final_message.text"));
  expect(one).toMatchObject({ task: "first", preface: true, thread: text(made, "session.uid"), version: "1", model: "model-x", preset: "read-only", reasoning: "low" });
  expect(one.session).toBeUndefined();
  const session = text(made, "session.address");
  await call("send", { session, task: "second", key: "second" });
  const two = JSON.parse(text(await result(session), "final_message.text"));
  expect(two).toMatchObject({ task: "second", preface: false, thread: one.thread, session: `saved-${one.thread}`, file: "conversation.log" });
  expect(two.pid).not.toBe(one.pid);
  expect(await call("send", { session, task: "second", key: "second" })).toMatchObject({ duplicate: true });
  expect(await call("close", { session })).toMatchObject({ closed: true });
  expect(() => process.kill(two.pid, 0)).toThrow();
});
it("keeps a busy turn's identity through steers and abort, and never reports a declined steer as delivered", async () => {
  const made = await open({ task: "hold" }), session = text(made, "session.address"), turn = text(made, "sent.turn_id");
  expect(await call("send", { session, task: "regular" })).toMatchObject({ error: { code: "busy" } });
  expect(await call("send", { session, task: "adjust", delivery: "steer" })).toMatchObject({ turn_id: turn, delivery: "steer" });
  expect(await call("send", { session, task: "decline", delivery: "steer" })).toMatchObject({ error: { code: "busy" } });
  expect(await call("interrupt", { session, turn })).toMatchObject({ outcome: "stopped" });
  expect(await result(session)).toMatchObject({ stop_reason: "cancelled", end_from: "fap" });
  await call("close", { session });
});
it("restores results and the session reference without making an older bridge read native rows", async () => {
  const made = await open({ task: "first", wait_s: 2 }), session = text(made, "session.address");
  expect(JSON.parse(readFileSync(join(dir, "children.json"), "utf8"))).toEqual([]);
  hub.close(); hub = startHub(); hub.listen();
  expect(await result(session)).toMatchObject({ turn_id: text(made, "sent.turn_id"), end_from: "fap" });
  await call("send", { session, task: "after restart" });
  expect(JSON.parse(text(await result(session), "final_message.text"))).toMatchObject({ task: "after restart", session: `saved-${text(made, "session.uid")}`, preface: false });
  await call("close", { session });
});
it("preserves the agent error, rejects an unaccepted prompt, and distinguishes an early exit from a real end frame", async () => {
  const made = await open({ task: "fail", wait_s: 2 }), session = text(made, "session.address");
  expect(made).toMatchObject({ result: { end_from: "fap", error: { untrusted: true, text: "fixture quota exhausted" } } });
  expect(await call("send", { session, task: "refuse" })).toMatchObject({ error: { message: "fixture refused input" } });
  expect(await call("send", { session, task: "crash" })).toMatchObject({ kind: "accepted" });
  expect(await result(session)).toMatchObject({ end_from: "process", answer_from: null, error: { text: expect.stringContaining("fixture lost its model") } });
  await call("close", { session });
  put("test.json", { ...spec, env: { FIXTURE_START: "broken", FIXTURE_KEY: "sk-fixture-secret" } });
  const broken = await open({ task: "never delivered" });
  expect(broken).toMatchObject({ sent: null, send_error: { message: expect.stringContaining("fixture cannot open its model with key [redacted]") } });
  expect(JSON.stringify(broken)).not.toContain("sk-fixture-secret");
});
it("does not turn an installation into a grant for view, off, a deeper caller, or another owner", async () => {
  for (const policy of ["view", "off"] as const) { level = policy; expect(await open()).toMatchObject({ kind: "refusal" }); }
  level = "start";
  const made = await open(), session = text(made, "session.address");
  const stranger = hub.runs.reserve(); stranger.bind({ self: "parent2", started_by: null, depth: 0, root: stranger.id, harness: "fixture" });
  expect(await call("send", { session, task: "other owner" }, readFileSync(stranger.tokenFile, "utf8"))).toMatchObject({ error: { code: "not_owner" } });
  const leaf = hub.runs.reserve(); leaf.bind({ self: session, started_by: stranger.id, depth: 1, root: stranger.id, harness: spec.id });
  expect(await call("open", { harness: spec.id, cwd: dir }, readFileSync(leaf.tokenFile, "utf8"))).toMatchObject({ error: { code: "depth_exceeded" } });
  put("test.json", { ...spec, default_model: "replacement" });
  expect(await call("send", { session, task: "new binary must not inherit this thread" })).toMatchObject({ error: { code: "not_granted" } });
  await call("close", { session });
});
it("opens an attached agent for a lead agent or one the person granted it to, read-only unless a lead asks wider", async () => {
  lead = false;
  expect(await open()).toMatchObject({ error: { code: "not_granted" } });
  granted = [spec.id];
  expect(await open({ permission_preset: "full-access" })).toMatchObject({ error: { code: "not_granted" } });
  const made = await open({ task: "first", wait_s: 2 });
  expect(JSON.parse(text(made, "result.final_message.text"))).toMatchObject({ preset: "read-only" });
  await call("close", { session: text(made, "session.address") });
});
it("runs an interpreter's script from the spec's folder, never code it would find from the caller's folder", () => {
  put("run.json", { ...spec, id: "by-run", command: ["bun", "run", "agent.ts"] });
  put("inline.json", { ...spec, id: "by-module", command: ["python3", "-m", "agent"] });
  put("later.json", { ...spec, id: "later", command: ["bun", "--smol", "agent.ts"] });
  const { specs, rejected } = loadFapSpecs(folder);
  expect(rejected.map(x => x.file.split("/").at(-1)).sort()).toEqual(["inline.json", "run.json"]);
  expect(specs.find(s => s.id === "later")?.command).toEqual(["bun", "--smol", join(folder, "agent.ts")]);
});
it("lists only runnable wire formats and names the bad field of each rejected attachment", () => {
  const fields = { fap: 2, id: "x", label: 42, wire: "terminal", command: "shell", default_model: {}, env: { bad: 1 }, usage: "usd", resume: 1, steer: "yes" };
  for (const [field, invalid] of Object.entries(fields)) put(`bad-${field}.json`, { ...spec, [field]: invalid });
  writeFileSync(join(folder, "broken.json"), "{");
  put("shadows.json", { ...spec, id: "claude" });
  const { specs, rejected } = loadFapSpecs(folder);
  expect(specs).toEqual([spec]);
  expect(rejected.map(x => x.reason.split(":")[0]).sort()).toEqual([...Object.keys(fields), "JSON", "id"].sort());
});

it("loads ACP v1 specs with anchored scripts and rejects invalid ACP fields by name", () => {
  const acp: AcpSpec = { fap: 1, id: "acp-test", label: "ACP fixture", wire: "acp", command: ["bun", "agent.ts"],
    env: { FIXTURE: "1" }, usage: "tokens", default_model: "fixture-model",
    acp: { versions: [2, 1], presets: { "read-only": { mode: "plan", config: { ask: true }, args: ["--ask"] } }, reasoning: ["low"], fs: false } };
  put("acp.json", acp);
  put("default-acp.json", { ...acp, id: "acp-default", acp: undefined });
  const bad = [
    ["acp", { acp: [] }],
    ["acp.versions", { acp: { versions: [2] } }],
    ["acp.versions", { acp: { versions: [1, "2"] } }],
    ["acp.presets", { acp: { presets: [] } }],
    ["acp.presets.ordinary", { acp: { presets: { ordinary: {} } } }],
    ["acp.presets.full-access.mode", { acp: { presets: { "full-access": { mode: "" } } } }],
    ["acp.presets.auto.args", { acp: { presets: { auto: { args: [1] } } } }],
    ["acp.presets.accept-edits.config", { acp: { presets: { "accept-edits": { config: [] } } } }],
    ["acp.presets.read-only.mode", { acp: { presets: { "read-only": { config: { ask: true } } } } }],
    ["acp.reasoning", { acp: { reasoning: "low" } }],
    ["acp.fs", { acp: { fs: "yes" } }],
    ["command", { command: ["python3", "-m", "agent"] }],
    ["id", { id: "claude" }],
  ] as const;
  for (const [index, [, change]] of bad.entries()) put(`bad-acp-${index}.json`, { ...acp, id: `bad-acp-${index}`, ...change });
  const { specs, rejected } = loadFapSpecs(folder);
  expect(specs.find(s => s.id === acp.id)).toEqual({ ...acp, command: ["bun", join(folder, "agent.ts")] });
  expect(specs.find(s => s.id === "acp-default")?.wire).toBe("acp");
  for (const [index, [field]] of bad.entries()) {
    expect(rejected.find(row => row.file === join(folder, `bad-acp-${index}.json`))?.reason.split(":")[0]).toBe(field);
  }
});
