import { afterEach, expect, it } from "bun:test";
import type { Pc } from "../../../packages/wire/v1.ts";
import type { PcView } from "./pc.ts";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), window: globalThis });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { troubleAt, troubleOf, words } = await import("./away.tsx");
const said = await import("./words.ts");
await said.learn();
const { t } = said;

const desk: Pc = { kind: "pc", name: "desk", runtime: "herdr", version: "1", problem: null, workspaces: [] };
const view = (more: Partial<PcView> = {}, pc: Partial<Pc> = {}): PcView => ({ id: null, address: "", name: "desk", connection: "live", brief: false, entities: new Map([["pc", { ...desk, ...pc }]]), seen: 1, watch: false, ...more });
const was = Object.getOwnPropertyDescriptor(globalThis, "navigator")!;
const none = (): void => { Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: false } }); Object.assign(globalThis, { location: { hostname: "desk.test" } }); };
afterEach(() => { Object.defineProperty(globalThis, "navigator", was); Reflect.deleteProperty(globalThis, "location"); });

it("says why a PC is away as far as that is known, and nothing while it tells all or is gone only just now", () => {
  const says = (...of: Parameters<typeof view>): string => troubleOf(view(...of));
  expect([says(), says({ connection: "lost", brief: true })]).toEqual(["", ""]);
  expect([says({}, { problem: "no answer" }), says({}, { problem: "Failed to connect", off: true }), says({}, { runtime: "herdr-core", problem: "Failed to connect", off: true })]).toEqual([words.silent("herdr"), words.runtime.herdr, words.runtime["herdr-core"]]);
  expect(says({}, { runtime: "toString", problem: "Failed to connect", off: true })).toBe(words.silent("toString"));
  // after a start of Ovis the first answer may only take its time: what was shown stays, and without any this says why there is none
  const reads = view({}, { version: null, problem: "no answer yet", reads: true });
  expect(troubleOf(reads)).toBe(t.connection.connecting);
  expect(troubleOf({ ...reads, entities: new Map([...reads.entities, ["workspace:w", { kind: "workspace", id: "w", name: "shop", panes: [], tabs: [] }]]) })).toBe("");
  expect([undefined, "pc", "relay", "places", "other"].map((cause) => says({ connection: "lost", cause: cause as PcView["cause"] }))).toEqual([words.pc, words.pc, words.relay, words.places, words.other]);
  expect([says({ connection: "off", id: "b" }), says({ connection: "off", id: "b", cut: true }), says({ connection: "off", id: "b", update: "runs" }), says({ connection: "refused", id: "b" })]).toEqual([words.pc, words.cut, t.updatesOvis, words.refused]);
  expect([says({ connection: "signed_out" }), says({ connection: "signed_out", id: "b" })]).toEqual([t.signIn, words.shut]);
});

it("says that this device has no network where nobody has heard otherwise, and never of the PC it is itself", () => {
  none();
  const lost = (more: Partial<PcView> = {}): string => troubleOf(view({ connection: "lost", ...more }));
  // some phones say so while they have one: then a relay has answered
  expect([lost(), lost({ cause: "relay" }), lost({ cause: "pc" }), lost({ cause: "places" }), troubleOf(view({ connection: "off", id: "b" }))]).toEqual([words.network, words.network, words.pc, words.places, words.pc]);
  location.hostname = "localhost";
  expect([lost(), troubleOf(view({ connection: "off", id: "b" }))]).toEqual([words.pc, words.network]);
});

it("names the PC on the way where that one is lost, and says nothing of those behind it", () => {
  const own = view({ connection: "lost", again: () => {} }), behind = view({ id: "b", address: "/pc/b", name: "lab", connection: "lost" }), pcs = [own, behind];
  expect(troubleAt(pcs, behind)).toEqual({ why: `desk: ${words.pc}`, at: own });
  expect(troubleAt(pcs, own)).toEqual({ why: words.pc, at: own });
  // the one on the way has just come back, and what is behind it not yet
  const waits = { why: t.connection.connecting, at: { ...behind, connection: "connecting" as const } };
  expect([view(), view({}, { problem: "no answer" }), view({ connection: "lost", brief: true })].map((one) => troubleAt([one, behind], behind))).toEqual([waits, waits, waits]);
  const shut = { ...behind, connection: "signed_out" as const }, cut = { ...behind, brief: true };
  expect(troubleAt([view(), shut], shut)).toEqual(waits);
  expect(troubleAt([view({ connection: "lost", brief: true }), cut], cut).why).toBe("");
  expect(troubleAt([view(), { ...behind, connection: "off" }], { ...behind, connection: "off" }).why).toBe(words.pc);
});
