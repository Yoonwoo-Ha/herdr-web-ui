import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launcherPaths } from "./launcher-bin.ts";

// The Rust launcher (crates/ovis-launcher) as it runs: OVIS_LAUNCHER_BIN (CI's build), else a local cargo build.
const LAUNCHER = process.env["OVIS_LAUNCHER_BIN"] || (existsSync(launcherPaths().build) ? launcherPaths().build : null);
const LIMIT_MS = 20_000;
const REVISION = "a".repeat(40);

type Seen = { what: string; boot?: string; pid?: number; cwd?: string; notice?: string | null; rollback?: string | null; kept?: string | null };

// A server as the launcher sees one: it talks through the real channel (apps/host/platform/launcher-channel.ts), answers
// /api/health with its boot id, and logs what happens to it. One that finds `fail-once` (removed) or `fail-always`
// in its folder exits at once, as a release that cannot start does; one that finds `refuses` tells the launcher what is
// in it as its reason first, by the server's own code (apps/host/platform/start-refusal.ts); one that finds `crash-soon` answers, and exits
// once accepted, as a release that passes its health check and then falls over does; one that finds `never-answers`
// runs but answers its health check with 503, as a release still starting on a busy host does.
const SERVER = `
import ${JSON.stringify(join(import.meta.dir, "../../platform/launcher-channel.ts"))};
import { tellLauncher } from ${JSON.stringify(join(import.meta.dir, "../../platform/start-refusal.ts"))};
import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
const boot = process.env.OVIS_BOOT_ID;
const say = (what) => appendFileSync(process.env.TEST_EVENTS, JSON.stringify({ what, boot, pid: process.pid, cwd: process.cwd(), notice: process.env.OVIS_UPDATE_NOTICE ?? null, rollback: process.env.OVIS_ROLLBACK_RELEASE ?? null, kept: process.env.OVIS_KEPT_RELEASE ?? null }) + "\\n");
if (existsSync("fail-once") || existsSync("fail-always")) {
  rmSync("fail-once", { force: true });
  say("start-failed");
  process.exit(4);
}
if (existsSync("refuses")) {
  await tellLauncher(readFileSync("refuses", "utf8"));
  process.exit(1);
}
process.on("message", (message) => {
  say("message:" + message.type);
  // what an accepted server's updater reads first: it must already name an update the launcher just started
  if (message.type === "bridge-accepted") say("current:" + (existsSync(process.env.TEST_CURRENT) ? readFileSync(process.env.TEST_CURRENT, "utf8") : "none"));
  if (message.type === "bridge-accepted" && existsSync("crash-soon")) setTimeout(() => { say("crashed"); process.exit(3); }, 50);
});
process.on("SIGTERM", () => { say("sigterm"); process.exit(0); });
process.on("disconnect", () => { say("disconnect"); process.exit(0); });
Bun.serve({ hostname: "127.0.0.1", port: Number(process.env.PORT), fetch(request) {
  const url = new URL(request.url);
  if (url.pathname === "/api/health" && existsSync("never-answers")) return new Response("starting", { status: 503 });
  if (url.pathname === "/api/health") return Response.json({ web_ui: { boot_id: boot }, runtime: "herdr-core" });
  if (url.pathname === "/send") { process.send(JSON.parse(url.searchParams.get("m"))); return new Response("sent"); }
  if (url.pathname === "/crash") { setTimeout(() => process.exit(3), 10); return new Response("crashing"); }
  return new Response("?", { status: 404 });
} });
say("start");
`;

// launch-plan as the launcher runs it: a log line, then the plan; `restore-runtime <id>` puts back only "known".
const PLAN = `
import { appendFileSync } from "node:fs";
const [command, id] = process.argv.slice(2);
// a plan held up (git on a slow disk): it never answers
if (process.env.TEST_SLOW_PLAN) await new Promise(() => setInterval(() => {}, 1 << 30));
if (command === "restore-runtime") {
  appendFileSync(process.env.TEST_EVENTS, JSON.stringify({ what: "restored:" + id }) + "\\n");
  process.exit(id === "known" ? 0 : 1);
}
console.log("a module's log line before the plan");
console.log(process.env.TEST_PLAN);
`;

