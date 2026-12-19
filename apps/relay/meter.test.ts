import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONTROL_BURST_BYTES, DEFAULT_CONTROL_RATE_BYTES_PER_SEC, RelayMeter, relayMeterFromArgs } from "./meter.ts";

const SERVER_ID = "0123456789abcdef0123456789abcdef";
const OTHER_ID = "fedcba9876543210fedcba9876543210";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const tempDir = (): string => { const dir = mkdtempSync(join(tmpdir(), "ovis-meter-")); dirs.push(dir); return dir; };

describe("relay monthly meter and control/metered separation", () => {
  it("tracks metered bytes per PC, keeps control traffic free within its bucket, and spills control abuse into metered bytes", () => {
    let now = Date.UTC(2026, 11, 5, 12, 0, 0);
    const meter = new RelayMeter({ maxBytesPerPc: 1000, controlBurstBytes: 500, controlRateBytesPerSec: 100, now: () => now });

    expect(meter.charge(SERVER_ID, 600, "metered", now)).toEqual({ overCap: false, controlOverflow: false });
    expect(meter.usedBytes(SERVER_ID, now)).toBe(600);
    expect(meter.isOverCap(SERVER_ID, now)).toBe(false);

    // Control traffic inside its 500 B burst is free and never charges metered bytes.
    expect(meter.charge(SERVER_ID, 400, "control", now)).toEqual({ overCap: false, controlOverflow: false });
    expect(meter.usedBytes(SERVER_ID, now)).toBe(600);

    // Hitting the metered cap blocks metered traffic for SERVER_ID, not OTHER_ID.
    expect(meter.charge(SERVER_ID, 400, "metered", now)).toEqual({ overCap: true, controlOverflow: false });
    expect(meter.isOverCap(SERVER_ID, now)).toBe(true);
    expect(meter.isOverCap(OTHER_ID, now)).toBe(false);

    // Control traffic within the remaining 100 B burst still stays free even after over-cap!
    expect(meter.charge(SERVER_ID, 100, "control", now)).toEqual({ overCap: false, controlOverflow: false });
    // After 2 s, 200 B refills into the control bucket.
    now += 2_000;
    expect(meter.charge(SERVER_ID, 200, "control", now)).toEqual({ overCap: false, controlOverflow: false });
    // Exceeding the control bucket spills into metered bytes and trips overCap.
    expect(meter.charge(SERVER_ID, 50, "control", now)).toEqual({ overCap: true, controlOverflow: true });
    expect(meter.usedBytes(SERVER_ID, now)).toBe(1050);

    // Next UTC month rolls forward monotonically and clears counts.
    now = Date.UTC(2027, 0, 1, 0, 0, 0);
    expect(meter.isOverCap(SERVER_ID, now)).toBe(false);
    expect(meter.usedBytes(SERVER_ID, now)).toBe(0);
  });

  it("persists monthly counts atomically and fails closed on corrupt or future-dated state files", () => {
    const dir = tempDir();
    const path = join(dir, "meter.json");
    const now = Date.UTC(2026, 11, 5, 12, 0, 0);

    const first = new RelayMeter({ maxBytesPerPc: 2000, statePath: path, now: () => now });
    first.charge(SERVER_ID, 1234, "metered", now);
    first.save();

    const reloaded = new RelayMeter({ maxBytesPerPc: 2000, statePath: path, now: () => now });
    expect(reloaded.usedBytes(SERVER_ID, now)).toBe(1234);

    // Corrupt file fails closed rather than zeroing counters.
    writeFileSync(path, "{broken json");
    expect(() => new RelayMeter({ maxBytesPerPc: 2000, statePath: path, now: () => now })).toThrow(/corrupt/i);

    // Future-dated month fails closed.
    writeFileSync(path, JSON.stringify({ v: 1, month: "2027-01", pcs: { [SERVER_ID]: 500 } }));
    expect(() => new RelayMeter({ maxBytesPerPc: 2000, statePath: path, now: () => now })).toThrow(/ahead of system clock/i);
  });

  it("parses flags and environment variables, returning undefined when metering is off", () => {
    expect(relayMeterFromArgs([], {})).toBeUndefined();
    const fromFlags = relayMeterFromArgs(["--max-bytes-per-pc", "1048576", "--control-burst-bytes", "65536", "--control-rate-bytes-per-sec", "4096"], {});
    expect(fromFlags).toEqual({ maxBytesPerPc: 1048576, controlBurstBytes: 65536, controlRateBytesPerSec: 4096 });
    expect(() => relayMeterFromArgs(["--max-bytes-per-pc", "-1"], {})).toThrow();
    expect(() => relayMeterFromArgs(["--control-burst-bytes", "0", "--max-bytes-per-pc", "100"], {})).toThrow();
    expect(relayMeterFromArgs(["--max-bytes-per-pc=1048576", "--meter-state= /tmp/meter.json "], {})).toEqual({
      maxBytesPerPc: 1048576, controlBurstBytes: DEFAULT_CONTROL_BURST_BYTES, controlRateBytesPerSec: DEFAULT_CONTROL_RATE_BYTES_PER_SEC, statePath: "/tmp/meter.json",
    });
    expect(() => relayMeterFromArgs(["--max-bytes-per-pc"], {})).toThrow("--max-bytes-per-pc needs a value");
    expect(() => relayMeterFromArgs(["--max-byte-per-pc", "100"], {})).toThrow('Unknown relay argument "--max-byte-per-pc"');
  });
});
