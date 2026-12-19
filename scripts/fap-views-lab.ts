/**
 * A local experiment with two disposable agent stand-ins. The workspaces, HC, link, Chrome
 * profiles and journals belong to the run. The only pages used by the check are its fixtures.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserDriver, OvisClient, ThreadHandle } from "../packages/sdk/index.ts";
import { FAP_VIEWS_PATH, type ViewSnapshot } from "../packages/protocol/fap-views.ts";
import { refuseHeavyHere } from "./no-heavy-here.ts";
import { chromePath } from "./chrome-path.ts";

const root = join(import.meta.dir, "..");
const agents = ["agy", "claude"] as const;
const timeout = () => AbortSignal.timeout(20_000);

async function launch() {
  refuseHeavyHere("the worker view lab");
  const [checkout, option, ...extra] = process.argv.slice(2);
  if (!checkout || extra.length || (option && option !== "--check")) throw new Error("Pass a local driver checkout and optional --check.");
  const driver = join(realpathSync(checkout), "scripts");
  const hc = process.env["OVIS_HC_BIN"] || Bun.which("herdr-core") || Bun.which("hc");
  const chrome = process.env["OVIS_CHROME_PATH"] || chromePath();
  const port = Number(process.env["OVIS_LAB_PORT"] ?? "0");
  assert.ok(port === 0 || (Number.isInteger(port) && port >= 1024 && port <= 65535), "Choose an unprivileged lab port.");
  assert.ok(hc && existsSync(hc) && existsSync(chrome), "Set OVIS_HC_BIN and OVIS_CHROME_PATH to local executables.");
  assert.ok(existsSync(join(root, "dist/index.html")), "Build the web client first.");
  assert.ok(existsSync(join(driver, "cli.ts")), "Use a local checkout containing scripts/cli.ts.");
  const dir = realpathSync(mkdtempSync("/tmp/ov-views-"));
  const home = join(dir, "home");
  const bin = join(dir, "bin");
  const socket = join(dir, "run/hc.sock");
  const env = {
    HOME: home, SHELL: "/bin/sh", LANG: "en_US.UTF-8", PATH: bin + ":/usr/bin:/bin",
    HC_SOCKET: socket, HC_SESSION: "views-" + crypto.randomUUID().slice(0, 8), OVIS_RUNTIME: "herdr-core",
    OVIS_HC_BIN: hc, OVIS_CHROME_PATH: chrome, OVIS_STATE_DIR: join(dir, "state"),
    XDG_RUNTIME_DIR: join(dir, "run"), XDG_STATE_HOME: join(dir, "data"), XDG_CONFIG_HOME: join(home, ".config"),
    TMPDIR: join(dir, "tmp"), OVIS_FAP_VIEW_SOCKET: join(dir, "views.sock"),
    ...(process.env["OVIS_VIEW_EVIDENCE"] && { OVIS_VIEW_EVIDENCE: realpathSync(process.env["OVIS_VIEW_EVIDENCE"]) }),
    OVIS_FAP_LINK_COMMAND: JSON.stringify([process.execPath, join(driver, "cli.ts"), "link", "serve"]),
    OVIS_BOOT_ID: crypto.randomUUID(), FAP_DRIVERS_STATE: join(dir, "threads"), FAP_DRIVERS_WORKSPACE: dir,
    OVIS_LAB_DIR: dir, OVIS_LAB_PORT: String(port),
    ...(process.env["OVIS_BROWSER_NO_SANDBOX"] === "1" && { OVIS_BROWSER_NO_SANDBOX: "1" }),
  };
  try {
    for (const folder of [home, bin, env.XDG_RUNTIME_DIR, env.XDG_STATE_HOME, env.TMPDIR, join(home, ".config/fap-drivers")]) {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
    }
    symlinkSync(process.execPath, join(bin, "bun"));
    symlinkSync(driver, join(dir, "driver"));
    writeFileSync(join(home, ".config/fap-drivers/access.json"), JSON.stringify({ access: "operate", preset_ceiling: "full-access" }));
    for (const name of agents) {
      assert.ok(existsSync(join(driver, "tests/support/fake-" + name + ".ts")));
      // An interactive fixture only waits for input. It never evaluates it or invokes an installed harness.
      writeFileSync(join(bin, name), '#!/bin/sh\nif [ "$#" -gt 0 ]; then exec bun "$OVIS_LAB_DIR/driver/tests/support/fake-' + name +
        '.ts" "$@"; fi\nprintf "Ovis lab · simulated worker\\n"\nwhile IFS= read -r line; do :; done\n', { mode: 0o700 });
    }
    const child = Bun.spawn([process.execPath, "--no-env-file", import.meta.path, "--child", ...(option ? [option] : [])],
      { env, cwd: root, stdin: "ignore", stdout: "inherit", stderr: "inherit" });
    const close = () => child.kill("SIGTERM");
    process.once("SIGTERM", close);
    process.once("SIGINT", close);
    try { process.exitCode = await child.exited; }
    finally { process.off("SIGTERM", close); process.off("SIGINT", close); }
  } finally {
    if (existsSync(socket)) Bun.spawnSync([hc, "server", "stop"], { env, timeout: 12_000, stdout: "ignore", stderr: "ignore" });
    if (!existsSync(socket)) rmSync(dir, { recursive: true, force: true });
    else console.warn("Core still stopping. Kept the temporary folder", dir);
  }
}

interface Tile {
  thread: ThreadHandle;
  paneId: string;
  panel: string;
  driver: BrowserDriver;
}

async function readView(origin: string, hostId: string, thread: string): Promise<ViewSnapshot> {
  const response = await fetch(origin + FAP_VIEWS_PATH, { method: "POST", signal: timeout(), headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ bootId: process.env["OVIS_BOOT_ID"], thread, hostId, action: "read" }) });
  assert.ok(response.ok, "The local view lookup failed");
  return await response.json() as ViewSnapshot;
}

async function openTile(client: OvisClient, origin: string, hostId: string, site: string, harness: string, dir: string): Promise<Tile> {
  const { thread } = await client.agents.create({ harness, name: harness + "-demo", surface: "terminal-interactive",
    permission_preset: "full-access", requests: "wait", parent: "none", handover: "none", cwd: dir, prompt: "Show the disposable test page." });
  const read = () => readView(origin, hostId, thread.id);
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const { terminal } = await read();
    if (!terminal) { await Bun.sleep(200); continue; }
    const { panel } = await client.browser.open(terminal.paneId, site + "/" + harness);
    const { driver } = await client.browser.control(panel.id, terminal.paneId, { fresh: true });
    while (Date.now() < deadline) {
      const state = await read();
      if (state.browser_ref?.panel_id === panel.id && state.terminal?.instanceId === terminal.instanceId) {
        const fresh = (await thread.read({ signal: timeout() })).thread as { terminal_ref?: { instance_id?: string }; browser_ref?: unknown };
        assert.equal(fresh.terminal_ref?.instance_id, terminal.instanceId);
        if (fresh.browser_ref !== undefined) assert.deepEqual(fresh.browser_ref, state.browser_ref);
        return { thread, paneId: terminal.paneId, panel: panel.id, driver };
      }
      await Bun.sleep(250);
    }
  }
  throw new Error("No matching live terminal and page");
}

async function run(dir: string) {
  assert.ok(dir.startsWith("/tmp/ov-views-") || dir.startsWith("/private/tmp/ov-views-"));
  assert.equal(process.env["HOME"], join(dir, "home"));
  assert.equal(process.env["HC_SOCKET"], join(dir, "run/hc.sock"));
  assert.ok(!existsSync(process.env["HC_SOCKET"]));
  for (const agent of agents) assert.equal(Bun.which(agent), join(dir, "bin", agent));
  const { createServer, herdrCoreAgents } = await import("../apps/host/index.ts");
  const { setRuntime, startRuntime } = await import("../apps/host/herdr-core/runtime.ts");
  const { createOvisClient } = await import("../packages/sdk/index.ts");
  const { demoPage, checkLab } = await import("./fap-views-page.ts");
  const stop = Promise.withResolvers<void>();
  process.once("SIGINT", stop.resolve);
  process.once("SIGTERM", stop.resolve);
  setRuntime("herdr-core");
  const stateDir = join(dir, "state");
  const core = await startRuntime(stateDir, herdrCoreAgents);
  assert.ok(core && existsSync(join(dir, "run/hc.sock")));
  const app = createServer({ hostname: "127.0.0.1", port: Number(process.env["OVIS_LAB_PORT"]), stateDir, stateFolderHold: core.held, distDir: join(root, "dist"),
    machines: true, registerBridge: false, token: "", sidecar: false, tailscaleOwner: null });
  const site = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: demoPage });
  const origin = "http://127.0.0.1:" + app.port;
  const client = createOvisClient({ url: origin, fapMode: "operate" });
  const workers: Tile[] = [];
  try {
    await core.listening(origin);
    await app.statusReady;
    assert.equal((await client.terminals.list()).length, 0);
    const hostId = (await client.fapLink().hello(timeout())).host_id;
    assert.ok(hostId);
    for (const name of agents) workers.push(await openTile(client, origin, hostId, "http://127.0.0.1:" + site.port, name, dir));
    const [first, second] = workers;
    assert.ok(first && second && first.panel !== second.panel);
    const url = origin + "/?fap=1&view=terminal&fap_harness=agy&pane=" + first.paneId + "&fap_thread=" + first.thread.id;
    if (process.argv[3] === "--check") {
      await checkLab(url, first, second);
      const task = await client.tasks.start({ backend: "fap", from: first.paneId, key: crypto.randomUUID(),
        agent: "agy", surface: "default", permission: "read-only", prompt: "Return the fixture report." });
      const complete = await client.tasks.wait(task.id, { waitMs: 20_000, signal: AbortSignal.timeout(25_000) });
      assert.ok(complete.report?.outcome === "completed" && complete.threadId);
      const turn = client.agents.get(complete.threadId);
      const snapshot = await readView(origin, hostId, complete.threadId);
      assert.equal(snapshot.artifact_ref?.task_id, complete.id);
      assert.equal(snapshot.report?.summary, complete.report.summary);
      const report = (await turn.read({ signal: timeout() })).thread as { artifact_ref?: unknown };
      if (report.artifact_ref !== undefined) assert.deepEqual(report.artifact_ref, snapshot.artifact_ref);
      await turn.close({ signal: timeout() });
      console.log("PASS report reference points to the verified task");
    } else {
      console.log("Open", url, "\nChoose Threads, then claude-demo, then Live views. Ctrl+C stops both fixtures.");
      const timer = setInterval(() => {
        for (const worker of workers) void worker.driver.click("#next").catch(() => undefined);
      }, 3000);
      await stop.promise;
      clearInterval(timer);
    }
  } finally {
    for (const { driver, thread } of workers) {
      await driver.end().catch(() => undefined);
      await thread.close({ force: true, signal: timeout() }).catch(() => undefined);
    }
    await client.close();
    await site.stop(true);
    await app.stop();
    await core.stop({ drain: true });
  }
}

if (import.meta.main) {
  const dir = process.env["OVIS_LAB_DIR"];
  if (dir && process.argv[2] === "--child") await run(dir);
  else await launch();
}