interface Run { dir: string; state: string; source: string; port: number; events: string; launcher: Bun.Subprocess<"ignore", "pipe", "pipe">; env: Record<string, string> }
const runs: Run[] = [];

async function freePort(): Promise<number> {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = probe.port!;
  await probe.stop(true);
  return port;
}

function seen(run: Run): Seen[] {
  try { return readFileSync(run.events, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Seen); }
  catch { return []; }
}

async function until<T>(find: () => T | undefined | false, what: string, limit = LIMIT_MS): Promise<T> {
  const deadline = Date.now() + limit;
  for (;;) {
    const found = find();
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`waited ${limit} ms for ${what}`);
    await Bun.sleep(25);
  }
}

const accepted = (run: Run, boot?: string, limit = LIMIT_MS) => until(() => {
  const all = seen(run);
  const ok = all.find((event) => event.what === "message:bridge-accepted" && (boot === undefined || event.boot === boot));
  return ok && all.find((event) => event.what === "start" && event.boot === ok.boot);
}, `an accepted server${boot ? ` ${boot}` : ""}`, limit);

const acceptedAfter = (run: Run, before: string) => until(() => {
  const all = seen(run);
  const since = all.findIndex((event) => event.what === "start" && event.boot === before);
  const later = all.slice(since + 1);
  const ok = later.find((event) => event.what === "message:bridge-accepted" && event.boot !== before);
  return ok && later.find((event) => event.what === "start" && event.boot === ok.boot);
}, `a server started after ${before}, accepted`);

async function send(run: Run, message: unknown): Promise<void> {
  const response = await fetch(`http://127.0.0.1:${run.port}/send?m=${encodeURIComponent(JSON.stringify(message))}`);
  expect(response.status).toBe(200);
}

/** An installed binary's folders as the installers lay them out: <home>/releases/<name>, each with its server binary (here
 * a link to Bun, which runs the test server), and <home>/bin naming the one that runs. */
function binaryRelease(home: string, name: string): string {
  const release = join(home, "releases", name);
  mkdirSync(release, { recursive: true });
  symlinkSync(process.execPath, join(release, "bun"));
  return release;
}

