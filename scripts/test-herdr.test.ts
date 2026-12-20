import { describe, expect, it } from "bun:test";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { agentStandIns, leftByEndedRuns, privateTestHerdr, runLabel, TEST_SESSION, testSocketPath } from "./test-herdr.ts";

const socket = (root: string): string => join(root, "herdr", "sessions", TEST_SESSION, "herdr.sock");

describe("leftByEndedRuns", () => {
  it("names the workspaces of a file's runs whose process is gone, not a live run's, this run's, nor another file's", () => {
    const name = "ovis-test-pending";
    const workspaces = [
      { workspace_id: "w1", label: "ovis-test-pending-111-first-launch" },
      { workspace_id: "w2", label: "ovis-test-pending-222-steer" },
      { workspace_id: "w3", label: `${runLabel(name)}mine` },
      { workspace_id: "w4", label: "ovis-test-other-111-x" },
      // made before the label carried a pid: whose it is cannot be told
      { workspace_id: "w5", label: "ovis-test-pending-first-launch" },
      { workspace_id: "w6", label: null },
    ];
    expect(leftByEndedRuns(workspaces, name, (pid) => pid === 222)).toEqual(["w1"]);
    expect(runLabel(name)).toBe(`ovis-test-pending-${process.pid}-`);
  });
});

describe("privateTestHerdr", () => {
  it.skipIf(process.platform === "win32")("ends the server it spawned when it never answers, and says so", async () => {
    const root = mkdtempSync(join(tmpdir(), "ph-"));
    const binary = process.env["OVIS_HERDR_BIN"];
    // a herdr that starts and never listens: `server` writes its pid and waits, `server stop` fails
    const fake = join(root, "herdr");
    writeFileSync(fake, `#!/bin/sh\n[ "$2" = stop ] && exit 1\necho $$ > '${join(root, "pid")}'\nexec sleep 300\n`);
    chmodSync(fake, 0o755);
    process.env["OVIS_HERDR_BIN"] = fake;
    try {
      await expect(privateTestHerdr(join(root, "s"), 300)).rejects.toThrow("did not start");
      const pid = Number(readFileSync(join(root, "pid"), "utf8"));
      expect(() => process.kill(pid, 0)).toThrow();
    } finally {
      // were the start not to end it, this test's own fake is still ended here, by the pid it wrote
      try { process.kill(Number(readFileSync(join(root, "pid"), "utf8")), "SIGKILL"); } catch {}
      if (binary === undefined) delete process.env["OVIS_HERDR_BIN"]; else process.env["OVIS_HERDR_BIN"] = binary;
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("agentStandIns", () => {
  it.skipIf(process.platform === "win32")("answers for a stand-in agent kind on PATH as a missing command does", () => withTempDir("agent-stand-ins-", (root) => {
    const dir = agentStandIns(join(root, "bin"));
    const muse = Bun.which("muse", { PATH: dir });
    expect(muse).toBe(join(dir, "muse"));
    expect(Bun.spawnSync([muse!, "--version"]).exitCode).toBe(127);
  }));
});

describe("testSocketPath", () => {
  it("follows XDG_CONFIG_HOME first, on Windows too", () => {
    expect(testSocketPath({ XDG_CONFIG_HOME: "/x", APPDATA: "/a" }, "win32")).toBe(socket("/x"));
    expect(testSocketPath({ XDG_CONFIG_HOME: "/x" }, "linux")).toBe(socket("/x"));
  });

  it("uses APPDATA on Windows without it, and ~/.config elsewhere", () => {
    expect(testSocketPath({ APPDATA: "/a" }, "win32")).toBe(socket("/a"));
    expect(testSocketPath({ XDG_CONFIG_HOME: "", APPDATA: "" }, "win32")).toBe(socket(join(homedir(), "AppData", "Roaming")));
    expect(testSocketPath({ APPDATA: "/a" }, "darwin")).toBe(socket(join(homedir(), ".config")));
  });
});
