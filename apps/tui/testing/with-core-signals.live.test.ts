import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { pidAlive } from "../../../scripts/test-hc.ts";
import { callerEnv, createWithCoreHarness, leftovers, NOTHING_LEFT, TEST_MS } from "./with-core.fixture.ts";

/**
 * Signal teardown of with-core against a real hc where OVIS_TEST_HC_BIN names one: SIGTERM, SIGINT
 * and SIGHUP before the core answers, while the command runs, and during cleanup.
 */
const bin = process.env["OVIS_TEST_HC_BIN"];
const harness = createWithCoreHarness(bin);
const { helper, gatedHc } = harness;

describe.skipIf(!bin)("with-core signals against a real hc", () => {
  for (const name of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    it(`${name} before the core answered: the core it then gets is still stopped`, async () => {
      const hc = gatedHc(`start-${name}`, { gate: "start" });
      const marker = join(harness.scratch, `ran-${name}`);
      const run = helper(["--", "sh", "-c", `touch '${marker}'`], callerEnv({ OVIS_TEST_HC_BIN: hc.path }));
      await run.line(/root=/);
      run.signal(name);
      await hc.open();
      expect(await run.exited).toBe(128 + constants.signals[name]);
      expect(existsSync(marker)).toBe(false);
      expect(run.stderr()).toMatch(/stopped pids=\d+/);
      expect(leftovers(run)).toEqual(NOTHING_LEFT);
    }, TEST_MS);

    it(`${name} while the command runs: the command's processes end, then the core`, async () => {
      const run = helper(["--", "sh", "-c", "echo running $$; exec sleep 30"], callerEnv({ OVIS_TEST_HC_BIN: bin }));
      const command = Number((await run.line(/running (\d+)/))[1]);
      run.signal(name);
      expect(await run.exited).toBe(128 + constants.signals[name]);
      expect(pidAlive(command)).toBe(false);
      expect(leftovers(run)).toEqual(NOTHING_LEFT);
    }, TEST_MS);

    it(`${name} during cleanup: the cleanup still finishes`, async () => {
      const hc = gatedHc(`stop-${name}`, { gate: "stop" });
      const run = helper(["--", "true"], callerEnv({ OVIS_TEST_HC_BIN: hc.path }));
      await run.line(/with-core: stopping/);
      run.signal(name);
      await hc.open();
      expect(await run.exited).toBe(128 + constants.signals[name]);
      expect(leftovers(run)).toEqual(NOTHING_LEFT);
    }, TEST_MS);
  }
});