async function launch({ saved, env: extra = {}, binary }: { saved?: (state: string) => string; env?: Record<string, string>; binary?: boolean } = {}): Promise<Run> {
  // the real path: a server reports its folder as the OS does (macOS's /var is /private/var)
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ovis-launcher-")));
  const state = join(dir, "state");
  const source = join(dir, "source");
  mkdirSync(state, { recursive: true });
  mkdirSync(source, { recursive: true });
  const port = await freePort();
  const events = join(dir, "events.jsonl");
  writeFileSync(join(dir, "server.ts"), SERVER);
  writeFileSync(join(dir, "plan.ts"), PLAN);
  const partial = { dir, state, source, port, events };
  const release = saved?.(state);
  const home = join(dir, "home");
  if (binary) {
    binaryRelease(home, "a");
    symlinkSync(join("releases", "a"), join(home, "bin"));
  }
  const first = binary ? join(home, "releases", "a") : release ?? source;
  const plan = {
    lock: join(state, "launcher.lock"), state_dir: state, probe: `127.0.0.1:${port}`,
    herdr: process.platform === "win32" ? "\\\\.\\pipe\\ovis-launcher-test-none" : join(dir, "no-herdr.sock"),
    argv: [process.execPath, join(dir, "server.ts")], env: { TEST_EVENTS: events, TEST_CURRENT: join(state, "current.json"), PORT: String(port) },
    release: { directory: first, revision: release ? REVISION : "" }, source: { directory: binary ? first : source, revision: "" },
    ...(binary ? { binary: { link: join(home, "bin"), releases: join(home, "releases"), name: "bun" } } : {}),
  };
  const env = { ...process.env, TEST_EVENTS: events, TEST_PLAN: JSON.stringify(plan), ...extra } as Record<string, string>;
  const launcher = Bun.spawn([LAUNCHER!, process.execPath, join(dir, "plan.ts")], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const run = { ...partial, launcher, env };
  runs.push(run);
  return run;
}

const gone = (pid: number) => { try { process.kill(pid, 0); return false; } catch { return true; } };

afterEach(async () => {
  for (const run of runs.splice(0)) {
    // asked first where there is a signal to ask with: the launcher then stops its server and a held-up plan itself;
    // Windows has none, and one that does not end in time is killed
    const asked = process.platform !== "win32";
    if (asked) run.launcher.kill("SIGTERM");
    if (!asked || await Promise.race([run.launcher.exited.then(() => true), Bun.sleep(8_000).then(() => false)]) === false) run.launcher.kill("SIGKILL");
    await run.launcher.exited;
    // every server but the last one started has exited already (each was stopped, or crashed, before the next ran):
    // only that one may still be running, and no older pid, which the OS may have handed to another process since
    const last = seen(run).filter((event) => event.what === "start" && event.pid).at(-1)?.pid;
    if (last !== undefined && !gone(last)) try { process.kill(last, "SIGKILL"); } catch {}
    if (last !== undefined) await until(() => gone(last), "the run's server to exit");
    // Windows keeps a folder busy for a moment after the last process that ran in it has gone
    await until(() => {
      try { rmSync(run.dir, { recursive: true, force: true }); return true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "EBUSY" || (error as NodeJS.ErrnoException).code === "EPERM") return false; throw error; }
    }, `the removal of ${run.dir}`);
  }
}, LIMIT_MS * 3);

// On Windows a process that ends resets its connections, and the launcher loses what it had not read by then: it looks
// for a new connection only every 50 ms, while a server that refuses its start is done within a few.
describe("a server that refuses to start", () => {
  const REASON = "Ovis needs a newer herdr-core.";
  async function refusal(launcherCloses: boolean): Promise<{ code: number; said: unknown[]; waited: number }> {
    let read = "";
    const channel = createServer({ allowHalfOpen: true }, (socket) => {
      socket.setEncoding("utf8").on("data", (chunk: string) => { read += chunk; }).on("error", () => {});
      if (launcherCloses) socket.on("end", () => socket.end());
    });
    await new Promise<void>((resolve) => channel.listen(0, "127.0.0.1", resolve));
    try {
      const script = `const { tellLauncher } = await import(${JSON.stringify(join(import.meta.dir, "../../platform/start-refusal.ts"))});
        const since = performance.now(); await tellLauncher(${JSON.stringify(REASON)}); console.log(performance.now() - since); process.exit(1);`;
      const server = Bun.spawn([process.execPath, "-e", script], { stdin: "ignore", stdout: "pipe", stderr: "inherit",
        env: { ...process.env, OVIS_LAUNCHER_CHANNEL: `127.0.0.1:${(channel.address() as AddressInfo).port}`, OVIS_LAUNCHER_TOKEN: "token" } });
      const waited = Number(await new Response(server.stdout).text());
      const code = await server.exited;
      return { code, said: read.split("\n").filter(Boolean).map((line) => JSON.parse(line) as unknown), waited };
    } finally { channel.close(); }
  }
  const said = [{ type: "hello", token: "token" }, { type: "start-refused", reason: REASON }];

  it("ends once its launcher has read why and closed its side", async () => {
    const { waited, ...rest } = await refusal(true);
    expect(rest).toEqual({ code: 1, said });
    expect(waited).toBeLessThan(1_000);
  }, LIMIT_MS);

  it("gives a launcher that never closes its side a second to read why, and then ends", async () => {
    const { waited, ...rest } = await refusal(false);
    expect(rest).toEqual({ code: 1, said });
    expect(waited).toBeGreaterThanOrEqual(990);
  }, LIMIT_MS);
});

