import { afterEach, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, watch, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:net";
import { join } from "node:path";
import { HC_UPDATE_REQUIRED } from "../../packages/protocol/hc-version.ts";
import { saveRuntime } from "./herdr-core/runtime-file.ts";
import { launcherPaths } from "./services/updates/launcher-bin.ts";

/** processes a test started, killed by the handle it recorded and awaited after it however it ended */
const started: { kill: () => Promise<void> }[] = [];
let cleanup = () => {};
afterEach(async () => {
  for (const child of started.splice(0)) await child.kill();
  cleanup();
  cleanup = () => {};
});

/**
 * An isolated PC under /tmp: a home with no herdr and no Herdr app, a PATH that holds only this PC's own bin (an hc
 * stand-in named in OVIS_HC_BIN that is not there until a test writes one, and a link to the bun running the tests), and
 * no HERDR_, HC_ or OVIS_ variable but the test's own. Nothing of the machine's PATH: a CI image keeps herdr beside bun in
 * /usr/local/bin, which would read as herdr's TUI on this PC. /tmp, as discovery runs an hc only where every folder
 * above it is safe, which a shared TMPDIR need not be.
 */
function pc() {
  const dir = mkdtempSync("/tmp/ovis-startup-state-");
  cleanup = () => rmSync(dir, { recursive: true, force: true });
  const bin = join(dir, "bin");
  const home = join(dir, "home");
  for (const folder of [bin, home, join(dir, "run")]) mkdirSync(folder, { recursive: true, mode: 0o700 });
  symlinkSync(process.execPath, join(bin, "bun"));
  const port = 20_000 + Math.floor(Math.random() * 40_000);
  const env = {
    PATH: bin, HOME: home, SHELL: "/bin/sh", LANG: "C.UTF-8",
    XDG_CONFIG_HOME: join(home, ".config"), XDG_STATE_HOME: join(home, ".local", "state"), XDG_RUNTIME_DIR: join(dir, "run"),
    OVIS_STATE_DIR: join(dir, "state"), OVIS_HC_BIN: join(bin, "hc"), HOST: "127.0.0.1", PORT: String(port),
  };
  return { dir, bin, port, env, state: join(dir, "state") };
}

/**
 * The real server, run until it exits or says it listens: whether it refused to start. One that listens is stopped by its
 * own handle there, or, with `stay`, left running until the test ends. `told`: what it says to the launcher that started it.
 */
async function serve(env: Record<string, string>, { stay = false, preload = "", told }: { stay?: boolean; preload?: string; told?: unknown[] } = {}): Promise<{ code: number | null; listened: boolean; stderr: string }> {
  const server = Bun.spawn([process.execPath, ...(preload ? ["--preload", preload] : []), join(import.meta.dir, "index.ts")], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 60_000,
    ...(told ? { ipc: (message: unknown) => { told.push(message); } } : {}) });
  started.push({ kill: async () => { server.kill(); await server.exited; } });
  const stderr = new Response(server.stderr).text();
  let said = "";
  const listening = (async () => {
    for await (const chunk of server.stdout) {
      said += new TextDecoder().decode(chunk);
      if (said.includes("Ovis listening on ")) return true;
    }
    return false;
  })();
  const listened = await Promise.race([listening, server.exited.then(() => false)]);
  if (listened && stay) return { code: null, listened, stderr: "" };
  if (listened) server.kill();
  return { code: await server.exited, listened, stderr: await stderr };
}

