import { expect, it } from "bun:test";

import { pcReachability, type PcReach } from "./pcReachability.ts";
import type { PcStatus } from "../../../../../next/bridge/lib/relay/pcStatus.ts";

const answered = { kind: "answered", route: "lan", rttMs: 2 } as const;
const offline = (reason: "pc" | "relay" | "refused") => ({ kind: "offline", reason, at: 1 }) as const;

it.each<[string, PcStatus | undefined, boolean, PcReach]>([
  ["no check yet", undefined, false, { kind: "unknown", reason: "unchecked" }],
  ["no check yet, the account calling it off", undefined, true, { kind: "off", reason: "account" }],
  ["an answer, over the account's word", answered, true, { kind: "on", route: "lan" }],
  ["the relay with nobody for it", offline("pc"), false, { kind: "off", reason: "pc" }],
  ["the relay with nobody for it, the account calling it off", offline("pc"), true, { kind: "off", reason: "pc" }],
  ["no relay reached", offline("relay"), false, { kind: "unknown", reason: "relay" }],
  ["the relay turning this device away", offline("refused"), false, { kind: "unknown", reason: "refused" }],
  ["no relay reached, the account calling it off", offline("relay"), true, { kind: "off", reason: "account" }],
  ["the relay turning this device away, the account calling it off", offline("refused"), true, { kind: "off", reason: "account" }],
])("reads %s", (_, probe, accountOff, reach) => {
  expect(pcReachability({ probe, accountOff })).toEqual({ reach, checking: false });
});

it("keeps what the last check found while the next one runs, and says a check is under way", () => {
  expect(pcReachability({ probe: { kind: "checking", previous: offline("pc") }, accountOff: false })).toEqual({ reach: { kind: "off", reason: "pc" }, checking: true });
  expect(pcReachability({ probe: { kind: "checking" }, accountOff: true })).toEqual({ reach: { kind: "off", reason: "account" }, checking: true });
  expect(pcReachability({ probe: { kind: "checking" }, accountOff: false })).toEqual({ reach: { kind: "unknown", reason: "unchecked" }, checking: true });
});
