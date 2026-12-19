import { expect, it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { diagnose, install } from "./fap-drivers.ts";

it("reports overrides without executing them or printing their arguments", () => withTempDir("fap-command-", home => {
  const hidden = "unprinted-argument";
  const info = diagnose(home, { OVIS_FAP_LINK_COMMAND: JSON.stringify(["custom", hidden]) });
  expect(info).toMatchObject({ source: "override", status: "configured" });
  expect(JSON.stringify(info)).not.toContain(hidden);
  expect(diagnose(home, { OVIS_FAP_LINK_COMMAND: "invalid" }).status).toBe("bad_command");
  expect(diagnose(home, {})).toMatchObject({ source: "none", status: "not_installed" });
}));

it.skipIf(process.platform === "win32")("leaves a custom command, either existing skill and even a broken link alone before fetching", () =>
  withTempDir("fap-existing-", async home => {
    const fail = async (): Promise<Response> => { throw new Error("unexpected download"); };
    await expect(install(home, { OVIS_FAP_LINK_COMMAND: "[]" }, fail)).rejects.toThrow("Kept the current setup");
    const old = join(home, ".agents/skills/omo-harness/scripts/cli.ts");
    mkdirSync(dirname(old), { recursive: true });
    writeFileSync(old, "legacy");
    expect(diagnose(home, {})).toMatchObject({ source: "legacy", status: "runtime_missing" });
    await expect(install(home, {}, fail)).rejects.toThrow("Kept the current setup");
    expect(readFileSync(old, "utf8")).toBe("legacy");
    const active = join(home, ".agents/skills/fap-drivers");
    symlinkSync("missing", active);
    await expect(install(home, {}, fail)).rejects.toThrow("Kept the current setup");
    expect(readlinkSync(active)).toBe("missing");
  }));

it.skipIf(process.platform === "win32")("refuses a changed archive before unpacking anything", () =>
  withTempDir("fap-pin-", async home => {
    await expect(install(home, {}, async () => new Response("not the pinned archive"))).rejects.toThrow("Checksum mismatch");
    expect(existsSync(join(home, ".agents"))).toBe(false);
    expect(existsSync(join(home, ".local"))).toBe(false);
  }));
