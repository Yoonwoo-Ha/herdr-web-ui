import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ConversationPart, HerdrPane } from "../shared/protocol.ts";
import { AgentTaskStatus, type TaskCount } from "./agent-tasks.ts";
import { piRun, piSubagentRunsDir, piSubagentTasks, sessionRuns, type RunChecks } from "./pi-subagents.ts";
import { parseOmpTranscript } from "./transcript-records.ts";

// recorded from pi 1.7.0 with pi-subagents 0.90.0: one background `scout` run, launched with label "Count files"
const fixture = (name: string) => readFileSync(join(import.meta.dir, "fixtures", `pi-subagents-0.90.0-${name}`), "utf8");
const RUN = "c5132840-db22-488b-90c7-44330127998d";
const running = JSON.parse(fixture("status-running.json")) as Record<string, unknown>;
const complete = JSON.parse(fixture("status-complete.json")) as Record<string, unknown>;

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function folder(): string {
  const root = mkdtempSync(join(tmpdir(), "pi-subagents-"));
  roots.push(root);
  return root;
}

describe("pi-subagents completion records", () => {
  it("draw a finished background run as a task card named by its call's label", () => {
    const cards = parseOmpTranscript(fixture("parent.jsonl"), Infinity, { images: true })
      .flatMap((turn) => turn.parts)
      .filter((part): part is Extract<ConversationPart, { kind: "task_result" }> => part.kind === "task_result");
    expect(cards.map((card) => card.tasks)).toEqual([[expect.objectContaining({ id: RUN, title: "Count files", agent: "scout", status: "completed", duration_ms: 6880 })]]);
    expect(cards[0]!.tasks[0]!.result).toContain("**Total: 2 files**");
    expect(cards[0]!.tasks[0]!.result).not.toContain("Parent action:");
  });

  it("give each run of a grouped notice its own block of the text", () => {
    const content = "Background tasks completed (2): **scout**, **worker**\n\n1. scout\nfound two files\n\n2. worker\nbuild failed: exit 1\n\nParent action: resume.";
    const notice = { type: "custom_message", customType: "subagent-notify", display: false, content, details: { runs: [{ agent: "scout", status: "completed", runId: "a" }, { agent: "worker", status: "failed", runId: "b" }] } };
    const tasks = parseOmpTranscript(JSON.stringify(notice), Infinity).flatMap((turn) => turn.parts).flatMap((part) => part.kind === "task_result" ? part.tasks : []);
    expect(tasks.map((task) => [task.id, task.status, task.result])).toEqual([["a", "completed", "1. scout\nfound two files"], ["b", "failed", "2. worker\nbuild failed: exit 1"]]);
  });
});

describe("pi-subagents runs", () => {
  const parent = "/home/user/work/session.jsonl";
  const now = Date.parse("2026-11-28T20:00:00Z");
  const checks = (over: Partial<RunChecks> = {}): RunChecks => ({ alive: () => true, startOf: () => now - 1000, bootId: "boot-a", ...over });
  const live = piRun(RUN, { ...running, sessionId: parent, pid: 4242, bootId: "boot-a", startedAt: now });
  const statusOf = (run: typeof live, over?: Partial<RunChecks>) => piSubagentTasks([run], now, checks(over))[0]!.status;
  const dayOld = { ...live, startedAt: now - 25 * 3_600_000 };

  it("list a running run whose runner is alive as running", () => {
    expect(piSubagentTasks([live], now, checks())).toEqual([{
      id: RUN, title: "Count files", category: "scout", model: "team/claude-haiku-4-5-20251001:low", status: "running",
      started_at: new Date(now).toISOString(), ended_at: null, turns: null, tool_calls: null, tokens: null, detail_kind: null,
    }]);
  });

  it.each([
    ["its runner is gone", { alive: () => false }],
    ["it was recorded on another boot", { bootId: "boot-b" }],
    ["a later process took its runner's pid", { startOf: () => now + 120_000 }],
    ["neither its runner's start nor the boot can be read a day after it began", { startOf: (): number | null => null, bootId: null }],
  ] as const)("count a running run as lost when %s", (_, over) => {
    expect(statusOf(dayOld, over)).toBe("lost");
  });

  it("leave out a start the clock cannot hold rather than fail the list", () => {
    expect(piSubagentTasks([{ ...live, startedAt: 1e20 }], now, checks())[0]).toMatchObject({ started_at: null });
  });

  it("read a finished run's end, turns and tools from its status file", () => {
    const [task] = piSubagentTasks([piRun(RUN, complete)], now, checks());
    expect(task).toMatchObject({ status: "completed", ended_at: new Date(complete.endedAt as number).toISOString(), turns: 3 });
  });

  it("belong to the session they name by its file or, unsaved, by its id", () => {
    const id = "01a223b3-3248-705d-af79-2ca093b96b3d";
    const file = `/s/2026-11-28T19-47-56-104Z_${id}.jsonl`;
    const runs = [piRun("a", { ...running, sessionId: file }), piRun("b", { ...running, sessionId: id }), piRun("c", { ...running, sessionId: "/s/other.jsonl" })];
    expect(sessionRuns(runs, file).map((run) => run.id)).toEqual([RUN, RUN]);
    expect(sessionRuns(runs, "/s/other.jsonl")).toHaveLength(1);
    expect(sessionRuns(runs, `/real/s/2026-11-28T19-47-56-104Z_${id}.jsonl`)).toHaveLength(2);
  });

  it("are looked for where the pi process keeps them", () => {
    const uid = process.getuid?.();
    if (uid === undefined) return;
    expect(piSubagentRunsDir(["PI_SUBAGENTS_TEMP_ROOT=/var/pi-runs", "TMPDIR=/t"])).toBe("/var/pi-runs/async-subagent-runs");
    expect(piSubagentRunsDir(["TMPDIR=/t/"])).toBe(`/t/pi-subagents-uid-${uid}/async-subagent-runs`);
    expect(piSubagentRunsDir([])).toBe(`/tmp/pi-subagents-uid-${uid}/async-subagent-runs`);
  });
});

