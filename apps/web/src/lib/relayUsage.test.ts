import { expect, it } from "bun:test";
import { parseRelayUsage, relayUsed } from "./relayUsage.ts";

const USAGE = { session: { seconds: 60, sent: 1, received: 2 }, today: { sent: 3, received: 4 }, last_7_days: { sent: 5, received: 6 } };
const NEVER = { session: { seconds: 60, sent: 0, received: 0 }, today: { sent: 0, received: 0 }, last_7_days: { sent: 0, received: 0 } };

it("reads a PC's answer and keeps only what the app draws", () => {
  expect(parseRelayUsage({ ...USAGE, session: { ...USAGE.session, since: "noon" }, by_device: {} })).toEqual(USAGE);
});

it.each([
  ["no answer", null],
  ["a list", [USAGE]],
  ["a sum left out", { session: USAGE.session, today: USAGE.today }],
  ["a count that is no number", { ...USAGE, today: { sent: "3", received: 4 } }],
  ["a negative count", { ...USAGE, last_7_days: { sent: -1, received: 6 } }],
  ["a count that is not finite", { ...USAGE, today: { sent: Number.POSITIVE_INFINITY, received: 4 } }],
  ["a run without its length", { ...USAGE, session: { sent: 1, received: 2 } }],
])("reads nothing from %s", (_what, answer) => {
  expect(parseRelayUsage(answer)).toBeNull();
});

it("takes a PC to have used the relay once any of its sums holds a byte", () => {
  expect(relayUsed(NEVER)).toBe(false);
  expect(relayUsed({ ...NEVER, last_7_days: { sent: 0, received: 1 } })).toBe(true);
  expect(relayUsed({ ...NEVER, session: { seconds: 60, sent: 1, received: 0 } })).toBe(true);
});
