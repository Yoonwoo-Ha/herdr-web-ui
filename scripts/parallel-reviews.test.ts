import { expect, it } from "bun:test";
import { createOvisClient, type NativeTask, type TasksApi } from "../packages/sdk/index.ts";
import { collectReviews, reviewPlan } from "./parallel-reviews.ts";

const run = "c8e90d30-7759-4cc5-b851-e3c24a4c1d48";
const row = (id: string): NativeTask => ({ id, from: "caller", agent: "codex", state: "opening", createdAt: 1, updatedAt: 1 });

it("plans two native reviews offline and requires a run ID and an explicit live request", async () => {
  const preview = reviewPlan([]);
  expect(preview.live).toBe(false);
  expect(preview.tasks.map(task => task.backend)).toEqual(["native", "native"]);
  expect(reviewPlan(["--live", preview.runId]).tasks).toEqual(preview.tasks);
  expect(() => reviewPlan(["--live"])).toThrow();
  expect(() => reviewPlan(["--live", run, "--fap"])).toThrow();
  expect(() => reviewPlan(["not-a-harness"])).toThrow();
  let calls = 0;
  const unexpected = async () => { calls++; return row("unexpected"); };
  await expect(collectReviews({ start: unexpected, wait: unexpected }, "caller", preview, () => {})).rejects.toThrow();
  expect(calls).toBe(0);
});

it("pins the selected background driver and keeps keys stable across retries", () => {
  for (const [agent, surface] of [["codex", "exec"], ["agy", "default"], ["claude", "print"]] as const) {
    const plan = reviewPlan([agent, "--fap", "--live", run]);
    expect(plan.tasks.map(task => task.key)).toEqual([run + "-host", run + "-web"]);
    expect(plan.tasks[0]?.prompt).toContain("apps/host");
    expect(plan.tasks[1]?.prompt).toContain("apps/web/src");
    for (const task of plan.tasks) expect(task).toMatchObject({ agent, backend: "fap", permission: "read-only", surface });
    expect(reviewPlan([agent, "--fap", "--live", run])).toEqual(plan);
  }
});

it("starts both reviews before waiting and returns the human decision alongside the other result", async () => {
  const plan = reviewPlan(["--live", run]);
  const starts: string[] = [];
  const waits: string[] = [];
  const watched: string[] = [];
  const first = Promise.withResolvers<NativeTask>();
  const api: Pick<TasksApi, "start" | "wait"> = {
    async start(input) {
      starts.push(input.key);
      expect(input.from).toBe("caller");
      return starts.length === 1 ? first.promise : { ...row("second"), state: "working", waiting: true };
    },
    async wait(id, options) {
      waits.push(id);
      expect(options?.waitMs).toBe(60_000);
      return { ...row(id), state: "done", report: { outcome: "completed", summary: "checked", artifacts: [] } };
    },
  };
  const pending = collectReviews(api, "caller", plan, (_, id) => watched.push(id));
  expect(starts).toEqual([run + "-host", run + "-web"]);
  first.resolve(row("first"));
  const results = await pending;
  expect(watched.sort()).toEqual(["first", "second"]);
  expect(waits).toEqual(["first"]);
  expect(results[0]?.task?.report?.summary).toBe("checked");
  expect(results[1]?.task?.waiting).toBe(true);
});

it("preserves the key and any known task ID after a lost reply without starting replacements", async () => {
  let calls = 0;
  const api = {
    async start() {
      if (++calls === 1) throw new Error("sensitive response");
      return row("second");
    },
    async wait(): Promise<NativeTask> { throw new Error("sensitive response"); },
  };
  const result = await collectReviews(api, "caller", reviewPlan(["--live", run]), () => {});
  expect(calls).toBe(2);
  expect(result).toEqual([
    { key: run + "-host", id: undefined, error: "outcome_unknown" },
    { key: run + "-web", id: "second", error: "outcome_unknown" },
  ]);
});

it("submits each plan through its chosen SDK route and leaves timed-out workers alone", async () => {
  for (const flags of [[], ["--fap"]]) {
    const paths: string[] = [];
    const client = createOvisClient({ transport: {
      openSocket() { throw new Error("unexpected interactive session"); },
      async fetch(path, init) {
        paths.push(path);
        if (init?.method === "POST") {
          if (typeof init.body !== "string") throw new Error("Expected a JSON body");
          const input = JSON.parse(init.body) as { key: string };
          return Response.json(row(input.key));
        }
        return Response.json({ ...row(new URL(path, "http://host").searchParams.get("id")!), state: "working" });
      },
    } });
    const plan = reviewPlan([...flags, "--live", run]);
    try {
      const result = await collectReviews(client.tasks, "caller", plan, () => {});
      const path = flags.length ? "/api/native-tasks/background" : "/api/native-tasks/start";
      expect(paths.sort()).toEqual([path, path, ...plan.tasks.map(({ key }) => `/api/native-tasks?id=${key}&wait_ms=60000`)].sort());
      expect(result.map(item => item.task?.state)).toEqual(["working", "working"]);
    } finally { await client.close(); }
  }
});
