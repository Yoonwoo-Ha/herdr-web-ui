import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { coreFolder, IsolatedCore, isolatedHcEnv, pidAlive, stoppedCleanly } from "../../../scripts/test-hc.ts";

/**
 * The .deb's prerm (before-remove.sh) against a real hc, as root runs it for the user who removed the package with
 * pkexec: getent and runuser are stand-ins that name a scratch account whose home is the test's own and run the user's
 * part in place, with the runtime folder of the test's cores (the account's /run/user is never reached). The app's data
 * folder is `~/.config/Ovis` of that home: its copy of hc, and the hc-session file naming the session it runs on.
 * Runs where OVIS_TEST_HC_BIN names an hc.
 */
const bin = process.env["OVIS_TEST_HC_BIN"];

const SCRIPT = join(import.meta.dir, "before-remove.sh");
/** an account number with no /run/user folder of its own, so the runtime folder is the one runuser's stand-in gives */
const UID = "4000000";
const WAIT_MS = 10_000;
const TEST_MS = 60_000;

interface Account {
  root: string;
  /** the app's data folder (`<userData>`) */
  data: string;
  /** the app's copy of hc there */
  copy: string;
  /** a core's environment on hc session `session` of this account, listening at `socket` (by default that session's own) */
  core(session: string, socket?: string): { root: string; env: Record<string, string> };
  /** where hc puts session `session`'s socket for this account */
  socketOf(session: string): string;
}

/**
 * a scratch account whose app recorded `recorded` as its session (null: no hc-session file), with the app's copy of hc;
 * the record names `endpoint` as where its core listened: by default that session's socket under the account's runtime
 * folder, null for a record from before endpoints
 */
function account(recorded: string | null, copy: "real" | { asked: string } = "real", endpoint?: string | null): Account {
  const { root } = coreFolder();
  const data = join(root, "home", ".config", "Ovis");
  const app = join(data, "bin", "herdr-core");
  mkdirSync(dirname(app), { recursive: true });
  mkdirSync(join(root, "run", "herdr-core"), { recursive: true, mode: 0o700 });
  if (copy === "real") {
    copyFileSync(bin!, app);
    chmodSync(app, 0o755);
  } else executable(app, `#!/bin/sh\necho "$*" >> '${copy.asked}'\nexec '${bin}' "$@"\n`);
  const socketOf = (session: string) => join(root, "run", "herdr-core", `${session}.sock`);
  const recordedAt = endpoint === undefined && recorded !== null ? socketOf(recorded) : endpoint ?? null;
  if (recorded !== null) writeFileSync(join(data, "hc-session"), `${recorded}\n${recordedAt === null ? "" : `${recordedAt}\n`}`);
  return { root, data, copy: app, socketOf, core: (session, socket = socketOf(session)) => ({ root, env: isolatedHcEnv(root, { HC_SESSION: session, HC_SOCKET: socket }) }) };
}

function executable(path: string, text: string): void {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

const askedOf = (path: string): string[] => (existsSync(path) ? readFileSync(path, "utf8").trim().split("\n") : []);

/** `before-remove.sh remove` as dpkg runs it, with the scratch account's stand-ins first on PATH and `extra` in root's environment */
async function removePackage({ root }: Account, extra: Record<string, string> = {}): Promise<{ exit: number; out: string }> {
  const stubs = join(root, "stubs");
  mkdirSync(stubs);
  executable(join(stubs, "getent"), `#!/bin/sh\n[ "$1 $2" = "passwd ${UID}" ] && echo 'ovis-test:x:${UID}:${UID}::${root}/home:/bin/sh'\n`);
  // runuser -u <user> -- env -i <vars> <command>: the command runs here, under the test's runtime folder
  executable(join(stubs, "runuser"), `#!/bin/sh\nwhile [ "$1" != -- ]; do shift; done\nshift\n[ "$1 $2" = "env -i" ] || exit 97\nshift 2\nexec env -i BASH_ENV='${root}/user-init' XDG_RUNTIME_DIR='${root}/run' "$@"\n`);
  const child = Bun.spawn(["bash", SCRIPT, "remove"], { env: { ...extra, PATH: `${stubs}:/usr/bin:/bin`, PKEXEC_UID: UID }, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 30_000 });
  const [out, err, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { exit, out: out + err };
}

/** resolves on `event` of `emitter`, rejects after WAIT_MS */
function next(emitter: NodeJS.EventEmitter, event: string, what: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const signal = AbortSignal.timeout(WAIT_MS);
    signal.addEventListener("abort", () => reject(new Error(`no ${what} within ${WAIT_MS} ms`)));
    emitter.once(event, () => resolve());
  });
}

