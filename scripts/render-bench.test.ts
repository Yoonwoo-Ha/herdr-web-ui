import { expect, test } from "bun:test";
import { compareRender } from "./render-bench-report.ts";

const samples = (times: readonly number[], longTaskMs = 0) => times.map((paintMs) => ({ paintMs, longTaskMs }));
const terminal = (baseline: readonly number[] | null, candidate: readonly number[], longTaskMs = 0) => ({
  name: "Terminal", limitMs: 1_000, baseline: baseline && samples(baseline), candidate: samples(candidate, longTaskMs),
});
const repeated = (value: number) => [value, value, value, value, value];

test("reports medians and the ratio despite unsorted outliers", () => {
  const report = compareRender([terminal([4000, 90, 80, 140, 100], [200, 150, 10, 1000, 160])]);
  const data = report.table.split("\n").slice(2).map((row) => row.split("|").slice(3, 6).map((cell) => cell.trim()));
  expect(data).toEqual([["100.0 ms", "160.0 ms", "1.60×"], ["0.0 ms", "0.0 ms", "—"]]);
});

test.each([
  [200, 301, true],
  [240, 360, true],
  [200, 300, false],
  [300, 440, false],
  [300, 250, false],
])("gates only a main metric beyond both limits (%d to %d ms)", (baseline, candidate, regressed) => {
  const report = compareRender([terminal(repeated(baseline), repeated(candidate), 500)]);
  expect(report.regressions).toEqual(regressed ? ["Terminal"] : []);
});

test.each([
  [null, 1_000, false],
  [null, 1_001, true],
  [900, 1_001, true],
])("holds the candidate to its own limit, beside a release or without one (%p and %d ms)", (baseline, candidate, regressed) => {
  const report = compareRender([terminal(baseline === null ? null : repeated(baseline), repeated(candidate))]);
  expect({ incomplete: report.incomplete, regressions: report.regressions }).toEqual({ incomplete: [], regressions: regressed ? ["Terminal"] : [] });
});

test("does not compare an incomplete scene or hide a measured regression in another scene", () => {
  const report = compareRender([
    terminal(repeated(200), [700, 700, 700, 700]),
    { ...terminal(repeated(200), repeated(400)), name: "Terminal phone" },
  ]);
  expect({ incomplete: report.incomplete, regressions: report.regressions }).toEqual({
    incomplete: ["Terminal"], regressions: ["Terminal phone"],
  });
});