describe.skipIf(LAUNCHER === null)("ovis-launcher", () => {
  it("answers its identity probe as the installers check it", () => {
    const probe = Bun.spawnSync([LAUNCHER!], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
    expect(probe.exitCode).toBe(2);
    expect(probe.stderr.toString()).toStartWith("Usage: ovis-launcher ");
  });

  it.skipIf(process.platform === "win32")("starts the server, accepts it once it answers, and stops it on SIGTERM", async () => {
    const run = await launch();
    const first = await accepted(run);
    expect(first.cwd).toBe(run.source);
    run.launcher.kill("SIGTERM");
    expect(await Promise.race([run.launcher.exited, Bun.sleep(LIMIT_MS).then(() => "late")])).toBe(0);
    expect(seen(run).some((event) => event.what === "sigterm" && event.boot === first.boot)).toBe(true);
  }, LIMIT_MS * 2);

  it("starts the server again after it crashes", async () => {
    const run = await launch();
    const first = await accepted(run);
    await fetch(`http://127.0.0.1:${run.port}/crash`);
    const second = await acceptedAfter(run, first.boot!);
    expect(second.pid).not.toBe(first.pid);
    expect((await fetch(`http://127.0.0.1:${run.port}/api/health`)).status).toBe(200);
  }, LIMIT_MS * 2);

  it("restarts on a runtime switch, and puts the runtime back when the new start fails", async () => {
    const run = await launch();
    const first = await accepted(run);
    await send(run, { type: "runtime-restart", id: "known" });
    const second = await acceptedAfter(run, first.boot!);
    writeFileSync(join(run.source, "fail-once"), "");
    await send(run, { type: "runtime-restart", id: "known" });
    const third = await acceptedAfter(run, second.boot!);
    const order = seen(run).map((event) => event.what);
    expect(order.indexOf("start-failed")).toBeGreaterThan(-1);
    expect(order.indexOf("restored:known")).toBeGreaterThan(order.indexOf("start-failed"));
    expect(third.cwd).toBe(run.source);
  }, LIMIT_MS * 2);

  it("still hears its server after a quiet spell longer than the hello's read timeout", async () => {
    const run = await launch();
    const first = await accepted(run);
    // the launcher gives a server 5 s to say hello on its channel (crates/ovis-launcher HELLO_WITHIN): quiet past that,
    // the launcher must neither stop nor drop the channel, as it did on Windows before a runtime switch got lost
    expect(await Promise.race([run.launcher.exited.then(() => "exited"), Bun.sleep(6_500).then(() => "quiet")])).toBe("quiet");
    await send(run, { type: "runtime-restart", id: "known" });
    const second = await acceptedAfter(run, first.boot!);
    expect(second.pid).not.toBe(first.pid);
  }, LIMIT_MS * 2);

  it("runs an update the server built once it answers, and records it", async () => {
    const run = await launch();
    const first = await accepted(run);
    const next = join(run.state, "release-next");
    mkdirSync(next);
    const record = { directory: next, revision: REVISION, source_revision: "b".repeat(40), previous_version: "0.1.0", installed_at: "2026-11-30T00:00:00.000Z" };
    await send(run, { type: "activate", release: record });
    const second = await acceptedAfter(run, first.boot!);
    expect(second.cwd).toBe(next);
    // recorded before the new server is accepted: its updater reads current.json as soon as it is
    const told = await until(() => seen(run).find((event) => event.what.startsWith("current:") && event.boot === second.boot), "what the accepted server found");
    expect(JSON.parse(told.what.slice("current:".length))).toEqual(record);
  }, LIMIT_MS * 2);

  it("rolls back an update that does not start, and tells the restored server why", async () => {
    const run = await launch();
    const first = await accepted(run);
    const bad = join(run.state, "release-bad");
    mkdirSync(bad);
    writeFileSync(join(bad, "fail-always"), "");
    await send(run, { type: "activate", release: { directory: bad, revision: REVISION } });
    const restored = await acceptedAfter(run, first.boot!);
    expect(restored.cwd).toBe(run.source);
    expect(restored.notice).toBe("The new bridge failed its startup health check. Ovis's console or log on the PC says why. Previous version restored.");
    expect(seen(run).some((event) => event.what === "start-failed" && event.cwd === bad)).toBe(true);
    expect(JSON.parse(readFileSync(join(run.state, "failed.json"), "utf8"))).toEqual({ revision: REVISION });
    expect(existsSync(join(run.state, "current.json"))).toBe(false);
  }, LIMIT_MS * 2);

  it("tells the restored server the new one's own reason where it refused to start", async () => {
    const run = await launch();
    const first = await accepted(run);
    const bad = join(run.state, "release-refuses");
    mkdirSync(bad);
    // a NUL in the environment would keep the server from before from starting at all
    writeFileSync(join(bad, "refuses"), "Ovis needs herdr-core 0.1.23 or newer.\0 Update herdr-core.");
    await send(run, { type: "activate", release: { directory: bad, revision: REVISION } });
    const restored = await acceptedAfter(run, first.boot!);
    expect(restored.cwd).toBe(run.source);
    expect(restored.notice).toBe("Ovis needs herdr-core 0.1.23 or newer.  Update herdr-core. Previous version restored.");
  }, LIMIT_MS * 2);

  it("rolls back an update it cannot record, as the supervisor did when its commit failed", async () => {
    const run = await launch();
    const first = await accepted(run);
    const next = join(run.state, "release-unrecorded");
    mkdirSync(next);
    // current.json cannot be replaced while a folder holds its name
    mkdirSync(join(run.state, "current.json"));
    await send(run, { type: "activate", release: { directory: next, revision: REVISION } });
    const restored = await acceptedAfter(run, first.boot!);
    expect(restored.cwd).toBe(run.source);
    expect(restored.notice).toContain("current.json could not be written");
    expect(JSON.parse(readFileSync(join(run.state, "failed.json"), "utf8"))).toEqual({ revision: REVISION });
  }, LIMIT_MS * 2);

  it("takes back an update that keeps stopping after it answered, and puts back what recorded the release before it", async () => {
    let saved = "";
    const record = (directory: string) => JSON.stringify({ directory, revision: REVISION });
    const run = await launch({ saved: (state) => {
      saved = join(state, "release-saved");
      mkdirSync(saved);
      writeFileSync(join(state, "current.json"), record(saved));
      return saved;
    } });
    const first = await accepted(run);
    expect(first.cwd).toBe(saved);
    const next = join(run.state, "release-crashing");
    mkdirSync(next);
    writeFileSync(join(next, "crash-soon"), "");
    const revision = "c".repeat(40);
    await send(run, { type: "activate", release: { directory: next, revision } });
    const restored = await until(() => seen(run).find((event) => event.what === "start" && event.cwd === saved && event.boot !== first.boot), "the release from before the update, started again", LIMIT_MS * 2);
    expect(restored.notice).toContain("Previous version restored.");
    // it stopped three times, and was never started past them: the launcher did not give up
    expect(seen(run).filter((event) => event.what === "crashed" && event.cwd === next).length).toBe(3);
    expect(readFileSync(join(run.state, "current.json"), "utf8")).toBe(record(saved));
    expect(JSON.parse(readFileSync(join(run.state, "failed.json"), "utf8"))).toEqual({ revision });
    await accepted(run, restored.boot);
    expect(run.launcher.exitCode).toBeNull();
  }, LIMIT_MS * 4);

  it.skipIf(process.platform === "win32")("runs an installed binary's update from its own folder, points the link at it, and takes it back when it keeps stopping", async () => {
    const run = await launch({ binary: true });
    const home = join(run.dir, "home");
    const first = await accepted(run);
    expect(first.cwd).toBe(join(home, "releases", "a"));
    const good = binaryRelease(home, "b");
    await send(run, { type: "activate", release: { directory: good, revision: "b".repeat(40) } });
    const second = await acceptedAfter(run, first.boot!);
    expect(second.cwd).toBe(good);
    expect(readlinkSync(join(home, "bin"))).toBe(join("releases", "b"));
    // told, while on trial, the release a rollback runs: its downloads keep that one
    expect(first.rollback).toBeNull();
    expect(second.rollback).toBe(join(home, "releases", "a"));
    // an installed binary's update is recorded by its link alone
    expect(existsSync(join(run.state, "current.json"))).toBe(false);
    const bad = binaryRelease(home, "c");
    writeFileSync(join(bad, "crash-soon"), "");
    await send(run, { type: "activate", release: { directory: bad, revision: "c".repeat(40) } });
    const restored = await until(() => seen(run).find((event) => event.what === "start" && event.cwd === good && event.boot !== second.boot), "the release from before the update, started again", LIMIT_MS * 2);
    expect(restored.notice).toContain("Previous version restored.");
    expect(readlinkSync(join(home, "bin"))).toBe(join("releases", "b"));
    expect(JSON.parse(readFileSync(join(run.state, "failed.json"), "utf8"))).toEqual({ revision: "c".repeat(40) });
    // a folder of the state dir is no release of an installed binary
    const stateRelease = join(run.state, "release-x");
    mkdirSync(stateRelease);
    await accepted(run, restored.boot);
    await send(run, { type: "activate", release: { directory: stateRelease, revision: REVISION } });
    await until(() => seen(run).find((event) => event.what === "message:activate-refused" && event.boot === restored.boot), "the refusal");
  }, LIMIT_MS * 4);

  it.skipIf(process.platform === "win32")("points the link back at the release it ran when an update an installer had linked already keeps stopping", async () => {
    const run = await launch({ binary: true });
    const home = join(run.dir, "home");
    const first = await accepted(run);
    const bad = binaryRelease(home, "c");
    writeFileSync(join(bad, "crash-soon"), "");
    // an installer run since the launcher started put c in place: the in-app update to it reuses that folder
    rmSync(join(home, "bin"));
    symlinkSync(join("releases", "c"), join(home, "bin"));
    await send(run, { type: "activate", release: { directory: bad, revision: "c".repeat(40) } });
    await until(() => seen(run).find((event) => event.what === "start" && event.cwd === first.cwd && event.boot !== first.boot), "the release it ran, started again", LIMIT_MS * 2);
    expect(readlinkSync(join(home, "bin"))).toBe(join("releases", "a"));
  }, LIMIT_MS * 4);

  // the notice reaches every admitted device (launcher-updates.ts), so the link's path stays in the launcher's own log
  it.skipIf(process.platform === "win32")("takes back an update whose link another install changed meanwhile, and names no path of the PC for it", async () => {
    const run = await launch({ binary: true });
    const home = join(run.dir, "home");
    const first = await accepted(run);
    const next = binaryRelease(home, "b");
    // the update answers only once the other install has been: what is read then is no longer what the update started from
    writeFileSync(join(next, "never-answers"), "");
    await send(run, { type: "activate", release: { directory: next, revision: REVISION } });
    await until(() => seen(run).find((event) => event.what === "start" && event.cwd === next), "the update's server");
    binaryRelease(home, "c");
    rmSync(join(home, "bin"));
    symlinkSync(join("releases", "c"), join(home, "bin"));
    rmSync(join(next, "never-answers"));
    const restored = await acceptedAfter(run, first.boot!);
    expect(restored.cwd).toBe(first.cwd);
    expect(restored.notice).toBe("Another install changed this Ovis while the update started. Previous version restored.");
    run.launcher.kill("SIGTERM");
    expect(await new Response(run.launcher.stderr).text()).toContain(join(home, "bin"));
  }, LIMIT_MS * 2);

  it.skipIf(process.platform === "win32")("stops at once on SIGTERM while its launch plan is held up", async () => {
    const run = await launch({ env: { TEST_SLOW_PLAN: "1" } });
    // the plan has started (it is a child of the launcher) before the stop is sent
    await until(() => Bun.spawnSync(["pgrep", "-P", String(run.launcher.pid)]).exitCode === 0, "the launch plan");
    const asked = Date.now();
    run.launcher.kill("SIGTERM");
    expect(await Promise.race([run.launcher.exited, Bun.sleep(LIMIT_MS).then(() => "late")])).toBe(0);
    expect(Date.now() - asked).toBeLessThan(5_000);
  }, LIMIT_MS * 2);

  it("refuses an update that is not a release of its state folder, and keeps the server running", async () => {
    const run = await launch();
    const first = await accepted(run);
    const outside = join(run.dir, "release-outside");
    mkdirSync(outside);
    await send(run, { type: "activate", release: { directory: outside, revision: REVISION } });
    await until(() => seen(run).find((event) => event.what === "message:activate-refused" && event.boot === first.boot), "the refusal");
    expect(seen(run).filter((event) => event.what === "start").length).toBe(1);
  }, LIMIT_MS * 2);

  it("starts the source checkout when the saved release does not start, and forgets that release", async () => {
    let saved = "";
    const run = await launch({ saved: (state) => {
      saved = join(state, "release-saved");
      mkdirSync(saved);
      writeFileSync(join(saved, "fail-always"), "");
      writeFileSync(join(state, "current.json"), JSON.stringify({ directory: saved, revision: REVISION }));
      return saved;
    } });
    const started = await accepted(run);
    expect(started.cwd).toBe(run.source);
    expect(seen(run).some((event) => event.what === "start-failed" && event.cwd === saved)).toBe(true);
    expect(existsSync(join(run.state, "current.json"))).toBe(false);
    expect(started.kept).toBeNull();
  }, LIMIT_MS * 2);

  // #6980: herdr restoring its panes on a busy host kept the release's server from answering in 20 s, and the
  // installed update was gone for good
  it("starts the source checkout for this run when the saved release still runs unanswered at the deadline, and keeps that release", async () => {
    let saved = "";
    const record = () => JSON.stringify({ directory: saved, revision: REVISION });
    const run = await launch({ saved: (state) => {
      saved = join(state, "release-saved");
      mkdirSync(saved);
      writeFileSync(join(saved, "never-answers"), "");
      writeFileSync(join(state, "current.json"), record());
      return saved;
    } });
    // the launcher gives the release its 20 s (READY_WITHIN) first
    const started = await accepted(run, undefined, LIMIT_MS * 2);
    expect(started.cwd).toBe(run.source);
    expect(seen(run).some((event) => event.what === "start" && event.cwd === saved)).toBe(true);
    expect(existsSync(join(run.state, "current.json"))).toBe(true);
    expect(readFileSync(join(run.state, "current.json"), "utf8")).toBe(record());
    // told, so that its updater neither takes the release for the one running nor removes its folder
    expect(started.kept).toBe(saved);
    // and so is the checkout's server started again after a crash
    await fetch(`http://127.0.0.1:${run.port}/crash`);
    const again = await acceptedAfter(run, started.boot!);
    expect(again.cwd).toBe(run.source);
    expect(again.kept).toBe(saved);
  }, LIMIT_MS * 4);

  it("stops at the lock when a launcher already runs for this checkout and port", async () => {
    const run = await launch();
    await accepted(run);
    const again = Bun.spawn([LAUNCHER!, process.execPath, join(run.dir, "plan.ts")], { env: run.env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    expect(await again.exited).toBe(1);
    expect(await new Response(again.stderr).text()).toContain("A managed server is already running for this checkout and port.");
  }, LIMIT_MS * 2);

  it("leaves no server behind when the launcher is killed: the server stops when its channel closes", async () => {
    const run = await launch();
    const first = await accepted(run);
    run.launcher.kill("SIGKILL");
    await run.launcher.exited;
    await until(() => seen(run).find((event) => event.what === "disconnect" && event.boot === first.boot), "the server's disconnect");
    await until(() => { try { process.kill(first.pid!, 0); return false; } catch { return true; } }, "the server's exit");
  }, LIMIT_MS * 2);
});
