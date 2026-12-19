import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { corePids, isolatedHcEnv, stopTestCores } from "../../../scripts/test-hc.ts";
import { workspaceCreate } from "../herdr/client.ts";
import { resetPtyHostForTests, rustSidecar } from "../pty/host.ts";
import { coreDestination } from "../services/machines/runtime-move-service.ts";
import { hcVersion } from "./discovery.ts";
import { hcEnv, type RuntimeAgents, startRuntime } from "./runtime.ts";
import { coreEndpoint } from "./core-lock.ts";
import { coreSocket } from "../../../packages/hc/core-socket.ts";

/** the core a move reserves and builds on: the one this run's hc settings name, resolved as the reservation resolves it */
const reservedCore = (): string => coreEndpoint(coreSocket({ env: hcEnv() ?? process.env }).path).path;

/** this PC's agents are not read here: herdr-core starts without them */
const noAgents: RuntimeAgents = { adapter: { opencodeTitled: () => [], opencodeRoots: () => [] }, resumeReports: () => null };

/**
 * A terminal on a core started by an agent's shell still gets the user's login environment (herdr-core#86).
 */
const bin = process.env["OVIS_TEST_HC_BIN"];
const TEST_MS = 60_000;

describe.skipIf(!bin || process.platform === "win32")("terminals Ovis starts on a core an agent's shell started", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "te-")));
  let env: Record<string, string> = {};
  /** the core and holder the agent's `hc run` started, read right after it */
  let pids: number[] = [];
  let version = "";
  const saved = Object.fromEntries(["OVIS_HC_ENV", "OVIS_HC_BIN", "OVIS_RUNTIME", "HERDR_SOCKET", "OVIS_PTY_SIDECAR_BIN"].map((name) => [name, process.env[name]]));

  beforeAll(async () => {
    const read = await hcVersion(bin!, process.env, 10_000);
    if (read === null) throw new Error(`${bin} --version named no hc version`);
    version = read;
    for (const sub of ["state", "config", "run", "home", "ovis-state"]) mkdirSync(join(root, sub), { mode: 0o700 });
    writeFileSync(join(root, "home", ".profile"), "export GH_TOKEN=from-profile\n");
    env = isolatedHcEnv(root, { PATH: "/usr/bin:/bin", SHELL: "/bin/sh" });
    const agent = { ...env, TERM: "dumb", COLORTERM: "", NO_COLOR: "1" };
    // as an agent starts it: `hc run` in its shell, which starts the core and a terminal (and so its holder)
    const started = Bun.spawn([bin!, "run", "--bg", "--json"], { env: agent, stdout: "ignore", stderr: "pipe" });
    expect({ exit: await started.exited, stderr: await new Response(started.stderr).text() }).toMatchObject({ exit: 0 });
    pids = await corePids(bin!, env);
    process.env["OVIS_HC_ENV"] = JSON.stringify(env);
    process.env["OVIS_HC_BIN"] = bin!;
    // herdr-core's terminals need no PTY host: its lookup finds none here
    process.env["OVIS_PTY_SIDECAR_BIN"] = join(root, "no-pty-host");
    resetPtyHostForTests();
    expect(rustSidecar()).toBeNull();
  }, TEST_MS);

  afterAll(async () => {
    // a core that had to be killed, a pid left that is not proven its own, or a socket left, is a leak: it fails the suite (the hook outlasts the stop's 10 s wait)
    // each stop is tried whatever the other did; the folder goes only when no core was made in it, or its stop
    // proved nothing left there: a core whose stop did not answer keeps its socket and folder for a later cleanup
    const coreMade = Boolean(env["HC_SOCKET"]);
    let stopped: Awaited<ReturnType<typeof stopTestCores>> | null = null;
    let failed: unknown = null;
    try { if (coreMade) stopped = await stopTestCores(bin!, [{ env, pids }]); } catch (error) { failed ??= error; }
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    resetPtyHostForTests();
    if (!coreMade || (stopped !== null && stopped.unproven.length === 0 && stopped.socketsLeft.length === 0)) rmSync(root, { recursive: true, force: true });
    if (failed !== null) throw failed;
    if (stopped !== null) expect({ killed: stopped.killed, unproven: stopped.unproven, socketsLeft: stopped.socketsLeft }).toEqual({ killed: [], unproven: [], socketsLeft: [] });
  }, TEST_MS);

  async function paneEnv(address: string): Promise<Record<string, string>> {
    const out = join(root, `env-${address}`);
    const sent = Bun.spawn([bin!, "send", address, `env > ${out}.part && mv ${out}.part ${out}`], { env, stdout: "ignore", stderr: "pipe" });
    expect(await sent.exited).toBe(0);
    for (const deadline = Date.now() + 10_000; !existsSync(out); ) {
      if (Date.now() > deadline) throw new Error(`${address} wrote no environment`);
      await Bun.sleep(50);
    }
    return Object.fromEntries(readFileSync(out, "utf8").split("\n").filter((line) => line.includes("=")).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
  }

  // The shipped core starts from the login environment. Even an empty NO_COLOR would disable colour.
  const colour = (env: Record<string, string>) => {
    expect(env).toMatchObject({ GH_TOKEN: "from-profile", TERM: "xterm-256color", COLORTERM: "truecolor" });
    expect(env["NO_COLOR"]).toBeUndefined();
  };

  it("gives the move's panes the user's login environment in colour", async () => {
    const destination = await coreDestination(join(root, "ovis-state"), "env-move", reservedCore());
    try {
      const made = await destination.createWorkspace("env-move", join(root, "home"), "moved");
      colour(await paneEnv(made.paneId));
    } finally { destination.close(); }
  }, TEST_MS);

  it("gives a workspace a herdr-core server opens the same", async () => {
    process.env["OVIS_RUNTIME"] = "herdr-core";
    const adapter = await startRuntime(join(root, "ovis-state"), noAgents, async () => ({ bin: bin!, version }));
    if (!adapter) throw new Error("runtime did not start");
    try {
      const made = await workspaceCreate({ cwd: join(root, "home"), label: "served" }, adapter.socketPath);
      colour(await paneEnv(made.root_pane.pane_id));
    } finally { await adapter.stop(); }
  }, TEST_MS);
});
