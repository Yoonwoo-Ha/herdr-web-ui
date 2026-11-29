import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import * as herdr from "../herdr/client.ts";
import * as prompts from "../prompt.ts";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FAP_CONTRACT } from "../../shared/harness-tool.ts";
import type { Terminal } from "../herdr-core/hc-api.generated.ts";
import { AcpChildren } from "../acp/children.ts";
import { lineCall } from "../line-call.ts";
import type { FapCore } from "./drivers/core.ts";
import { AgentToolHub } from "./hub.ts";

let dir: string, hub: AgentToolHub, token: string, runId: string;
const terminals = new Map<string, Partial<Terminal>>();
const core: FapCore = {
  run: async () => { throw new Error("not in this test"); },
  get: async address => (terminals.get(address) as Terminal | undefined) ?? null,
  send: async () => { throw new Error("not in this test"); },
  interrupt: async () => { throw new Error("not in this test"); },
  kill: async () => {},
  events: () => () => {},
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fap-events-"));
  terminals.clear();
  terminals.set("t5", { address: "t5", labels: { "ovis.fap": "c5" }, reported: true, status: { state: "idle" }, turn: 0, finished_ms: null });
  terminals.set("t7", { address: "t7", labels: { "ovis.owner": "user", "ovis.agent": "claude" }, reported: true, status: { state: "idle" }, turn: 0 });
  terminals.set("t8", { address: "t8", labels: {}, reported: true, status: { state: "idle" }, turn: 0 });
  const seed = new AgentToolHub({ dir, setting: () => ({ level: "start", depth: 1, harnesses: ["claude"] }), acp: new AcpChildren(join(dir, "acp")), core });
  const key = seed.runs.reserve();
  key.bind({ self: "t1", root: key.id, started_by: null, depth: 0, harness: "fixture" });
  token = readFileSync(key.tokenFile, "utf8"); runId = key.id;
  seed.close();
  // one terminal child of this run, as the ledger keeps it
  writeFileSync(join(dir, "children.json"), JSON.stringify([{ id: "c5", terminal: "t5", harness: "claude", parent: "t1", starter: runId, run: "r5", created: Date.now(), held: false, drive: "terminal", turns: [] }]));
  hub = new AgentToolHub({ dir, setting: () => ({ level: "start", depth: 1, harnesses: ["claude"] }), acp: new AcpChildren(join(dir, "acp")), core, which: () => null });
  hub.listen();
});
afterEach(() => { hub.close(); rmSync(dir, { recursive: true, force: true }); });

/** Opens the stream and hands back each line as it comes, until `count` lines came. */
async function stream(args: object, count: number, during: () => void = () => {}) {
  const lines: Record<string, any>[] = [];
  const { promise, resolve } = Promise.withResolvers<void>();
  let buffer = "";
  const socket = await Bun.connect({ unix: hub.address, socket: { data(_s, chunk) {
    buffer += chunk.toString();
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
      lines.push(JSON.parse(buffer.slice(0, at))); buffer = buffer.slice(at + 1);
      if (lines.length === 1) during();
      if (lines.length >= count) resolve();
    }
  } } });
  socket.write(`${JSON.stringify({ contract: FAP_CONTRACT, id: 1, token, verb: "events", args })}\n`);
  const late = setTimeout(resolve, 3000);
  await promise; clearTimeout(late); socket.end();
  return lines;
}

