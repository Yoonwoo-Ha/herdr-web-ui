import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Socket } from "bun";
import { bridgeRegistry, descriptorLive, ensureBridgeRegistry, legacyRegistry, loopbackRelay, registerBridge, RELAY_CLIENT_AHEAD_BYTES, relayTarget, stillChecked, systemTools, type BridgeDescriptor } from "./bridge.ts";
import { homeUnsafe, registryUnsafe, toolMissing } from "./machine-setup.ts";
import { guardLibrary, guardPath, OwnerGuardReleaseFailed } from "../../platform/owner-guard.ts";
import { readProcessBirth } from "../../platform/process-owner.ts";
import { claimStateFolder } from "../../platform/state-folder.ts";

let root = "", path = "";
const earlierBirth = { platform: process.platform, value: process.platform === "linux" ? `${readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()}:1` : process.platform === "darwin" ? "Thu Jan 1 00:00:00 1970" : "1" };
const others: Bun.Subprocess<"pipe", "ignore", "ignore">[] = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bridge-registry-"));
  path = join(root, "bridges", "socket.json");
  mkdirSync(join(root, "bridges"));
});
afterEach(async () => {
  for (const other of others.splice(0)) { await other.stdin.end(); await other.exited; }
  rmSync(root, { recursive: true, force: true });
});

