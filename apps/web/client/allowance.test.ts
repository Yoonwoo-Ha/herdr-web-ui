import { expect, it } from "bun:test";
import type { Limit } from "../../../packages/wire/v1.ts";
import type { PcView } from "./pc.ts";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })) });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { accountsOf, foldable, isCurrent, isFreshSlow, sourcesOf } = await import("./allowance.ts");

const NOW = 1_800_000_000_000;
const limit = (account: string, used: number, more: Partial<Limit> = {}): Limit =>
  ({ kind: "limit", id: `codex|${account}|`, agent: "codex", account, plan: null, read: NOW, windows: [{ span: "session", of: null, used, resets: NOW + 1 }], extra: null, problem: null, ...more });
const pc = (address: string, ...limits: Limit[]): PcView =>
  ({ address, id: address === "" ? null : decodeURIComponent(address.slice("/pc/".length)), name: address || "here", connection: "live", brief: false, seen: NOW, watch: false, entities: new Map([{ kind: "pc" as const, name: address || "here", runtime: "herdr" as const, version: null, problem: null, workspaces: [] }, ...limits].map((entity) => [entity.kind === "limit" ? `limit:${entity.id}` : "pc", entity])) });
const shown = (pcs: PcView[], sort: "manual" | "remaining" | "used" = "manual"): unknown[] => accountsOf(pcs, sort, "session", NOW).flatMap(([, accounts]) => accounts.map(({ account, windows, pc }) => [account, windows[0]?.used, pc]));

it("shows the PC that was chosen, also this one, which it is too where that one is gone", () => {
  const here = pc(""), mini = pc("/pc/mini");
  expect(sourcesOf([here, mini], "")).toEqual([here]);
  expect(sourcesOf([here, mini], "mini")).toEqual([mini]);
  expect(sourcesOf([here, mini], "*")).toEqual([here, mini]);
  expect(sourcesOf([here, mini], "gone")).toEqual([here]);
  const id = "0123456789abcdef".repeat(2), far = pc(`/pc/${id}`);
  for (const name of [id, `account-${id}`, `shell-pc-${id}`]) expect(sourcesOf([here, far], name)).toEqual([far]);
});

it("has an account once: as it was read last, but not without numbers nor where it went wrong", () => {
  expect(shown([pc("", limit("a", .1, { read: NOW - 9 })), pc("mini", limit("a", .2))])).toEqual([["a", .2, null]]);
  expect(shown([pc("", limit("a", .1, { read: NOW - 9 })), pc("mini", limit("a", 0, { windows: [] }), limit("b", .3))])).toEqual([["a", .1, null], ["b", .3, "mini"]]);
  expect(shown([pc("", limit("a", .1, { read: NOW - 9 })), pc("mini", limit("a", 0, { problem: "failed", windows: [] }))])).toEqual([["a", .1, null]]);
  // the last numbers before it went wrong may still be the newest
  expect(shown([pc("", limit("a", .1, { read: NOW - 9 })), pc("mini", limit("a", .2, { problem: "failed" }))])).toEqual([["a", .2, null]]);
  // credits are numbers too, and what one does not say another may
  const credits = { currency: null, used: null, most: null, left: 5 };
  expect(accountsOf([pc("", limit("a", .1, { read: NOW - 9, plan: "pro" })), pc("mini", limit("a", 0, { windows: [], extra: credits }))], "manual", "session", NOW)[0]![1]).toMatchObject([{ plan: "pro", extra: credits, windows: [{ used: .1 }] }]);
});

it("keeps the week that only an older reading has, until that starts anew", () => {
  const week = (resets: number | null): Limit["windows"][number] => ({ span: "week", of: null, used: .7, resets }), older = (resets: number | null): Limit => limit("a", .1, { read: NOW - 9, windows: [{ span: "session", of: null, used: .1, resets: NOW + 1 }, week(resets)] });
  const spans = (resets: number | null): unknown[] => accountsOf([pc("", older(resets)), pc("mini", limit("a", .2))], "manual", "session", NOW)[0]![1][0]!.windows.map(({ span, used }) => [span, used]);
  expect(spans(NOW + 1)).toEqual([["session", .2], ["week", .7]]);
  expect(spans(null)).toEqual([["session", .2], ["week", .7]]);
  expect(spans(NOW - 1)).toEqual([["session", .2]]);
});

