import { expect, it } from "bun:test";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import type { PendingIdentity, ReportRead } from "../panes/pending-input.ts";
import { checkPiTarget, piBinding, pinPiTarget, reportHolds } from "./pi-target.ts";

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

// An unwritten pin: a Pi that had just started, bound to its prospective session file and its one process.
const prospective = "/home/me/.pi/sessions/--w--/2026-12-18T10-00-00-000Z_0198f2c4-1b2a-7c3d-8e4f-123456789abc.jsonl";
const proc = { pid: 42, started: 1000 };
const freshPin = { ...proc, generation: "g1" };
const freshSeen = (over: Partial<Parameters<typeof checkPiTarget>[1]["seen"] & object> = {}) =>
  ({ path: prospective, named: prospective, fileIdentity: null, unwritten: freshPin, process: proc, terminalId: "t", ...over }) as NonNullable<Parameters<typeof checkPiTarget>[1]["seen"]>;
const writtenSeen = (over: Partial<Parameters<typeof checkPiTarget>[1]["seen"] & object> = {}) =>
  ({ path: prospective, named: prospective, fileIdentity: "9:9", selection: "g1", process: proc, terminalId: "t", ...over }) as NonNullable<Parameters<typeof checkPiTarget>[1]["seen"]>;
const unwrittenIdentity = (unwritten: NonNullable<Pin["unwritten"]> = freshPin): PendingIdentity => ({ agent: "pi", terminalId: "t", session: null,
  piSession: { path: prospective, named: prospective, fileIdentity: null, unwritten } });
const holds = (identity: PendingIdentity, seen: Parameters<typeof checkPiTarget>[1]["seen"]) => {
  try { checkPiTarget(identity, { seen, reads: [] }); return false; } catch (error) { return (error as { code?: string }).code === "pending_target_changed"; }
};

it("an unwritten pin keeps while the same process still names the same absent file", () => {
  expect(holds(unwrittenIdentity(), freshSeen())).toBe(false);
  // piBinding stays null for an unwritten session even when it carries a fresh generation
  const pane = { pane_id: "p", terminal_id: "t", workspace_id: "w", tab_id: "tab", agent: "pi", agent_status: "idle", focused: false, revision: 0 } as HerdrPane;
  expect(piBinding(pane, unwrittenIdentity().piSession, "life-1")).toBeNull();
});

it("an unwritten pin holds when no lookup confirms it, or the terminal, the file or the process changed", () => {
  expect(holds(unwrittenIdentity(), undefined)).toBe(true);
  expect(holds(unwrittenIdentity(), freshSeen({ terminalId: "other" }))).toBe(true);
  // /new: another prospective file
  expect(holds(unwrittenIdentity(), freshSeen({ path: prospective.replace("0198f2c4", "0198f2c5") }))).toBe(true);
  // a restart: the same pid with another start, another pid
  expect(holds(unwrittenIdentity(), freshSeen({ process: { pid: 42, started: 1001 }, unwritten: { pid: 42, started: 1001, generation: "g1" } }))).toBe(true);
  expect(holds(unwrittenIdentity(), freshSeen({ process: { pid: 43, started: 1000 }, unwritten: { pid: 43, started: 1000, generation: "g1" } }))).toBe(true);
  // same-file /tree navigation before pin upgrade (still unwritten or already written on a sibling branch)
  expect(holds(unwrittenIdentity(), freshSeen({ unwritten: { ...proc, generation: "g2" } }))).toBe(true);
  expect(holds(unwrittenIdentity(), freshSeen({ unwritten: proc }))).toBe(true);
  expect(holds(unwrittenIdentity(), writtenSeen({ selection: "g2" }))).toBe(true);
  // a written answer without the process, or from another one
  expect(holds(unwrittenIdentity(), { ...writtenSeen(), process: undefined } as never)).toBe(true);
  expect(holds(unwrittenIdentity(), writtenSeen({ process: { pid: 42, started: 5 } }))).toBe(true);
  // a written answer for another file, or one that names no branch
  expect(holds(unwrittenIdentity(), writtenSeen({ path: "/home/me/.pi/sessions/other.jsonl" }))).toBe(true);
  expect(holds(unwrittenIdentity(), writtenSeen({ selection: undefined }))).toBe(true);
});

it("an unwritten pin upgrades once, in place, when the same process has written the same file", () => {
  const identity = unwrittenIdentity();
  const pin = identity.piSession!;
  expect(holds(identity, writtenSeen())).toBe(false);
  expect(identity.piSession).toBe(pin);
  expect(pin).toMatchObject({ path: prospective, fileIdentity: "9:9", selection: "g1" });
  expect(pin.unwritten).toBeUndefined();
  // now a normal pin: the same branch and file keep, a fresh answer or another branch holds
  expect(holds(identity, writtenSeen())).toBe(false);
  expect(holds(identity, writtenSeen({ selection: "g2" }))).toBe(true);
  expect(holds(identity, writtenSeen({ fileIdentity: "9:10" }))).toBe(true);
  expect(holds(identity, freshSeen())).toBe(true);
  // a legacy unwritten pin without a fresh generation still upgrades when process and file match
  expect(holds(unwrittenIdentity(proc), writtenSeen({ selection: "g2" }))).toBe(false);
});

it("a normal pin never accepts an unwritten answer", () => {
  expect(holds({ agent: "pi", terminalId: "t", session: null, piSession: { path: prospective, named: prospective, fileIdentity: null } }, freshSeen())).toBe(true);
});

it("pins an unwritten session for the first send, and holds it unpinned when the lookup confirmed nothing", () => {
  const identity: PendingIdentity = { agent: "pi", terminalId: "t", session: null };
  expect(pinPiTarget(identity, { found: null, seen: undefined, reads: [] })).toBe(false);
  expect(identity.piSession).toBeUndefined();
  const { process: _process, terminalId: _terminalId, ...pinned } = freshSeen();
  expect(pinPiTarget(identity, { found: { unwritten: { id: "x", path: prospective }, fresh: { named: prospective, ...freshPin } }, seen: freshSeen(), reads: [] })).toBe(true);
  expect(identity.piSession).toMatchObject(pinned);
  expect(identity.piSession).not.toHaveProperty("process");
});
