import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FAP_CONTRACT, FAP_FACE, isRecord } from "../../../shared/harness-tool.ts";
import { AcpChildren, type AcpHc } from "../../acp/children.ts";
import { AgentDetector } from "../../agent-catalog-detect.ts";
import { HcConnection } from "../../herdr-core/connection.ts";
import { FakeHcCore } from "../../herdr-core/core.fake.ts";
import { lineCall } from "../../line-call.ts";
import { HERDR_CORE, serveRuntime } from "../../runtime/capabilities.ts";
import type { AcpSpec } from "../fap-specs.ts";
import { AgentToolHub } from "../hub.ts";

let dir: string, specsDir: string, token: string, hub: AgentToolHub, acp: AcpChildren, core: FakeHcCore, connection: HcConnection;
let keeper: Server | undefined, socket: Socket | undefined;
let seq: number, lead: boolean, grants: string[], mode: string, gate: boolean;
const sessionId = "fixture-session";
const spec: AcpSpec = { fap: 1, id: "example-acp", label: "External ACP", wire: "acp", command: ["./agent", "acp"],
  env: { FIXTURE_ENV: "selected" }, acp: { versions: [1], presets: { "read-only": { mode: "plan" }, "full-access": { config: { mode: "bypass" } },
    "accept-edits": { mode: "edit" }, auto: { mode: "automatic" } } } };

