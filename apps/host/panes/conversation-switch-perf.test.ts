import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { HerdrPane, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import * as herdr from "../herdr/client.ts";
import * as filePool from "../platform/file-pool.ts";
import { claudeProjectDir } from "../agents/claude/claude-store.ts";
import { paneConversation } from "./conversation.ts";
import { ConversationMonitor } from "./conversation-monitor.ts";
import { clearCommandsCache, scanPaneCommands, setCommandsCacheTtl } from "./commands.ts";
import { forgetPaneTranscriptState, forgetTranscriptState } from "./transcript-state.ts";

const tempRoots: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  forgetTranscriptState();
  clearCommandsCache();
  setCommandsCacheTtl();
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("conversation switch optimizations", () => {
  it("skips agentGet for snapshot Claude panes and avoids a 2nd paneTranscript on unchanged reads", async () => {
    const home = tempDir("ovis-conv-perf-");
    const prevHome = process.env["HOME"];
    const prevConfig = process.env["CLAUDE_CONFIG_DIR"];
    const session = "1a2b3c4d-5e6f-4789-abcd-0123456789ab";
    const configDir = join(home, ".claude");
    const cwd = join(home, "project");
    const project = join(configDir, "projects", claudeProjectDir(cwd));
    mkdirSync(project, { recursive: true });
    const transcript = join(project, `${session}.jsonl`);
    writeFileSync(transcript, [
      { type: "user", uuid: "u1", timestamp: "2026-10-29T08:00:00Z", message: { role: "user", content: "Hello" } },
      { type: "assistant", uuid: "a1", parentUuid: "u1", timestamp: "2026-10-29T08:00:01Z", message: { role: "assistant", model: "claude-test", content: [{ type: "text", text: "Hi there" }] } },
    ].map((row) => JSON.stringify(row)).join("\n") + "\n");

    const pane: HerdrPane = {
      pane_id: "claude-perf-1",
      terminal_id: "claude-perf-1",
      workspace_id: "w1",
      tab_id: "t1",
      cwd,
      foreground_cwd: cwd,
      agent: "claude",
      agent_status: "idle",
      agent_session: { agent: "claude", source: "herdr:claude", kind: "id", value: session },
      focused: true,
    } as HerdrPane;

    let snapshotCalls = 0;
    let agentGetCalls = 0;
    const snapshot = spyOn(herdr, "sessionSnapshot").mockImplementation(async () => {
      snapshotCalls += 1;
      return { panes: [pane], agents: [] } as unknown as SessionSnapshot;
    });
    const rpc = spyOn(herdr, "herdrRpc").mockImplementation(async (method: string) => {
      if (method === "agent.get") agentGetCalls += 1;
      return { process_info: { foreground_processes: [] } } as never;
    });
    process.env["HOME"] = home;
    process.env["CLAUDE_CONFIG_DIR"] = configDir;
    try {
      // Cold read: warms transcriptRevisions and skips agent.get because pane carries agent_session.
      const first = await paneConversation(pane.pane_id);
      expect(first.source).toBe("claude-transcript");
      expect(agentGetCalls).toBe(0);

      // Warm / unchanged repeat read still rechecks pane binding while skipping agent.get completely.
      const before = snapshotCalls;
      const second = await paneConversation(pane.pane_id);
      expect(second.version).toBe(first.version);
      expect(snapshotCalls - before).toBe(2);
      expect(agentGetCalls).toBe(0);
    } finally {
      snapshot.mockRestore();
      rpc.mockRestore();
      if (prevHome === undefined) delete process.env["HOME"]; else process.env["HOME"] = prevHome;
      if (prevConfig === undefined) delete process.env["CLAUDE_CONFIG_DIR"]; else process.env["CLAUDE_CONFIG_DIR"] = prevConfig;
    }
  });
});

describe("ConversationMonitor transcript LRU", () => {
  it("retains resolved transcripts across unwatch/watch, respects LRU bound, and invalidates on forget", async () => {
    const home = tempDir("ovis-mon-lru-");
    const prevHome = process.env["HOME"];
    const prevConfig = process.env["CLAUDE_CONFIG_DIR"];
    const configDir = join(home, ".claude");
    const cwd = join(home, "work");
    const project = join(configDir, "projects", claudeProjectDir(cwd));
    mkdirSync(project, { recursive: true });

    const panesById = new Map<string, HerdrPane>();
    for (let i = 0; i < 18; i++) {
      const hex = i.toString(16).padStart(12, "0");
      const session = `1a2b3c4d-5e6f-4789-abcd-${hex}`;
      writeFileSync(join(project, `${session}.jsonl`), `${JSON.stringify({ type: "user", uuid: "u1", message: { role: "user", content: `hi ${i}` } })}\n`);
      const id = `pane-${i}`;
      panesById.set(id, {
        pane_id: id,
        terminal_id: id,
        workspace_id: "w1",
        tab_id: `t${i}`,
        cwd,
        foreground_cwd: cwd,
        agent: "claude",
        agent_status: "idle",
        agent_session: { agent: "claude", source: "herdr:claude", kind: "id", value: session },
        focused: false,
      } as HerdrPane);
    }

    let snapshotCalls = 0;
    const snapshot = spyOn(herdr, "sessionSnapshot").mockImplementation(async () => {
      snapshotCalls += 1;
      return { panes: [...panesById.values()], agents: [] } as unknown as SessionSnapshot;
    });
    const rpc = spyOn(herdr, "herdrRpc").mockResolvedValue({ process_info: { foreground_processes: [] } } as never);
    process.env["HOME"] = home;
    process.env["CLAUDE_CONFIG_DIR"] = configDir;

    const events: { paneId: string; signature: string }[] = [];
    const monitor = new ConversationMonitor((paneId, signature) => events.push({ paneId, signature }));
    const waitEvent = async (paneId: string, after: number) => {
      const deadline = Date.now() + 3_000;
      while (!events.slice(after).some((e) => e.paneId === paneId)) {
        if (Date.now() >= deadline) throw new Error(`timed out waiting for ${paneId}`);
        await Bun.sleep(5);
      }
    };

    try {
      // Cold watch resolves via sessionSnapshot.
      monitor.watch("pane-0");
      await waitEvent("pane-0", 0);
      expect(snapshotCalls).toBe(1);

      // Unwatch retains pane-0 in LRU; re-watching skips cold discovery (0 new sessionSnapshot calls).
      monitor.unwatch("pane-0");
      expect(monitor.retainedSize).toBe(1);
      const eventsBefore = events.length;
      const snapshotsBefore = snapshotCalls;
      monitor.watch("pane-0");
      expect(events.slice(eventsBefore).some((e) => e.paneId === "pane-0")).toBe(true);
      await Promise.resolve();
      expect(snapshotCalls).toBe(snapshotsBefore);

      // Forgetting a pane invalidates its retained transcript on next watch.
      monitor.unwatch("pane-0");
      forgetPaneTranscriptState("pane-0");
      const snapshotsBeforeForget = snapshotCalls;
      const eventsBeforeForget = events.length;
      monitor.watch("pane-0");
      await waitEvent("pane-0", eventsBeforeForget);
      expect(snapshotCalls).toBe(snapshotsBeforeForget + 1);
      monitor.unwatch("pane-0");

      // Bounded LRU caps retained entries at 16.
      for (let i = 1; i < 18; i++) {
        const id = `pane-${i}`;
        const mark = events.length;
        monitor.watch(id);
        await waitEvent(id, mark);
        monitor.unwatch(id);
      }
      expect(monitor.retainedSize).toBe(16);
    } finally {
      monitor.stop();
      snapshot.mockRestore();
      rpc.mockRestore();
      if (prevHome === undefined) delete process.env["HOME"]; else process.env["HOME"] = prevHome;
      if (prevConfig === undefined) delete process.env["CLAUDE_CONFIG_DIR"]; else process.env["CLAUDE_CONFIG_DIR"] = prevConfig;
    }
  });
});

describe("scanPaneCommands cache", () => {
  it("caches command scans across switches and invalidates immediately when a skill is added", async () => {
    const root = tempDir("ovis-cmd-cache-");
    const home = join(root, "home");
    const project = join(root, "project");
    mkdirSync(join(home, ".claude", "skills"), { recursive: true });
    mkdirSync(join(project, ".claude", "skills", "alpha"), { recursive: true });
    writeFileSync(join(project, ".claude", "skills", "alpha", "SKILL.md"), "---\nname: alpha\ndescription: Alpha skill\n---\n");

    const prevHome = process.env["HOME"];
    process.env["HOME"] = home;
    const taskSpy = spyOn(filePool, "fileTask");
    try {
      const first = await scanPaneCommands("claude", project);
      expect(first.map((c) => c.name)).toContain("alpha");
      const callsAfterFirst = taskSpy.mock.calls.length;
      expect(callsAfterFirst).toBe(1);

      // Second call hits the mtime-validated cache with 0 fileTask worker calls (poll until post-scan cache entry lands).
      const cacheDeadline = Date.now() + 2_000;
      let hitCount = 0;
      while (Date.now() < cacheDeadline) {
        const before = taskSpy.mock.calls.length;
        const second = await scanPaneCommands("claude", project);
        expect(second.map((c) => c.name)).toContain("alpha");
        if (taskSpy.mock.calls.length === before) { hitCount++; break; }
        await Bun.sleep(5);
      }
      expect(hitCount).toBe(1);
      const callsBeforeBeta = taskSpy.mock.calls.length;

      // Adding a new skill on disk invalidates the cache immediately.
      mkdirSync(join(project, ".claude", "skills", "beta"), { recursive: true });
      writeFileSync(join(project, ".claude", "skills", "beta", "SKILL.md"), "---\nname: beta\ndescription: Beta skill\n---\n");
      const third = await scanPaneCommands("claude", project);
      expect(third.map((c) => c.name)).toContain("beta");
      expect(taskSpy.mock.calls.length).toBe(callsBeforeBeta + 1);
    } finally {
      taskSpy.mockRestore();
      if (prevHome === undefined) delete process.env["HOME"]; else process.env["HOME"] = prevHome;
    }
  });
});
