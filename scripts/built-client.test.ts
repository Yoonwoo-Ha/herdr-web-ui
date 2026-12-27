import { afterEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, watch, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetsFor, ensureBuiltClient, hasNewScreens, runClientDir } from "./built-client.ts";

const made: string[] = [];
afterEach(() => { for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true }); });
const temp = (prefix: string): string => { const dir = mkdtempSync(join(tmpdir(), prefix)); made.push(dir); return dir; };

const identity = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
const git = (root: string, ...args: string[]): string => {
  const result = spawnSync("git", args, { cwd: root, env: { ...process.env, ...identity }, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
};

const SHELL = '<!doctype html><script type="module" crossorigin src="/assets/index-1.js"></script>';

/** A checkout whose `vite` writes a shell naming its entry bundle, and the bundle, into --outDir, and counts its runs. */
function checkout(): { root: string; runs: () => number } {
  const root = temp("ovis-built-client-repo-");
  git(root, "init", "-q");
  writeFileSync(join(root, ".gitignore"), "dist/\nnode_modules/\n");
  writeFileSync(join(root, "main.ts"), "export const a = 1;\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "one");
  const bin = join(root, "node_modules", ".bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "vite"), `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync("node_modules/runs", "x");
fs.writeFileSync("node_modules/argv", process.argv.slice(2).join(" "));
if (process.env.FIXTURE_BUILD_FAILS) { console.error("vite: Transform failed in main.tsx"); process.exit(1); }
if (process.env.FIXTURE_BUILD_HANGS) {
  if (process.env.FIXTURE_BUILD_IGNORES_TERM) process.on("SIGTERM", () => {});
  const out = process.argv[process.argv.indexOf("--outDir") + 1];
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(out + "/partial", "");
  // the write end of the test's pipe, held until this process has exited
  if (process.env.FIXTURE_BUILD_ALIVE) globalThis.alive = fs.openSync(process.env.FIXTURE_BUILD_ALIVE, "w");
  fs.writeFileSync(process.env.FIXTURE_BUILD_HANGS, String(process.pid));
  setInterval(() => fs.writeFileSync(out + "/partial", String(Date.now())), 50);
}
const out = process.argv[process.argv.indexOf("--outDir") + 1];
fs.mkdirSync(out + "/assets", { recursive: true });
fs.writeFileSync(out + "/index.html", ${JSON.stringify(SHELL)});
fs.writeFileSync(out + "/assets/index-1.js", "export {};\\n");
fs.writeFileSync(out + "/sw.js", "");
fs.writeFileSync(out + "/manifest.webmanifest", "{}");
`);
  chmodSync(join(bin, "vite"), 0o755);
  const runs = join(root, "node_modules", "runs");
  return { root, runs: () => existsSync(runs) ? readFileSync(runs, "utf8").length : 0 };
}

/** A complete client in `dist`, as a build leaves it: the shell, its bundle, the service worker and the manifest. */
function client(dist: string, revision: string): void {
  mkdirSync(join(dist, "assets"), { recursive: true });
  writeFileSync(join(dist, "index.html"), SHELL);
  writeFileSync(join(dist, "assets", "index-1.js"), "");
  writeFileSync(join(dist, "sw.js"), "");
  writeFileSync(join(dist, "manifest.webmanifest"), "{}");
  writeFileSync(join(dist, "build.json"), JSON.stringify({ revision, dirty: false, version: "0.0.0" }));
}

const fixtureEnv = (extra: Record<string, string> = {}): Record<string, string | undefined> => {
  const env: Record<string, string | undefined> = { ...process.env, ...extra };
  for (const name of ["OVIS_ASSETS", "OVIS_TEST_CLIENT_DIR", "OVIS_NO_HEAVY_MARKER", "OVIS_BUILD_CACHE_DIR", "GITHUB_ACTIONS"]) if (!(name in extra)) delete env[name];
  return env;
};

describe("ensureBuiltClient", () => {
  it("builds a missing client once, into a folder of this run's, and leaves the checkout's dist/ alone", async () => {
    const { root, runs } = checkout();
    const tmp = temp("ovis-built-client-tmp-");
    const [one, two] = await Promise.all([ensureBuiltClient("a", { root, env: fixtureEnv(), tmp }), ensureBuiltClient("b", { root, env: fixtureEnv(), tmp })]);
    expect(one).toBe(two);
    expect(one.startsWith(tmp)).toBe(true);
    expect(readFileSync(join(one, "index.html"), "utf8")).toBe(SHELL);
    expect(await ensureBuiltClient("c", { root, env: fixtureEnv(), tmp })).toBe(one);
    expect(runs()).toBe(1);
    expect(existsSync(join(root, "dist"))).toBe(false);
    expect(runClientDir(root)).toBe(one);
  }, 60_000);

  it("never takes a checkout's dist/ that OVIS_ASSETS does not name, however fresh it looks, and builds its own", async () => {
    const { root, runs } = checkout();
    client(join(root, "dist"), git(root, "rev-parse", "HEAD"));
    const tmp = temp("ovis-built-client-tmp-");
    expect((await ensureBuiltClient("unnamed", { root, env: fixtureEnv(), tmp })).startsWith(tmp)).toBe(true);
    expect(runs()).toBe(1);
  }, 60_000);

  it("serves a complete client OVIS_ASSETS names as it is, the checkout's own included, and builds nothing", async () => {
    const { root, runs } = checkout();
    client(join(root, "dist"), "0".repeat(40));
    expect(await ensureBuiltClient("named", { root, env: fixtureEnv({ OVIS_ASSETS: root }), tmp: temp("ovis-built-client-tmp-") })).toBe(join(root, "dist"));
    expect(runs()).toBe(0);
  }, 60_000);

  it("takes a client for one with the new screens only where every bundle their page names is there", () => {
    const dist = temp("ovis-built-client-next-"), bundle = join(dist, "next", "assets", "index-1.js");
    expect(hasNewScreens(dist)).toBe(false);
    mkdirSync(join(dist, "next", "assets"), { recursive: true });
    writeFileSync(join(dist, "next", "index.html"), SHELL.replace("/assets/", "/next/assets/"));
    expect(hasNewScreens(dist)).toBe(false);
    writeFileSync(bundle, "");
    expect(hasNewScreens(dist)).toBe(true);
  });

  it("refuses a named client without the service worker or the manifest a build always writes", async () => {
    for (const missing of ["sw.js", "manifest.webmanifest"]) {
      const { root, runs } = checkout();
      const assets = temp("ovis-built-client-assets-");
      client(join(assets, "dist"), "0".repeat(40));
      rmSync(join(assets, "dist", missing));
      await expect(ensureBuiltClient("named", { root, env: fixtureEnv({ OVIS_ASSETS: assets }), tmp: temp("ovis-built-client-tmp-") }), missing).rejects.toThrow("OVIS_ASSETS");
      expect(runs(), missing).toBe(0);
    }
  }, 60_000);

  it("leaves no folder behind when the build cannot even start", async () => {
    const tmp = temp("ovis-built-client-tmp-");
    const gone = join(temp("ovis-built-client-gone-"), "no-checkout");
    await expect(ensureBuiltClient("unstartable", { root: gone, env: fixtureEnv(), tmp })).rejects.toThrow();
    expect(readdirSync(tmp)).toEqual([]);
  }, 60_000);

  it("serves the client a test run names in OVIS_TEST_CLIENT_DIR as it is, and refuses an incomplete one without writing it", async () => {
    const { root, runs } = checkout();
    const given = join(temp("ovis-built-client-given-"), "dist");
    mkdirSync(given);
    writeFileSync(join(given, "keep.txt"), "the runner's");
    await expect(ensureBuiltClient("given", { root, env: fixtureEnv({ OVIS_TEST_CLIENT_DIR: given }), tmp: temp("ovis-built-client-tmp-") })).rejects.toThrow("OVIS_TEST_CLIENT_DIR");
    expect(readdirSync(given)).toEqual(["keep.txt"]);
    client(given, "0".repeat(40));
    expect(await ensureBuiltClient("given", { root, env: fixtureEnv({ OVIS_TEST_CLIENT_DIR: given }), tmp: temp("ovis-built-client-tmp-") })).toBe(given);
    expect(runs()).toBe(0);
  }, 60_000);

  it("refuses a folder OVIS_ASSETS names that holds no complete client, and writes nothing there", async () => {
    const { root, runs } = checkout();
    const assets = temp("ovis-built-client-assets-");
    mkdirSync(join(assets, "dist"));
    writeFileSync(join(assets, "dist", "keep.txt"), "another install's");
    await expect(ensureBuiltClient("named", { root, env: fixtureEnv({ OVIS_ASSETS: assets }), tmp: temp("ovis-built-client-tmp-") })).rejects.toThrow("OVIS_ASSETS");
    expect(readdirSync(join(assets, "dist"))).toEqual(["keep.txt"]);
    expect(runs()).toBe(0);
    client(join(assets, "dist"), "0".repeat(40));
    expect(await ensureBuiltClient("named", { root, env: fixtureEnv({ OVIS_ASSETS: assets }), tmp: temp("ovis-built-client-tmp-") })).toBe(join(assets, "dist"));
  }, 60_000);

  it("refuses with the build's own output when it fails, and leaves no folder behind", async () => {
    const { root } = checkout();
    const tmp = temp("ovis-built-client-tmp-");
    await expect(ensureBuiltClient("failing", { root, env: fixtureEnv({ FIXTURE_BUILD_FAILS: "1" }), tmp })).rejects.toThrow("vite: Transform failed in main.tsx");
    expect(readdirSync(tmp)).toEqual([]);
  }, 60_000);

  it("builds past vite's process lock, which two runs' builds in one checkout would meet though each writes a folder of its own", async () => {
    const { root } = checkout();
    await ensureBuiltClient("lockless", { root, env: fixtureEnv(), tmp: temp("ovis-built-client-tmp-") });
    expect(readFileSync(join(root, "node_modules", "argv"), "utf8").split(" ")).toContain("--bypass-lock");
  }, 60_000);

  it("removes this run's folder when the process ends", () => {
    const { root } = checkout();
    const tmp = temp("ovis-built-client-tmp-");
    const code = `import { ensureBuiltClient } from ${JSON.stringify(join(import.meta.dir, "built-client.ts"))}; console.log(await ensureBuiltClient("run", { root: ${JSON.stringify(root)}, tmp: ${JSON.stringify(tmp)} }));`;
    const run = spawnSync(process.execPath, ["-e", code], { cwd: root, env: fixtureEnv(), encoding: "utf8" });
    expect(run.status, run.stderr).toBe(0);
    // its last line: the build's own log comes first
    expect(run.stdout.trim().split("\n").at(-1)!.startsWith(tmp)).toBe(true);
    expect(readdirSync(tmp)).toEqual([]);
  }, 60_000);

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    it(`removes this run's folder when the process is ended by ${signal}, and still ends by it`, async () => {
      const { root } = checkout();
      const tmp = temp("ovis-built-client-tmp-");
      // prepares its client, says so, then waits to be ended
      const code = `import { ensureBuiltClient } from ${JSON.stringify(join(import.meta.dir, "built-client.ts"))}; console.log("READY " + await ensureBuiltClient("signalled", { root: ${JSON.stringify(root)}, tmp: ${JSON.stringify(tmp)} })); setInterval(() => {}, 60_000);`;
      const child = Bun.spawn([process.execPath, "-e", code], { cwd: root, env: fixtureEnv(), stdout: "pipe", stderr: "pipe", timeout: 30_000 });
      const reader = child.stdout.getReader();
      const decoder = new TextDecoder();
      let out = "";
      while (!/^READY /m.test(out)) {
        const { done, value } = await reader.read();
        if (done) break;
        out += decoder.decode(value, { stream: true });
      }
      expect(out).toMatch(/^READY /m);
      expect(readdirSync(tmp)).toHaveLength(1);
      child.kill(signal);
      await child.exited;
      expect(child.signalCode).toBe(signal);
      expect(readdirSync(tmp)).toEqual([]);
    }, 60_000);
  }

  /**
   * Starts `code` in a child of its own and reads its output until `line` shows; `until` waits for a later line,
   * `go` writes the line a child's handler waits for on its stdin. The child is the caller's to end; one that outlives
   * its bound is killed outright, which no handler can delay.
   */
  async function startedUntil(code: string, root: string, env: Record<string, string | undefined>, line: RegExp) {
    const child = Bun.spawn([process.execPath, "-e", code], { cwd: root, env, stdin: "pipe", stdout: "pipe", stderr: "pipe", timeout: 20_000, killSignal: "SIGKILL" });
    const decoder = new TextDecoder();
    let out = "";
    let ended = false;
    const waiting = new Set<() => void>();
    void (async () => {
      for await (const chunk of child.stdout) {
        out += decoder.decode(chunk, { stream: true });
        for (const wake of waiting) wake();
      }
      ended = true;
      for (const wake of waiting) wake();
    })();
    const until = (wanted: RegExp): Promise<string> => new Promise((resolve) => {
      const check = (): void => { if (wanted.test(out) || ended) { waiting.delete(check); resolve(out); } };
      waiting.add(check);
      check();
    });
    await until(line);
    const go = async (): Promise<void> => { await child.stdin.write("go\n"); await child.stdin.flush(); };
    return { child, until, go };
  }
  /** A script's own SIGTERM handler, which says so and then shuts down as it chooses: on the test's go, exit 7. */
  const ownShutdown = `process.once("SIGTERM", () => { console.log("SHUTTING DOWN"); process.stdin.once("data", () => process.exit(7)); });`;
  const helper = JSON.stringify(join(import.meta.dir, "built-client.ts"));
  /**
   * A pipe the fixture's hanging build holds open for writing (FIXTURE_BUILD_ALIVE): `ended` settles on its end of file,
   * which comes only once that process has exited and its descriptors are closed.
   */
  function buildEnds(): { path: string; ended: Promise<void> } {
    const path = join(temp("ovis-built-client-alive-"), "build.alive");
    const made = spawnSync("mkfifo", [path], { encoding: "utf8" });
    if (made.status !== 0) throw new Error(`mkfifo ${path}: ${made.stderr}`);
    const ended = (async () => {
      // opening the read end waits for the build to open its write end
      const reader = await open(path, "r");
      try {
        const buffer = Buffer.alloc(64);
        while ((await reader.read(buffer, 0, buffer.length, null)).bytesRead > 0);
      } finally {
        await reader.close();
      }
    })();
    return { path, ended };
  }

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    it(`stops its build first when ${signal} ends the run mid-build, then removes the folder, and still ends by it`, async () => {
      const { root } = checkout();
      const tmp = temp("ovis-built-client-tmp-");
      const pidFile = join(temp("ovis-built-client-pid-"), "vite.pid");
      const build = buildEnds();
      const code = `import { ensureBuiltClient } from ${helper}; await ensureBuiltClient("mid-build", { root: ${JSON.stringify(root)}, tmp: ${JSON.stringify(tmp)} });`;
      const { child } = await startedUntil(code, root, fixtureEnv({ FIXTURE_BUILD_HANGS: pidFile, FIXTURE_BUILD_ALIVE: build.path }), /building the web client/);
      // the build has written part of its folder and goes on writing
      const pidDir = join(pidFile, "..");
      await new Promise<void>((resolve) => {
        const watcher = watch(pidDir, () => { if (existsSync(pidFile) && readFileSync(pidFile, "utf8") !== "") { watcher.close(); resolve(); } });
        if (existsSync(pidFile) && readFileSync(pidFile, "utf8") !== "") { watcher.close(); resolve(); }
      });
      child.kill(signal);
      await child.exited;
      expect(child.signalCode).toBe(signal);
      // the pipe ends once the build has exited, killed or not yet reaped: a pid's signal test would pass a zombie
      await build.ended;
      expect(readdirSync(tmp)).toEqual([]);
    }, 60_000);
  }

  it("ends a run whose build ignores SIGTERM: the build is killed outright, and no folder is left", async () => {
    const { root } = checkout();
    const tmp = temp("ovis-built-client-tmp-");
    const pidFile = join(temp("ovis-built-client-pid-"), "vite.pid");
    const build = buildEnds();
    const code = `import { ensureBuiltClient } from ${helper}; await ensureBuiltClient("stubborn", { root: ${JSON.stringify(root)}, tmp: ${JSON.stringify(tmp)} });`;
    const { child } = await startedUntil(code, root, fixtureEnv({ FIXTURE_BUILD_HANGS: pidFile, FIXTURE_BUILD_IGNORES_TERM: "1", FIXTURE_BUILD_ALIVE: build.path }), /building the web client/);
    const pidDir = join(pidFile, "..");
    await new Promise<void>((resolve) => {
      const watcher = watch(pidDir, () => { if (existsSync(pidFile) && readFileSync(pidFile, "utf8") !== "") { watcher.close(); resolve(); } });
      if (existsSync(pidFile) && readFileSync(pidFile, "utf8") !== "") { watcher.close(); resolve(); }
    });
    child.kill("SIGTERM");
    await child.exited;
    // ended by our SIGTERM, not by the bound's SIGKILL a run waiting on its build forever would meet
    expect(child.signalCode).toBe("SIGTERM");
    // the pipe ends once the build has exited, killed or not yet reaped: a pid's signal test would pass a zombie
    await build.ended;
    expect(readdirSync(tmp)).toEqual([]);
  }, 60_000);

  it("leaves a signal mid-build to a script's own handler: its build and folder untouched until the script ends itself, then gone", async () => {
    const { root } = checkout();
    const tmp = temp("ovis-built-client-tmp-");
    const pidFile = join(temp("ovis-built-client-pid-"), "vite.pid");
    const build = buildEnds();
    const code = `${ownShutdown} const { ensureBuiltClient } = await import(${helper}); await ensureBuiltClient("mid-build shutdown", { root: ${JSON.stringify(root)}, tmp: ${JSON.stringify(tmp)} });`;
    const { child, until, go } = await startedUntil(code, root, fixtureEnv({ FIXTURE_BUILD_HANGS: pidFile, FIXTURE_BUILD_ALIVE: build.path }), /building the web client/);
    const pidDir = join(pidFile, "..");
    await new Promise<void>((resolve) => {
      const watcher = watch(pidDir, () => { if (existsSync(pidFile) && readFileSync(pidFile, "utf8") !== "") { watcher.close(); resolve(); } });
      if (existsSync(pidFile) && readFileSync(pidFile, "utf8") !== "") { watcher.close(); resolve(); }
    });
    const vite = Number(readFileSync(pidFile, "utf8"));
    child.kill("SIGTERM");
    await until(/^SHUTTING DOWN/m);
    // while the script shuts down, its folder and its build are as they were
    expect(readdirSync(tmp)).toHaveLength(1);
    expect(process.kill(vite, 0)).toBe(true);
    await go();
    await child.exited;
    // its own ending, not a rejected build that ended it first
    expect(child.exitCode).toBe(7);
    // the pipe ends once the build has exited, killed or not yet reaped: a pid's signal test would pass a zombie
    await build.ended;
    expect(readdirSync(tmp)).toEqual([]);
  }, 60_000);

  it("leaves the client in place while a script's own handler shuts down, and removes it once the process has ended", async () => {
    const { root } = checkout();
    const tmp = temp("ovis-built-client-tmp-");
    const code = `${ownShutdown} const { ensureBuiltClient } = await import(${helper}); console.log("READY " + await ensureBuiltClient("shutting down", { root: ${JSON.stringify(root)}, tmp: ${JSON.stringify(tmp)} })); setInterval(() => {}, 60_000);`;
    const { child, until, go } = await startedUntil(code, root, fixtureEnv(), /^READY /m);
    const client = (await until(/^READY /m)).match(/^READY (.+)$/m)![1]!;
    child.kill("SIGTERM");
    await until(/^SHUTTING DOWN/m);
    expect(existsSync(join(client, "index.html"))).toBe(true);
    await go();
    await child.exited;
    expect(child.exitCode).toBe(7);
    expect(readdirSync(tmp)).toEqual([]);
  }, 60_000);

  it("leaves the ending to a script that handles the signal itself, though its handler ran first, and still removes the folder", async () => {
    const { root } = checkout();
    const tmp = temp("ovis-built-client-tmp-");
    // the script's own handler, registered before the helper's and gone from the list once it has run
    const code = `${ownShutdown} const { ensureBuiltClient } = await import(${helper}); console.log("READY " + await ensureBuiltClient("handled", { root: ${JSON.stringify(root)}, tmp: ${JSON.stringify(tmp)} })); setInterval(() => {}, 60_000);`;
    const { child, until, go } = await startedUntil(code, root, fixtureEnv(), /^READY /m);
    expect(readdirSync(tmp)).toHaveLength(1);
    child.kill("SIGTERM");
    await until(/^SHUTTING DOWN/m);
    await go();
    await child.exited;
    expect(child.signalCode).toBeNull();
    expect(child.exitCode).toBe(7);
    expect(readdirSync(tmp)).toEqual([]);
  }, 60_000);

  it("removes the folder linking to a client not called dist when the run ends, and leaves the client itself", () => {
    const custom = join(temp("ovis-built-client-custom-"), "custom-client");
    mkdirSync(custom);
    writeFileSync(join(custom, "index.html"), "this client");
    const tmp = temp("ovis-built-client-tmp-");
    const code = `import { assetsFor } from ${helper}; console.log("ROOT " + assetsFor(${JSON.stringify(custom)}, ${JSON.stringify(tmp)}));`;
    const run = spawnSync(process.execPath, ["-e", code], { encoding: "utf8", env: fixtureEnv() });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain(`ROOT ${tmp}`);
    expect(readdirSync(tmp)).toEqual([]);
    expect(readFileSync(join(custom, "index.html"), "utf8")).toBe("this client");
  });

  it("refuses on a PC marked no-heavy-here before it builds anything", () => {
    const { root, runs } = checkout();
    const marker = join(temp("ovis-built-client-marker-"), "no-heavy-here");
    writeFileSync(marker, "");
    const code = `import { ensureBuiltClient } from ${JSON.stringify(join(import.meta.dir, "built-client.ts"))}; await ensureBuiltClient("marked", { root: ${JSON.stringify(root)} });`;
    const run = spawnSync(process.execPath, ["-e", code], { cwd: root, env: fixtureEnv({ OVIS_NO_HEAVY_MARKER: marker }), encoding: "utf8" });
    expect(run.status).toBe(2);
    expect(runs()).toBe(0);
  });

  it("names the run's client only once it is built: a server started before that is an error", () => {
    expect(() => runClientDir(temp("ovis-built-client-none-"))).toThrow("ensureBuiltClient");
  });
});

describe("assetsFor", () => {
  it("names a root whose dist/ is the very client given, whatever that folder is called", () => {
    const custom = join(temp("ovis-built-client-custom-"), "custom-client");
    mkdirSync(custom);
    writeFileSync(join(custom, "index.html"), "this client");
    // a folder the test removes: one in the system's temp folder would outlive this test process
    const root = assetsFor(custom, temp("ovis-built-client-root-"));
    expect(realpathSync(join(root, "dist"))).toBe(realpathSync(custom));
    expect(readFileSync(join(root, "dist", "index.html"), "utf8")).toBe("this client");
    const named = join(temp("ovis-built-client-named-"), "dist");
    mkdirSync(named);
    expect(assetsFor(named)).toBe(join(named, ".."));
  });
});