/**
 * A terminal of `core` whose program holds the write end of a FIFO: the read end's open resolves once it runs, and its
 * end comes when the terminal's programs have all ended, as nothing else writes there.
 */
async function terminalOf(core: IsolatedCore, root: string): Promise<{ ended: Promise<void> }> {
  const fifo = join(root, `terminal-${core.pids[0]}.fifo`);
  expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
  const reader = createReadStream(fifo);
  reader.resume();
  const opened = next(reader, "open", "terminal holding the FIFO");
  const ended = next(reader, "end", "end of the terminal's programs");
  ended.catch(() => {});
  const ran = await core.hc(["run", "--bg", `exec 3>'${fifo}'; exec sleep 300`]);
  expect(ran.exit).toBe(0);
  await opened;
  return { ended };
}

/** the pid that answers on `core`'s socket now: a stopped core would leave status to start a new one, with another pid */
async function answering(core: IsolatedCore): Promise<number> {
  return (JSON.parse((await core.hc(["server", "status", "--json"])).out) as { pid: number }).pid;
}

describe.skipIf(!bin || process.platform !== "linux")("removing the .deb, against a real hc", () => {
  const cores: IsolatedCore[] = [];
  const roots: string[] = [];
  const children: Bun.Subprocess[] = [];

  afterEach(async () => {
    for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    const reports = [];
    for (const core of cores.splice(0)) reports.push(await core.stop());
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
    expect(reports.filter((report) => !stoppedCleanly(report))).toEqual([]);
  });

  async function started(at: { root: string; env: Record<string, string> }, program = bin!): Promise<IsolatedCore> {
    const core = new IsolatedCore(program, at);
    cores.push(core);
    await core.start();
    return core;
  }

  it.each(["ovis", "ost"])("stops the core of the session the app recorded (%s), and the terminals in it end", async (session) => {
    const place = account(session);
    roots.push(place.root);
    const core = await started(place.core(session), place.copy);
    const terminal = await terminalOf(core, place.root);

    const removed = await removePackage(place);

    expect(removed.exit).toBe(0);
    await terminal.ended;
  }, TEST_MS);

  it("stops the app's core where its launch recorded it, under a runtime place of the launch's own, and the terminals in it end", async () => {
    // the launch's hc reached its core somewhere removal would not work the session's socket out (a runtime folder of
    // the launch's own): the record names that place, and the core there serves the session by its own environment
    const place = account("ovis", "real", null);
    roots.push(place.root);
    const at = join(place.root, "own", "ovis.sock");
    mkdirSync(dirname(at), { recursive: true, mode: 0o700 });
    writeFileSync(join(place.data, "hc-session"), `ovis\n${at}\n`);
    const core = await started(place.core("ovis", at), place.copy);
    const terminal = await terminalOf(core, place.root);

    const removed = await removePackage(place);

    expect(removed.exit).toBe(0);
    await terminal.ended;
  }, TEST_MS);

  it("stops nothing where the recorded address goes through a link now, though the app's core was bound there before", async () => {
    const place = account("ovis", "real", null);
    // the other core in a folder of its own: each core's stop removes its folder
    const { root: elsewhere } = coreFolder();
    roots.push(place.root, elsewhere);
    const [first, moved, second] = [join(place.root, "a"), join(place.root, "a-moved"), join(elsewhere, "run", "b")];
    for (const dir of [first, second]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const recorded = join(first, "ovis.sock");
    const own = await started(place.core("ovis", recorded), place.copy);
    writeFileSync(join(place.data, "hc-session"), `ovis\n${recorded}\n`);
    // another session's core elsewhere, then the recorded folder made a link to it: the listener the checks read is
    // still listed at the recorded path, while hc would reach the other core there
    const other = await started({ root: elsewhere, env: isolatedHcEnv(elsewhere, { HC_SESSION: "work", HC_SOCKET: join(second, "ovis.sock") }) });
    renameSync(first, moved);
    symlinkSync(second, first);
    const pids = [own.pids[0], other.pids[0]];

    let removed: { exit: number; out: string };
    // the app's core is stopped by its own path again after
    try { removed = await removePackage(place); } finally { rmSync(first); renameSync(moved, first); }

    expect({ exit: removed.exit, alive: pids.map((pid) => pidAlive(pid!)) }).toEqual({ exit: 0, alive: [true, true] });
    expect(removed.out).toContain("link");
  }, TEST_MS);

  it("leaves another core running when it takes the recorded address after the listener checks", async () => {
    const place = account("ovis");
    const { root } = coreFolder();
    roots.push(place.root, root);
    const own = await started(place.core("ovis"), place.copy);
    const other = await started({ root, env: isolatedHcEnv(root, { HC_SESSION: "work" }) });
    const parked = join(place.root, "original.sock");

    writeFileSync(join(place.data, "bin", "hc-current"), "hc-missing\n");
    const swapSocketOnHcSelection = `head() {
      mv -- '${own.socket}' '${parked}' && ln -s -- '${other.socket}' '${own.socket}' || exit 1
      command head "$@"
    }
`;
    writeFileSync(join(place.root, "user-init"), swapSocketOnHcSelection);
    let removed: { exit: number; out: string };
    try {
      removed = await removePackage(place);
      expect(existsSync(parked)).toBe(true);
    } finally {
      if (existsSync(parked)) {
        rmSync(own.socket, { force: true });
        renameSync(parked, own.socket);
      }
    }

    expect(removed.exit).toBe(0);
    expect(await answering(other)).toBe(other.pids[0]!);
    expect(await answering(own)).toBe(own.pids[0]!);
  }, TEST_MS);

  it("leaves the app's core running with manual instructions when Python is unavailable", async () => {
    const place = account("ovis");
    roots.push(place.root);
    const core = await started(place.core("ovis"), place.copy);
    writeFileSync(join(place.root, "user-init"), "python3() { return 127; }\n");

    const removed = await removePackage(place);

    expect(removed.exit).toBe(0);
    expect(await answering(core)).toBe(core.pids[0]!);
    expect(removed.out).toContain("To stop it yourself");
  }, TEST_MS);

  it("stops nothing while hc's config names a socket of its own, the app's core and that socket's core alike", async () => {
    const place = account("ovis");
    roots.push(place.root);
    const own = await started(place.core("ovis"), place.copy);
    // in a folder of its own: each core's stop removes its folder
    const { root: elsewhere } = coreFolder();
    const named = await started({ root: elsewhere, env: isolatedHcEnv(elsewhere, { HC_SESSION: "work", HC_SOCKET: join(elsewhere, "run", "named.sock") }) });
    mkdirSync(join(place.root, "home", ".config", "herdr-core"), { recursive: true });
    writeFileSync(join(place.root, "home", ".config", "herdr-core", "config.toml"), `socket = "${named.socket}"\n`);
    const pids = [own.pids[0], named.pids[0]];

    const removed = await removePackage(place, { HC_SOCKET: named.socket });

    expect({ exit: removed.exit, alive: pids.map((pid) => pidAlive(pid!)), answering: [await answering(own), await answering(named)] }).toEqual({ exit: 0, alive: [true, true], answering: pids });
  }, TEST_MS);

  it("stops nothing for a record that names no endpoint, as one written before endpoints", async () => {
    const place = account("ovis", "real", null);
    roots.push(place.root);
    const core = await started(place.core("ovis"), place.copy);
    const pid = core.pids[0];

    const removed = await removePackage(place);

    expect({ exit: removed.exit, alive: pidAlive(pid!), answering: await answering(core) }).toEqual({ exit: 0, alive: true, answering: pid });
  }, TEST_MS);

  it("stops nothing where removal works the session's socket out elsewhere than the launch recorded (no /run/user/<uid> then, one now)", async () => {
    // the launch had no runtime folder: its core listened beside its state; removal finds the runtime folder there now,
    // and another core of the same session name listening in it
    const { root } = coreFolder();
    const place = account("ovis", "real", join(root, "home", ".local", "state", "herdr-core", "ovis", "ovis.sock"));
    roots.push(place.root, root);
    const other = await started(place.core("ovis"));
    const pid = other.pids[0];

    const removed = await removePackage(place);

    expect({ exit: removed.exit, alive: pidAlive(pid!), answering: await answering(other) }).toEqual({ exit: 0, alive: true, answering: pid });
  }, TEST_MS);

  it("stops nothing when the core listening at the app's session's address serves another session", async () => {
    const place = account("ovis");
    roots.push(place.root);
    // a core of session `work` that was told to listen where `ovis` would
    const foreign = await started(place.core("work", place.socketOf("ovis")));
    const pid = foreign.pids[0];

    const removed = await removePackage(place);

    expect({ exit: removed.exit, alive: pidAlive(pid!), answering: await answering(foreign) }).toEqual({ exit: 0, alive: true, answering: pid });
  }, TEST_MS);

  it.each([["default", "default"], ["no hc-session file", null]] as const)("stops nothing for an install on %s, even with an ovis core running", async (_, recorded) => {
    const place = account(recorded);
    roots.push(place.root);
    const core = await started(place.core("ovis"), place.copy);
    const pid = core.pids[0];

    const removed = await removePackage(place);

    expect({ exit: removed.exit, alive: pidAlive(pid!), answering: await answering(core) }).toEqual({ exit: 0, alive: true, answering: pid });
  }, TEST_MS);

  it("asks hc nothing, so starts and stops no core, when the app's session has only a stale socket", async () => {
    const asked = join(tmpFolder(), "asked");
    const place = account("ovis", { asked });
    roots.push(place.root);
    const socket = place.socketOf("ovis");
    // a listener on the session's socket, killed so that its socket file stays behind
    const listener = Bun.spawn([process.execPath, "-e", `require("net").createServer().listen(process.argv[1], () => console.log("up"))`, socket], { stdin: "ignore", stdout: "pipe", stderr: "inherit" });
    children.push(listener);
    expect(new TextDecoder().decode((await listener.stdout.getReader().read()).value)).toBe("up\n");
    listener.kill("SIGKILL");
    await listener.exited;

    const removed = await removePackage(place);

    const listening = readFileSync("/proc/net/unix", "latin1").split("\n").some((line) => line.endsWith(` ${socket}`));
    if (listening) {
      const left = new IsolatedCore(bin!, place.core("ovis"));
      await left.adopt();
      cores.push(left);
    }
    expect({ exit: removed.exit, asked: askedOf(asked), socketLeft: existsSync(socket), listening }).toEqual({ exit: 0, asked: [], socketLeft: true, listening: false });
  }, TEST_MS);

  it("stops the listener at a recorded address whose name holds a backslash", async () => {
    const place = account("ovis", "real", null);
    roots.push(place.root);
    // a name awk would read \\t in as a tab if it were handed the path as a -v value
    const folder = join(place.root, "a\\tb");
    mkdirSync(folder, { mode: 0o700 });
    const socket = join(folder, "ovis.sock");
    writeFileSync(join(place.data, "hc-session"), `ovis\n${socket}\n`);
    const core = await started(place.core("ovis", socket), place.copy);
    const terminal = await terminalOf(core, place.root);

    const removed = await removePackage(place);

    expect(removed.exit).toBe(0);
    expect(removed.out).toContain("is stopped");
    await terminal.ended;
  }, TEST_MS);

  it("asks hc nothing when more than one listener is bound at the app's session's address", async () => {
    const asked = join(tmpFolder(), "asked");
    const place = account("ovis", { asked });
    roots.push(place.root);
    const socket = place.socketOf("ovis");
    // each holder would pass on its own: it names the session and that address
    const listen = async (): Promise<void> => {
      const child = Bun.spawn([process.execPath, "-e", `require("net").createServer((client) => {
        require("fs").appendFileSync(process.argv[2], "connected\\n");
        client.end();
      }).listen(process.argv[1], () => console.log("up"))`, socket, asked], {
        env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: join(place.root, "home"), HC_SESSION: "ovis", HC_SOCKET: socket },
        stdin: "ignore", stdout: "pipe", stderr: "inherit",
      });
      children.push(child);
      expect(new TextDecoder().decode((await child.stdout.getReader().read()).value)).toBe("up\n");
    };
    await listen();
    // the first listener's name is unlinked and bound again: both listeners stay listed at that path
    rmSync(socket);
    await listen();

    const removed = await removePackage(place);

    expect({ exit: removed.exit, asked: askedOf(asked) }).toEqual({ exit: 0, asked: [] });
  }, TEST_MS);

  it("asks hc nothing, so starts no core, when nothing is on the app's session", async () => {
    const asked = join(tmpFolder(), "asked");
    const place = account("ovis", { asked });
    roots.push(place.root);

    const removed = await removePackage(place);

    const socketLeft = existsSync(place.socketOf("ovis"));
    // a core the removal started is stopped here, through the helper that proves each pid before it ends it
    if (socketLeft) {
      const left = new IsolatedCore(bin!, place.core("ovis"));
      await left.adopt();
      cores.push(left);
    }
    expect({ exit: removed.exit, asked: askedOf(asked), socketLeft }).toEqual({ exit: 0, asked: [], socketLeft: false });
  }, TEST_MS);

  /** a folder of the test's own outside the account's, for what the logging copy writes */
  function tmpFolder(): string {
    const { root } = coreFolder();
    roots.push(root);
    return root;
  }
});
