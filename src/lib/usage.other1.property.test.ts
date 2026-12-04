import { expect, test } from "bun:test";
import type { ProviderUsage } from "../../shared/protocol.ts";
import { fc } from "../../shared/property.test-helpers.ts";
import { RECORDED_STALE_AFTER_MS } from "../../shared/usage.ts";
import { agedReport, isCurrent, type HeldReport } from "./usage.ts";

const LIMIT = RECORDED_STALE_AFTER_MS.omp;
const PC_NOW = Date.UTC(2026, 10, 13, 12);

test("a PC's record ages by the PC's own clock and the time gone by here, whatever this device's clock says (#3789)", () => {
  fc.assert(fc.property(
    fc.integer({ min: 0, max: 2 * LIMIT }), fc.integer({ min: 0, max: 2 * LIMIT }), fc.integer({ min: -3 * 86_400_000, max: 3 * 86_400_000 }),
    (age, since, deviceSkew) => {
      const record: ProviderUsage = {
        id: "codex", key: "codex", account: null, plan: null, windows: [], problem: null,
        checked_at: new Date(PC_NOW - age).toISOString(), recorded: { by: "omp", stale: false, signed_in: false },
      };
      const held: HeldReport = { report: { providers: [record] }, serverTime: new Date(PC_NOW).toISOString(), heardAt: { wall: PC_NOW + deviceSkew, running: 0 } };
      const [aged] = agedReport(held, since).providers;
      expect(aged !== undefined && isCurrent(aged)).toBe(age + since <= LIMIT);
    },
  ));
});