describe("a pi pane's background count", () => {
  it("counts its session's running run until the run's status file says it ended", async () => {
    const root = folder();
    const runs = join(root, "async-subagent-runs");
    const path = join(root, "session.jsonl");
    writeFileSync(path, "");
    mkdirSync(join(runs, RUN), { recursive: true });
    const write = (status: Record<string, unknown>) => writeFileSync(join(runs, RUN, "status.json"), JSON.stringify(status));
    const { bootId: _boot, ...unbooted } = running;
    write({ ...unbooted, sessionId: path, pid: process.pid, startedAt: Date.now() });
    mkdirSync(join(runs, ".active-runs"));
    writeFileSync(join(runs, ".active-runs", RUN), "");
    mkdirSync(join(runs, "other"));
    writeFileSync(join(runs, "other", "status.json"), JSON.stringify({ ...unbooted, runId: "other", sessionId: join(root, "elsewhere.jsonl"), pid: process.pid, startedAt: Date.now() }));
    const told: TaskCount[] = [];
    const status = new AgentTaskStatus({ resolve: async () => ({ path, started: null, owner: null, runs }), onChange: (_, count) => told.push(count), onReset: () => undefined });
    await status.track({ pane_id: "p1", agent: "pi" } as HerdrPane);
    expect(told).toEqual([{ running: 1, turnRunning: 1, promptAt: null, capped: true }]);
    expect(status.piTasksOf("p1")?.map((task) => [task.id, task.status])).toEqual([[RUN, "running"]]);

    write({ ...complete, sessionId: path });
    rmSync(join(runs, ".active-runs", RUN));
    status.poll();
    expect(told.at(-1)).toMatchObject({ running: 0, turnRunning: 0 });
    expect(status.piTasksOf("p1")?.map((task) => [task.id, task.status])).toEqual([[RUN, "completed"]]);
  });

  it("finds its live run among more ended runs than it reads, by the run's active marker", async () => {
    const root = folder();
    const runs = join(root, "async-subagent-runs");
    const path = join(root, "session.jsonl");
    writeFileSync(path, "");
    const { bootId: _boot, ...unbooted } = running;
    for (let n = 0; n < 300; n++) {
      mkdirSync(join(runs, `old-${n}`), { recursive: true });
      writeFileSync(join(runs, `old-${n}`, "status.json"), JSON.stringify({ ...complete, runId: `old-${n}`, sessionId: path }));
    }
    mkdirSync(join(runs, RUN));
    writeFileSync(join(runs, RUN, "status.json"), JSON.stringify({ ...unbooted, sessionId: path, pid: process.pid, startedAt: Date.now() }));
    utimesSync(join(runs, RUN, "status.json"), new Date(0), new Date(0));
    mkdirSync(join(runs, ".active-runs"));
    writeFileSync(join(runs, ".active-runs", RUN), "");
    const told: TaskCount[] = [];
    const status = new AgentTaskStatus({ resolve: async () => ({ path, started: null, owner: null, runs }), onChange: (_, count) => told.push(count), onReset: () => undefined });
    await status.track({ pane_id: "p1", agent: "pi" } as HerdrPane);
    expect(told.at(-1)).toMatchObject({ running: 1 });
    expect(status.piTasksOf("p1")?.[0]).toMatchObject({ id: RUN, status: "running" });
  });
});