const row = (dir: string, raw: object) => socket?.write(`${JSON.stringify({ seq: ++seq, dir, client: 1, raw: JSON.stringify(raw) })}\n`);
const note = (method: string, params: object) => row("keeper", { method, params });
const setMode = (selected: string) => { mode = selected; note("_keeper/selections", { mode, allowAll: false }); };
function serveKeeper(path: string) {
  keeper = createServer(peer => {
    socket = peer;
    peer.setEncoding("utf8");
    let pending = "";
    peer.on("data", (chunk: string) => {
      const messages = (pending + chunk).split("\n");
      pending = messages.pop() ?? "";
      for (const line of messages) {
        const message: unknown = JSON.parse(line);
        if (!isRecord(message)) continue;
        const id = message.id;
        if ("replay" in message) {
          setMode(mode); note("_keeper/session", { sessionId });
          peer.write(`${JSON.stringify({ through: seq, client: 1 })}\n`);
        } else if (message.method === "session/set_mode" && isRecord(message.params) && typeof message.params.modeId === "string") {
          setMode(message.params.modeId); row("to-client", { id, result: {} });
        } else if (message.method === "_keeper/tool_check") {
          row("to-client", { id, result: gate && isRecord(message.params) && message.params.sessionId === sessionId && message.params.expectedMode === mode });
        } else if (message.method === "_keeper/tool_prompt" && message.expectedMode === mode) {
          row("to-agent", { id: "prompt-1", method: "session/prompt", params: message.params });
          row("from-agent", { id: "approval-1", method: "session/request_permission", params: {
            sessionId, toolCall: { title: "Private tool call" }, options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }],
          } });
          note("_keeper/delivered", { id, client: 1 });
        } else if (message.method === "_keeper/tool_stop") {
          row("to-client", { id, result: { stopping: true } });
        }
      }
    });
  }).listen(path);
}
beforeEach(() => {
  serveRuntime(HERDR_CORE);
  dir = mkdtempSync(join(tmpdir(), "acps-"));
  specsDir = join(dir, "drivers");
  mkdirSync(specsDir);
  writeFileSync(join(specsDir, "agent"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  writeFileSync(join(specsDir, "spec.json"), JSON.stringify(spec));
  seq = 0; lead = true; grants = []; mode = "ordinary"; gate = true;
  core = new FakeHcCore();
  core.onStart = terminal => {
    const root = terminal.argv[1];
    if (!root) throw new Error("Expected the keeper's state directory");
    serveKeeper(join(root, "acp.sock"));
  };
  connection = new HcConnection(() => core.transport());
  const hc: AcpHc = { call: (method, params) => {
    if (method === "terminal.kill") { socket?.destroy(); keeper?.close(); }
    return connection.call(method, params);
  } };
  acp = new AcpChildren(join(dir, "c"), { hc, keeperBin: () => "/fixture/keeper" });
  hub = new AgentToolHub({ dir, acp, specsDir, detector: new AgentDetector({ locate: async () => null, home: dir }),
    setting: () => ({ level: "start", depth: 1, harnesses: grants, lead }) });
  const key = hub.runs.reserve();
  key.bind({ self: "parent", root: key.id, started_by: null, depth: 0, harness: "fixture" });
  token = readFileSync(key.tokenFile, "utf8");
  hub.listen();
});
afterEach(() => {
  hub.close(); acp.close(); socket?.destroy(); keeper?.close(); socket = undefined; keeper = undefined;
  connection.close(); rmSync(dir, { recursive: true, force: true }); serveRuntime(null);
});
const call = (verb: string, args: object, contract: typeof FAP_CONTRACT | typeof FAP_FACE = FAP_CONTRACT) =>
  lineCall(hub.address, { contract, id: 1, token, verb, args }, 4000);
const open = (args: object = {}) => call("open", { harness: spec.id, wire: "acp", cwd: dir, ...args });

it("lists an installed ACP spec as external and distinguishes missing commands from invalid files", async () => {
  writeFileSync(join(specsDir, "missing.json"), JSON.stringify({ ...spec, id: "acp-missing", command: ["./missing"] }));
  writeFileSync(join(specsDir, "invalid.json"), JSON.stringify({ ...spec, id: "acp-invalid", acp: { versions: [2] } }));
  const reply: unknown = await call("harnesses", {}, FAP_FACE);
  expect(reply).toMatchObject({ kind: "ok", rejected: [{ path: join(specsDir, "invalid.json"), reason: expect.stringMatching(/^acp\.versions:/) }] });
  if (!isRecord(reply) || !Array.isArray(reply.harnesses)) throw new Error("Missing harness list");
  const rows = reply.harnesses.filter(isRecord);
  expect(rows.find(h => h.id === spec.id)).toMatchObject({
    label: spec.label, origin: "external", available: true, capabilities: { presets: ["read-only"] }, ovis: { capabilities: { drive: ["acp"] } },
  });
  expect(rows.find(h => h.id === "acp-missing")).toMatchObject({ origin: "external", available: false });
  expect(rows.find(h => h.id === "acp-invalid")).toBeUndefined();
});

it.each(["full-access", "accept-edits", "auto"])("refuses the %s preset even for a lead on ACP", async preset => {
  expect(await call("thread_create", { harness: spec.id, cwd: dir, permission_preset: preset }, FAP_FACE)).toMatchObject({ kind: "error", error: { code: "unsupported" } });
  expect(core.calls().filter(call => call.method === "terminal.run")).toEqual([]);
});

it.each(["bypass", "edit", "automatic"])("kills the keeper if the agent opens in wider mode %s", async initial => {
  mode = initial;
  expect(await open({ permission_preset: "read-only" })).toMatchObject({ error: { code: "not_granted" } });
  expect(mode).toBe(initial); // no transition out of a wider start can make it acceptable
  expect(core.calls().filter(call => call.method === "terminal.kill")).toHaveLength(1);
});

it("does not register an attachment if the keeper refuses the mode check", async () => {
  gate = false;
  expect(await open()).toMatchObject({ error: { code: "not_granted" } });
  expect(core.calls().filter(call => call.method === "terminal.kill")).toHaveLength(1);
});

it("opens the spec through the keeper with its pinned mode and refuses sends after a mode change", async () => {
  const opened: unknown = await open({ permission_preset: "read-only" });
  expect(opened).toMatchObject({ kind: "session", session: { drive: "acp", harness: spec.id, agent_session_id: sessionId } });
  if (!isRecord(opened) || !isRecord(opened.session) || typeof opened.session.address !== "string") throw new Error("Missing ACP session");
  const session = opened.session.address;
  expect(acp.forPane(session)?.client.sessionMode).toBe("plan");
  expect(core.calls().find(call => call.method === "terminal.run")?.params).toMatchObject({
    argv: expect.arrayContaining(["--ask-every-time", join(specsDir, "agent"), "acp"]), env: { FIXTURE_ENV: "selected" }, parent: "parent",
  });
  const client = acp.forPane(session)?.client;
  if (!client) throw new Error("Missing keeper client");
  const changed = Promise.withResolvers<void>();
  const off = client.onChange(() => { if (client.sessionMode === "bypass") changed.resolve(); });
  try { setMode("bypass"); await changed.promise; } finally { off(); }
  expect(await call("send", { session, task: "do not send" })).toMatchObject({ error: { code: "not_granted" } });
  expect(await call("close", { session })).toMatchObject({ closed: true });
});

it("opens ACP by default and shows the parent only the waiting state of a permission request", async () => {
  const opened: unknown = await open({ wire: undefined, task: "ask for permission" });
  expect(opened).toMatchObject({ kind: "session", session: { drive: "acp" }, sent: { accepted: true } });
  if (!isRecord(opened) || !isRecord(opened.session) || typeof opened.session.address !== "string") throw new Error("Missing ACP session");
  const session = opened.session.address;
  expect(await call("read", { session, what: "state", wait_s: 1 })).toMatchObject({
    kind: "state", state: { state: "waiting_human", on: "approval" },
  });
  expect(await call("read", { session, what: "transcript" })).toMatchObject({
    kind: "state", state: { state: "waiting_human", on: "approval" },
  });
  expect(await call("send", { session, answer: { question_id: "approval-1", choice: 0 } })).toMatchObject({ error: { code: "waiting_human" } });
});

it("uses the explicit grant without Lead agents and leaves an unmapped ordinary mode alone", async () => {
  lead = false;
  expect(await open()).toMatchObject({ error: { code: "not_granted" } });
  grants = [spec.id];
  writeFileSync(join(specsDir, "spec.json"), JSON.stringify({ ...spec, acp: {} }));
  const opened = await open();
  expect(opened).toMatchObject({ kind: "session", session: { drive: "acp", agent_session_id: sessionId } });
  expect(mode).toBe("ordinary");
});
