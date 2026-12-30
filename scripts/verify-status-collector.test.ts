import { expect, it } from "bun:test";
import { runs } from "../.claude/skills/verify-status-collector/check.ts";
import { fail, read, repo } from "./source-scan.ts";
import { collectorPins, drift } from "./verify-status-collector.ts";

const procedure = "Check changed steps against the status-collector model, then run bun scripts/verify-status-collector.ts --record.";

it("keeps the verified collector and wire declarations in sync", () => fail(drift(), procedure));

it("ignores comments inside a guard but catches a change to the replay decision", () => {
  const pins = collectorPins();
  const guard = "if (newerThan(pane.pane_id, askedAt) || before === undefined";
  const edited = (replacement: string) => collectorPins(file => file === "apps/host/herdr-host/collector.ts"
    ? read(file).replace(guard, replacement) : read(file));
  expect(edited(guard.replace("before", "/* a comment */ before"))).toEqual(pins);
  expect(edited("if (before === undefined")).not.toEqual(pins);
});

it("pins the focus parser that now runs on every lifecycle frame", () => {
  const file = "apps/host/herdr-host/collector.ts";
  const edited = collectorPins(path => path === file ? read(path).replace('=== "pane_focused"', '=== "pane_closed"') : read(path));
  expect(edited[file + "#parseFocusFrame"]).not.toBe(collectorPins()[file + "#parseFocusFrame"]);
});

// A separate process owns the virtual globals and loads a fresh, unmocked collector.
for (const run of runs.filter(r => r.name === "tiny" || r.variant)) {
  it(`checks ${run.name} on the real module or its single-edit copy`, async () => {
    const output = await Bun.$`${process.execPath} .claude/skills/verify-status-collector/check.ts ${run.name}`.cwd(repo).quiet().text();
    expect(output).toContain(`${run.name}: ${run.expect ?? "holds"}; executions=`);
  });
}
