import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { formatBytes } from "./bridgeProgress.ts";

test("a displayed size below ten MiB reconstructs the original within half a tenth of a MiB (#670)", () => {
  const mib = 1024 * 1024;
  // compared in whole tenths of a MiB: 1.3 * mib in floating point lands just past the half-tenth bound
  fc.assert(fc.property(fc.integer({ min: mib, max: 10 * mib - 1 }), (bytes) => {
    const [magnitude, unit] = formatBytes(bytes).split(" ");
    expect(unit).toBe("MB");
    const tenths = Math.round(Number(magnitude) * 10);
    expect(Math.abs(tenths * mib - 10 * bytes)).toBeLessThanOrEqual(mib / 2);
  }), { examples: [[1_310_720]] });
});
