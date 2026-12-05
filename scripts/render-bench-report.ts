import type { RenderSample } from "./render-bench-page.ts";

export const ROUNDS = 5;
// Require both a large relative move and a user-noticeable absolute move to ignore runner jitter.
const REGRESSION_FACTOR = 1.5;
const REGRESSION_FLOOR_MS = 100;
const TABLE_HEADER = [
  "| Scene | Metric | Baseline median | Candidate median | Ratio |",
  "| --- | --- | ---: | ---: | ---: |",
];

interface SceneSamples {
  readonly name: string;
  readonly baseline: readonly RenderSample[];
  readonly candidate: readonly RenderSample[];
}

function median(samples: readonly RenderSample[], metric: keyof RenderSample): number | undefined {
  if (samples.length !== ROUNDS) return undefined;
  const values = samples.map((sample) => sample[metric]);
  if (!values.every((value) => Number.isFinite(value) && value >= 0)) return undefined;
  return values.sort((a, b) => a - b)[Math.floor(ROUNDS / 2)];
}

export function compareRender(scenes: readonly SceneSamples[]) {
  const rows = [...TABLE_HEADER];
  const regressions: string[] = [];
  const incomplete: string[] = [];
  const ms = (value: number | undefined) => value === undefined ? "—" : `${value.toFixed(1)} ms`;
  for (const { name, baseline, candidate } of scenes) {
    for (const [key, label] of [["paintMs", "Burst to last line"], ["longTaskMs", "Long-task total"]] as const) {
      const before = median(baseline, key);
      const after = median(candidate, key);
      const ratio = before === undefined || after === undefined || before === 0 ? undefined : after / before;
      rows.push(`| ${name} | ${label} | ${ms(before)} | ${ms(after)} | ${ratio === undefined ? "—" : `${ratio.toFixed(2)}×`} |`);
      if (key !== "paintMs") continue;
      if (before === undefined || after === undefined) incomplete.push(name);
      else if (after >= before * REGRESSION_FACTOR && after - before > REGRESSION_FLOOR_MS) regressions.push(name);
    }
  }
  return { table: rows.join("\n"), regressions, incomplete };
}
