import { afterEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { closeSync, constants, createReadStream, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { updateStateDir } from "./update-state.ts";

describe("supervisor Rust PTY host install and state dir migration", () => {
  const roots: string[] = [];
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
  const git = (cwd: string, ...args: string[]): string => {
    const run = spawnSync("git", ["-c", "user.email=test@example.invalid", "-c", "user.name=Ovis test", ...args], { cwd, encoding: "utf8" });
    if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
    return run.stdout.trim();
  };
  const port = 59_997;

  function installedRelease(stateName: "ovis" | "herdr-web-ui" = "ovis") {
    const directory = mkdtempSync(join(tmpdir(), "ovis-rust-host-install-"));
    roots.push(directory);
    const root = join(directory, "checkout"), config = join(directory, "config");
    mkdirSync(root);
    git(root, "init", "-q", "-b", "main");
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "supervisor-fixture", version: "0.5.0" }));
    git(root, "add", ".");
    git(root, "commit", "-qm", "0.5.0");
    const updates = updateStateDir(root, port, join(config, stateName));
    const release = join(updates, "release-next");
    mkdirSync(updates, { recursive: true });
    git(directory, "clone", "-q", root, release);
    git(release, "commit", "-q", "--allow-empty", "-m", "next");
    writeFileSync(join(updates, "current.json"), JSON.stringify({ directory: release,
      revision: git(release, "rev-parse", "HEAD"), source_revision: git(root, "rev-parse", "HEAD") }));
    return { directory, root, config, release };
  }

  type Launch = { cwd: string; stateDir: string; managed: string; revision: string };
  async function startBridge(directory: string, config: string, launcherEnv: Record<string, string>, failing = false, afterStart = "process.exit(0);"): Promise<Launch[]> {
    const record = join(directory, "bridge.json");
    const script = join(directory, "supervisor-stand-in.ts");
    writeFileSync(script, `
      import { writeFileSync } from "node:fs";
      const realSpawn = Bun.spawn;
      const launches = [];
      let bootId = "";
      Bun.spawn = ((argv, options) => {
        if (argv[1] !== "server/index.ts") return realSpawn(argv, options);
        const fallback = options.cwd === process.env.OVIS_SOURCE_ROOT;
        launches.push({ cwd: options.cwd, stateDir: options.env.OVIS_STATE_DIR, managed: options.env.OVIS_MANAGED, revision: options.env.OVIS_REVISION });
        writeFileSync(${JSON.stringify(record)}, JSON.stringify(launches));
        if (${failing} && !fallback) return { exitCode: 1, kill() {}, exited: Promise.resolve(1), send() {} };
        bootId = options.env.OVIS_BOOT_ID;
        return { exitCode: null, kill() {}, exited: Promise.resolve(0), send() {} };
      }) as typeof Bun.spawn;
      globalThis.fetch = (async () => ({ ok: true, json: async () => ({ web_ui: { boot_id: bootId } }) })) as unknown as typeof fetch;
      const { runSupervisor } = await import(${JSON.stringify(join(import.meta.dir, "supervisor.ts"))});
      await runSupervisor(process.env.OVIS_SOURCE_ROOT);
      ${afterStart}
    `);
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("OVIS_")));
    const child = Bun.spawn([process.execPath, script], { env: { ...env, ...launcherEnv, XDG_CONFIG_HOME: config,
      PORT: String(port), HOST: "127.0.0.1", HERDR_SOCKET: join(directory, "herdr.sock"), OVIS_AUTO_UPDATE: "0" },
    stdout: "pipe", stderr: "pipe" });
    const output = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
    try {
      const code = await child.exited;
      if (code !== 0 || !existsSync(record)) throw new Error(`the supervisor exited ${code}:\n${(await output).join("\n")}`);
      return JSON.parse(readFileSync(record, "utf8")) as Launch[];
    } finally {
      clearTimeout(timer);
    }
  }

  function standInInstall(directory: string, release: string, body = ""): void {
    mkdirSync(join(release, "scripts"), { recursive: true });
    writeFileSync(join(release, "scripts", "pty-sidecar.ts"), `
      import { renameSync, writeFileSync } from "node:fs";
      const record = ${JSON.stringify(directory)} + "/install-" + process.pid + ".json";
      writeFileSync(record + ".tmp", JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }));
      renameSync(record + ".tmp", record);
      ${body}
    `);
  }
  const installs = (directory: string) => readdirSync(directory).filter((name) => name.startsWith("install-") && name.endsWith(".json"));
  function seen(directory: string, check: () => boolean, what: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { watcher.close(); reject(new Error(`${what} never happened`)); }, 15_000);
      const look = () => {
        if (!check()) return;
        watcher.close();
        clearTimeout(timer);
        resolve();
      };
      const watcher = watch(directory, look);
      look();
    });
  }

  it.skipIf(process.platform === "win32")("fetches the Rust PTY host when the active release is missing it", async () => {
    const { directory, root, config, release } = installedRelease();
    standInInstall(directory, release);
    const installed = seen(directory, () => installs(directory).length > 0, "the release's Rust PTY host install");
    await startBridge(directory, config, { OVIS_SOURCE_ROOT: root, OVIS_LAUNCHER: "1" });
    await installed;
    const [record, ...more] = installs(directory);
    expect(more).toEqual([]);
    expect(JSON.parse(readFileSync(join(directory, record!), "utf8"))).toEqual({ cwd: realpathSync(release), args: ["install"] });
  }, 30_000);

  it.skipIf(process.platform === "win32")("tries the Rust PTY host again only after its retry wait", async () => {
    const { directory, root, config, release } = installedRelease();
    standInInstall(directory, release);
    const first = seen(directory, () => installs(directory).length === 1, "the first install");
    await startBridge(directory, config, { OVIS_SOURCE_ROOT: root, OVIS_LAUNCHER: "1" });
    await first;
    const attempt = join(release, "bin", "ovis-pty-sidecar.attempt");
    writeFileSync(attempt, "kept\n");
    await startBridge(directory, config, { OVIS_SOURCE_ROOT: root, OVIS_LAUNCHER: "1" });
    expect(readFileSync(attempt, "utf8")).toBe("kept\n");
    expect(installs(directory)).toHaveLength(1);
    const past = Date.now() / 1000 - 7 * 60 * 60;
    utimesSync(attempt, past, past);
    const second = seen(directory, () => installs(directory).length === 2, "the install after the retry wait");
    await startBridge(directory, config, { OVIS_SOURCE_ROOT: root, OVIS_LAUNCHER: "1" });
    await second;
    expect(readFileSync(attempt, "utf8")).not.toBe("kept\n");
  }, 40_000);

  it.skipIf(process.platform === "win32")("stops its Rust PTY host install when the supervisor stops", async () => {
    // the install runs in a process group of its own: left running, it would outlive the
    // supervisor and its 120 s limit, and could meet the next supervisor's try in bin/
    const { directory, root, config, release } = installedRelease();
    const started = join(directory, "install-started"), stopped = join(directory, "install-stopped");
    standInInstall(directory, release, `
      process.on("SIGTERM", () => { writeFileSync(${JSON.stringify(stopped)}, ""); process.exit(0); });
      writeFileSync(${JSON.stringify(started)}, "");
      setInterval(() => {}, 60_000);
    `);
    const stop = seen(directory, () => existsSync(stopped), "the install's stop");
    await startBridge(directory, config, { OVIS_SOURCE_ROOT: root, OVIS_LAUNCHER: "1" }, false, `
      const { existsSync, watch } = await import("node:fs");
      await new Promise((resolve) => {
        const look = () => { if (existsSync(${JSON.stringify(started)})) { watcher.close(); resolve(); } };
        const watcher = watch(${JSON.stringify(directory)}, look);
        look();
      });
      process.kill(process.pid, "SIGTERM");
      setInterval(() => {}, 60_000);
    `);
    await stop;
  }, 30_000);

  it.skipIf(process.platform === "win32")("kills a Rust PTY host install that ignores SIGTERM, and its children, before the supervisor exits", async () => {
    // an install and a child of it that ignore SIGTERM must not outlive the supervisor: left alive,
    // the next supervisor's try after the retry wait would meet them in bin/
    const { directory, root, config, release } = installedRelease();
    const started = join(directory, "install-started"), pids = join(directory, "install-pids");
    // both hold the write end of this FIFO: its reader sees the end only once both are gone
    const fifo = join(directory, "install-alive");
    expect(spawnSync("mkfifo", [fifo]).status).toBe(0);
    const reader = createReadStream(fifo);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const gone = new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("the install or its child outlived the supervisor")), 15_000);
      reader.on("data", () => undefined);
      reader.on("end", () => { clearTimeout(timer); resolve(); });
      reader.on("error", (error) => { clearTimeout(timer); reject(error); });
    });
    gone.catch(() => undefined); // awaited below; a run that fails before then must not leave it unhandled
    standInInstall(directory, release, `
      const { openSync } = await import("node:fs");
      const { spawn } = await import("node:child_process");
      process.on("SIGTERM", () => {});
      const alive = openSync(${JSON.stringify(fifo)}, "w");
      // the child says it started only once it ignores SIGTERM itself, so the stop meets both handlers
      const child = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(process.argv[1], ''); setInterval(() => {}, 60_000);", ${JSON.stringify(started)}], { stdio: ["ignore", "ignore", "ignore", alive] });
      writeFileSync(${JSON.stringify(pids)}, JSON.stringify([process.pid, child.pid]));
      setInterval(() => {}, 60_000);
    `);
    try {
      await startBridge(directory, config, { OVIS_SOURCE_ROOT: root, OVIS_LAUNCHER: "1" }, false, `
        const { existsSync, watch } = await import("node:fs");
        await new Promise((resolve) => {
          const look = () => { if (existsSync(${JSON.stringify(started)})) { watcher.close(); resolve(); } };
          const watcher = watch(${JSON.stringify(directory)}, look);
          look();
        });
        process.kill(process.pid, "SIGTERM");
        setInterval(() => {}, 60_000);
      `);
      await gone;
    } finally {
      if (existsSync(pids)) for (const pid of JSON.parse(readFileSync(pids, "utf8")) as number[]) { try { process.kill(pid, "SIGKILL"); } catch {} }
      clearTimeout(timer);
      // a reader still waiting for its first writer is let go by a writer that opens and leaves at once
      try { closeSync(openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK)); } catch {}
      reader.destroy();
    }
  }, 40_000);

  it.skipIf(process.platform === "win32")("exits even when a process of its Rust PTY host install escaped the group and holds its output open", async () => {
    // a descendant in a group of its own outlives the group's SIGKILL and keeps the install's
    // stdout open, so the install never closes: the stop is bounded, or the plugin could never
    // start the supervisor again
    const { directory, root, config, release } = installedRelease();
    const started = join(directory, "install-started"), pids = join(directory, "install-pids");
    standInInstall(directory, release, `
      const { spawn } = await import("node:child_process");
      process.on("SIGTERM", () => {});
      // the escaped child says it started only once it ignores SIGTERM itself
      const child = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(process.argv[1], ''); setInterval(() => {}, 60_000);", ${JSON.stringify(started)}], { detached: true, stdio: ["ignore", "inherit", "ignore"] });
      writeFileSync(${JSON.stringify(pids)}, JSON.stringify([process.pid, child.pid]));
      setInterval(() => {}, 60_000);
    `);
    try {
      await startBridge(directory, config, { OVIS_SOURCE_ROOT: root, OVIS_LAUNCHER: "1" }, false, `
        const { existsSync, watch } = await import("node:fs");
        await new Promise((resolve) => {
          const look = () => { if (existsSync(${JSON.stringify(started)})) { watcher.close(); resolve(); } };
          const watcher = watch(${JSON.stringify(directory)}, look);
          look();
        });
        process.kill(process.pid, "SIGTERM");
        setInterval(() => {}, 60_000);
      `);
    } finally {
      if (existsSync(pids)) for (const pid of JSON.parse(readFileSync(pids, "utf8")) as number[]) { try { process.kill(pid, "SIGKILL"); } catch {} }
    }
  }, 40_000);

  it("moves the legacy state dir when started", async () => {
    const { directory, root, config } = installedRelease("herdr-web-ui");
    const [bridge] = await startBridge(directory, config, { OVIS_SOURCE_ROOT: root, OVIS_LAUNCHER: "1" });
    expect(bridge!.stateDir).toBe(join(config, "ovis"));
    expect(lstatSync(join(config, "herdr-web-ui")).isSymbolicLink()).toBe(true);
  }, 20_000);
});
