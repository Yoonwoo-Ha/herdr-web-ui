import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HerdrPane, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import * as claudeSessions from "../agents/claude/claude-sessions.ts";
import { claudeProjectDir } from "../agents/claude/claude-store.ts";
import * as herdr from "../herdr/client.ts";
import * as served from "../runtime/capabilities.ts";
import { paneConversation } from "./conversation.ts";
import { forgetTranscriptState } from "./transcript-state.ts";

const SESSION = "1a2b3c4d-5e6f-4789-abcd-0123456789ab";
const PANES = [["pane-a", 4_190_011, "a"], ["pane-b", 4_190_012, "b"]] as const;

describe.each([["Herdr 1", served.HERDR], ["herdr-core", served.HERDR_CORE]] as const)("the account of a pane's Claude on %s", (_name, runtime) => {
  let root: string;
  const dir = (account: string) => join(root, `.claude-${account}`);
  const transcript = (account: string) => join(dir(account), "projects", claudeProjectDir(root));
  const write = (account: string) => {
    mkdirSync(transcript(account), { recursive: true });
    writeFileSync(join(transcript(account), `${SESSION}.jsonl`), `${JSON.stringify({ type: "user", uuid: "u1", sessionId: SESSION, entrypoint: "cli", message: { role: "user", content: "Hello" } })}\n`);
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ovis-key-"));
    const panes = PANES.map(([pane_id, , account]) => ({
      pane_id, terminal_id: pane_id, workspace_id: "w1", tab_id: "t1", cwd: root, foreground_cwd: root, agent: "claude", agent_status: "idle",
      agent_session: { agent: "claude", source: "herdr:claude", kind: "id", value: SESSION }, focused: account === "a",
    }) as HerdrPane);
    for (const [, pid, account] of PANES) {
      mkdirSync(dir(account));
      writeFileSync(join(dir(account), ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: `uuid-${account}`, emailAddress: `${account}@example.com` } }));
      claudeSessions.processDirs.set(`${pid}\0claude`, { read: { source: { state: "override", dir: dir(account) }, legacy: dir(account) }, at: Date.now() });
    }
    spyOn(served, "capabilities").mockReturnValue(runtime);
    spyOn(herdr, "sessionSnapshot").mockResolvedValue({ panes, agents: [] } as unknown as SessionSnapshot);
    spyOn(herdr, "paneProcessInfo").mockImplementation(async (pane_id) => ({ pane_id, foreground_processes: [{ pid: PANES.find(([id]) => id === pane_id)![1], name: "claude", argv: ["claude"] }] }));
  });

  afterEach(() => {
    mock.restore();
    forgetTranscriptState();
    for (const [, pid] of PANES) claudeSessions.processDirs.delete(`${pid}\0claude`);
    rmSync(root, { recursive: true, force: true });
  });

  const keys = () => Promise.all(PANES.map(async ([pane]) => (await paneConversation(pane)).usage_key));

  it("is its own config directory's, before its first message and after it", async () => {
    expect(await keys()).toEqual(["claude:uuid-a", "claude:uuid-b"]);
    write("a");
    write("b");
    expect(await keys()).toEqual(["claude:uuid-a", "claude:uuid-b"]);
  });

  it.skipIf(process.platform === "win32")("stays its own where two accounts share one projects folder", async () => {
    write("a");
    symlinkSync(join(dir("a"), "projects"), join(dir("b"), "projects"));
    expect(await keys()).toEqual(["claude:uuid-a", "claude:uuid-b"]);
  });

  it("is on the answer's own field alone, which the route holds back, never in its metadata", async () => {
    write("a");
    const answer = await paneConversation("pane-a");
    expect(answer.usage_key).toBe("claude:uuid-a");
    expect(JSON.stringify({ ...answer, usage_key: undefined })).not.toMatch(/uuid-a|example\.com/);
  });

  it("is never that of a directory only the flattened `ps` line names", async () => {
    claudeSessions.processDirs.set(`${PANES[1][1]}\0claude`, { read: { source: { state: "override", dir: dir("b") }, legacy: dir("a") }, at: Date.now() });
    expect(await keys()).toEqual(["claude:uuid-a", "claude:uuid-b"]);
    write("a");
    expect(await keys()).toEqual(["claude:uuid-a", "claude:uuid-b"]);
  });

  it("is not known where the pane's Claude has two config directories exported", async () => {
    const read = await claudeSessions.environSource(`CLAUDE_CONFIG_DIR=${dir("a")}\0CLAUDE_CONFIG_DIR=${dir("b")}\0`);
    claudeSessions.processDirs.set(`${PANES[1][1]}\0claude`, { read, at: Date.now() });
    expect(await keys()).toEqual(["claude:uuid-a", undefined]);
    write("a");
    expect(await keys()).toEqual(["claude:uuid-a", undefined]);
  });

  it("is not known where the server's store stands in for the pane's, before its first message and after it", async () => {
    const configured = process.env["CLAUDE_CONFIG_DIR"];
    process.env["CLAUDE_CONFIG_DIR"] = dir("a");
    claudeSessions.processDirs.set(`${PANES[1][1]}\0claude`, { read: { source: { state: "absent" }, legacy: null, home: join(root, "no-such-home") }, at: Date.now() });
    try {
      expect(await keys()).toEqual(["claude:uuid-a", undefined]);
      write("a");
      expect((await paneConversation("pane-b")).turns).toHaveLength(1);
      expect(await keys()).toEqual(["claude:uuid-a", undefined]);
    } finally {
      if (configured === undefined) delete process.env["CLAUDE_CONFIG_DIR"]; else process.env["CLAUDE_CONFIG_DIR"] = configured;
    }
  });
});
