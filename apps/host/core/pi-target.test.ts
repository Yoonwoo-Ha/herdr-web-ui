import { expect, it } from "bun:test";
import type { PendingIdentity, ReportRead } from "../panes/pending-input.ts";
import { checkPiTarget, reportHolds } from "./pi-target.ts";

type Pin = NonNullable<PendingIdentity["piSession"]>;
const named = "/home/me/.pi/sessions/s.jsonl";
const pin = (): Pin => ({ path: named, named, fileIdentity: "1:1" });
const report = (value = named, extra: Partial<{ agent: string; source: string; kind: string }> = {}) =>
  ({ agent: "pi", source: "herdr:pi", kind: "path", value, ...extra });
const seen = (startedAt: number, endedAt: number, value = named): ReportRead => ({ startedAt, endedAt, report: report(value) });
const missed = (startedAt: number, endedAt: number): ReportRead => ({ startedAt, endedAt, report: null });

it("holds on a miss asked after a sighting was answered", () => {
  expect(reportHolds(pin(), [seen(1, 2), missed(3, 4)])).toBe(true);
});

it("never judges two reads it cannot order: a miss asked before the sighting was answered", () => {
  const p = pin();
  expect(reportHolds(p, [seen(1, 4), missed(2, 3)])).toBe(false);
  expect(p).toMatchObject({ seenAt: 4, missedAt: 2 });
});

it("holds on a sighting merged after a miss asked later than its answer, whatever the merge order", () => {
  expect(reportHolds(pin(), [missed(5, 6), seen(1, 2)])).toBe(true);
});

it("does not hold on an old miss followed by a new sighting", () => {
  expect(reportHolds(pin(), [missed(1, 2), seen(3, 4)])).toBe(false);
});

it.each([
  ["another file", report(`${named}.other`)],
  ["another source", report(named, { source: "manual" })],
  ["another kind", report(named, { kind: "id" })],
  ["another agent", report(named, { agent: "claude" })],
])("holds on a report naming %s, and stores nothing for it", (_case, other) => {
  const p = pin();
  expect(reportHolds(p, [{ startedAt: 1, endedAt: 2, report: other }])).toBe(true);
  expect(p.seenAt).toBeUndefined();
  expect(p.missedAt).toBeUndefined();
});

it("keeps what a holding merge saw: a later miss holds, a later sighting alone does not", () => {
  const p = pin();
  expect(reportHolds(p, [seen(1, 2), missed(3, 4)])).toBe(true);
  expect(reportHolds(p, [missed(5, 6)])).toBe(true);
  expect(reportHolds(p, [seen(7, 8)])).toBe(false);
});

it("changes nothing when the same reads are merged twice", () => {
  const p = pin();
  const reads = [missed(1, 2), seen(3, 4)];
  expect(reportHolds(p, reads)).toBe(false);
  const after = { ...p };
  expect(reportHolds(p, reads)).toBe(false);
  expect(p).toEqual(after);
});

it("never holds on misses when no read ever saw the report (hc, or herdr's Pi integration silent)", () => {
  expect(reportHolds(pin(), [missed(1, 2), missed(3, 4), missed(5, 6)])).toBe(false);
});

it("names the check behind a refused Pi target", () => {
  const refusal = (() => { try { checkPiTarget({ agent: "pi", terminalId: "t", session: null, piSession: pin() } as PendingIdentity, { seen: undefined, reads: [] }); } catch (error) { return error; } })();
  expect(refusal).toMatchObject({ code: "pending_target_changed", check: "pi-pin-lost" });
  expect(Object.keys(refusal as object)).not.toContain("check");
});
