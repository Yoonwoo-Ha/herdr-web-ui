/**
 * The older helper's notice against real processes: the stop command it names (bridge-proof.ts leftoverStopCommand), run
 * by a real shell as a person runs it, and that PC's own answer on whether the helper runs, is gone or came back (leftoverNow).
 */
import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseLstart, type ProcessBirth, readProcessBirth } from "../../platform/process-owner.ts";
import { REMOTE_BUNDLE_VERSION } from "../../../../packages/protocol/machines.ts";
import { type LeftoverBridge, leftoverBridge, leftoverNow, leftoverStopCommand } from "./bridge-proof.ts";
import { legacyName } from "./remote-host.ts";
import type { SshConnection } from "./ssh.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

const LONG_AGO: ProcessBirth = { platform: "darwin", value: "Sat Dec 19 07:42:56 2015" };

/** What a page hands over when its text is copied: the notice is drawn with `white-space: nowrap`, which keeps one space of a run of them. */
const asDrawn = (command: string): string => command.replace(/[ \t\r\n]+/g, " ");

const SOCKET = "/home/fixture/.config/herdr/herdr.sock";
/** an older helper's registration, of the bundle `remote-v60` */
const registered = (pid: number, birth?: ProcessBirth) => ({ pid, ...(birth ? { birth } : {}), socket_path: SOCKET, bundle_version: "60", managed_remote: true });

