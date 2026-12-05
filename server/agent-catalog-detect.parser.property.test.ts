import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_CATALOG } from "../shared/agent-catalog.ts";
import { fc } from "../shared/property.test-helpers.ts";
import { AgentDetector } from "./agent-catalog-detect.ts";

test("version-like output is not an installed CLI version when the probe exits unsuccessfully (#2375)", async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-version-parser-property-"));
  try {
    const binary = join(root, "claude");
    writeFileSync(binary, "");
    const entry = AGENT_CATALOG.find(({ id }) => id === "claude");
    if (entry === undefined) throw new Error("Expected Claude in the agent catalog");
    await fc.assert(fc.asyncProperty(fc.nat(99), fc.nat(99), fc.integer({ min: 1, max: 255 }), async (major, minor, exitCode) => {
      const stdout = `claude ${major}.${minor}.1`;
      const stderr = `cannot run target v${major + 1}.${minor}.1`;
      const run = async () => ({ stdout, stderr, exitCode, timedOut: false });
      const detector = new AgentDetector({ locate: async () => binary, run, home: root, now: () => 1000 });
      expect(await detector.state(entry, "linux")).toMatchObject({ installed: true, version: null, version_error: "failed" });
    }));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
