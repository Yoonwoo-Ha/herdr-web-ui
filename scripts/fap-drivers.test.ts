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

it.skipIf(process.platform === "win32")("requires the public host's minimum Bun version before downloading it", () =>
  withTempDir("fap-runtime-", async home => {
    const fail = async (): Promise<Response> => { throw new Error("unexpected download"); };
    await expect(install(home, {}, fail, "1.4.5")).rejects.toThrow("requires Bun 1.5.0");
    expect(existsSync(join(home, ".local"))).toBe(false);
  }));

it.skipIf(process.platform === "win32")("refuses a changed archive before unpacking anything", () =>
  withTempDir("fap-pin-", async home => {
    await expect(install(home, {}, async () => new Response("not the pinned archive"), "1.5.0")).rejects.toThrow("Checksum mismatch");
    expect(existsSync(join(home, ".agents"))).toBe(false);
    expect(existsSync(join(home, ".local"))).toBe(false);
  }));

it.skipIf(process.platform === "win32")("lets the smoke child finish owned session cleanup when the parent times it out", async () => {
  const helper = join(import.meta.dir, "fap-drivers-smoke.ts");
  const program = `
    const { withSmokeSession } = await import(${JSON.stringify(helper)});
    const own = async check => {
      try { await check(); }
      finally { await Bun.sleep(25); console.log("session stopped"); }
    };
    await withSmokeSession(own, async () => {}, async () => {
      process.kill(process.pid, "SIGTERM");
      await Bun.sleep(5000);
    }).catch(error => {
      console.log(error.message);
      process.exit(1);
    });
  `;
  const child = Bun.spawn([process.execPath, "-e", program], { stdout: "pipe", stderr: "pipe", timeout: 3000 });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect(code, stderr).toBe(1);
  expect(stdout.trim()).toBe("session stopped\nThe FAP task check was stopped.");
}, 6000);

it.skipIf(process.platform === "win32")("changes only a managed skill and keeps it when verification fails", () =>
  withTempDir("fap-update-", async home => {
    const link = join(home, ".agents/skills/fap-drivers");
    mkdirSync(dirname(link), { recursive: true });
    const custom = join(home, "other");
    mkdirSync(custom);
    symlinkSync(custom, link);
    let downloads = 0;
    const changed = async () => { downloads++; return new Response("changed"); };
    await expect(install(home, {}, changed, "1.5.0", true)).rejects.toThrow("Ovis-managed");
    expect(downloads).toBe(0);
    expect(readlinkSync(link)).toBe(custom);
    const previous = join(home, ".local/share/ovis/fap-drivers-" + "a".repeat(40) + "-old");
    mkdirSync(previous, { recursive: true });
    const { unlinkSync } = await import("node:fs");
    unlinkSync(link);
    symlinkSync(previous, link);
    await expect(install(home, {}, changed, "1.5.0", true)).rejects.toThrow("Checksum mismatch");
    expect(downloads).toBe(1);
    expect(readlinkSync(link)).toBe(previous);
    expect(existsSync(previous)).toBe(true);
  }));
