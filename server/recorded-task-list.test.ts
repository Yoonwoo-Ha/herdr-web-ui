import { expect, it, spyOn } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentTaskStatus } from "./agent-tasks.ts";
import * as herdr from "./herdr/client.ts";
import { handleTasksRequest } from "./tasks-routes.ts";
import type { OmoActivity } from "../shared/protocol.ts";

// Prefixes end with both jobs in flight, before either delivery. Grok's
// separately spawned child is not in its authoritative background_tasks list.
const shell = "sleep 20; echo BASHDONE";

it("keeps Kimi timed_out, killed and lost jobs as ended rows", async () => {
  const statuses = ["timed_out", "killed", "lost"];
  const dir = mkdtempSync(join(tmpdir(), "ovis-kimi-outcomes-"));
  try {
    const path = join(dir, "wire.jsonl");
    const tracker = new AgentTaskStatus({ resolve: async () => ({ path, started: 0, owner: "main" }),
      now: () => 30, onChange: () => {}, onReset: () => {} });
    writeFileSync(path, statuses.map((taskId) => JSON.stringify({ type: "task.started", agentId: "main",
      info: { taskId, kind: "process", detached: true, status: "running", startedAt: 10 } })).join("\n") + "\n");
    await tracker.track(paneFor("kimi"));
    expect(tracker.countOf("p")).toBe(3);
    appendFileSync(path, statuses.map((status) => JSON.stringify({ type: "task.terminated", agentId: "main",
      info: { taskId: status, status, endedAt: 20 } })).join("\n") + "\n");
    expect(tracker.tasksOf("p")?.map((row) => [row.id, row.status]).sort()).toEqual([
      ["killed", "cancelled"], ["lost", "lost"], ["timed_out", "failed"],
    ]);
    expect(tracker.countOf("p")).toBe(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const paneFor = (agent: string) => ({ pane_id: "p", tab_id: "t", workspace_id: "w", terminal_id: "term", focused: true, agent_status: "idle" as const, revision: 1, agent });
const recordings = [
  { agent: "grok", version: "1.0.92", prefix: 9, partial: 13, shell: "63d1acc0-0379-4bf3-b629-5918294a2a7e", title: shell, child: null },
  { agent: "kimi", version: "2.8.1", prefix: 23, partial: 28, shell: "bash-h67bsxhp", title: "sleep 20 then echo BASHDONE", child: "agent-t961zmzv" },
  { agent: "muse", version: "1.4.25", prefix: 27, partial: 31, shell: "01a231d4-d070-7c83-a556-1fd3268dbd4a", title: shell, child: "01a231d4-e9ad-76e2-a15e-8a25c1d60bc0" },
];

for (const sample of recordings) {
  it(`${sample.agent} lists its recorded background jobs through delivery, counting only running rows`, async () => {
    const { agent, version, prefix, partial, child } = sample;
    const lines = readFileSync(join(import.meta.dir, "fixtures", agent, `${agent}-${version}-background-task.jsonl`), "utf8").trimEnd().split("\n");
    const slice = (from: number, to: number) => lines.slice(from, to).join("\n") + "\n";
    const dir = mkdtempSync(join(tmpdir(), "ovis-recorded-tasks-"));
    try {
      const path = join(dir, "parent.jsonl");
      const pane = paneFor(agent);
      const now = Date.parse("2026-12-01T14:00:00Z");
      let started = now - 3_600_000;
      const tracker = new AgentTaskStatus({ resolve: async () => ({ path, started, owner: String(started) }),
        now: () => now, onChange: () => {}, onReset: () => {} });
      writeFileSync(path, slice(0, prefix));
      // Open the menu before the first snapshot poll has discovered the pane.
      const url = new URL("http://localhost/api/pane/omo-tasks?pane_id=p");
      const get = spyOn(herdr, "paneGet").mockResolvedValue(pane);
      try {
        const response = await handleTasksRequest(new Request(url), url, url.pathname, {
          omo: { sessionOf: () => null },
          claudeAgents: { sessionOf: () => null, ensure: async () => {} },
          opencodeAgents: { sessionOf: () => null, ensure: () => false, tasksOf: async () => null, beginRead: () => 0 },
          taskAgents: tracker,
        });
        const body: OmoActivity | undefined = await response?.json();
        expect(body?.tasks.map((row) => row.id).sort()).toEqual(child === null ? [sample.shell] : [sample.shell, child].sort());
      } finally { get.mockRestore(); }
      const rows = () => tracker.tasksOf("p") ?? [];
      const running = () => rows().filter((row) => row.status === "running").map((row) => row.id).sort();
      const ids = child === null ? [sample.shell] : [sample.shell, child].sort();
      expect(running()).toEqual(ids);
      expect(tracker.countOf("p")).toBe(ids.length);
      expect(rows().find((row) => row.id === sample.shell)).toMatchObject({ title: sample.title, category: "bash" });
      if (child !== null) expect(rows().find((row) => row.id === child)?.category).toBe("subagent");

      appendFileSync(path, slice(prefix, partial));
      const remaining = agent === "muse" && child !== null ? child : sample.shell;
      expect(running()).toEqual([remaining]);
      expect(rows()[0]?.id).toBe(remaining);
      expect(tracker.countOf("p")).toBe(1);

      appendFileSync(path, slice(partial, lines.length));
      expect(rows().map((row) => [row.id, row.status]).sort()).toEqual(ids.map((id) => [id, "completed"]));
      expect(tracker.countOf("p")).toBe(0);

      // A resumed process can read the whole file, but owns none of its jobs.
      started = now;
      tracker.forget("p");
      writeFileSync(path, slice(0, prefix));
      await tracker.track(pane);
      expect(rows()).toEqual([]);
      expect(tracker.countOf("p")).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

for (const sample of recordings.filter((record) => record.child !== null)) {
  it(`${sample.agent} does not inherit in-flight jobs on a five-second restart of the same file`, async () => {
    const { agent, prefix, version } = sample;
    const lastStart = agent === "kimi" ? 1796132397279 : 1796132366765;
    let birth = lastStart - 60_000, clock = lastStart;
    const dir = mkdtempSync(join(tmpdir(), "ovis-task-rebind-"));
    try {
      const log = readFileSync(join(import.meta.dir, "fixtures", agent, `${agent}-${version}-background-task.jsonl`), "utf8");
      const path = join(dir, "session.jsonl");
      writeFileSync(path, log.split("\n").slice(0, prefix).join("\n") + "\n");
      const tracker = new AgentTaskStatus({ resolve: async () => ({ path, started: birth, owner: String(birth) }),
        onChange: () => {}, onReset: () => {}, now: () => clock });
      await tracker.track(paneFor(agent));
      expect(tracker.countOf("p")).toBe(2);
      birth = lastStart + 5000;
      clock += 60_000; // discovery is due again; neither job has an end record
      await tracker.track(paneFor(agent));
      expect([tracker.tasksOf("p"), tracker.countOf("p")]).toEqual([[], 0]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

it("yields a large Kimi replay between polls and reuses its cursor for a new owner", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-task-backlog-"));
  try {
    const path = join(dir, "wire.jsonl");
    let birth = 1000, clock = 10_000;
    const start = (id: string) => JSON.stringify({ type: "task.started", agentId: "main", info: {
      kind: "process", detached: true, taskId: id, status: "running", startedAt: birth + 1,
    } }) + "\n";
    const padding = (JSON.stringify({ text: "x".repeat(4096) }) + "\n").repeat(800);
    writeFileSync(path, start("already-ended") + padding +
      '{"type":"task.terminated","agentId":"main","info":{"taskId":"already-ended","status":"completed"}}\n' + start("tail"));
    const tracker = new AgentTaskStatus({ resolve: async () => ({ path, started: birth, owner: String(birth) }),
      now: () => clock, onChange: () => {}, onReset: () => {} });
    const pane = paneFor("kimi");
    await tracker.track(pane);
    // A partial replay proves neither the first job still running nor the tail read.
    expect(tracker.countOf("p")).toBe(0);
    expect(tracker.tasksOf("p")).toEqual([]);
    for (let turn = 0; turn < 4; turn++) tracker.poll();
    const live = () => tracker.tasksOf("p")?.filter((row) => row.status === "running").map((row) => row.id);
    expect(live()).toEqual(["tail"]);
    birth = 20_000;
    clock += 60_000;
    appendFileSync(path, start("new-owner"));
    await tracker.track(pane);
    expect([live(), tracker.countOf("p")]).toEqual([["new-owner"], 1]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
