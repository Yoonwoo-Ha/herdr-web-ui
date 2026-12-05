import { explore, suites } from "./explore.ts";
import type { Mutation } from "./mutants.ts";

const broken: Record<Mutation, [keyof typeof suites, string]> = {
  "broken-late-flush": ["stream", "ReplayBeforeLive"],
  "broken-no-recovering": ["recovery", "RecoveringBeforeReplay"],
  "broken-no-repaint": ["repaint", "TruncatedReplayRepainted"],
  "broken-two-spawns": ["create", "OnePtyPerPane"],
  "broken-placeholder": ["failure", "OnePtyPerPane"],
  "broken-observer-grid": ["create", "OnlyDriverResizes"],
  "broken-keep-size": ["create", "OnlyDriverResizes"],
};
export const runs = [
  ...Object.entries(suites).map(([name, cases]) => ({ name, cases, mutation: undefined, expected: name === "limit-hc-truncated-replay" ? "TruncatedReplayRepainted" : "holds" })),
  ...Object.entries(broken).map(([name, [suite, expected]]) => ({ name, cases: suites[suite], mutation: name as Mutation, expected })),
];
if (import.meta.main) {
  const name = process.argv[2];
  if (name === "--list") console.log(runs.map(r => r.name).join("\n"));
  else {
    const selected = runs.filter(run => !name || run.name === name);
    if (!selected.length) throw new Error(`unknown run: ${name}`);
    for (const run of selected) {
      const result = await explore(run.cases, run.mutation);
      console.log(`${run.name}: ${result.rule}; executions=${result.executions} depth=${result.depth} wall=${Math.round(result.ms)}ms ${result.path}`);
      if (result.rule !== run.expected) process.exitCode = 1;
    }
  }
}
