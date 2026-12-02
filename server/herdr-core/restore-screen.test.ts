import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hcConfigPath, restoreScreenSupported, withRestoreScreen, writeRestoreScreen } from "./restore-screen.ts";

describe("withRestoreScreen", () => {
  it("writes the key first where the file has none, and leaves it off where off is asked", () => {
    expect(withRestoreScreen("", true)).toBe("restore_screen = true\n");
    expect(withRestoreScreen("draft_wait = 30\n", true)).toBe("restore_screen = true\ndraft_wait = 30\n");
    expect(withRestoreScreen("draft_wait = 30\n", false)).toBe("draft_wait = 30\n");
  });

  it("replaces the person's own top-level line, and none inside a table", () => {
    expect(withRestoreScreen("notes = false\nrestore_screen = true # mine\n", false)).toBe("notes = false\nrestore_screen = false\n");
    expect(withRestoreScreen("[machine.vps]\nrestore_screen = true\n", true)).toBe("restore_screen = true\n[machine.vps]\nrestore_screen = true\n");
    expect(withRestoreScreen("restore_screen = true\n", true)).toBe("restore_screen = true\n");
    // the same key quoted: written twice, hc would refuse the whole file
    expect(withRestoreScreen("\"restore_screen\" = false\n", true)).toBe("restore_screen = true\n");
    expect(withRestoreScreen("'restore_screen' = true\n", false)).toBe("restore_screen = false\n");
  });
});

describe("hc's settings file", () => {
  const dirs: string[] = [];
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

  it("is where `hc help` names it", () => {
    expect(hcConfigPath({ HOME: "/home/u" })).toBe("/home/u/.config/herdr-core/config.toml");
    expect(hcConfigPath({ HOME: "/home/u", XDG_CONFIG_HOME: "/cfg" })).toBe("/cfg/herdr-core/config.toml");
  });

  it("is made where there is none, and kept as it is where it already says so", () => {
    const dir = mkdtempSync(join(process.env["TMPDIR"] || tmpdir(), "hc-config-"));
    dirs.push(dir);
    const path = hcConfigPath({ XDG_CONFIG_HOME: dir });
    writeRestoreScreen(path, false);
    expect(() => readFileSync(path)).toThrow();
    writeRestoreScreen(path, true);
    expect(readFileSync(path, "utf8")).toBe("restore_screen = true\n");
    writeFileSync(path, "shell = [\"nu\"]\nrestore_screen = true\n");
    writeRestoreScreen(path, false);
    expect(readFileSync(path, "utf8")).toBe("shell = [\"nu\"]\nrestore_screen = false\n");
  });

  it("takes the key from hc 0.1.23 on", () => {
    expect([restoreScreenSupported("0.1.22"), restoreScreenSupported("0.1.23"), restoreScreenSupported("0.2.0")]).toEqual([false, true, true]);
  });
});