/** another process holding the folder's lock, as a server serving herdr-core from it does, until it is killed */
async function holding(folder: string): Promise<void> {
  const holder = Bun.spawn([process.execPath, "-e", `const { holdFolderForLife } = await import(${JSON.stringify(join(import.meta.dir, "platform", "owner-guard.ts"))});\nholdFolderForLife(${JSON.stringify(folder)});\nconsole.log("held");\nfor await (const _ of Bun.stdin.stream()) {}`], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  started.push({ kill: async () => { holder.kill("SIGKILL"); await holder.exited; } });
  const reader = holder.stdout.getReader();
  let text = "";
  while (!text.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  expect(text).toBe("held\n");
}

const savedCore = (state: string, port: number) => saveRuntime(state, port, { runtime: "herdr-core", previous: "herdr" });

it.skipIf(process.platform === "win32")("exits, writing nothing, when another Ovis holds the state folder and the saved herdr-core is missing", async () => {
  const { port, env, state } = pc();
  mkdirSync(state, { mode: 0o700 });
  savedCore(state, port);
  await holding(state);
  const before = readdirSync(state);
  const run = await serve(env);
  expect({ code: run.code, listened: run.listened, entries: readdirSync(state) }).toEqual({ code: 1, listened: false, entries: before });
  expect(run.stderr).toContain("Another Ovis owns this state directory");
}, 90_000);

/**
 * A herdr-core found on the PC (the Herdr app's trace, and an hc that answers the server's first `--version`) that is
 * gone by the start; asked again, the stand-in runs `then` before it answers as no hc does.
 */
function foundThenGone(home: string, bin: string, then = ""): void {
  mkdirSync(join(home, ".local", "share", "herdr-app"), { recursive: true });
  const asked = join(bin, "asked");
  writeFileSync(join(bin, "hc"), `#!/bin/sh\nif [ "$1" = --version ] && [ ! -e '${asked}' ]; then : > '${asked}'; echo 'hc 0.1.23'; exit 0; fi\n${then}\nexit 1\n`, { mode: 0o700 });
}

it.skipIf(process.platform === "win32")("exits, writing nothing, when another Ovis holds the state folder and the herdr-core found on the PC is gone by the start", async () => {
  const { bin, env, state } = pc();
  mkdirSync(state, { mode: 0o700 });
  foundThenGone(env.HOME, bin);
  await holding(state);
  const run = await serve(env);
  // the server chose the herdr-core it found, and fell back only after its start found it gone
  expect(run.stderr).toContain("The herdr-core found on this PC");
  expect({ code: run.code, listened: run.listened, entries: readdirSync(state) }).toEqual({ code: 1, listened: false, entries: [] });
  expect(run.stderr).toContain("Another Ovis owns this state directory");
}, 90_000);

it.skipIf(process.platform === "win32")("exits, writing nothing through it, when the herdr-core found on the PC is gone by the start and the folder is a link by then", async () => {
  const { dir, bin, env, state } = pc();
  const target = join(dir, "target");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(target, { mode: 0o700 });
  foundThenGone(env.HOME, bin, `if [ ! -L '${state}' ]; then /bin/mv '${state}' '${state}.real' && /bin/ln -s '${target}' '${state}'; fi`);
  const run = await serve(env);
  // the server chose the herdr-core it found, its start asked the stand-in again, and the swap ran
  expect({ found: run.stderr.includes("The herdr-core found on this PC"), swapped: existsSync(`${state}.real`) }).toEqual({ found: true, swapped: true });
  expect({ code: run.code, listened: run.listened, entries: readdirSync(target) }).toEqual({ code: 1, listened: false, entries: [] });
}, 90_000);

it.skipIf(process.platform === "win32")("exits, writing nothing through it, when the state folder is a link by the time the first writer runs", async () => {
  const { dir, bin, port, env, state } = pc();
  const target = join(dir, "target");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(target, { mode: 0o700 });
  savedCore(state, port);
  // asked for its version by the start, it swaps the real folder for a link, then answers as no hc does
  writeFileSync(join(bin, "hc"), `#!/bin/sh\nif [ ! -L '${state}' ]; then /bin/mv '${state}' '${state}.real' && /bin/ln -s '${target}' '${state}'; fi\nexit 1\n`, { mode: 0o700 });
  const run = await serve(env);
  expect({ code: run.code, listened: run.listened, entries: readdirSync(target) }).toEqual({ code: 1, listened: false, entries: [] });
}, 90_000);

it.skipIf(process.platform === "win32")("exits, writing nothing through it, when herdr is chosen and the state folder is a link, however it is spelled", async () => {
  const { dir, env, state } = pc();
  const target = join(dir, "target");
  mkdirSync(target, { mode: 0o700 });
  symlinkSync(target, state);
  // a trailing slash names the folder a link points to: the link itself is what is refused, either way
  for (const spelling of [state, `${state}/`, `${state}//`]) {
    const run = await serve({ ...env, OVIS_STATE_DIR: spelling });
    expect({ spelling, code: run.code, listened: run.listened, entries: readdirSync(target) }).toEqual({ spelling, code: 1, listened: false, entries: [] });
  }
}, 90_000);

// a launcher from before the rename hands on the old name of the state folder, which 0.4.x-0.5.16 left as a link to its
// new one (#5776): an update from such an install failed its health check here
it.skipIf(process.platform === "win32")("serves from the state folder when given the link its move left under the old name, and refuses any other link there", async () => {
  const { dir, port, env } = pc();
  const next = join(env.XDG_CONFIG_HOME, "ovis");
  const legacy = join(env.XDG_CONFIG_HOME, "herdr-web-ui");
  mkdirSync(next, { recursive: true, mode: 0o700 });
  const target = join(dir, "target");
  mkdirSync(target, { mode: 0o700 });
  symlinkSync(target, legacy);
  const planted = await serve({ ...env, OVIS_STATE_DIR: legacy });
  expect({ code: planted.code, listened: planted.listened, entries: readdirSync(target) }).toEqual({ code: 1, listened: false, entries: [] });
  expect(planted.stderr).toContain(`the state directory is a link: ${legacy}`);
  rmSync(legacy);
  symlinkSync(next, legacy);
  const moved = await serve({ ...env, PORT: String(port + 1), OVIS_STATE_DIR: legacy }, { stay: true });
  // the account's recovery socket too, which a link was refused for (state_dir_unsafe)
  expect({ listened: moved.listened, recover: existsSync(join(next, "recover", "recover.sock")), target: readdirSync(target) }).toEqual({ listened: true, recover: true, target: [] });
}, 90_000);

it.skipIf(process.platform === "win32")("exits, writing nothing anywhere, when the state folder's spelling names one folder to a lookup and another to a join", async () => {
  const { dir, env } = pc();
  const target = join(dir, "target");
  const deep = join(dir, "a", "b");
  mkdirSync(target, { mode: 0o700 });
  mkdirSync(deep, { recursive: true, mode: 0o700 });
  symlinkSync(deep, join(dir, "up"));
  symlinkSync(target, join(dir, "linked"));
  // a lookup follows `up` to a/b before its `..`, to a/state; a join drops `up/..` first, to <dir>/state. And a trailing
  // `/.` is looked up as the folder `linked` points to, where a join names the link itself
  for (const spelling of [`${join(dir, "up")}/../state`, `${join(dir, "linked")}/.`]) {
    const run = await serve({ ...env, OVIS_STATE_DIR: spelling });
    expect({ spelling, code: run.code, listened: run.listened, lookedUp: existsSync(join(dir, "a", "state")), joined: existsSync(join(dir, "state")), target: readdirSync(target) })
      .toEqual({ spelling, code: 1, listened: false, lookedUp: false, joined: false, target: [] });
  }
}, 90_000);

it.skipIf(process.platform === "win32")("exits, making nothing, when XDG_CONFIG_HOME names the state folder with a `..`, and takes it unused or without one", async () => {
  const { dir, env, port } = pc();
  const deep = join(dir, "a", "b");
  mkdirSync(deep, { recursive: true, mode: 0o700 });
  symlinkSync(deep, join(dir, "up"));
  const { OVIS_STATE_DIR: override, ...xdgOnly } = env;
  // a join drops `up/..` to <dir>/cfg, where a lookup goes through up to <dir>/a/cfg: neither may be made
  const refused = await serve({ ...xdgOnly, XDG_CONFIG_HOME: `${join(dir, "up")}/../cfg` });
  expect({ code: refused.code, listened: refused.listened, joined: existsSync(join(dir, "cfg")), lookedUp: existsSync(join(dir, "a", "cfg")) })
    .toEqual({ code: 1, listened: false, joined: false, lookedUp: false });
  expect(refused.stderr).toContain("XDG_CONFIG_HOME");
  // OVIS_STATE_DIR names the folder: an XDG_CONFIG_HOME it does not use is not looked at
  const overridden = await serve({ ...env, XDG_CONFIG_HOME: `${join(dir, "up")}/../cfg` });
  // a symlinked ancestor with no `.` or `..` stays a good spelling
  const linkedParent = await serve({ ...xdgOnly, PORT: String(port + 1), XDG_CONFIG_HOME: join(dir, "up", "cfg") });
  expect({ overridden: overridden.listened, override: existsSync(override), linkedParent: linkedParent.listened }).toEqual({ overridden: true, override: true, linkedParent: true });
}, 90_000);

it.skipIf(process.platform === "win32")("exits, writing nothing, when herdr is chosen and another Ovis serving herdr-core holds the state folder", async () => {
  const { env, state } = pc();
  mkdirSync(state, { mode: 0o700 });
  await holding(state);
  const run = await serve(env);
  expect({ code: run.code, listened: run.listened, entries: readdirSync(state) }).toEqual({ code: 1, listened: false, entries: [] });
  expect(run.stderr).toContain("Another Ovis owns this state directory");
}, 90_000);

// the launcher shows it in the app, where every admitted device reads it (supervisor.ts, crates/ovis-launcher)
it.skipIf(process.platform === "win32")("tells the launcher that started it only a reason that names no path and no other server, and its console every one", async () => {
  const { dir, bin, port, env, state } = pc();
  mkdirSync(state, { mode: 0o700 });
  savedCore(state, port);
  writeFileSync(join(bin, "hc"), `#!/bin/sh\n[ "$1" = --version ] && echo 'hc 0.1.17'\n`, { mode: 0o700 });
  const outdated: unknown[] = [];
  const run = await serve(env, { told: outdated });
  expect({ code: run.code, listened: run.listened, told: outdated }).toEqual({ code: 1, listened: false, told: [{ type: "start-refused", reason: HC_UPDATE_REQUIRED }] });
  expect(run.stderr).toContain(`Ovis cannot start: ${HC_UPDATE_REQUIRED}\n`);
  const other = createServer().listen(port, "127.0.0.1");
  try {
    await once(other, "listening");
    const taken: unknown[] = [];
    const refused = await serve({ ...env, OVIS_RUNTIME: "herdr" }, { told: taken });
    expect(refused.stderr).toContain(`Ovis cannot listen on 127.0.0.1:${port}: the port is in use.`);
    expect(taken).toEqual([]);
  } finally { other.close(); }
  const linked = join(dir, "linked");
  symlinkSync(state, linked);
  const folder: unknown[] = [];
  const refused = await serve({ ...env, OVIS_STATE_DIR: linked, OVIS_RUNTIME: "herdr-core" }, { told: folder });
  expect(refused.listened).toBe(false);
  expect(refused.stderr).toContain(`the state directory is a link: ${linked}`);
  expect(folder).toEqual([]);
}, 90_000);

/**
 * A process that starts a server (the launch plan, the supervisor, the Rust launcher), run until it exits or something
 * appears in `watched`: how it ended, what it said, and what `watched` held then. One still running once it wrote there
 * is stopped by its own handle.
 */
async function starting(argv: string[], env: Record<string, string>, watched: string): Promise<{ code: number | null; stderr: string; entries: string[] }> {
  const wrote = Promise.withResolvers<void>();
  const watcher = watch(watched, () => wrote.resolve());
  const child = Bun.spawn(argv, { env, stdin: "ignore", stdout: "ignore", stderr: "pipe", timeout: 60_000 });
  started.push({ kill: async () => { child.kill(); await child.exited; } });
  const stderr = new Response(child.stderr).text();
  await Promise.race([child.exited, wrote.promise]);
  watcher.close();
  const entries = readdirSync(watched);
  if (child.exitCode === null) child.kill();
  return { code: await child.exited, stderr: await stderr, entries };
}

// the Rust launcher as it runs (OVIS_LAUNCHER_BIN, CI's build, else a local cargo build), here with the real launch plan
const LAUNCHER = process.env["OVIS_LAUNCHER_BIN"] || (existsSync(launcherPaths().build) ? launcherPaths().build : null);
const PARENTS: [string, () => string[]][] = [
  ["the launch plan", () => [process.execPath, join(import.meta.dir, "launch-plan.ts")]],
  ["the supervisor", () => [process.execPath, join(import.meta.dir, "supervisor.ts")]],
  ["the Rust launcher", () => [LAUNCHER!, process.execPath, join(import.meta.dir, "launch-plan.ts")]],
];

for (const [parent, argv] of PARENTS) {
  const skip = process.platform === "win32" || (parent === "the Rust launcher" && LAUNCHER === null);
  // git for the updater the launch plan and the supervisor ask which release to run
  const withGit = (env: Record<string, string>) => ({ ...env, PATH: `${env["PATH"]}:/usr/bin:/bin` });

  it.skipIf(skip)(`${parent} exits, writing nothing through it, when the state folder is a link, and says what to set`, async () => {
    const { dir, env, state } = pc();
    const target = join(dir, "target");
    mkdirSync(target, { mode: 0o700 });
    symlinkSync(target, state);
    const run = await starting(argv(), withGit(env), target);
    expect({ code: run.code, entries: run.entries }).toEqual({ code: 1, entries: [] });
    expect(run.stderr).toContain(`the state directory is a link: ${state}`);
    expect(run.stderr).toContain("OVIS_STATE_DIR");
  }, 90_000);

  it.skipIf(skip)(`${parent} exits, writing nothing, when another Ovis serving herdr-core holds the state folder`, async () => {
    const { env, state } = pc();
    mkdirSync(state, { mode: 0o700 });
    await holding(state);
    const run = await starting(argv(), withGit(env), state);
    expect({ code: run.code, entries: run.entries }).toEqual({ code: 1, entries: [] });
    expect(run.stderr).toContain("Another Ovis owns this state directory");
  }, 90_000);

  it.skipIf(skip)(`${parent} exits, making nothing anywhere, when the state folder's spelling or XDG_CONFIG_HOME has a \`..\``, async () => {
    const { dir, env } = pc();
    const deep = join(dir, "a", "b");
    mkdirSync(deep, { recursive: true, mode: 0o700 });
    symlinkSync(deep, join(dir, "up"));
    const { OVIS_STATE_DIR: _override, ...xdgOnly } = env;
    // a lookup goes through `up` to a/b before its `..`, a join drops `up/..` first: neither folder may be made
    for (const [setting, spelled, made] of [
      ["OVIS_STATE_DIR", withGit({ ...env, OVIS_STATE_DIR: `${join(dir, "up")}/../state` }), [join(dir, "a", "state"), join(dir, "state")]],
      ["XDG_CONFIG_HOME", withGit({ ...xdgOnly, XDG_CONFIG_HOME: `${join(dir, "up")}/../cfg` }), [join(dir, "a", "cfg"), join(dir, "cfg")]],
    ] as const) {
      const run = await starting(argv(), spelled, dir);
      expect({ setting, code: run.code, made: made.filter((folder) => existsSync(folder)) }).toEqual({ setting, code: 1, made: [] });
      expect(run.stderr).toContain(setting === "XDG_CONFIG_HOME" ? "XDG_CONFIG_HOME" : "the state directory");
    }
  }, 90_000);
}

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("the launch plan repairs a state folder of the owner's it may not read where it can do so on that folder alone, and else says what to check", async () => {
  const { env, state } = pc();
  mkdirSync(state, { mode: 0o700 });
  chmodSync(state, 0o300);
  cleanup = ((then) => () => { chmodSync(state, 0o700); then(); })(cleanup);
  const plan = Bun.spawn([process.execPath, join(import.meta.dir, "launch-plan.ts")], { env: { ...env, PATH: `${env.PATH}:/usr/bin:/bin` }, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 60_000 });
  started.push({ kill: async () => { plan.kill(); await plan.exited; } });
  const [code, stdout, stderr] = await Promise.all([plan.exited, new Response(plan.stdout).text(), new Response(plan.stderr).text()]);
  if (process.platform === "linux") {
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
    expect(JSON.parse(stdout.trim().split("\n").at(-1)!)).toMatchObject({ env: { OVIS_STATE_DIR: state } });
    // repaired through a handle on that very folder, so its lease could be tried, as the server's start repairs it
    expect(statSync(state).mode & 0o777).toBe(0o700);
  } else {
    // no such handle on a folder it may not read: nothing is changed, and the start says what to check
    expect({ code, mode: statSync(state).mode & 0o777 }).toEqual({ code: 1, mode: 0o300 });
    expect(stderr).toContain("could not be checked");
  }
}, 90_000);

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("the launch plan exits, writing nothing, when another Ovis serving herdr-core holds a state folder of the owner's it may not read", async () => {
  const { env, state } = pc();
  mkdirSync(state, { mode: 0o700 });
  await holding(state);
  chmodSync(state, 0o300);
  cleanup = ((then) => () => { chmodSync(state, 0o700); then(); })(cleanup);
  // a folder it may not read cannot be watched either: the plan, which always exits, is waited for instead
  const plan = Bun.spawn([process.execPath, join(import.meta.dir, "launch-plan.ts")], { env: { ...env, PATH: `${env.PATH}:/usr/bin:/bin` }, stdin: "ignore", stdout: "ignore", stderr: "pipe", timeout: 60_000 });
  started.push({ kill: async () => { plan.kill(); await plan.exited; } });
  const [code, stderr] = await Promise.all([plan.exited, new Response(plan.stderr).text()]);
  chmodSync(state, 0o700);
  expect({ code, entries: readdirSync(state) }).toEqual({ code: 1, entries: [] });
  // Linux repairs the folder through its handle and then finds the hold; elsewhere it is not repaired, and the lease
  // it could not try stops the start all the same
  expect(stderr).toContain(process.platform === "linux" ? "Another Ovis owns this state directory" : "could not be checked");
}, 90_000);

it.skipIf(process.platform === "win32").each(["ordinary", "machine"])("%s server refuses a replacement state folder after taking the lease, before telemetry or other services write", async (profile) => {
  const { dir, env, state } = pc();
  const replaceFolderAfterLease = join(dir, "move-state.ts");
  writeFileSync(replaceFolderAfterLease, `import { renameSync, mkdirSync } from "node:fs";
const log = console.log;
console.log = (...args) => {
  if (/^(Runtime|Machine engine): /.test(String(args[0]))) {
    const dir = process.env.OVIS_STATE_DIR;
    renameSync(dir, dir + ".held");
    mkdirSync(dir, { mode: 0o700 });
  }
  log(...args);
};`);
  const run = await serve({ ...env, OVIS_RUNTIME: "herdr", ...(profile === "machine" ? { OVIS_PROFILE: "machine", OVIS_PREVIEW: "fleet" } : {}) }, { preload: replaceFolderAfterLease });
  expect(existsSync(`${state}.held`)).toBe(true);
  expect({ code: run.code, listened: run.listened, entries: readdirSync(state) }).toEqual({ code: 1, listened: false, entries: [] });
  expect(run.stderr).toContain("moved or replaced");
}, 90_000);

it.skipIf(process.platform === "win32")("lets two servers that serve herdr share one state folder", async () => {
  const { env, port } = pc();
  const first = await serve(env, { stay: true });
  const second = await serve({ ...env, PORT: String(port + 1) }, { stay: true });
  expect({ first: first.listened, second: second.listened }).toEqual({ first: true, second: true });
}, 90_000);

it.skipIf(process.platform === "win32")("exits, writing nothing, when the fleet preview is on and another Ovis serving herdr-core holds the state folder", async () => {
  const { env, state } = pc();
  mkdirSync(state, { mode: 0o700 });
  await holding(state);
  const run = await serve({ ...env, OVIS_PREVIEW: "fleet" });
  expect({ code: run.code, listened: run.listened, entries: readdirSync(state) }).toEqual({ code: 1, listened: false, entries: [] });
  expect(run.stderr).toContain("Another Ovis owns this state directory");
}, 90_000);
