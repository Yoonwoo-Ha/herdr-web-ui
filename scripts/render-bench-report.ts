import type { RenderSample } from "./render-bench-page.ts";

export const ROUNDS = 5;
/** 1.5 times what the terminal took on GitHub's runner (28 December 2026, three runs of five rounds): 291 to 297 ms on a desktop, 287 to 303 on a phone. */
export const LIMIT_MS = 450;
// Require both a large relative move and a user-noticeable absolute move to ignore runner jitter.
const REGRESSION_FACTOR = 1.5;
const REGRESSION_FLOOR_MS = 100;
const TABLE_HEADER = [
  "| Scene | Metric | Baseline median | Candidate median | Ratio |",
  "| --- | --- | ---: | ---: | ---: |",
];

interface SceneSamples {
  readonly name: string;
  /** The longest its median may take, with or without a release beside it. */
  readonly limitMs: number;
  /** null: no published release has these screens. */
  readonly baseline: readonly RenderSample[] | null;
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
  for (const { name, limitMs, baseline, candidate } of scenes) {
    for (const [key, label] of [["paintMs", "Burst to last line"], ["longTaskMs", "Long-task total"]] as const) {
      const before = baseline === null ? undefined : median(baseline, key);
      const after = median(candidate, key);
      const ratio = before === undefined || after === undefined || before === 0 ? undefined : after / before;
      rows.push(`| ${name} | ${label} | ${ms(before)} | ${ms(after)} | ${ratio === undefined ? "—" : `${ratio.toFixed(2)}×`} |`);
      if (key !== "paintMs") continue;
      if (after === undefined || (baseline !== null && before === undefined)) incomplete.push(name);
      if (after !== undefined && (after > limitMs || (before !== undefined && after >= before * REGRESSION_FACTOR && after - before > REGRESSION_FLOOR_MS))) regressions.push(name);
    }
  }
  return { table: rows.join("\n"), regressions, incomplete };
}