it("starts with what was missed, then tells only this run's own children, with no text", async () => {
  const lines = await stream({}, 2, () => {
    hub.events.emit({ session: "t9", type: "turn_started", turn_id: "other.1" });
    hub.events.emit({ session: "t5", type: "turn_started", turn_id: "c5.1" });
  });
  expect(lines).toEqual([
    { contract: "fap/1", kind: "missed", epoch: hub.events.epoch, seq: 0, sessions: [{ session: "t5", state: { state: "idle", turn: null }, turn_id: null }] },
    expect.objectContaining({ kind: "event", session: "t5", type: "turn_started", turn_id: "c5.1", seq: 2 }),
  ]);
});
it("a caller that reconnects with its last epoch and seq gets the events it missed, and a stale one gets missed", async () => {
  hub.events.emit({ session: "t5", type: "turn_started", turn_id: "c5.1" });
  hub.events.emit({ session: "t5", type: "turn_ended", turn_id: "c5.1", stop_reason: "end_turn", end_from: "hook", turn_end: "strong" });
  const replay = await stream({ after: { epoch: hub.events.epoch, seq: 1 } }, 1);
  expect(replay).toEqual([expect.objectContaining({ kind: "event", seq: 2, type: "turn_ended", turn_end: "strong" })]);
  const stale = await stream({ after: { epoch: "another-start", seq: 1 } }, 1);
  expect(stale).toEqual([expect.objectContaining({ kind: "missed", seq: 2 })]);
});
it("while a terminal child waits on a person's dialog, its reads give the state only and nothing is typed (G8)", async () => {
  terminals.set("t5", { ...terminals.get("t5"), status: { state: "blocked", kind: "permission", msg: "approve Bash: rm -rf build" } });
  const pane = { pane_id: "t5", terminal_id: "t5", agent: "claude", tab_id: "tab", workspace_id: "ws", focused: false, revision: 1, agent_status: "blocked" as const };
  const snapshot = { protocol: 22, version: "fixture", agents: [], workspaces: [], tabs: [], layouts: [], panes: [pane] };
  const snap = spyOn(herdr, "sessionSnapshot").mockResolvedValue(snapshot);
  const prompt = spyOn(prompts, "readPrompt").mockResolvedValue({ agent: "claude", status: "blocked", prompt: { question: "Allow rm -rf build?" }, pane, panes: [pane], snapshot } as never);
  const screen = spyOn(herdr, "paneRead").mockRejectedValue(new Error("the screen must not be read"));
  const call = (verb: string, args: object) => lineCall(hub.address, { id: 1, contract: FAP_CONTRACT, token, verb, args }, 2000);
  try {
    for (const what of ["screen", "transcript", "result", "state"]) {
      const reply = await call("read", { session: "t5", what });
      expect(reply).toMatchObject({ kind: "state", state: { state: "waiting_human" } });
      expect(JSON.stringify(reply)).not.toContain("rm -rf");
    }
    expect(await call("send", { session: "t5", task: "hi" })).toMatchObject({ error: { code: "waiting_human" } });
    expect(screen).not.toHaveBeenCalled();
  } finally { snap.mockRestore(); prompt.mockRestore(); screen.mockRestore(); }
});
it("a child that ended by itself is still closed by its parent, and a reconnect is told the close", async () => {
  terminals.set("t5", { ...terminals.get("t5"), finished_ms: 1 });
  const call = (verb: string, args: object) => lineCall(hub.address, { id: 1, contract: FAP_CONTRACT, token, verb, args }, 2000);
  expect(await call("close", { session: "t5" })).toMatchObject({ kind: "closed", closed: true, receipt: { verb: "close" } });
  expect(await call("close", { session: "t5" })).toMatchObject({ error: { code: "unknown_session" } });
  const replay = await stream({ after: { epoch: hub.events.epoch, seq: 0 } }, 1);
  expect(replay).toEqual([expect.objectContaining({ kind: "event", type: "session_closed", session: "t5" })]);
});
it("refuses an agent on a terminal a person opened, says why, and audits it; another session stays unknown", async () => {
  const call = (verb: string, args: object) => lineCall(hub.address, { id: 1, contract: FAP_CONTRACT, token, verb, args }, 2000);
  for (const verb of ["send", "interrupt", "close"]) {
    expect(await call(verb, verb === "send" ? { session: "t7", task: "hi" } : { session: "t7" })).toMatchObject({ error: { code: "not_owner", message: expect.stringContaining("belongs to a person") } });
  }
  expect(await call("send", { session: "t8", task: "hi" })).toMatchObject({ error: { code: "unknown_session" } });
  const audit = readFileSync(join(dir, "audit.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  expect(audit.map(row => [row.verb, row.child, row.refusal, row.run])).toEqual([["send", "t7", "not_owner", runId], ["interrupt", "t7", "not_owner", runId], ["close", "t7", "not_owner", runId]]);
});
