import { afterEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { closeSync, constants, copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { updateStateDir } from "../../platform/update-state.ts";
import { copySupervisor } from "./supervisor-copy.fixture.ts";

describe("supervisor Rust PTY host install and state dir migration", () => {
  const roots: string[] = [];
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
  const git = (cwd: string, ...args: string[]): string => {
    const run = spawnSync("git", ["-c", "user.email=test@example.invalid", "-c", "user.name=Ovis test", ...args], { cwd, encoding: "utf8" });
    if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
    return run.stdout.trim();
  };
  const port = 59_997;

  function installedRelease() {
    const directory = mkdtempSync(join(tmpdir(), "ovis-rust-host-install-"));
    roots.push(directory);
    const root = join(directory, "checkout"), config = join(directory, "config");
    mkdirSync(join(root, "server"), { recursive: true });
    mkdirSync(join(root, "apps/host"), { recursive: true });
    copyFileSync(join(import.meta.dir, "../../../../server/index.ts"), join(root, "server/index.ts"));
    writeFileSync(join(root, "apps/host/index.ts"), 'export function serve() { process.stdout.write(process.env.OVIS_BOOT_ID); }');
    git(root, "init", "-q", "-b", "main");
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "supervisor-fixture", version: "0.5.0" }));
    git(root, "add", ".");
    git(root, "commit", "-qm", "0.5.0");
    const updates = updateStateDir(root, port, join(config, "ovis"));
    const release = join(updates, "release-next");
    mkdirSync(updates, { recursive: true });
    git(directory, "clone", "-q", root, release);
    git(release, "commit", "-q", "--allow-empty", "-m", "next");
    writeFileSync(join(updates, "current.json"), JSON.stringify({ directory: release,
      revision: git(release, "rev-parse", "HEAD"), source_revision: git(root, "rev-parse", "HEAD") }));
    return { directory, root, config, release };
  }

  type Launch = { cwd: string; stateDir: string; managed: string; revision: string };
  const SUPERVISOR = JSON.stringify(join(import.meta.dir, "../../supervisor.ts"));
  /** `failing`: the release's bridge exits at start (true) or a signal ends it there ("killed"), still runs unanswered
   * past the health check's deadline ("slow", a busy host), or is still starting when Ovis is stopped ("stopped"); the
   * checkout's always starts. */
  async function startBridge(directory: string, config: string, launcherEnv: Record<string, string>, failing: boolean | "slow" | "stopped" | "killed" = false, afterStart = "process.exit(0);",
    start = `const { runSupervisor } = await import(${SUPERVISOR}); await runSupervisor(process.env.OVIS_SOURCE_ROOT);`): Promise<Launch[]> {
    const record = join(directory, "bridge.json");
    const script = join(directory, "supervisor-stand-in.ts");
    writeFileSync(script, `
      import { realpathSync, writeFileSync } from "node:fs";
      const realSpawn = Bun.spawn;
      const launches = [];
      let bootId = "";
      const failing = ${JSON.stringify(failing)};
      // a release still starting never answers; while it is asked, the clock moves past the supervisor's 20 s deadline
      // instead of the test waiting it out
      let starting = false, ahead = 0;
      const now = Date.now;
      Date.now = () => now() + ahead;
      Bun.spawn = ((argv, options) => {
        if (argv[1] !== "server/index.ts") return realSpawn(argv, options);
        const fallback = options.cwd === process.env.OVIS_SOURCE_ROOT;
        launches.push({ cwd: options.cwd, stateDir: options.env.OVIS_STATE_DIR, managed: options.env.OVIS_MANAGED, revision: options.env.OVIS_REVISION });
        writeFileSync(${JSON.stringify(record)}, JSON.stringify(launches));
        // a bridge of this repository's own (a supervisor that took the wrong root) is never started, only answered for:
        // the record says where it would have run
        if (!realpathSync(options.cwd).startsWith(realpathSync(${JSON.stringify(directory)}))) {
          bootId = options.env.OVIS_BOOT_ID;
          return { exitCode: null, signalCode: null, kill() {}, exited: Promise.resolve(0), send() {} };
        }
        if (failing === true && !fallback) return { exitCode: 1, signalCode: null, kill() {}, exited: Promise.resolve(1), send() {} };
        // a child a signal ended has no exit code (Bun: exitCode null, signalCode set)
        if (failing === "killed" && !fallback) return { exitCode: null, signalCode: "SIGKILL", kill() {}, exited: Promise.resolve(null), send() {} };
        starting = failing !== false && !fallback;
        if (starting) {
          // stopped with the rest of Ovis, it takes a moment to exit
          const exit = Promise.withResolvers();
          return { exitCode: null, signalCode: null, kill() { setTimeout(() => exit.resolve(0), 1000); }, exited: exit.promise, send() {} };
        }
        const entry = Bun.spawnSync(argv, { cwd: options.cwd, env: options.env });
        if (entry.exitCode !== 0) throw new Error(entry.stderr.toString());
        bootId = entry.stdout.toString();
        return { exitCode: null, signalCode: null, kill() {}, exited: Promise.resolve(0), send() {} };
      }) as typeof Bun.spawn;
      globalThis.fetch = (async () => {
        if (starting) {
          if (failing === "stopped") process.kill(process.pid, "SIGTERM");
          else ahead += 5_000;
          throw new Error("no answer yet");
        }
        return { ok: true, json: async () => ({ web_ui: { boot_id: bootId } }) };
      }) as unknown as typeof fetch;
      ${start}
      ${afterStart}
    `);
    // an old launcher's settings in the runner's own environment would point the supervisor outside the fixture
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("OVIS_") && !name.startsWith("HERDR_WEB_")));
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

  // What 0.4.x's managed.ts runs (#6546): the release current.json names under the state dir's old name (here the link
  // its move left), started by the release's own server/supervisor.ts with the checkout as HERDR_WEB_SOURCE_ROOT only.
  function oldLauncherRelease() {
    const made = installedRelease();
    symlinkSync(join(made.config, "ovis"), join(made.config, "herdr-web-ui"));
    const updates = updateStateDir(made.root, port, join(made.config, "herdr-web-ui"));
    const named = join(updates, basename(made.release));
    writeFileSync(join(updates, "current.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(updates, "current.json"), "utf8")), directory: named }));
    copySupervisor(made.release, join(import.meta.dir, "../../../../server/supervisor.ts"));
    return { ...made, named, oldLauncher: { HERDR_WEB_SOURCE_ROOT: made.root } };
  }
  const releaseStart = (release: string) => `await import(${JSON.stringify(join(release, "server/supervisor.ts"))});`;

  it.skipIf(process.platform === "win32")("runs the release under a launcher from before the rename, from the state dir as that launcher names it (#6546)", async () => {
    const { directory, config, release, named, oldLauncher } = oldLauncherRelease();
    standInInstall(directory, release);
    const launches = await startBridge(directory, config, oldLauncher, false, "process.exit(0);", releaseStart(release));
    expect(launches.map(({ cwd, stateDir }) => ({ cwd, stateDir }))).toEqual([{ cwd: named, stateDir: join(config, "ovis") }]);
  }, 30_000);

  it.skipIf(process.platform === "win32")("runs the release that launcher started as the release on record while its checkout has local changes", async () => {
    const { directory, root, config, release, named, oldLauncher } = oldLauncherRelease();
    standInInstall(directory, release);
    writeFileSync(join(root, "user-draft.txt"), "kept");
    const launches = await startBridge(directory, config, oldLauncher, false, "process.exit(0);", releaseStart(release));
    expect(launches.map(({ cwd, revision }) => ({ cwd, revision }))).toEqual([{ cwd: named, revision: git(release, "rev-parse", "HEAD") }]);
  }, 30_000);

  it.skipIf(process.platform === "win32")("keeps current.json and never starts that launcher's checkout when the release it names fails", async () => {
    // the old launcher then falls back to the previous release's supervisor, which must still find the record as it was
    const { directory, config, release, named, oldLauncher } = oldLauncherRelease();
    standInInstall(directory, release);
    await expect(startBridge(directory, config, oldLauncher, true, "process.exit(0);", releaseStart(release))).rejects.toThrow("the supervisor exited 1");
    expect((JSON.parse(readFileSync(join(directory, "bridge.json"), "utf8")) as Launch[]).map(({ cwd }) => cwd)).toEqual([named]);
    expect(existsSync(join(dirname(named), "current.json"))).toBe(true);
  }, 30_000);

  it.skipIf(process.platform === "win32")("starts the source checkout and forgets the saved release when its bridge exits at start", async () => {
    const { directory, root, config, release } = installedRelease();
    const launches = await startBridge(directory, config, { OVIS_SOURCE_ROOT: root, OVIS_LAUNCHER: "1" }, true);
    expect(launches.map(({ cwd }) => cwd)).toEqual([release, root]);
    expect(existsSync(join(dirname(release), "current.json"))).toBe(false);
  }, 30_000);

  it.skipIf(process.platform === "win32")("forgets the saved release when a signal ends its bridge at start: that is an exit, not a slow start", async () => {
    const { directory, root, config, release } = installedRelease();
    const launches = await startBridge(directory, config, { OVIS_SOURCE_ROOT: root, OVIS_LAUNCHER: "1" }, "killed");
    expect(launches.map(({ cwd }) => cwd)).toEqual([release, root]);
    expect(existsSync(join(dirname(release), "current.json"))).toBe(false);
  }, 30_000);

  // #6980: herdr restoring its panes on a busy host kept the release's bridge from answering in 20 s, and the
  // installed update was gone for good
  it.skipIf(process.platform === "win32")("keeps the saved release whose bridge still runs at the health check's deadline: the checkout runs this time, the release on the next start", async () => {
    const { directory, root, config, release } = installedRelease();
    const launcher = { OVIS_SOURCE_ROOT: root, OVIS_LAUNCHER: "1" };
    expect((await startBridge(directory, config, launcher, "slow")).map(({ cwd }) => cwd)).toEqual([release, root]);
    expect(existsSync(join(dirname(release), "current.json"))).toBe(true);
    expect((await startBridge(directory, config, launcher)).map(({ cwd }) => cwd)).toEqual([release]);
  }, 30_000);

  it.skipIf(process.platform === "win32")("keeps the saved release when Ovis is stopped while that release starts", async () => {
    const { directory, root, config, release } = installedRelease();
    const launches = await startBridge(directory, config, { OVIS_SOURCE_ROOT: root, OVIS_LAUNCHER: "1" }, "stopped");
    expect(launches.map(({ cwd }) => cwd)).toEqual([release]);
    expect(existsSync(join(dirname(release), "current.json"))).toBe(true);
  }, 30_000);

  it.skipIf(process.platform === "win32")("runs the previous release from its own folder when that launcher falls back to it", async () => {
    const { directory, root, config, named, oldLauncher } = oldLauncherRelease();
    const previous = join(dirname(named), "release-previous");
    git(directory, "clone", "-q", root, previous);
    copySupervisor(previous, join(import.meta.dir, "../../../../server/supervisor.ts"));
    const launches = await startBridge(directory, config, { ...oldLauncher, HERDR_WEB_SUPERVISOR_FALLBACK: "1" }, false, "process.exit(0);", releaseStart(previous));
    expect(launches.map(({ cwd }) => realpathSync(cwd))).toEqual([realpathSync(previous)]);
  }, 30_000);

  it.skipIf(process.platform === "win32")("keeps to the state dir OVIS_STATE_DIR names when an old HERDR_WEB_STATE_DIR names another", async () => {
    const { directory, root, config, release } = installedRelease();
    standInInstall(directory, release);
    const stale = updateStateDir(root, port, join(directory, "old-state"));
    const other = join(stale, "release-other");
    mkdirSync(stale, { recursive: true });
    git(directory, "clone", "-q", root, other);
    writeFileSync(join(stale, "current.json"), JSON.stringify({ directory: other, revision: git(other, "rev-parse", "HEAD"), source_revision: git(root, "rev-parse", "HEAD") }));
    const launches = await startBridge(directory, config, { OVIS_SOURCE_ROOT: root, HERDR_WEB_SOURCE_ROOT: root,
      OVIS_STATE_DIR: join(config, "ovis"), HERDR_WEB_STATE_DIR: join(directory, "old-state") });
    expect(launches.map(({ cwd, stateDir }) => ({ cwd, stateDir }))).toEqual([{ cwd: release, stateDir: join(config, "ovis") }]);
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
});
