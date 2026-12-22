import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { HerdrPane, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import * as herdr from "../herdr/client.ts";
import * as filePool from "../platform/file-pool.ts";
import { claudeProjectDir } from "../agents/claude/claude-store.ts";
import { paneConversation } from "./conversation.ts";
import { ConversationMonitor } from "./conversation-monitor.ts";
import { clearCommandsCache, scanPaneCommands, setCommandsCacheTtl, setCommandsWait } from "./commands.ts";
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
      await waitEvent("pane-0", eventsBefore);
      expect(events.slice(eventsBefore).some((e) => e.paneId === "pane-0")).toBe(true);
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

  it("coalesces overlapping poll ticks while an async stat is still in flight", async () => {
    const home = tempDir("ovis-mon-async-");
    const prevHome = process.env["HOME"];
    const prevConfig = process.env["CLAUDE_CONFIG_DIR"];
    const configDir = join(home, ".claude");
    const cwd = join(home, "work");
    const project = join(configDir, "projects", claudeProjectDir(cwd));
    mkdirSync(project, { recursive: true });
    const session1 = "1a2b3c4d-5e6f-4789-abcd-000000000098";
    const session2 = "1a2b3c4d-5e6f-4789-abcd-000000000099";
    const slowPath = join(project, `${session1}.jsonl`);
    const fastPath = join(project, `${session2}.jsonl`);
    writeFileSync(slowPath, `${JSON.stringify({ type: "user", uuid: "u1", message: { role: "user", content: "hi" } })}\n`);
    writeFileSync(fastPath, `${JSON.stringify({ type: "user", uuid: "u2", message: { role: "user", content: "hi" } })}\n`);
    const makePane = (paneId: string, session: string) => ({
      pane_id: paneId,
      terminal_id: paneId,
      workspace_id: "w1",
      tab_id: `t-${paneId}`,
      cwd,
      foreground_cwd: cwd,
      agent: "claude",
      agent_status: "idle",
      agent_session: { agent: "claude", source: "herdr:claude", kind: "id", value: session },
      focused: false,
    }) as HerdrPane;

    const snapshot = spyOn(herdr, "sessionSnapshot").mockResolvedValue({
      panes: [makePane("pane-slow", session1), makePane("pane-fast", session2)],
      agents: [],
    } as unknown as SessionSnapshot);
    const rpc = spyOn(herdr, "herdrRpc").mockResolvedValue({ process_info: { foreground_processes: [] } } as never);
    process.env["HOME"] = home;
    process.env["CLAUDE_CONFIG_DIR"] = configDir;

    const gate: { release: (() => void) | null } = { release: null };
    const releaseGate = () => { const fn = gate.release; gate.release = null; fn?.(); };
    let slowStatCalls = 0;
    let fastStatCalls = 0;
    let blockSlow = true;
    const events: string[] = [];
    const monitor = new ConversationMonitor(
      (paneId) => events.push(paneId),
      undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      async (path) => {
        if (path === fastPath) {
          fastStatCalls += 1;
          return "1:2:100:1:1";
        }
        if (path === slowPath) {
          slowStatCalls += 1;
          if (blockSlow) {
            await new Promise<void>((resolve) => { gate.release = resolve; });
            return slowStatCalls === 1 ? "1:1:100:1:1" : "1:1:200:2:2";
          }
          return "1:1:100:1:1";
        }
        return "missing";
      },
    );
    try {
      // Block even the initial resolution stat: overlapping 250 ms ticks must coalesce without blocking the fast pane.
      monitor.watch("pane-slow");
      monitor.watch("pane-fast");
      const deadline = Date.now() + 4_000;
      while (!events.includes("pane-fast") && Date.now() < deadline) await Bun.sleep(5);
      expect(events).toContain("pane-fast");
      const fastDuringResolve = fastStatCalls;
      while (fastStatCalls < fastDuringResolve + 3) {
        if (Date.now() > deadline) throw new Error("timed out waiting for fast pane ticks during initial resolve");
        await Bun.sleep(10);
      }
      expect(slowStatCalls).toBe(1);
      expect(gate.release).not.toBeNull();
      releaseGate();
      while (!events.includes("pane-slow") && Date.now() < deadline) await Bun.sleep(5);
      expect(events).toContain("pane-slow");

      // Hold the slow pane's next steady-state poll stat while multiple 250 ms ticks complete for the fast pane.
      blockSlow = true;
      const slowBefore = slowStatCalls;
      const fastBefore = fastStatCalls;
      while (fastStatCalls < fastBefore + 3) {
        if (Date.now() > deadline) throw new Error("timed out waiting for fast pane poll ticks");
        await Bun.sleep(10);
      }
      expect(slowStatCalls - slowBefore).toBe(1);
      expect(gate.release).not.toBeNull();
      const eventsBeforeRelease = events.length;
      releaseGate();
      while (events.slice(eventsBeforeRelease).filter((id) => id === "pane-slow").length === 0) {
        if (Date.now() > deadline) throw new Error("timed out waiting for slow pane publish after release");
        await Bun.sleep(5);
      }
      expect(events.slice(eventsBeforeRelease)).toContain("pane-slow");
    } finally {
      releaseGate();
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

  it("keeps no list that misses a skill added right after the scan read its folder (#6861)", async () => {
    const root = tempDir("ovis-cmd-stamp-");
    const home = join(root, "home");
    const project = join(root, "project");
    const skill = (name: string) => {
      mkdirSync(join(project, ".claude", "skills", name), { recursive: true });
      writeFileSync(join(project, ".claude", "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: A skill\n---\n`);
    };
    skill("alpha");
    const prevHome = process.env["HOME"];
    process.env["HOME"] = home;
    const scanTask = filePool.fileTask;
    let scan: Promise<unknown> | undefined;
    let scanned = false;
    using _scan = spyOn(filePool, "fileTask").mockImplementation(((...args: Parameters<typeof scanTask>) => {
      const read = scanTask(...args);
      if (scan !== undefined) return read;
      const added = read.then((commands) => { skill("beta"); scanned = true; return commands; });
      scan = added;
      return added;
    }) as typeof scanTask);
    // a disk slow to answer: a folder asked about while the scan reads answers only after it, as on a busy machine
    const stat = fsp.stat;
    let asking = 0;
    let askedSince = 0;
    using _stat = spyOn(fsp, "stat").mockImplementation((async (...args: Parameters<typeof stat>) => {
      asking += 1;
      if (scanned) askedSince += 1;
      try { await Promise.resolve(); await scan; return await stat(...args); }
      finally { asking -= 1; }
    }) as typeof stat);
    try {
      expect((await scanPaneCommands("claude", project)).map((command) => command.name)).not.toContain("beta");
      // the folders were stamped again after the first scan: it has decided whether its list is kept
      const deadline = Date.now() + 5_000;
      while ((askedSince === 0 || asking > 0) && Date.now() < deadline) await Bun.sleep(5);
      expect([askedSince > 0, asking]).toEqual([true, 0]);
      expect((await scanPaneCommands("claude", project)).map((command) => command.name)).toContain("beta");
    } finally {
      if (prevHome === undefined) delete process.env["HOME"]; else process.env["HOME"] = prevHome;
    }
  });

  it("lists the commands though a folder's stat never answers, and keeps no list read without a stamp", async () => {
    const root = tempDir("ovis-cmd-dead-");
    const home = join(root, "home");
    const project = join(root, "project");
    const skill = (name: string) => {
      mkdirSync(join(project, ".claude", "skills", name), { recursive: true });
      writeFileSync(join(project, ".claude", "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: A skill\n---\n`);
    };
    skill("alpha");
    const prevHome = process.env["HOME"];
    process.env["HOME"] = home;
    const taskSpy = spyOn(filePool, "fileTask");
    const statSpy = spyOn(fsp, "stat").mockImplementation((() => new Promise(() => {})) as typeof fsp.stat);
    const names = async () => (await scanPaneCommands("claude", project)).map((command) => command.name);
    try {
      // this request leaves while its folders are stamped, so it starts no scan when that wait ends, before the next one's
      setCommandsWait(20, 60);
      await expect(scanPaneCommands("claude", project)).rejects.toBeInstanceOf(filePool.FileBusyError);
      setCommandsWait(undefined, 120);
      expect(await names()).toContain("alpha");
      expect(taskSpy.mock.calls.length).toBe(1);
      statSpy.mockRestore();
      skill("beta");
      expect(await names()).toContain("beta");
    } finally {
      statSpy.mockRestore();
      taskSpy.mockRestore();
      setCommandsWait();
      if (prevHome === undefined) delete process.env["HOME"]; else process.env["HOME"] = prevHome;
    }
  });
});
