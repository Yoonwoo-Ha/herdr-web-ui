import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { HerdrPane, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import * as herdr from "../herdr/client.ts";
import * as filePool from "../platform/file-pool.ts";
import { claudeProjectDir } from "../agents/claude/claude-store.ts";
import { paneConversation } from "./conversation.ts";
import { runFileTask, type FileTask } from "../services/files/file-tasks.ts";
import { ConversationMonitor } from "./conversation-monitor.ts";
import { clearCommandsCache, scanPaneCommands } from "./commands.ts";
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

describe("scanPaneCommands, the lists it keeps", () => {
  /** Claude's menu in a home of its own; `cost.ms`: how long each scan takes, on a clock that otherwise stands still. */
  async function menu(run: (f: { skill: (name: string) => void; names: () => Promise<string[]>; scans: () => number; wait: (ms: number) => void; cost: { ms: number; during?: () => void } }) => Promise<void>): Promise<void> {
    const home = tempDir("ovis-cmd-");
    const prevHome = process.env["HOME"];
    process.env["HOME"] = home;
    // whole milliseconds: from a time with a fraction, the sums below round, and a list may seem kept a hair past its time
    let now = Math.ceil(performance.now());
    const cost: { ms: number; during?: () => void } = { ms: 5 };
    using _clock = spyOn(performance, "now").mockImplementation(() => now);
    using scans = spyOn(filePool, "fileTask").mockImplementation((async (task: FileTask, _signal?: AbortSignal, onRun?: () => void) => {
      await Promise.resolve();
      onRun?.();
      const found = runFileTask(task);
      cost.during?.();
      now += cost.ms;
      return found;
    }) as unknown as typeof filePool.fileTask);
    try {
      await run({
        skill: (name) => {
          mkdirSync(join(home, ".claude", "skills", name), { recursive: true });
          writeFileSync(join(home, ".claude", "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: A skill\n---\n`);
        },
        names: async () => (await scanPaneCommands("claude", join(home, "work"))).map((command) => command.name),
        scans: () => scans.mock.calls.length,
        wait: (ms) => { now += ms; },
        cost,
      });
    } finally {
      if (prevHome === undefined) delete process.env["HOME"]; else process.env["HOME"] = prevHome;
    }
  }

  it("gives requests that come while a scan runs its one answer", async () => {
    await menu(async ({ skill, names, scans }) => {
      skill("alpha");
      for (const list of await Promise.all([names(), names(), names()])) expect(list).toContain("alpha");
      expect(scans()).toBe(1);
    });
  });

  for (const [ms, kept] of [[5, 100], [100, 2_000], [1_000, 15_000]] as const) {
    it(`keeps a list ${kept} ms that took ${ms} ms to scan, and one that misses a skill added meanwhile no longer (#6861)`, async () => {
      await menu(async ({ skill, names, scans, wait, cost }) => {
        skill("alpha");
        cost.ms = ms;
        cost.during = () => { skill("beta"); };
        expect(await names()).not.toContain("beta");
        wait(kept - 1);
        expect(await names()).toContain("alpha");
        expect(scans()).toBe(1);
        wait(1);
        expect(await names()).toContain("beta");
        expect(scans()).toBe(2);
      });
    });
  }

  it("gives no list read before the agent said its skills changed, one still being read included", async () => {
    await menu(async ({ skill, names, scans, cost }) => {
      cost.ms = 1_000;
      expect(await names()).not.toContain("alpha");
      skill("alpha");
      clearCommandsCache();
      cost.during = () => {
        delete cost.during;
        skill("beta");
        clearCommandsCache();
      };
      expect(await names()).toContain("alpha");
      expect(await names()).toContain("beta");
      expect(scans()).toBe(3);
    });
  });
});
