import { explore, type Run } from "./explore.ts";
import type { Rule } from "./observations.ts";

const rules = ["COL-1", "COL-2", "COL-3", "COL-4", "COL-5", "COL-6"] as const;
const tiny = { initial: 1, changes: 1, structure: false, faults: 0, ticks: 0, rest: "idle", rules } as const;
const joint = { ...tiny, changes: 2, structure: true, faults: 1 } as const;
const broken = (rule: Rule, bound: Partial<Run> = {}): Run => ({
  ...tiny, ...bound, name: `broken-${rule.toLowerCase()}`, rules: [rule], variant: rule, expect: rule,
});
export const runs: readonly Run[] = [
  { ...tiny, name: "tiny" },
  { ...joint, name: "growth" },
  { ...joint, initial: 2, name: "shrink" },
  { ...tiny, changes: 3, ticks: 1, faults: 1, rest: "done", name: "backstop" },
  { ...tiny, initial: 2, changes: 2, faults: 2, name: "repeated-loss" },
  broken("COL-1"), broken("COL-2", { changes: 2 }),
  broken("COL-3", { initial: 2 }), broken("COL-4"), broken("COL-5", { faults: 1 }),
  broken("COL-6", { structure: true }),
];

if (import.meta.main) {
  const name = process.argv[2];
  if (name === "--list") console.log(runs.map(r => r.name).join("\n"));
  else {
    const selected = name ? runs.filter(r => r.name === name) : runs;
    if (!selected.length) throw new Error(`unknown run: ${name} (see --list)`);
    for (const run of selected) {
      const result = await explore(run);
      const { witness, executions, excluded, depth, seconds } = result;
      console.log(`${run.name}: ${witness?.rule ?? "holds"}; executions=${executions} excluded=${excluded} depth=${depth} seconds=${seconds.toFixed(3)}`);
      if (witness) console.log(`${witness.path.join(" -> ")}\n${witness.why}`);
      if (witness?.rule !== run.expect) { console.error(`WRONG: expected ${run.expect ?? "holds"}`); process.exitCode = 1; }
    }
  }
}
