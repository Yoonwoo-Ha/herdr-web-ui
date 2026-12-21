import { expect, test } from "bun:test";
import { createJobsApi } from "./jobs.ts";

function fixture(unsupported = false) {
  const calls: unknown[] = [];
  const jobs = createJobsApi({
    async fetch(path, init) {
      if (typeof init?.body !== "string") throw new Error("Expected a JSON request");
      const body = JSON.parse(init.body);
      calls.push({ path, ...body });
      if (unsupported) return Response.json({ error: { code: "exec_unsupported", message: "Needs herdr-core" } }, { status: 409 });
      return Response.json({ id: body.id, state: body.id === "slow" ? "running" : "finished", startedAt: 1 });
    },
    openSocket() { throw new Error("No terminal input"); },
  }, "build");
  return { calls, jobs };
}

test("a bounded batch waits once per job on the selected PC, retaining order and running jobs", async () => {
  const { jobs, calls } = fixture();
  const results = await jobs.waitAll(["slow", "fast", "slow"], { waitMs: 10 });
  expect(results.map(job => job.state)).toEqual(["running", "finished", "running"]);
  expect(calls).toEqual(["slow", "fast"].map(id =>
    ({ path: expect.stringContaining("build/"), action: "wait", id, waitMs: 10 })));
});

test("invalid or aborted batches start no requests and never retry in a terminal", async () => {
  const { jobs, calls } = fixture(true);
  expect(await jobs.waitAll([])).toEqual([]);
  await expect(jobs.waitAll(["a", " "])).rejects.toMatchObject({ code: "invalid_job" });
  await expect(jobs.waitAll(Array(9).fill("a"))).rejects.toMatchObject({ code: "invalid_job" });
  await expect(jobs.waitAll(["a"], { waitMs: 60001 })).rejects.toMatchObject({ code: "invalid_job" });
  await expect(jobs.waitAll(["a"], { signal: AbortSignal.abort() })).rejects.toMatchObject({ code: "aborted" });
  expect(calls).toEqual([]);
  await expect(jobs.waitAll(["a"])).rejects.toMatchObject({ code: "exec_unsupported" });
  expect(calls).toHaveLength(1);
});
