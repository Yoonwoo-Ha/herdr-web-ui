import { expect, it } from "bun:test";
import type { BackgroundTaskStart, NativeTask } from "../protocol/native-task.ts";
import { createWorkerPlan, type WorkerDestination, type WorkerStep } from "./worker-plan.ts";

const route = { agent: "agy", surface: "default" };
const alternative = { agent: "codex", surface: "exec" };
const step: WorkerStep = { id: "read", pc: "left", permission: "read-only", choices: [route, alternative], prompt: "Review." };
const next: WorkerStep = { ...step, id: "collect", pc: "right", after: ["read"] };

function fixture() {
  const launches: BackgroundTaskStart[] = [];
  const seen: { host: string; id: string }[] = [];
  const state = { outcome: "done", wrong: false, lost: false, offline: false, busy: false, choice: route, changed: false };
  function host(id: string): WorkerDestination {
    const assigned = new Map<string, NativeTask>();
    const client = {
      fapMode: "operate",
      fapLink: () => ({ hello: async () => ({ access: "operate", host_id: state.wrong ? "replacement" : id }) }),
      agents: { harnesses: async () => ({ device: "local", harnesses: [route, alternative].map(candidate => ({
        id: candidate.agent, available: !state.offline && candidate.agent === state.choice.agent, route: "local",
        surfaces: [{ id: candidate.surface, available: true, capabilities: { placement: "local", presets: ["read-only"] } }],
      })) }) },
      usage: { quotas: async () => ({ providers: [] }) },
      tasks: {
        async start(input: BackgroundTaskStart) {
          launches.push(input);
          if (state.lost) throw new Error("unknown");
          const task = { id: input.key, agent: input.agent, surface: input.surface, permission: input.permission,
            backend: "fap", from: "p1", state: "opening", createdAt: 1, updatedAt: 1 } as const;
          assigned.set(task.id, task);
          return task;
        },
        async wait(taskId: string) {
          seen.push({ host: id, id: taskId });
          const task = assigned.get(taskId)!;
          return { ...task, workspaceId: "ws", hostId: state.changed ? "replacement" : id, threadId: "thread", turnId: "t0001",
            state: state.outcome, waiting: state.busy, ...(state.outcome === "done" && { report: {
              outcome: "completed", artifacts: ["private.txt"], summary: "report-" + taskId,
            } }) };
        },
      },
    } as unknown as WorkerDestination["client"];
    return { client, from: "p1", terminalId: "t1", workspaceId: "ws", hostId: id, cwd: "/project" };
  }
  const destinations = new Map([["left", host("host-left")], ["right", host("host-right")]]);
  return { state, launches, seen, destinations };
}

it("validates the whole graph before any launch and never widens an approval", async () => {
  const { launches, destinations } = fixture();
  for (const invalid of [[step, step], [next], [{ ...step, after: [next.id] }, next], [step, { ...next, pc: "missing" }],
    [step, { ...next, reportsFrom: ["other"] }], [step, { ...next, choices: [] }]]) {
    expect(() => createWorkerPlan("run", invalid, destinations)).toThrow();
  }
  const plan = createWorkerPlan("run", [{ ...step, permission: "auto" }], destinations);
  expect((await plan.advance())[0]?.status).toBe("unavailable");
  expect(launches).toHaveLength(0);
});

it("coordinates independent PCs, follows dependencies and only carries explicitly named summaries", async () => {
  const { destinations, launches, state } = fixture();
  state.choice = alternative;
  const plan = createWorkerPlan("review", [
    { ...next, after: ["read", "parallel"], reportsFrom: ["read"] },
    step, { ...step, id: "parallel", pc: "right" },
  ], destinations);
  expect(launches).toHaveLength(0);
  const results = await plan.advance();
  expect(results.map(row => row.status)).toEqual(["completed", "completed", "completed"]);
  expect(launches.map(row => row.key)).toEqual(["review:read", "review:parallel", "review:collect"]);
  expect(launches.map(row => row.expected?.hostId)).toEqual(["host-left", "host-right", "host-right"]);
  expect(launches.every(row => row.agent === "codex" && row.permission === "read-only" && row.surface === "exec")).toBe(true);
  expect(launches[2]?.prompt).toContain("report-review:read");
  expect(launches[2]?.prompt).not.toContain("report-review:parallel");
  expect(launches[2]?.prompt).not.toContain("private.txt");
  await plan.advance();
  expect(launches).toHaveLength(3);
});

it("resumes the same task after a question and does not send report context by default", async () => {
  const { destinations, launches, state, seen } = fixture();
  const plan = createWorkerPlan("review", [step, next], destinations);
  state.busy = true;
  state.outcome = "working";
  const first = plan.advance();
  await expect(plan.advance()).rejects.toMatchObject({ code: "invalid_worker_plan" });
  expect((await first).map(row => row.status)).toEqual(["waiting", "pending"]);
  state.busy = false;
  state.outcome = "done";
  expect((await plan.advance()).map(row => row.status)).toEqual(["completed", "completed"]);
  expect(launches).toHaveLength(2);
  expect(launches[1]?.prompt).toBe(step.prompt);
  expect(seen[0]).toEqual(seen[1]!);
});

it("holds after ambiguous delivery, a changed host, abort or failure without substituting another worker", async () => {
  for (const failure of ["lost", "wrong", "changed", "aborted", "failed"]) {
    const { destinations, state, launches } = fixture();
    state.wrong = failure === "wrong";
    state.changed = failure === "changed";
    state.lost = failure === "lost";
    if (failure === "failed") state.outcome = "failed";
    const plan = createWorkerPlan("review", [step, next], destinations);
    const signal = failure === "aborted" ? AbortSignal.abort() : new AbortController().signal;
    await plan.advance({ signal });
    state.choice = alternative;
    await plan.advance({ signal });
    expect(plan.snapshot()[1]?.status).toBe("pending");
    expect(launches).toHaveLength(state.wrong || signal.aborted ? 0 : 1);
  }
});

it("keeps waiting workers in the concurrency limit, then schedules the remaining step", async () => {
  const { destinations, launches, state } = fixture();
  state.busy = true;
  state.outcome = "working";
  const plan = createWorkerPlan("batch", Array.from({ length: 5 }, (_, i) => ({ ...step, id: "worker-" + i })), destinations);
  await plan.advance();
  expect(launches).toHaveLength(4);
  expect((await plan.advance()).at(-1)?.status).toBe("pending");
  expect(launches).toHaveLength(4);
  state.busy = false;
  state.outcome = "done";
  expect((await plan.advance()).every(row => row.status === "completed")).toBe(true);
  expect(launches).toHaveLength(5);
});

it("keeps the last verified task ID when a read changes identity and can confirm it later", async () => {
  const { destinations, launches, state, seen } = fixture();
  state.changed = true;
  const plan = createWorkerPlan("original", [step], destinations);
  expect((await plan.advance())[0]).toMatchObject({ status: "unknown", task: { id: "original:read" } });
  state.changed = false;
  expect((await plan.advance())[0]?.status).toBe("completed");
  expect(seen[0]).toEqual(seen[1]!);
  expect(launches).toHaveLength(1);
});

it("does not let a released turn admit a fifth worker", async () => {
  const { destinations, launches, state } = fixture();
  state.outcome = "released";
  const plan = createWorkerPlan("released", Array.from({ length: 5 }, (_, i) => ({ ...step, id: "s" + i })), destinations);
  await plan.advance();
  expect((await plan.advance()).map(row => row.status)).toEqual(["unknown", "unknown", "unknown", "unknown", "pending"]);
  expect(launches).toHaveLength(4);
});