/** a process whose command line is an older bridge's */
async function helper(...args: string[]) {
  const child = Bun.spawn([process.execPath, "-e", 'console.log("up"); setInterval(() => {}, 1000);', ...(args.length ? args : ["/fixture/remote-v60/ovis-server", "remote"])], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  cleanups.push(async () => { child.kill(9); await child.exited; });
  await child.stdout.getReader().read();
  return child;
}
const lstart = (pid: number): string => parseLstart(Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(pid)], { env: { ...process.env, LC_ALL: "C", TZ: "UTC" } }).stdout.toString())!;
const run = (command: string): void => { Bun.spawnSync(["sh", "-c", command], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }); };
const running = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe.skipIf(process.platform === "win32")("the older helper's stop command", () => {
  // a Mac's birth is ps's start time, which Linux's ps writes the same way: the pipeline runs for real on both
  const births: [string, (pid: number) => ProcessBirth][] = [
    ["ps's start time (macOS)", (pid) => ({ platform: "darwin", value: lstart(pid) })],
    ["this PC's own birth", (pid) => { const read = readProcessBirth(pid); if (read.state !== "identified") throw new Error("no birth here"); return read.birth; }],
  ];
  for (const [name, birthOf] of births) {
    it(`stops that helper when copied from the notice, by ${name}`, async () => {
      const child = await helper();
      run(asDrawn(leftoverStopCommand(registered(child.pid, birthOf(child.pid)), "posix")!));
      const ended = await Promise.race([child.exited.then(() => true), Bun.sleep(2_000).then(() => false)]);
      expect(ended).toBe(true);
    });
  }

  it("stops a helper of a release that ran it through Bun (up to 0.5.3), and never the bridge of another version", async () => {
    const old = await helper("/fixture/remote-v60/bin/bun", "/fixture/remote-v60/server/remote-entry.ts");
    const current = await helper(`/fixture/remote-v${REMOTE_BUNDLE_VERSION}/ovis-server`, "remote");
    for (const { pid } of [old, current]) run(asDrawn(leftoverStopCommand(registered(pid, { platform: "darwin", value: lstart(pid) }), "posix")!));
    expect(await Promise.race([old.exited.then(() => true), Bun.sleep(2_000).then(() => false)])).toBe(true);
    expect(running(current.pid)).toBe(true);
  });

  it("offers no command for that PC's own Ovis, which it would never match", () => {
    expect(leftoverStopCommand({ ...registered(4321, LONG_AGO), managed_remote: false }, "posix")).toBeNull();
    expect(leftoverStopCommand({ ...registered(4321, LONG_AGO), bundle_version: "60/*) kill 1;; *" }, "posix")).toBeNull();
  });

  it("leaves a process of another start time, or one that is no Ovis helper, running", async () => {
    // one that sends back what it is sent: an answer after the command ran shows that no signal was on its way
    const echo = (...args: string[]) => {
      const child = Bun.spawn(["sh", "-c", 'while read -r line; do echo "$line"; done', ...args], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
      cleanups.push(async () => { child.kill(9); await child.exited; });
      const reader = child.stdout.getReader();
      return { child, answers: async () => { void child.stdin.write("here\n"); await child.stdin.flush(); return new TextDecoder().decode((await reader.read()).value); } };
    };
    const old = echo("/fixture/remote-v60/ovis-server", "remote"), other = echo();
    expect([await old.answers(), await other.answers()]).toEqual(["here\n", "here\n"]);
    const stop = (pid: number, birth: ProcessBirth) => run(asDrawn(leftoverStopCommand(registered(pid, birth), "posix")!));
    const started = (pid: number): ProcessBirth => ({ platform: "darwin", value: lstart(pid) });
    stop(old.child.pid, LONG_AGO);
    stop(other.child.pid, started(other.child.pid));
    expect([await old.answers(), await other.answers()]).toEqual(["here\n", "here\n"]);
    // the first is one the command stops, by its own start time
    stop(old.child.pid, started(old.child.pid));
    await old.child.exited;
    expect(old.child.signalCode).toBe("SIGTERM");
  });

  it("holds no run of spaces a page would draw as one, on any platform", () => {
    for (const [birth, kind] of [
      [{ platform: "darwin", value: "Sat Dec 5 07:42:56 2026" }, "posix"],
      [{ platform: "linux", value: "1b4e28ba-2fa1-41d2-883f-0016d3cca427:987" }, "posix"],
      [{ platform: "win32", value: "1734000000000" }, "windows"],
    ] as const) {
      const command = leftoverStopCommand(registered(4321, birth), kind)!;
      expect(command).toBe(asDrawn(command));
    }
  });
});

type Entries = Partial<Record<"old" | "own", object | string>> & { oldFolder?: (path: string) => void };
/**
 * A PC whose commands this one's shell runs, with programs of `shims` (name to script) before its own. `entries`: what the
 * folder older releases use, and this app's own, register for SOCKET there; `oldFolder` then changes the older one.
 */
function pcHere(shims: Record<string, string> = {}, entries: Entries = {}): SshConnection {
  const dir = mkdtempSync(join(tmpdir(), "ovis-leftover-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, script] of Object.entries(shims)) { writeFileSync(join(dir, name), `#!/bin/sh\n${script}\n`); chmodSync(join(dir, name), 0o755); }
  for (const [name, folder] of [["old", ".config/herdr-web-ui/bridges"], ["own", ".ovis/bridges"]] as const) {
    const entry = entries[name];
    if (entry === undefined) continue;
    mkdirSync(join(dir, folder), { recursive: true });
    writeFileSync(join(dir, folder, legacyName(SOCKET)), typeof entry === "string" ? entry : JSON.stringify(entry));
  }
  if (entries.oldFolder) { mkdirSync(join(dir, ".config/herdr-web-ui/bridges"), { recursive: true }); entries.oldFolder(join(dir, ".config/herdr-web-ui/bridges")); }
  return { run: async (script: string) => {
    const child = Bun.spawnSync(["sh", "-s"], { stdin: new TextEncoder().encode(`${script}\n`), env: { ...process.env, HOME: dir, PATH: `${dir}:${process.env.PATH}` }, stdout: "pipe", stderr: "pipe" });
    if (child.exitCode !== 0) throw new Error(child.stderr.toString());
    return child.stdout.toString();
  } } as unknown as SshConnection;
}

describe.skipIf(process.platform === "win32")("whether the older helper is gone, asked of its PC", () => {
  const ownBirth = (pid: number): ProcessBirth => { const read = readProcessBirth(pid); if (read.state !== "identified") throw new Error("no birth here"); return read.birth; };
  // a Mac's branch reads ps alone, which Linux's answers the same way: it runs for real there behind another `uname`
  const pcs: [string, Record<string, string>, (pid: number) => ProcessBirth][] = [
    ["this PC", {}, ownBirth],
    ["a Mac", { uname: "echo Darwin" }, (pid) => ({ platform: "darwin", value: lstart(pid) })],
  ];
  for (const [name, shims, birthOf] of pcs) {
    it(`keeps it while it runs and lets it go once it ended, on ${name}`, async () => {
      const child = await helper();
      const known = leftoverBridge(registered(child.pid, birthOf(child.pid)), "posix");
      const unknown = leftoverBridge(registered(child.pid), "posix");
      const pc = pcHere(shims);
      expect([await leftoverNow(pc, known), await leftoverNow(pc, unknown)]).toEqual(["runs", "runs"]);
      // one that recorded no birth is known from here on by the one read at its pid
      expect(unknown.birth?.value).toBe(birthOf(child.pid).value);
      child.kill(9); await child.exited;
      expect([await leftoverNow(pc, known), await leftoverNow(pc, unknown)]).toEqual(["gone", "gone"]);
    });

    it(`lets it go when another process has its pid now, on ${name}`, async () => {
      const child = await helper();
      const birth = birthOf(child.pid);
      const earlier = birth.platform === "linux" ? { ...birth, value: birth.value.replace(/:\d+$/, ":1") } : { ...birth, value: LONG_AGO.value };
      expect(await leftoverNow(pcHere(shims), leftoverBridge(registered(child.pid, earlier), "posix"))).toBe("gone");
    });

    it(`lets it go when it ended and only waits to be reaped, on ${name}`, async () => {
      // the shell becomes a cat, which never reaps the child it was given. That child is ended only once the cat has sent
      // a line back: one that ends while the shell still runs is reaped by the shell.
      const parent = Bun.spawn(["sh", "-c", "sleep 30 & echo $!; exec cat"], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
      cleanups.push(async () => { parent.kill(9); await parent.exited; });
      const said = parent.stdout.getReader();
      const line = async (): Promise<string> => new TextDecoder().decode((await said.read()).value);
      const pid = Number(await line());
      await parent.stdin.write("cat\n");
      await parent.stdin.flush();
      expect(await line()).toBe("cat\n");
      process.kill(pid, "SIGKILL");
      const state = (): string => Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)]).stdout.toString().trim();
      for (let i = 0; i < 100 && !state().startsWith("Z"); i++) await Bun.sleep(20);
      expect(state()).toStartWith("Z");
      expect(await leftoverNow(pcHere(shims), leftoverBridge(registered(pid), "posix"))).toBe("gone");
    });
  }

  for (const [name, shims, birthOf] of pcs) {
    it(`names the one an older Ovis elsewhere started again in its place, on ${name}`, async () => {
      const first = await helper(), again = await helper();
      const was = leftoverBridge(registered(first.pid, birthOf(first.pid)), "posix");
      const entry = { ...registered(again.pid, birthOf(again.pid)), port: 1, token: "a".repeat(64) };
      // while the first runs, the registration says nothing
      expect(await leftoverNow(pcHere(shims, { old: entry }), was)).toBe("runs");
      first.kill(9); await first.exited;
      const now = await leftoverNow(pcHere(shims, { old: entry, own: { pid: 1 } }), was);
      expect(now).toEqual(leftoverBridge(entry, "posix"));
      expect((now as LeftoverBridge).command).toContain(`kill ${again.pid};;`);
      // the same pid again, another start: still a helper that runs
      expect(await leftoverNow(pcHere(shims, { old: entry }), leftoverBridge(registered(again.pid, { ...LONG_AGO, ...(birthOf(again.pid).platform === "linux" ? { platform: "linux", value: "1b4e28ba-2fa1-41d2-883f-0016d3cca427:1" } : {}) }), "posix"))).toEqual(leftoverBridge(entry, "posix"));
      again.kill(9); await again.exited;
      expect(await leftoverNow(pcHere(shims, { old: entry }), now as LeftoverBridge)).toBe("gone");
    });

    it(`takes neither the new bridge's own entry nor one a dead helper left for it, on ${name}`, async () => {
      const first = await helper(), other = await helper();
      const dead = registered(first.pid, birthOf(first.pid)), was = leftoverBridge(dead, "posix");
      first.kill(9); await first.exited;
      const live = registered(other.pid, birthOf(other.pid));
      expect(await leftoverNow(pcHere(shims, { old: { ...live, bridge_key: "key", channel_port: 2 } }), was)).toBe("gone");
      expect(await leftoverNow(pcHere(shims, { old: live, own: live }), was)).toBe("gone");
      expect(await leftoverNow(pcHere(shims, { old: dead }), was)).toBe("gone");
      expect(await leftoverNow(pcHere(shims, { old: { ...live, socket_path: "/other.sock" } }), was)).toBe("gone");
      // one it cannot read proves nothing
      expect(await leftoverNow(pcHere(shims, { old: '{"pid": 12' }), was)).toBe("runs");
    });
  }

  it("keeps it when the old folder could not be looked into, and lets it go when that folder holds no entry", async () => {
    const first = await helper(), again = await helper();
    const was = leftoverBridge(registered(first.pid, ownBirth(first.pid)), "posix"), old = registered(again.pid, ownBirth(again.pid));
    first.kill(9); await first.exited;
    const closed = (path: string) => { chmodSync(path, 0); cleanups.push(() => chmodSync(path, 0o700)); };
    // root looks into a closed folder all the same
    if (process.getuid!() !== 0) expect(await leftoverNow(pcHere({}, { old, oldFolder: closed }), was)).toBe("runs");
    // a link that leads nowhere
    expect(await leftoverNow(pcHere({}, { oldFolder: (path) => { rmSync(path, { recursive: true }); symlinkSync(path, path); } }), was)).toBe("runs");
    expect(await leftoverNow(pcHere({}, { oldFolder: () => {} }), was)).toBe("gone");
    expect(await leftoverNow(pcHere(), was)).toBe("gone");
  });

  it("keeps it when the PC cannot tell: no working ps, no known system, a birth of another platform, no answer", async () => {
    const child = await helper();
    const dead = await helper();
    const mac = leftoverBridge(registered(dead.pid, { platform: "darwin", value: lstart(dead.pid) }), "posix");
    dead.kill(9); await dead.exited;
    expect(await leftoverNow(pcHere({ uname: "echo Darwin", ps: "exit 1" }), mac)).toBe("runs");
    expect(await leftoverNow(pcHere({ uname: "echo Darwin", ps: "exit 127" }), mac)).toBe("runs");
    expect(await leftoverNow(pcHere({ uname: "echo Other" }), mac)).toBe("runs");
    if (process.platform === "linux") expect(await leftoverNow(pcHere(), leftoverBridge(registered(child.pid, LONG_AGO), "posix"))).toBe("runs");
    await expect(leftoverNow(pcHere({ uname: "kill -9 $PPID" }), mac)).rejects.toThrow();
  });

  it("reads a Windows PC's answer: gone only when nothing runs there or another process does", async () => {
    const asks: string[] = [];
    const windows = (said: string) => ({ runPowerShell: async (script: string) => { asks.push(script); return said; } }) as unknown as SshConnection;
    const cim = registered(4321, { platform: "win32", value: "1734000000000" });
    const handle = registered(4321, { platform: "win32", value: "1734000000000", source: "handle" });
    const now = (said: string, of: typeof cim) => leftoverNow(windows(said), leftoverBridge(of, "windows"));
    const whole = (was: string, ...more: string[]) => [was, ...more, "", "new 99", ""].join("\n");
    expect(await now(whole("was none", "absent"), cim)).toBe("gone");
    expect(await now(whole("was none"), cim)).toBe("runs");
    expect(await now(whole("was win32 R 1734000000000"), cim)).toBe("runs");
    expect(await now(whole("was win32 R 1734000009000", "absent"), cim)).toBe("gone");
    // a birth read through the process's handle can be an hour off CIM's (process-owner.ts): within it nothing is proved
    expect(await now(whole("was win32 R 1734003600000"), handle)).toBe("runs");
    expect(await now(whole("was win32 R 1734009000000", "absent"), handle)).toBe("gone");
    expect(await now(whole(""), cim)).toBe("runs");
    expect(await now(whole("was win32 R later"), cim)).toBe("runs");
    // an answer cut short
    expect(await now("was none\n", cim)).toBe("runs");
    const back = registered(5000, { platform: "win32", value: "1734000050000" });
    const body = `BODY C:\\x.json ${Buffer.from(JSON.stringify(back)).toString("base64")}`;
    expect(await now(whole("was none", body, "is 5000 win32 R 1734000050000"), cim)).toEqual(leftoverBridge(back, "windows"));
    // one whose registration has no birth takes the one read there, so a later process at its pid is told from it
    const seen = await now(whole("was none", `BODY C:\\x.json ${Buffer.from(JSON.stringify({ ...back, birth: undefined })).toString("base64")}`, "is 5000 win32 R 1734000050000"), cim) as LeftoverBridge;
    expect([seen.pid, seen.birth?.value, seen.command]).toEqual([5000, "1734000050000", null]);
    expect(await leftoverNow(windows(whole("was win32 R 1734000090000", "absent")), seen)).toBe("gone");
    expect(await now(whole("was none", body, "is 5000 none"), cim)).toBe("gone");
    expect(await now(whole("was none", body), cim)).toBe("runs");
    expect(asks[0]).toContain("At 4321 'was'");
    // as runPowerShell sends it: cmd.exe, where that is the account's shell, takes 8191 characters
    expect(Buffer.from(asks[0]!, "utf16le").toString("base64").length).toBeLessThan(7_800);
  });
});
