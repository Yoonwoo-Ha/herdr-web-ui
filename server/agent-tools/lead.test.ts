import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FAP_CONTRACT, type HarnessToolSetting } from "../../shared/harness-tool.ts";
import type { PaneModelState } from "../../shared/pane-model.ts";
import type { Terminal, TerminalRunParams } from "../herdr-core/hc-api.generated.ts";
import { AcpChildren } from "../acp/children.ts";
import { lineCall } from "../line-call.ts";
import type { FapCore } from "./drivers/core.ts";
import { ModelChangeFailed, type ModelChange, type ModelControl } from "./drivers/driver.ts";
import { AgentToolHub } from "./hub.ts";

/** FAP stage 6 (design 11): what a lead agent needs to run its lanes through FAP, and what stays closed without it. */
let dir: string, repo: string, hub: AgentToolHub, token: string, runId: string, other: string, setting: HarnessToolSetting, now: number;
let offered: PaneModelState | null, changes: ModelChange[], refuseChange: string | null;
const terminals = new Map<string, Partial<Terminal>>();
const runs: TerminalRunParams[] = [], sent: { terminal: string; text: string }[] = [];
const core: FapCore = {
  run: async spec => {
    runs.push(spec);
    const address = `t${20 + runs.length}`;
    const t = { address, labels: spec.labels ?? {}, reported: true, status: { state: "idle" }, turn: 0, finished_ms: null } as Partial<Terminal>;
    terminals.set(address, t);
    return t as Terminal;
  },
  get: async address => (terminals.get(address) as Terminal | undefined) ?? null,
  send: async (terminal, text) => { sent.push({ terminal, text }); return { turn: 0, status: "idle", started: true }; },
  interrupt: async () => { throw new Error("not in this test"); },
  kill: async address => { const t = terminals.get(address); if (t) terminals.set(address, { ...t, finished_ms: 1 }); },
  events: () => () => {},
};
const control: ModelControl = {
  read: async () => offered,
  change: async change => {
    if (refuseChange !== null) throw new ModelChangeFailed(refuseChange);
    changes.push(change);
    if (offered && "model" in change) offered = { ...offered, current: { ...offered.current, model: change.model } };
    if (offered && "effort" in change) offered = { ...offered, current: { ...offered.current, effort: change.effort } };
  },
};
const OMO: PaneModelState = {
  via: "omo", models: [{ id: "anthropic/claude-opus-5-5", label: "Opus" }, { id: "anthropic/claude-haiku-4-5", label: "Haiku" }],
  efforts: [{ id: "low", label: "low" }, { id: "high", label: "high" }], current: { model: "anthropic/claude-haiku-4-5", effort: "low" },
};
function hubFor() {
  const acp = new AcpChildren(join(dir, "acp"));
  acp.versionOutput = async () => "omo 5.1.86 (engine: senpi 2026.11.23)";
  return new AgentToolHub({ dir, setting: () => setting, acp, core, now: () => now, which: binary => binary === "omo" ? "/bin/omo" : null,
    modelControl: async pane => pane === "t5" ? control : null });
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fap-lead-"));
  repo = join(dir, "repo"); mkdirSync(repo);
  Bun.spawnSync(["git", "init", "-q", repo]);
  setting = { level: "start", depth: 1, harnesses: ["omo"] };
  now = Date.now();
  offered = OMO; changes = []; refuseChange = null; runs.length = 0; sent.length = 0;
  terminals.clear();
  terminals.set("t1", { address: "t1", labels: { "herdr.space": "w1", "herdr.tab": "tab1", "ovis.workspace": "Dori" }, reported: true, status: { state: "idle" }, turn: 0, finished_ms: null });
  terminals.set("t5", { address: "t5", labels: { "ovis.fap": "c5" }, reported: true, status: { state: "idle" }, turn: 0, finished_ms: null });
  terminals.set("t6", { address: "t6", labels: { "ovis.fap": "c6" }, reported: true, status: { state: "idle" }, turn: 0, finished_ms: null });
  const seed = hubFor();
  const key = seed.runs.reserve();
  key.bind({ self: "t1", root: key.id, started_by: null, depth: 0, harness: "fixture" });
  const second = seed.runs.reserve();
  second.bind({ self: "t2", root: second.id, started_by: null, depth: 0, harness: "fixture" });
  token = readFileSync(key.tokenFile, "utf8"); runId = key.id; other = readFileSync(second.tokenFile, "utf8");
  seed.close();
  writeFileSync(join(dir, "children.json"), JSON.stringify([
    { id: "c5", terminal: "t5", harness: "omo", parent: "t1", starter: runId, run: "r5", created: now, held: false, drive: "terminal", turns: [] },
    { id: "c6", terminal: "t6", harness: "omo", parent: "t9", starter: "someone-else", run: "r6", created: now, held: false, drive: "terminal", turns: [] },
  ]));
  hub = hubFor();
  hub.listen();
});
afterEach(() => { hub.close(); rmSync(dir, { recursive: true, force: true }); });
const call = (verb: string, args: object, credential = token) => lineCall(hub.address, { contract: FAP_CONTRACT, id: 1, token: credential, verb, args }, 5000) as Promise<Record<string, any>>;
const audit = () => readFileSync(join(dir, "audit.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>);
const lane = { harness: "omo", wire: "terminal", key: "lane-a", mode: "write", env: { DORI_LANE: "lane-a", DORI_HOME: "/home/x/.dori" }, place: { workspace: "new", name: "lane-a" } };
/** opens one lead child and answers it with the token of the child's own run */
async function openLane(args: object = lane) {
  setting = { ...setting, lead: true };
  const opened = await call("open", { cwd: repo, ...args });
  if (opened.kind !== "session") throw new Error(JSON.stringify(opened));
  return { opened, child: readFileSync(runs.at(-1)!.env!["OVIS_AGENT_TOKEN_FILE"]!, "utf8") };
}

describe("a child's model", () => {
  it("reads the models and levels its own child offers, and picks one of them through the agent's own controls", async () => {
    expect(await call("model", { session: "t5" })).toMatchObject({ kind: "model", session: "t5", models: OMO.models, current: { model: "anthropic/claude-haiku-4-5", effort: "low" } });
    expect(changes).toEqual([]);
    expect(await call("model", { session: "t5", model: "anthropic/claude-opus-5-5", effort: "high" })).toMatchObject({ kind: "model", current: { model: "anthropic/claude-opus-5-5", effort: "high" } });
    expect(changes).toEqual([{ model: "anthropic/claude-opus-5-5" }, { effort: "high" }]);
    expect(audit().at(-1)).toMatchObject({ verb: "model", child: "t5", run: runId });
  });
  it("picks nothing the agent does not offer, nothing on another's child, and says when the agent refused", async () => {
    expect(await call("model", { session: "t5", model: "openai/made-up" })).toMatchObject({ error: { code: "bad_request" } });
    expect(await call("model", { session: "t5", effort: "max" })).toMatchObject({ error: { code: "bad_request" } });
    expect(await call("model", { session: "t6", effort: "high" })).toMatchObject({ error: { code: "not_owner" } });
    refuseChange = "OmO refused the change";
    expect(await call("model", { session: "t5", effort: "high" })).toMatchObject({ error: { code: "unavailable", message: "OmO refused the change" } });
    expect(changes).toEqual([]);
    offered = null;
    expect(await call("model", { session: "t5" })).toMatchObject({ error: { code: "unsupported" } });
  });
});

describe("without Lead agents", () => {
  it("opens no child that edits, takes variables or a workspace of its own, and lists no claim", async () => {
    for (const asked of [{ mode: "write" }, { permission_preset: "accept-edits" }, { permission_preset: "auto" }, { env: { DORI_LANE: "a" } }, { place: { workspace: "new", name: "x" } }]) {
      expect(await call("open", { harness: "omo", wire: "terminal", cwd: repo, ...asked })).toMatchObject({ error: { code: "not_granted" } });
    }
    expect(runs).toEqual([]);
    expect((await call("scope", {})).verbs).not.toContain("claim");
    const ordinary = await call("open", { harness: "omo", wire: "terminal", cwd: repo });
    expect(runs[0]).toMatchObject({ argv: ["/bin/omo", "--permission-preset", "read-only"], parent: "t1" });
    expect(runs[0]!.outlive_parent).toBeUndefined();
    expect(ordinary).not.toHaveProperty("claim");
  });
});

describe("a lead agent", () => {
  it("opens a child that edits in its checkout, in a new workspace, with its own variables, and outlives the lead's pane", async () => {
    const { opened } = await openLane();
    expect(runs[0]).toMatchObject({ argv: ["/bin/omo", "--permission-preset", "full-access"], parent: "t1", outlive_parent: true, cwd: repo });
    expect(runs[0]!.env).toMatchObject({ DORI_LANE: "lane-a", DORI_HOME: "/home/x/.dori", OVIS_AGENT_SOCKET: hub.address });
    expect(runs[0]!.labels).toMatchObject({ "ovis.workspace": "lane-a", "ovis.owner": "agent" });
    expect(runs[0]!.labels!["herdr.space"]).not.toBe("w1");
    expect(JSON.parse(runs[0]!.labels!["ovis.worktree"]!)).toMatchObject({ repo_name: "repo" });
    expect(opened.session).toMatchObject({ lead: true, mode: "write", place: { workspace_id: runs[0]!.labels!["herdr.space"] } });
    expect(opened.claim).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(audit())).not.toContain("/home/x/.dori");
  });
  it("gives no child Ovis's or the core's variables, and no write mode outside a git checkout or over the home folder", async () => {
    setting = { ...setting, lead: true };
    for (const env of [{ PATH: "/evil" }, { OVIS_AGENT_SOCKET: "/x" }, { LD_PRELOAD: "/x.so" }, { DORI_LANE: "a\u001b]0;x" }]) {
      expect(await call("open", { harness: "omo", wire: "terminal", cwd: repo, env })).toMatchObject({ error: { code: "bad_request" } });
    }
    expect(await call("open", { harness: "omo", wire: "terminal", cwd: dir, mode: "write" })).toMatchObject({ error: { code: "bad_request" } });
    expect(await call("open", { harness: "omo", wire: "terminal", cwd: "/", mode: "write" })).toMatchObject({ error: { code: "bad_request" } });
    expect(runs).toEqual([]);
  });
  it("keeps a lead child in its lead's own tab by labels when it names no place", async () => {
    await openLane({ harness: "omo", wire: "terminal" });
    expect(runs[0]!.labels).toMatchObject({ "herdr.space": "w1", "herdr.tab": "tab1", "ovis.workspace": "Dori" });
  });
  it("opens a child in OmO's own accept-edits or auto preset, and reads it back as that preset", async () => {
    for (const preset of ["accept-edits", "auto"]) {
      const { opened } = await openLane({ harness: "omo", wire: "terminal", permission_preset: preset });
      expect(runs.at(-1)!.argv).toEqual(["/bin/omo", "--permission-preset", preset]);
      expect(opened.session).toMatchObject({ lead: true, mode: preset });
    }
  });
  it("opens the write mode for the preset full-access, never the ordinary mode in its place", async () => {
    const { opened } = await openLane({ harness: "omo", wire: "terminal", permission_preset: "full-access" });
    expect(runs.at(-1)!.argv).toEqual(["/bin/omo", "--permission-preset", "full-access"]);
    expect(opened.session).toMatchObject({ lead: true, mode: "write" });
  });
  it("creates an accept-edits thread through the FAP calls and reads it back as that preset and mode", async () => {
    setting = { ...setting, lead: true };
    const made = await lineCall(hub.address, { contract: "fap", id: 1, token, verb: "thread_create", args: { harness: "omo", wire: "terminal", cwd: repo, prompt: "start", permission_preset: "accept-edits" } }, 5000) as Record<string, any>;
    expect(made).toMatchObject({ kind: "ok", thread: { permission_preset: "accept-edits", ovis: { mode: "accept-edits" } } });
    expect(runs.at(-1)!.argv).toEqual(["/bin/omo", "--permission-preset", "accept-edits"]);
  });
  it("gives a lead child tasks of several lines for hours, and none once Lead agents is off", async () => {
    const { opened } = await openLane();
    now += 3 * 3_600_000;
    expect(await call("send", { session: opened.session.address, task: "Read your brief.\nReport when done." })).toMatchObject({ kind: "accepted" });
    expect(sent.at(-1)?.text).toBe("Read your brief.\nReport when done.");
    terminals.set(opened.session.address, { ...terminals.get(opened.session.address), turn: 1, status: { state: "done" } });
    now += 60_000;
    setting = { ...setting, lead: false };
    expect(await call("send", { session: opened.session.address, task: "more" })).toMatchObject({ error: { code: "not_granted" } });
    now += 22 * 3_600_000;
    setting = { ...setting, lead: true };
    expect(await call("send", { session: opened.session.address, task: "more" })).toMatchObject({ error: { code: "time_limit" } });
  });
  it("starts nothing a lead asked for once Lead agents is turned off while the child starts", async () => {
    setting = { ...setting, lead: true };
    hub.close();
    const acp = new AcpChildren(join(dir, "acp"));
    acp.versionOutput = async () => { setting = { ...setting, lead: false }; return "omo 5.1.86 (engine: senpi 2026.11.23)"; };
    hub = new AgentToolHub({ dir, setting: () => setting, acp, core, now: () => now, which: binary => binary === "omo" ? "/bin/omo" : null });
    hub.listen();
    expect(await call("open", { ...lane, cwd: repo })).toMatchObject({ error: { code: "not_granted" } });
    expect(runs).toEqual([]);
  });
  it("opens at most 32 lead children on a PC", async () => {
    const rows = Array.from({ length: 32 }, (_, i) => ({ id: `l${i}`, terminal: `t${100 + i}`, harness: "omo", parent: "t1", starter: runId, run: `rl${i}`, created: now, held: false, drive: "terminal", turns: [], lead: true }));
    hub.close();
    writeFileSync(join(dir, "children.json"), JSON.stringify(rows));
    hub = hubFor(); hub.listen();
    setting = { ...setting, lead: true };
    expect(await call("open", { harness: "omo", wire: "terminal", cwd: repo })).toMatchObject({ error: { code: "rate_limited" } });
  });
});

describe("a lead child's reports", () => {
  it("reach its lead as a fact on the lead's stream and as untrusted text it reads, never typed into the lead", async () => {
    const { opened, child } = await openLane();
    const session = opened.session.address;
    expect((await call("scope", {}, child)).verbs).toContain("report");
    const told: Record<string, any>[] = [];
    const off = hub.events.listen(event => told.push(event));
    expect(await call("report", { text: "lane-a: tests pass\nPR #12 opened", key: "r1" }, child)).toMatchObject({ kind: "reported", session, report_id: 1, duplicate: false });
    expect(await call("report", { text: "lane-a: tests pass\nPR #12 opened", key: "r1" }, child)).toMatchObject({ report_id: 1, duplicate: true });
    await call("report", { text: "lane-a: ready" }, child);
    off();
    expect(told).toEqual([expect.objectContaining({ session, type: "report", report_id: 1 }), expect.objectContaining({ session, type: "report", report_id: 2 })]);
    expect(JSON.stringify(told)).not.toContain("PR #12");
    expect(sent).toEqual([]);
    expect(await call("read", { session, what: "reports" })).toMatchObject({ kind: "reports", next: "2", items: [
      { id: 1, text: { untrusted: true, from: session, text: "lane-a: tests pass\nPR #12 opened" } }, { id: 2, text: { text: "lane-a: ready" } }] });
    expect(await call("read", { session, what: "reports", cursor: "2" })).toMatchObject({ items: [], next: "2" });
    expect(await call("read", { session, what: "reports" }, other)).toMatchObject({ error: { code: "not_owner" } });
    expect(JSON.stringify(audit())).not.toContain("PR #12");
  });
  it("stay readable after the lane's program ended, until its lead closes it", async () => {
    const { opened, child } = await openLane();
    const session = opened.session.address;
    await call("report", { text: "last words" }, child);
    await core.kill(session);
    expect(await call("read", { session, what: "reports" })).toMatchObject({ items: [{ id: 1, text: { text: "last words" } }] });
    expect(existsSync(join(dir, "reports", `${opened.session.uid}.jsonl`))).toBeTrue();
    expect(await call("close", { session })).toMatchObject({ kind: "closed" });
    expect(await call("read", { session, what: "reports" })).toMatchObject({ error: { code: "unknown_session" } });
    expect(existsSync(join(dir, "reports", `${opened.session.uid}.jsonl`))).toBeFalse();
  });
  it("come only from a lead's child while Lead agents is on", async () => {
    const { child } = await openLane();
    setting = { ...setting, lead: false };
    expect(await call("report", { text: "hi" }, child)).toMatchObject({ error: { code: "not_granted" } });
    expect(await call("report", { text: "hi" })).toMatchObject({ error: { code: "not_granted" } });
  });
});

describe("a lead's restart", () => {
  it("claims its children with the secret, which turns over, and the same open key finds them again", async () => {
    const { opened } = await openLane();
    const session = opened.session.address;
    expect((await call("scope", {}, other)).verbs).toContain("claim");
    expect(await call("claim", { session, secret: "A".repeat(43) }, other)).toMatchObject({ error: { code: "not_owner" } });
    const claimed = await call("claim", { session, secret: opened.claim }, other);
    expect(claimed).toMatchObject({ kind: "claimed", session });
    expect(claimed.claim).not.toBe(opened.claim);
    expect(await call("send", { session, task: "hi" })).toMatchObject({ error: { code: "not_owner" } });
    expect(await call("claim", { session, secret: opened.claim })).toMatchObject({ error: { code: "not_owner" } });
    expect(await call("send", { session, task: "hi" }, other)).toMatchObject({ kind: "accepted" });
    expect(audit().find(row => row.verb === "claim" && row.child === session)).toMatchObject({ asked_by: runId });
    expect(JSON.stringify(audit())).not.toContain(opened.claim);
  });
  it("finds a claimed child again by its open key after the run that opened it is gone", async () => {
    const { opened } = await openLane();
    hub.runs.revoke(runId);
    expect(await call("claim", { session: opened.session.address, secret: opened.claim }, other)).toMatchObject({ kind: "claimed" });
    expect(await call("open", { ...lane, cwd: repo }, other)).toMatchObject({ kind: "session", session: { address: opened.session.address } });
    expect(runs).toHaveLength(1);
  });
  it("gives no run a second child under a key it already opened one with", async () => {
    terminals.set("t2", { address: "t2", labels: {}, reported: true, status: { state: "idle" }, turn: 0, finished_ms: null });
    expect(await call("open", { harness: "omo", wire: "terminal", cwd: repo, key: "lane-a" }, other)).toMatchObject({ kind: "session" });
    const { opened } = await openLane();
    expect(await call("claim", { session: opened.session.address, secret: opened.claim }, other)).toMatchObject({ error: { code: "bad_request" } });
    expect(await call("send", { session: opened.session.address, task: "still mine" })).toMatchObject({ kind: "accepted" });
  });
  it("is not a way for an agent without Lead agents, nor into a session a person holds", async () => {
    const { opened } = await openLane();
    const session = opened.session.address;
    hub.personTyped(session);
    expect(await call("claim", { session, secret: opened.claim }, other)).toMatchObject({ error: { code: "taken_over" } });
    setting = { ...setting, lead: false };
    expect(await call("claim", { session, secret: opened.claim }, other)).toMatchObject({ error: { code: "not_granted" } });
  });
});
