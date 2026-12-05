import { expect, it } from "bun:test";
import { check, enginePath, mutate, runs } from "../.claude/skills/verify-relay-mux/check.ts";
import { fail, read } from "./source-scan.ts";
import { computePins, drift, procedure } from "./verify-relay-mux.ts";

it("requires re-verification when a covered mux decision drifts", () => fail(drift(), procedure));

it("ignores comments and unrelated declarations, but pins each broken decision", () => {
  const source = read(enginePath);
  const pins = (body: string) => computePins(path => path === enginePath ? body : read(path));
  const baseline = pins(source);
  expect(pins(source.replace("if (blocked)", "/* credit */ if (blocked)") + "\nconst unrelated = 1;")).toEqual(baseline);
  for (const { mutation } of runs) if (mutation) expect(pins(mutate(source, mutation))).not.toEqual(baseline);
});

for (const run of runs) {
  if (!run.mutation) continue;
  it(`${run.name} exposes ${run.mutation.rule} in the actual engine copy`, async () => {
    expect((await check(run)).broken?.rule).toBe(run.mutation?.rule);
  });
}

it("preserves unread data when END races a read, not just on the default schedule", async () => {
  const race = runs.find(run => run.name === "broken-unread-end");
  if (!race) throw new Error("missing unread END variant");
  // The default order reads promptly and misses the mutation. Reordering the very same
  // inputs exposes it (above); the unmodified pair must finish under all those orders.
  expect((await check({ ...race, deviations: 0 })).broken).toBeUndefined();
  const result = await check({ name: "http", scenario: "http", deviations: Infinity });
  expect(result.broken).toBeUndefined();
  expect(result.finishes).toBeGreaterThan(1);
});