it("does not take two windows for one that only a newer PC has words for", () => {
  const strange = (used: number): Limit["windows"][number] => ({ span: "other", of: null, used, resets: null });
  const used = (...all: Limit[]): number[] => accountsOf(all.map((one, at) => pc(at === 0 ? "" : `mini${at}`, one)), "manual", "session", NOW)[0]![1][0]!.windows.map(({ used }) => used);
  expect(used(limit("a", 0, { windows: [strange(.1), strange(.2)] }), limit("a", 0, { read: NOW - 9, windows: [strange(.3), strange(.4)] }))).toEqual([.1, .2]);
  expect(used(limit("a", .5), limit("a", 0, { read: NOW - 9, windows: [strange(.3), strange(.4)] }))).toEqual([.5, .3, .4]);
});

it("stands in the order that the PC tells, and believes the last word on what is spare and each window", () => {
  const all = (first: Limit, second: Limit): Limit | undefined => accountsOf([pc("", first), pc("mini", second)], "manual", "session", NOW)[0]![1][0];
  expect(shown([pc("", limit("a", .1, { place: 1 }), limit("b", .2, { place: 0 }))]).map((account) => (account as unknown[])[0])).toEqual(["b", "a"]);
  expect(all(limit("a", .1, { read: NOW - 9, spare: { count: 1, ends: null } }), limit("a", .2, { spare: { count: 0, ends: null } }))!.spare).toMatchObject({ count: 0 });
  expect(all(limit("a", .1, { read: NOW - 9, spare: { count: 1, ends: null } }), limit("a", 0, { windows: [], spare: { count: 0, ends: null } }))!.spare).toMatchObject({ count: 0 });
  expect(all(limit("a", .1, { read: NOW - 9, spare: { count: 1, ends: null } }), limit("a", .2))!.spare).toMatchObject({ count: 1 });
  // read long ago, whatever came since beside it
  const week = (used: number, read?: number): Limit["windows"][number] => ({ span: "week", of: null, used, resets: null, ...read === undefined ? {} : { read } });
  expect(all(limit("a", 0, { read: NOW - 5, windows: [week(.6)] }), limit("a", 0, { windows: [week(.2, NOW - 9)] }))!.windows[0]).toMatchObject({ used: .6 });
});

it("puts what is over as unused, and what cannot be read last", () => {
  const over = limit("over", .9, { windows: [{ span: "session", of: null, used: .9, resets: NOW - 1 }] }), all = pc("", limit("bad", 0, { problem: "failed" }), limit("half", .5), over);
  expect(shown([all], "remaining").map((account) => (account as unknown[])[0])).toEqual(["over", "half", "bad"]);
  expect(shown([all], "used").map((account) => (account as unknown[])[0])).toEqual(["half", "over", "bad"]);
});

it("folds a model's own limit away until it is nearly used up", () => {
  const windows = [["session", null, .1], ["week", "Sonnet", .2], ["week", "Opus", .85], ["week", "Fable", .1]].map(([span, of, used]) => ({ span, of, used, resets: null })) as Limit["windows"];
  expect(foldable(windows, NOW).map((some) => some.map(({ of }) => of))).toEqual([[null, "Opus", "Fable"], ["Sonnet"]]);
  // a plan that counts only by model has nothing else to show
  expect(foldable(windows.slice(1), NOW)[1]).toEqual([]);
});

it("treats resting accounts and recent slow-down numbers as live, and ranks hub faults last while keeping their numbers", () => {
  const rest = limit("rest", 1, { problem: "resting", until: NOW + 60_000 });
  const freshSlow = limit("fresh-slow", .3, { problem: "slow_down", read: NOW - 15 * 60_000, until: NOW + 60_000 });
  const oldSlow = limit("old-slow", .2, { problem: "slow_down", read: NOW - 2 * 3_600_000, until: NOW + 60_000 });
  const hubDown = limit("hub-down", .4, { problem: "hub_down" });
  const hubAuth = limit("hub-auth", .5, { problem: "hub_signed_out" });
  expect([isFreshSlow(freshSlow, NOW), isFreshSlow(oldSlow, NOW)]).toEqual([true, false]);
  expect([rest, freshSlow, oldSlow, hubDown, hubAuth].map((one) => isCurrent(one, NOW))).toEqual([true, true, false, false, false]);
  const all = pc("", oldSlow, rest, hubDown, freshSlow, hubAuth);
  expect(shown([all], "remaining").map((account) => (account as unknown[])[0])).toEqual(["fresh-slow", "rest", "old-slow", "hub-down", "hub-auth"]);
  expect(shown([all], "used").map((account) => (account as unknown[])[0])).toEqual(["rest", "fresh-slow", "old-slow", "hub-down", "hub-auth"]);
  // resting preserves its retry time and wins over an older reading
  const merged = accountsOf([pc("", limit("rest", .8, { read: NOW - 60_000 })), pc("mini", rest)], "manual", "session", NOW)[0]![1][0]!;
  expect(merged).toMatchObject({ problem: "resting", until: NOW + 60_000, windows: [{ used: 1 }] });
});
