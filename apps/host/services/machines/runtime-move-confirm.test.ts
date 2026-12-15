import { expect, it, spyOn } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { omoSessionFolder } from "../../agents/omo/omo.ts";
import * as herdr from "../../herdr/client.ts";
import * as processEnv from "../../platform/process-env.ts";
import * as processStart from "../../platform/process-start.ts";
import { resumedAgentPid } from "./runtime-move-confirm.ts";

const socket = "/move/core.sock";
const paneId = "destination";
const wanted = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";

it.skipIf(process.platform === "win32")("confirms the Agy conversation locked by the destination process even when argv names another", () =>
  withTempDir("move-agy-", async (dir) => {
    const presence = join(realpathSync(dir), "presence");
    mkdirSync(presence);
    const child = Bun.spawn([process.execPath, "-e", `
      require("./apps/host/platform/owner-guard.ts").holdForLife(process.env.AGY_LOCK, "exclusive");
      process.stdout.write("ready");
      process.stdin.resume();
    `], { stdin: "pipe", stdout: "pipe", env: { ...process.env, AGY_LOCK: join(presence, `${wanted}.lock`) } });
    const info = spyOn(herdr, "paneProcessInfo").mockImplementation(async (id, path) => id === paneId && path === socket
      ? { pane_id: id, foreground_processes: [{ pid: child.pid, name: "agy", argv: ["agy", "--conversation", other] }] }
      : undefined);
    try {
      expect((await child.stdout.getReader().read()).done).toBeFalse();
      expect(await resumedAgentPid("agy", paneId, other, socket, dir)).toBeNull();
      expect(await resumedAgentPid("agy", paneId, wanted, socket, realpathSync(dir))).toBe(child.pid);
      expect(await resumedAgentPid("agy", paneId, wanted, socket, join(dir, "other-store"))).toBeNull();
      expect(await resumedAgentPid("agy", paneId, wanted, undefined, dir)).toBeNull();
    } finally {
      info.mockRestore();
      child.kill();
      await child.exited;
    }
  }));

it("confirms only a single live OmO holder for the destination pane, even with a different session in argv", () =>
  withTempDir("move-omo-", async (dir) => {
    const cwd = join(dir, "project");
    const pid = 2 ** 22 + 100;
    const started = 1_792_000_000_000;
    const hold = (session: string, processStartedAtMs: number, holder = pid) => {
      const folder = join(dir, "sessions", omoSessionFolder(cwd), "session-holders", session);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, `${holder}.json`), JSON.stringify({ pid: holder, processStartedAtMs, cwd }));
    };
    const foreground = [{ pid, name: "omo", argv: ["omo", "--session-id", other] }];
    let expectedSocket: string | undefined = socket;
    const info = spyOn(herdr, "paneProcessInfo").mockImplementation(async (id, path) => id === paneId && path === expectedSocket
      ? { pane_id: id, foreground_processes: foreground }
      : undefined);
    const pane = spyOn(herdr, "paneGet").mockImplementation(async (id, path) => {
      if (id !== paneId || path !== expectedSocket) throw new Error("no such pane");
      return { pane_id: id, cwd, workspace_id: "w", tab_id: "t", terminal_id: id, revision: 0, focused: false, agent_status: "idle" };
    });
    const start = spyOn(processStart, "processStartedAtAsync").mockResolvedValue(started);
    const env = spyOn(processEnv, "processEnviron").mockReturnValue([`OMO_CODING_AGENT_DIR=${dir}`]);
    try {
      hold(other, started - 60_000);
      expect(await resumedAgentPid("omo", paneId, other, socket, dir)).toBeNull();
      hold(wanted, started);
      expect(await resumedAgentPid("omo", paneId, other, socket, dir)).toBeNull();
      expect(await resumedAgentPid("omo", paneId, wanted, socket, dir)).toBe(pid);
      expect(await resumedAgentPid("omo", paneId, wanted, socket, join(dir, "other-store"))).toBeNull();
      expectedSocket = undefined;
      expect(await resumedAgentPid("omo", paneId, wanted, undefined, dir)).toBe(pid);
      expectedSocket = socket;
      foreground.push({ pid: pid + 1, name: "omo", argv: ["omo"] });
      hold(other, started, pid + 1);
      expect(await resumedAgentPid("omo", paneId, wanted, socket, dir)).toBeNull();
      foreground.pop();
      hold(other, started);
      expect(await resumedAgentPid("omo", paneId, wanted, socket, dir)).toBeNull();
    } finally {
      env.mockRestore();
      start.mockRestore();
      pane.mockRestore();
      info.mockRestore();
    }
  }));