function other() {
  const child = Bun.spawn([process.execPath, "-e", "for await (const _ of console) break;"], { stdin: "pipe", stdout: "ignore", stderr: "ignore", windowsHide: true });
  others.push(child);
  return child;
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** Signal 0 to `pid` is refused (EPERM), as another user's or a protected process refuses it; every other PID is probed for real. */
function refusing(pid: number) {
  const kill = process.kill.bind(process);
  return spyOn(process, "kill").mockImplementation(((target: number, signal?: NodeJS.Signals | number) => {
    if (target === pid) throw Object.assign(new Error(`kill ${target} EPERM`), { code: "EPERM" });
    return kill(target, signal);
  }) as typeof process.kill);
}
function descriptor(fields: Partial<BridgeDescriptor> & { pid: number }): string {
  return JSON.stringify({ port: 1, token: "old-bridge-secret", socket_path: "/old.sock", bridge_protocol: 1, bundle_version: "old", ...fields });
}
const read = () => JSON.parse(readFileSync(path, "utf8")) as BridgeDescriptor;

describe("bridge registration", () => {
  it("registers its PID with a birth and a generation", () => {
    const registration = registerBridge(4242, "new-token", { path });
    expect(registration.registered).toBe(true);
    const registered = read();
    expect(registered).toMatchObject({ port: 4242, token: "new-token", pid: process.pid, birth: { platform: process.platform } });
    expect(registered.generation).toBeString();
    expect(descriptorLive(registered)).toBe(true);
    registration.close();
    expect(existsSync(path)).toBe(false);
    expect(existsSync(guardPath(path))).toBe(true);
  });

  it("replaces a descriptor whose PID another process now holds", () => {
    const reused = other();
    writeFileSync(path, descriptor({ pid: reused.pid, generation: "crashed", birth: earlierBirth }));
    registerBridge(4242, "new-token", { path });
    expect(read()).toMatchObject({ port: 4242, pid: process.pid });
    expect(alive(reused.pid)).toBe(true);
  });

  it("replaces a descriptor whose PID a process it may not signal now holds", () => {
    const reused = other();
    const reading = readProcessBirth(reused.pid);
    if (reading.state !== "identified") throw new Error(`no birth for ${reused.pid}`);
    const refused = refusing(reused.pid);
    try {
      writeFileSync(path, descriptor({ pid: reused.pid, generation: "crashed", birth: earlierBirth }));
      expect(registerBridge(4242, "new-token", { path }).registered).toBe(true);
      expect(read()).toMatchObject({ port: 4242, pid: process.pid });
      // a bridge runs as this user, which may always signal it: outside Windows, a refused probe
      // names someone else's process even under its recorded birth or an older version's PID-only
      // descriptor. On Windows another logon session of this user refuses it too, so the birth decides.
      const windows = process.platform === "win32";
      for (const fields of [{ birth: reading.birth }, {}]) {
        writeFileSync(path, descriptor({ pid: reused.pid, generation: "refused", ...fields }));
        expect(descriptorLive(read())).toBe(windows);
        expect(registerBridge(4243, "next-token", { path }).registered).toBe(!windows);
        expect(read().pid).toBe(windows ? reused.pid : process.pid);
      }
    } finally { refused.mockRestore(); }
    expect(alive(reused.pid)).toBe(true);
  });

  it("keeps a live bridge's descriptor, and an older version's whose PID runs", () => {
    const bridge = other();
    const reading = readProcessBirth(bridge.pid);
    if (reading.state !== "identified") throw new Error(`no birth for ${bridge.pid}`);
    for (const text of [descriptor({ pid: bridge.pid, generation: "live", birth: reading.birth }), descriptor({ pid: bridge.pid })]) {
      writeFileSync(path, text);
      const registration = registerBridge(4242, "new-token", { path });
      expect(registration.registered).toBe(false);
      expect(readFileSync(path, "utf8")).toBe(text);
      registration.close();
      expect(readFileSync(path, "utf8")).toBe(text);
    }
  });

  it("keeps a live bridge's descriptor whose recorded birth is malformed", () => {
    // regression: a missing, numeric or empty birth once read as another process's, and the live
    // bridge's descriptor and credential were overwritten
    const bridge = other();
    for (const birth of [{ platform: process.platform }, { platform: process.platform, value: 7 }, { platform: process.platform, value: "" }, { platform: process.platform, value: "an earlier process" }, null]) {
      const text = descriptor({ pid: bridge.pid, generation: "live", birth: birth as never });
      writeFileSync(path, text);
      const registration = registerBridge(4242, "new-token", { path });
      expect(readFileSync(path, "utf8")).toBe(text);
      expect(descriptorLive(JSON.parse(text))).toBe(true);
      registration.close();
      expect(readFileSync(path, "utf8")).toBe(text);
    }
    expect(alive(bridge.pid)).toBe(true);
  });

  it("refuses a descriptor that changed after it was sampled", () => {
    const reused = other(), bridge = other();
    const reading = readProcessBirth(bridge.pid);
    if (reading.state !== "identified") throw new Error(`no birth for ${bridge.pid}`);
    for (const replacement of [descriptor({ pid: bridge.pid, generation: "won", birth: reading.birth }), descriptor({ pid: reused.pid, generation: "other", birth: earlierBirth })]) {
      writeFileSync(path, descriptor({ pid: reused.pid, generation: "crashed", birth: earlierBirth }));
      const registration = registerBridge(4242, "new-token", { path, sampled() { writeFileSync(path, replacement); } });
      expect(registration.registered).toBe(false);
      expect(readFileSync(path, "utf8")).toBe(replacement);
      registration.close();
      expect(readFileSync(path, "utf8")).toBe(replacement);
    }
    expect(readdirSync(join(root, "bridges")).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("does not remove another generation's descriptor on close", () => {
    const registration = registerBridge(4242, "new-token", { path });
    const later = JSON.stringify({ ...read(), generation: "a later registration" });
    writeFileSync(path, later);
    registration.close();
    expect(readFileSync(path, "utf8")).toBe(later);
  });

  it("fails a registration whose guard was not released, and logs a close that was not clean", () => {
    // one failing native call: the POSIX unlock, or Windows' UnlockFileEx; the real close still runs
    const fail = () => {
      if (process.platform === "win32") guardLibrary.windows = (calls) => ({ ...calls, UnlockFileEx: (...args: Parameters<typeof calls.UnlockFileEx>) => (calls.UnlockFileEx(...args), 0) });
      else guardLibrary.posix = (calls) => ({ ...calls, flock: (fd, operation) => operation === 8 ? -1 : calls.flock(fd, operation) });
    };
    const restore = () => { delete guardLibrary.posix; delete guardLibrary.windows; };
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      fail();
      expect(() => registerBridge(4242, "new-token", { path })).toThrow(OwnerGuardReleaseFailed);
      restore();
      rmSync(path);
      const registration = registerBridge(4242, "new-token", { path });
      fail();
      registration.close();
      expect(String(logged.mock.calls[0]?.[0])).toStartWith(`The bridge descriptor ${path} may have been left in place: ${guardPath(path)} was not released cleanly: unlocking failed`);
      expect(String(logged.mock.calls[0]?.[0])).not.toContain("new-token");
    } finally {
      restore();
      logged.mockRestore();
    }
    registerBridge(4243, "next-token", { path }).close();
  });

  it("fails closed when the guard is unavailable", () => {
    const reused = other();
    const stale = descriptor({ pid: reused.pid, generation: "crashed", birth: earlierBirth });
    writeFileSync(path, stale);
    const original = guardLibrary.path;
    const logged = spyOn(console, "error").mockImplementation(() => {});
    guardLibrary.path = join(root, "missing-libc.so.6");
    let message = "";
    try {
      const registration = registerBridge(4242, "new-token", { path });
      expect(registration.registered).toBe(false);
      registration.close();
      message = String(logged.mock.calls[0]?.[0]);
    } finally {
      guardLibrary.path = original;
      logged.mockRestore();
    }
    expect(readFileSync(path, "utf8")).toBe(stale);
    expect(message).toStartWith(`This bridge was not registered (descriptor ${path}): the file lock could not be loaded`);
    expect(message).not.toContain("old-bridge-secret");
    expect(message).not.toContain("new-token");
  });
});

describe("the bridges' folders", () => {
  const mode = (path: string) => statSync(path).mode & 0o777;
  /** this socket's entry where this app reads it and where older apps read it, as a bridge in `root` writes them */
  const paths = () => ({ path: join(root, "home", ".ovis", "bridges", "socket.json"), legacyPath: join(root, "home", ".config", "herdr-web-ui", "bridges", "socket.json") });

  it("is ~/.ovis/bridges, with the folder older releases used beside it", () => {
    expect(bridgeRegistry()).toBe(join(homedir(), ".ovis", "bridges"));
    if (process.platform !== "win32") expect(legacyRegistry()).toBe(join(homedir(), ".config", "herdr-web-ui", "bridges"));
  });

  it.skipIf(process.platform === "win32")("makes the folder and ~/.ovis the account's own, a wider ~/.ovis that was there before too", () => {
    const ovis = join(root, "home", ".ovis");
    mkdirSync(ovis, { recursive: true, mode: 0o755 });
    chmodSync(join(root, "home"), 0o700);
    chmodSync(ovis, 0o755);
    ensureBridgeRegistry(join(ovis, "bridges"));
    expect([mode(ovis), mode(join(ovis, "bridges"))]).toEqual([0o700, 0o700]);
  });

  it("registers where this app reads it and in full where older apps read it (0600 each), and removes both on close", () => {
    const { path: strict, legacyPath } = paths();
    mkdirSync(dirname(strict), { recursive: true });
    const registration = registerBridge(4242, "new-token", { path: strict, legacyPath });
    expect(registration.registered).toBe(true);
    if (process.platform !== "win32") expect([mode(strict), mode(legacyPath)]).toEqual([0o600, 0o600]);
    expect(readFileSync(legacyPath, "utf8")).toBe(readFileSync(strict, "utf8"));
    expect(JSON.parse(readFileSync(strict, "utf8"))).toMatchObject({ port: 4242, token: "new-token", pid: process.pid });
    registration.close();
    expect([existsSync(strict), existsSync(legacyPath)]).toEqual([false, false]);
  });

  it.skipIf(process.platform === "win32")("refuses a ~/.ovis or bridges folder that is a link, creating nothing where it points", () => {
    const home = join(root, "home"), elsewhere = join(root, "elsewhere");
    mkdirSync(home, { recursive: true, mode: 0o700 });
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(home, ".ovis"));
    expect(() => ensureBridgeRegistry(join(home, ".ovis", "bridges"))).toThrow(registryUnsafe(join(home, ".ovis")));
    expect(readdirSync(elsewhere)).toEqual([]);
    const other = join(root, "home2");
    mkdirSync(join(other, ".ovis"), { recursive: true, mode: 0o700 });
    chmodSync(other, 0o700);
    symlinkSync(elsewhere, join(other, ".ovis", "bridges"));
    expect(() => ensureBridgeRegistry(join(other, ".ovis", "bridges"))).toThrow(registryUnsafe(join(other, ".ovis", "bridges")));
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("holds the home folder and ~/.ovis to the rule the app reads them with, creating nothing below one that fails", () => {
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    chmodSync(home, 0o775);
    expect(() => ensureBridgeRegistry(join(home, ".ovis", "bridges"))).toThrow(homeUnsafe(realpathSync(home)));
    expect(existsSync(join(home, ".ovis"))).toBe(false);
    chmodSync(home, 0o755);
    mkdirSync(join(home, ".ovis"));
    chmodSync(join(home, ".ovis"), 0o770);
    expect(() => ensureBridgeRegistry(join(home, ".ovis", "bridges"))).toThrow(registryUnsafe(join(realpathSync(home), ".ovis")));
    expect(existsSync(join(home, ".ovis", "bridges"))).toBe(false);
  });

  /**
   * A fake root laid out as NixOS lays out its commands (#7044): /bin holds only sh and /usr/bin only env, and `commands`,
   * each a link to this PC's own, are in /run/current-system/sw/bin, reached as there: /run/current-system links to the
   * system in /nix/store (root:nixbld 1775), whose sw links to the folder holding bin. Absolute links where `absolute`, as
   * NixOS makes them, which only the check's own walk follows inside this root; relative ones otherwise, which a shell
   * handed /run/current-system/sw/bin follows inside it too. NixOS itself is not run.
   */
  function nixos(commands: readonly string[], absolute = false) {
    const fake = join(root, absolute ? "nixos-absolute" : "nixos"), store = join(fake, "nix", "store");
    const system = join(store, "a-nixos-system"), bin = join(store, "b-system-path", "bin");
    const dirs = [join(fake, "run"), join(fake, "usr", "bin"), join(fake, "bin"), system, bin];
    for (const dir of dirs) mkdirSync(dir, { recursive: true });
    // as root makes them, whatever this test's umask
    for (const dir of [fake, join(fake, "usr"), join(fake, "nix"), dirname(bin), ...dirs]) chmodSync(dir, 0o755);
    chmodSync(store, 0o1775);
    symlinkSync(absolute ? "/nix/store/a-nixos-system" : "../nix/store/a-nixos-system", join(fake, "run", "current-system"));
    symlinkSync(absolute ? "/nix/store/b-system-path" : "../b-system-path", join(system, "sw"));
    symlinkSync("/bin/sh", join(fake, "bin", "sh"));
    symlinkSync(Bun.which("env")!, join(fake, "usr", "bin", "env"));
    for (const command of commands) symlinkSync(Bun.which(command)!, join(bin, command));
    return { fake, system, bin };
  }
  /** that PC's lstat: every step this test made root's, but `foreign`, another account's */
  const asRoot = (foreign?: string) => (path: string) => {
    const { uid, mode } = lstatSync(path);
    return { uid: path === foreign ? 4242 : uid === process.getuid!() ? 0 : uid, mode };
  };
  /** Bun.spawnSync as on that PC: each folder a PATH names looked up in `fake`, but a folder of this test's own (under `root`) */
  function spawnOn(fake: string) {
    const spawn = Bun.spawnSync.bind(Bun);
    return spyOn(Bun, "spawnSync").mockImplementation(((command: string[], options: { env: Record<string, string> }) =>
      spawn(command, { ...options, env: { ...options.env, PATH: options.env["PATH"]!.split(":").map((dir) => dir.startsWith(root) ? dir : join(fake, dir)).join(":") } })) as unknown as typeof Bun.spawnSync);
  }
  /** the check's PATH once NixOS's folder holds */
  const linked = "/usr/bin:/bin:/run/current-system/sw/bin";
  /** every command the check runs, as it names them when none can be found */
  const everyCommand = process.platform === "darwin" ? "id, stat, awk, ls, mkdir" : "id, stat, awk, mkdir";

  it.skipIf(process.platform === "win32")("finds the system's own commands where NixOS keeps them, through links only root may change", () => {
    const home = join(root, "home"), bridges = join(home, ".ovis", "bridges");
    mkdirSync(home, { mode: 0o700 });
    const { fake } = nixos(["id", "stat", "awk", "ls", "mkdir"]);
    // named by its link path; NixOS's absolute links followed from that PC's own root
    expect([systemTools(fake, asRoot()), systemTools(nixos([], true).fake, asRoot())]).toEqual([linked, linked]);
    const spawned = spawnOn(fake);
    try { ensureBridgeRegistry(bridges, linked); } finally { spawned.mockRestore(); }
    expect([mode(join(home, ".ovis")), mode(bridges)]).toEqual([0o700, 0o700]);
  });

  it.skipIf(process.platform === "win32")("leaves out NixOS's folder when another account could change a step to it, and names the commands it then cannot find", () => {
    const home = join(root, "home"), bridges = join(home, ".ovis", "bridges");
    mkdirSync(home, { mode: 0o700 });
    const { fake, system, bin } = nixos(["id", "stat", "awk", "ls", "mkdir"]);
    const spawned = spawnOn(fake);
    const leftOut = (lstat: ReturnType<typeof asRoot>) => {
      const tools = systemTools(fake, lstat);
      expect(tools).toBe("/usr/bin:/bin");
      expect(() => ensureBridgeRegistry(bridges, tools)).toThrow(toolMissing(everyCommand));
    };
    try {
      // a step others may write; one its group may; the folder itself group-writable, even sticky as /nix/store is
      for (const [step, wider] of [[join(fake, "run"), 0o757], [system, 0o775], [bin, 0o1775]] as const) {
        chmodSync(step, wider);
        leftOut(asRoot());
        chmodSync(step, 0o755);
      }
      // a link on the way, or the folder, another account's
      for (const foreign of [join(fake, "run", "current-system"), join(system, "sw"), bin]) leftOut(asRoot(foreign));
    } finally { spawned.mockRestore(); }
    expect(systemTools(fake, asRoot())).toBe(linked);
  });

  it.skipIf(process.platform === "win32")("says which command it cannot find, never taking one from this server's PATH, and runs unregistered", () => {
    const home = join(root, "home"), bridges = join(home, ".ovis", "bridges"), own = join(root, "own-path");
    mkdirSync(home, { mode: 0o700 });
    mkdirSync(own);
    symlinkSync(Bun.which("stat")!, join(own, "stat"));
    const { fake } = nixos(["id", "awk", "ls", "mkdir"]);
    const tools = systemTools(fake, asRoot());
    let spawned = spawnOn(fake);
    const said = spyOn(console, "error").mockImplementation(() => {});
    const before = process.env["PATH"]!;
    process.env["PATH"] = `${own}:${before}`;
    try {
      expect(() => ensureBridgeRegistry(bridges, tools)).toThrow(toolMissing("stat"));
      expect(existsSync(join(home, ".ovis"))).toBe(false);
      // a server's own registration checks with the PATH systemTools picks on this PC, each folder of it looked up in a
      // root that holds no command, so every command is missing whichever PATH that is
      spawned.mockRestore();
      spawned = spawnOn(join(root, "no-commands"));
      expect(registerBridge(4242, "new-token", { registry: bridges }).registered).toBe(false);
      expect(said).toHaveBeenCalledWith(`This bridge was not registered: ${toolMissing(everyCommand)}`);
    } finally { process.env["PATH"] = before; said.mockRestore(); spawned.mockRestore(); }
  });

  it.skipIf(process.platform === "win32")("tells a home folder others could change as that when only ls or mkdir is missing", () => {
    const home = join(root, "home");
    mkdirSync(home, { mode: 0o700 });
    chmodSync(home, 0o775);
    const { fake } = nixos(["id", "stat", "awk"]);
    const spawned = spawnOn(fake);
    try { expect(() => ensureBridgeRegistry(join(home, ".ovis", "bridges"), systemTools(fake, asRoot()))).toThrow(homeUnsafe(realpathSync(home))); }
    finally { spawned.mockRestore(); }
  });

  it.skipIf(process.platform === "win32")("writes nothing into a bridges folder swapped after its check, the registration's guard included", () => {
    const home = join(root, "home"), bridges = join(home, ".ovis", "bridges");
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const checked = ensureBridgeRegistry(bridges);
    expect(checked.folders.map(({ path: folder }) => folder)).toEqual([home, join(home, ".ovis"), bridges]);
    const swap = () => { renameSync(bridges, `${bridges}-checked`); mkdirSync(bridges, { mode: 0o700 }); };
    swap();
    expect(() => stillChecked(checked)).toThrow(registryUnsafe(bridges));
    rmSync(bridges, { recursive: true });
    renameSync(`${bridges}-checked`, bridges);
    // the same swap between the check and the write, as registerBridge meets it
    const registration = registerBridge(4242, "new-token", { registry: bridges, legacyPath: join(root, "old", "socket.json"), sampled: swap });
    expect(registration.registered).toBe(false);
    expect([readdirSync(bridges), readdirSync(`${bridges}-checked`)]).toEqual([[], []]);
  });

  it.skipIf(process.platform === "win32")("writes each registration through a file of its own, never through a link planted at a temporary name", () => {
    const { path: strict, legacyPath } = paths();
    mkdirSync(dirname(strict), { recursive: true });
    mkdirSync(dirname(legacyPath), { recursive: true });
    const victim = join(root, "victim");
    writeFileSync(victim, "untouched");
    // the temporary names an older writer used, each a link to another file
    symlinkSync(victim, `${strict}.${process.pid}.tmp`);
    symlinkSync(victim, `${legacyPath}.${process.pid}.tmp`);
    const registration = registerBridge(4242, "new-token", { path: strict, legacyPath });
    expect(readFileSync(victim, "utf8")).toBe("untouched");
    expect([lstatSync(strict).isFile(), lstatSync(legacyPath).isFile()]).toEqual([true, true]);
    expect(JSON.parse(readFileSync(strict, "utf8"))).toMatchObject({ token: "new-token" });
    registration.close();
  });

  it("registers in its own folder beside an older bridge still serving this socket from the old folder, leaving that one's entry and process", () => {
    const { path: strict, legacyPath } = paths();
    mkdirSync(dirname(strict), { recursive: true });
    const older = other();
    const reading = readProcessBirth(older.pid);
    if (reading.state !== "identified") throw new Error(`no birth for ${older.pid}`);
    mkdirSync(dirname(legacyPath), { recursive: true });
    const entry = descriptor({ pid: older.pid, birth: reading.birth });
    writeFileSync(legacyPath, entry, { mode: 0o600 });
    const registration = registerBridge(4242, "new-token", { path: strict, legacyPath });
    expect(registration.registered).toBe(true);
    expect(JSON.parse(readFileSync(strict, "utf8"))).toMatchObject({ port: 4242, token: "new-token", pid: process.pid });
    expect([readFileSync(legacyPath, "utf8"), alive(older.pid)]).toEqual([entry, true]);
    registration.close();
    expect(readFileSync(legacyPath, "utf8")).toBe(entry);
  });

  /** the entry of a live older bridge, as one would read it: a process of its own, of the birth it recorded */
  const liveEntry = () => {
    const older = other();
    const reading = readProcessBirth(older.pid);
    if (reading.state !== "identified") throw new Error(`no birth for ${older.pid}`);
    return descriptor({ pid: older.pid, birth: reading.birth });
  };

  it("takes an old entry that is a link for none, replacing the link and leaving what it points to", () => {
    const { path: strict, legacyPath } = paths();
    mkdirSync(dirname(strict), { recursive: true });
    mkdirSync(dirname(legacyPath), { recursive: true });
    // a live bridge's entry, reached only through a link: read through it, it would keep this bridge's entry out
    const victim = join(root, "victim.json");
    const entry = liveEntry();
    writeFileSync(victim, entry);
    symlinkSync(victim, legacyPath);
    const registration = registerBridge(4242, "new-token", { path: strict, legacyPath });
    expect([lstatSync(legacyPath).isFile(), JSON.parse(readFileSync(legacyPath, "utf8")).token, readFileSync(victim, "utf8")]).toEqual([true, "new-token", entry]);
    registration.close();
    expect(existsSync(legacyPath)).toBe(false);
  });

  it("takes an old entry over 16 KiB for none, as the app reads one", () => {
    const { path: strict, legacyPath } = paths();
    mkdirSync(dirname(strict), { recursive: true });
    mkdirSync(dirname(legacyPath), { recursive: true });
    // a live bridge's entry, padded past what is read of one
    writeFileSync(legacyPath, liveEntry() + " ".repeat(16 * 1024), { mode: 0o600 });
    const registration = registerBridge(4242, "new-token", { path: strict, legacyPath });
    expect(JSON.parse(readFileSync(legacyPath, "utf8")).token).toBe("new-token");
    registration.close();
  });

  it.skipIf(process.platform === "win32")("takes an old entry that is a FIFO for none, without waiting on it", async () => {
    const { path: strict, legacyPath } = paths();
    mkdirSync(dirname(strict), { recursive: true });
    mkdirSync(dirname(legacyPath), { recursive: true });
    expect(Bun.spawnSync(["mkfifo", legacyPath]).exitCode).toBe(0);
    // a process of its own: a read that waits on the FIFO would hold this one
    const script = `const { registerBridge } = await import(${JSON.stringify(join(import.meta.dir, "bridge.ts"))});
const r = registerBridge(4242, "new-token", { path: ${JSON.stringify(strict)}, legacyPath: ${JSON.stringify(legacyPath)} });
console.log(JSON.stringify({ registered: r.registered }));
r.close();
process.exit(0);`;
    const run = Bun.spawn([process.execPath, "-e", script], { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 20_000 });
    try {
      const [out] = await Promise.all([new Response(run.stdout).text(), run.exited]);
      expect({ code: run.exitCode, said: out.trim().split("\n").at(-1) }).toEqual({ code: 0, said: JSON.stringify({ registered: true }) });
    } finally {
      run.kill();
      await run.exited;
    }
  }, 30_000);

  it.skipIf(process.platform !== "linux")("keeps a registration made when the hold on the old folder is not let go of cleanly", () => {
    const { path: strict, legacyPath } = paths();
    mkdirSync(dirname(strict), { recursive: true });
    mkdirSync(dirname(legacyPath), { recursive: true });
    // a live older bridge's entry there: this bridge writes none, and lets go of its hold on the folder at once
    writeFileSync(legacyPath, liveEntry(), { mode: 0o600 });
    const held = dirname(dirname(legacyPath));
    const said = spyOn(console, "error").mockImplementation(() => {});
    guardLibrary.posix = (calls) => ({ ...calls, flock: (fd, operation) => {
      let at = "";
      try { at = readlinkSync(`/proc/self/fd/${fd}`); } catch {}
      return operation === 8 && at === held ? -1 : calls.flock(fd, operation);
    } });
    try {
      const registration = registerBridge(4242, "new-token", { path: strict, legacyPath });
      expect(registration.registered).toBe(true);
      expect(said.mock.calls.some((call) => String(call[0]).includes("was not let go of cleanly"))).toBe(true);
      registration.close();
    } finally {
      delete guardLibrary.posix;
      said.mockRestore();
    }
  });

  it.skipIf(process.platform === "win32")("writes and removes the entry for older apps only in the folder held, though the link to it is moved meanwhile", () => {
    const strict = paths().path;
    mkdirSync(dirname(strict), { recursive: true });
    // the state migration's link at the old name, to the server's own state folder, which it holds for its life
    const own = join(root, "own"), elsewhere = join(root, "elsewhere"), link = join(root, "home", ".config", "herdr-web-ui");
    for (const folder of [own, join(elsewhere, "bridges")]) mkdirSync(folder, { recursive: true, mode: 0o700 });
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(own, link);
    const stateHold = claimStateFolder(own, { heldHere: false });
    const legacyPath = join(link, "bridges", "socket.json");
    const moveLink = () => { rmSync(link); symlinkSync(elsewhere, link); };
    try {
      // the link moved to another folder after the hold was checked, before anything is written
      const registration = registerBridge(4242, "new-token", { path: strict, legacyPath, stateHold, sampled: moveLink });
      expect(registration.registered).toBe(true);
      expect(readdirSync(join(elsewhere, "bridges"))).toEqual([]);
      // Linux writes through the folder held; elsewhere the entry is skipped, the folder being no longer the one held
      const written = existsSync(join(own, "bridges", "socket.json"));
      expect(written).toBe(process.platform === "linux");
      registration.close();
      expect([readdirSync(join(elsewhere, "bridges")), existsSync(join(own, "bridges", "socket.json"))]).toEqual([[], false]);
    } finally { stateHold(); }
  });

  it("replaces this socket's stale entry in the old folder with its own", () => {
    const { path: strict, legacyPath } = paths();
    mkdirSync(dirname(legacyPath), { recursive: true });
    writeFileSync(legacyPath, descriptor({ pid: other().pid, generation: "crashed", birth: earlierBirth }), { mode: 0o600 });
    const registration = registerBridge(4242, "new-token", { path: strict, legacyPath });
    expect(JSON.parse(readFileSync(legacyPath, "utf8"))).toMatchObject({ port: 4242, token: "new-token", pid: process.pid });
    registration.close();
  });
});

describe("loopback relay", () => {
  const stops: (() => void | Promise<void>)[] = [];
  afterEach(async () => { for (const stop of stops.splice(0)) await stop(); });
  function relayTo(port: number): number {
    const relay = loopbackRelay("127.0.0.1", port);
    stops.push(() => relay.stop());
    return relay.port;
  }

  it("passes requests, a large answer and a WebSocket through to the server", async () => {
    const big = "x".repeat(8 * 1024 * 1024);
    const server = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch(request, srv) {
        if (new URL(request.url).pathname === "/ws") return srv.upgrade(request) ? undefined : new Response("no", { status: 400 });
        return new Response(new URL(request.url).pathname === "/big" ? big : `${request.method} ${request.headers.get("authorization")}`);
      },
      websocket: { message(ws, message) { ws.send(`echo ${message}`); } },
    });
    stops.push(() => server.stop(true));
    const port = relayTo(server.port!);
    expect(port).not.toBe(server.port);
    expect(await (await fetch(`http://127.0.0.1:${port}/api/bridge`, { headers: { authorization: "Bearer t" } })).text()).toBe("GET Bearer t");
    expect((await (await fetch(`http://127.0.0.1:${port}/big`)).text()).length).toBe(big.length);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const echoed = new Promise<string>((resolve, reject) => { ws.onmessage = (event) => resolve(String(event.data)); ws.onerror = () => reject(new Error("WebSocket failed")); });
    ws.onopen = () => ws.send("hi");
    expect(await echoed).toBe("echo hi");
    ws.close();
  });

  it("makes the server wait for a client that stops reading, then delivers every byte", async () => {
    const size = 64 * 1024 * 1024;
    const piece = 16 * 1024;
    const blocked = Promise.withResolvers<"blocked">();
    const sent = Promise.withResolvers<"sent">();
    const payload = new Uint8Array(size);
    for (let i = 0; i < size; i++) payload[i] = (i ^ (i >>> 13)) & 0xff;
    type Writer = { data: { at: number }; write(chunk: Uint8Array): number; end(): void };
    const pump = (socket: Writer): void => {
      if (socket.data.at === size) { sent.resolve("sent"); socket.end(); return; }
      const want = Math.min(piece, size - socket.data.at);
      const written = Math.max(socket.write(payload.subarray(socket.data.at, socket.data.at + want)), 0);
      socket.data.at += written;
      if (written < want) { blocked.resolve("blocked"); return; }
      setImmediate(() => pump(socket));
    };
    const server = Bun.listen<{ at: number }>({ hostname: "127.0.0.1", port: 0, socket: {
      open(socket) { socket.data = { at: 0 }; pump(socket); },
      drain: pump,
      data() {},
    } });
    stops.push(() => server.stop(true));
    const received = new Uint8Array(size);
    let filled = 0;
    const done = Promise.withResolvers<void>();
    const client = await Bun.connect({ hostname: "127.0.0.1", port: relayTo(server.port), socket: {
      open(socket) { socket.pause(); },
      data(_socket, data) { received.set(data.subarray(0, size - filled), filled); filled += data.byteLength; },
      close() { done.resolve(); },
    } });
    expect(await Promise.race([blocked.promise, sent.promise])).toBe("blocked");
    client.resume();
    await done.promise;
    expect(filled).toBe(size);
    expect(Buffer.compare(received, payload)).toBe(0);
  });

  async function stuckUpstream(total: number): Promise<{ client: Socket; relay: { stop(): void }; written: Promise<void>; clientClosed: Promise<void>; upstreamClosed: Promise<void> }> {
    const upstreamClosed = Promise.withResolvers<void>();
    const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: {
      open(socket) { socket.pause(); },
      data() {},
      close() { upstreamClosed.resolve(); },
    } });
    stops.push(() => server.stop(true));
    const relay = loopbackRelay("127.0.0.1", server.port);
    stops.push(() => relay.stop());
    const written = Promise.withResolvers<void>();
    const clientClosed = Promise.withResolvers<void>();
    const chunk = new Uint8Array(1024 * 1024).fill(3);
    let sent = 0;
    const push = (socket: Socket) => {
      while (sent < total) {
        const want = Math.min(chunk.byteLength, total - sent);
        const accepted = socket.write(chunk.subarray(0, want));
        if (accepted <= 0) return;
        sent += accepted;
        if (accepted < want) return;
      }
      written.resolve();
    };
    const client = await Bun.connect({ hostname: "127.0.0.1", port: relay.port, socket: { open: push, drain: push, data() {}, close() { clientClosed.resolve(); } } });
    return { client, relay, written: written.promise, clientClosed: clientClosed.promise, upstreamClosed: upstreamClosed.promise };
  }

  it("lets go of a server that reads nothing once its client leaves", async () => {
    const { client, written, upstreamClosed } = await stuckUpstream(16 * 1024 * 1024);
    await written;
    client.terminate();
    await upstreamClosed;
  });

  it("lets go of a server that reads nothing when it stops", async () => {
    const { relay, written, upstreamClosed } = await stuckUpstream(16 * 1024 * 1024);
    await written;
    relay.stop();
    await upstreamClosed;
  });

  it("cuts off a client that gets too far ahead of a server that reads nothing", async () => {
    const { clientClosed, upstreamClosed } = await stuckUpstream(RELAY_CLIENT_AHEAD_BYTES + 16 * 1024 * 1024);
    await Promise.all([clientClosed, upstreamClosed]);
  });

  // macOS gives its loopback interface 127.0.0.1 alone
  it.skipIf(process.platform === "darwin")("reaches a server on another loopback address", async () => {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.2", fetch: () => new Response("two") });
    stops.push(() => server.stop(true));
    expect(relayTarget("127.0.0.2")).toBe("127.0.0.2");
    const relay = loopbackRelay("127.0.0.2", server.port!);
    stops.push(() => relay.stop());
    expect(await (await fetch(`http://127.0.0.1:${relay.port}/`)).text()).toBe("two");
  });

  it("closes a connection when nothing listens behind it", async () => {
    const gone = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
    const closed = gone.port;
    gone.stop(true);
    await expect(fetch(`http://127.0.0.1:${relayTo(closed)}/`, { signal: AbortSignal.timeout(5000) })).rejects.toThrow();
  });

  it("relays an IP address that does not answer on 127.0.0.1, and never a host name", () => {
    expect(["127.0.0.2", "100.64.0.7", "::1", "[FD7A:115C:A1E0::7]"].map(relayTarget)).toEqual(["127.0.0.2", "100.64.0.7", "::1", "fd7a:115c:a1e0::7"]);
    // 127.0.0.1 and a wildcard need none; a host name may resolve elsewhere by the next connection
    expect(["127.0.0.1", "0.0.0.0", "::", "[::]", "localhost", "pc.example", "pc.tail1234.ts.net"].map(relayTarget)).toEqual([null, null, null, null, null, null, null]);
  });
});
