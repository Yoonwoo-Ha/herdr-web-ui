import { expect, test } from "bun:test";
import { countRuntime, localQuality } from "./quality.ts";

test.each(["herdr", "herdr-core"] as const)("local %s counters contain only bounded outcomes and stop at opt-out", runtime => {
  let allowed = true;
  const lines: string[] = [];
  countRuntime("move_interrupted");
  const start = () => localQuality(runtime, () => allowed ? 1 : null, line => lines.push(line));
  const first = start();
  for (let i = 0; i < 10_000; i++) countRuntime("submit_accepted");
  countRuntime("launch_failed");
  first.stop();
  expect(lines.map(line => JSON.parse(line))).toEqual([
    { event: "runtime.quality", runtime, counts: { submit_accepted: 9999, launch_failed: 1 } },
  ]);
  const next = start();
  countRuntime("move_committed");
  allowed = false;
  next.stop();
  const disabled = start();
  countRuntime("model_in_terminal");
  allowed = true;
  disabled.stop();
  const reset = start();
  countRuntime("submit_refused");
  reset.reset();
  reset.stop();
  expect(lines).toHaveLength(1);
});
