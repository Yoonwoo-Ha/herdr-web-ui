import { expect, test } from "bun:test";
import type { UsageReport } from "../../shared/protocol.ts";
import { fc } from "../../shared/property.test-helpers.ts";
import { heldReport, rememberReadings, sharedReport } from "./usage.ts";

test("shared account readings are ordered by age, regardless of either PC's clock skew (#4997)", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  const records = new Map<string, string>();
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => { records.set(key, value); },
  } } });
  try {
    const skew = fc.integer({ min: -3_600_000, max: 3_600_000 });
    fc.assert(fc.property(skew, skew, fc.nat(60_000), fc.nat(60_000), (deskSkew, laptopSkew, recent, extraAge) => {
      records.clear();
      const now = 1_000_000_000;
      const held = (offset: number, age: number, used_percent: number) => {
        const report: UsageReport = {
          server_time: new Date(now + offset).toISOString(),
          providers: [{
            id: "claude", key: "claude:account", account: "example", plan: "max", problem: null,
            checked_at: new Date(now + offset - age).toISOString(),
            windows: [{ kind: "session", scope: null, used_percent, resets_at: null, starts_at: null }],
          }],
        };
        return heldReport(null, report, { wall: now, running: 0 });
      };
      const desk = { id: "desk", name: "Desk" };
      const laptop = { id: "laptop", name: "Laptop" };
      const newer = held(deskSkew, recent, 80);
      const older = held(laptopSkew, recent + 1 + extraAge, 20);
      rememberReadings(newer, desk, now);
      rememberReadings(older, laptop, now);
      expect(sharedReport(older.report, older, laptop).providers[0]?.windows[0]?.used_percent).toBe(80);
      expect(sharedReport(newer.report, newer, desk).providers[0]?.windows[0]?.used_percent).toBe(80);
    }));
  } finally {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
