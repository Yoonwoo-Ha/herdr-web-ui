import { expect, it } from "bun:test";
import { alertFiltersChanged, parseAlertFilters, withAlertFilters } from "./alertFilters.ts";

it("takes the flags that were kept, and nothing that is none", () => {
  expect(parseAlertFilters(JSON.stringify({ permission: true, error: false, pcsOff: ["pc-1"] }))).toEqual({ permission: true, error: false, pcsOff: ["pc-1"] });
  expect(parseAlertFilters(JSON.stringify({ workers: true, pcsOff: [] }))).toEqual({ workers: true, pcsOff: [] });
  expect(parseAlertFilters(JSON.stringify({ workers: "yes" }))).toEqual({ pcsOff: [] });
  expect(parseAlertFilters("not json")).toEqual({ pcsOff: [] });
});

it("sends the choice of a task for another agent only where one was made, and counts it as changed only while on", () => {
  const prefs = { input: true, done: "long" } as const;
  expect(withAlertFilters(prefs, { pcsOff: [] })).toEqual({ ...prefs, error: true });
  expect(withAlertFilters(prefs, { workers: true, pcsOff: [] })).toEqual({ ...prefs, error: true, workers: true });
  expect([true, false, undefined].map((workers) => alertFiltersChanged({ workers, pcsOff: [] }, true))).toEqual([1, 0, 0]);
});
