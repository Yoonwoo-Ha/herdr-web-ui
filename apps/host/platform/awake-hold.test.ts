import { expect, it } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { awakeHold, holdBy, holders, holdWindows, type WindowsPowerApi } from "./awake-hold.ts";

const until = async (is: () => boolean): Promise<void> => { for (const end = Date.now() + 5_000; !is();) { if (Date.now() > end) throw new Error("It did not come to that"); await Bun.sleep(5); } };
/** Holders of these commands, each of which tells whether it holds. */
const by = (...commands: string[][]): Parameters<typeof holdBy>[0] => commands.map((command) => ({ command }));
const lives = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

it("asks each system by its own helper, and lets a person send the PC to sleep all the same", () => {
  expect(holders("darwin", 123, null)).toEqual([{ command: ["/usr/bin/caffeinate", "-i", "-w", "123"] }]);
  const modes = [259, 257, 255, 0].map((version) => holders("linux", 123, version)[0]!.command.find((word) => word.startsWith("--mode=")));
  // from 257 on `block` holds against its own user too
  expect(modes).toEqual(["--mode=block-weak", "--mode=block-weak", "--mode=block", "--mode=block"]);
  // KDE's runs on where it was refused
  expect(holders("linux", 123, 259).map(({ command, mute }) => [command[0], mute])).toEqual([["systemd-inhibit", undefined], ["gnome-session-inhibit", undefined], ["kde-inhibit", true]]);
  expect(holders("linux", 123, null).map(({ command }) => command[0])).toEqual(["gnome-session-inhibit", "kde-inhibit"]);
  // the screen goes dark: nothing asks for `idle`
  expect(holders("linux", 123, 259).flatMap(({ command }) => command).join(" ")).not.toContain("idle");
  expect([holders("win32", 123, null), awakeHold("aix")]).toEqual([[], null]);
  // what a Linux within Windows holds leaves the PC to Windows
  expect(["7.0.0-43-generic", "5.15.167.4-microsoft-standard-WSL2", "4.4.0-19041-Microsoft"].map((kernel) => awakeHold("linux", kernel, () => true) !== null)).toEqual([true, false, false]);
  // nor does anything where none of the programs is there
  expect([[], ["kde-inhibit"], ["systemd-inhibit"], ["caffeinate"]].map((there) => awakeHold("linux", "7.0.0", (program) => there.includes(program)) !== null)).toEqual([false, true, true, false]);
});

it.skipIf(process.platform === "win32")("holds by a helper until it is released, with all that the helper started", async () => {
  const hold = holdBy(by(["sh", "-c", "cat; exit 0"]));
  expect(await Promise.race([hold.ended, Bun.sleep(100).then(() => "holds")])).toBe("holds");
  hold.release();
  hold.release();
  expect(await hold.ended).toEqual({ refused: false });
});

it.skipIf(process.platform === "win32")("tells a system that refuses from a helper that was killed, and one helper that holds is enough", async () => {
  expect(await holdBy(by(["false"], ["sh", "-c", "exit 3"])).ended).toEqual({ refused: true });
  expect(await holdBy(by(["sh", "-c", "kill -9 $$"], ["false"])).ended).toEqual({ refused: false });
  expect(await holdBy([]).ended).toEqual({ refused: true });
  expect(await holdBy(by(["ovis-no-such-helper"])).ended).toEqual({ refused: true });
  const one = holdBy(by(["false"], ["cat"]));
  expect(await Promise.race([one.ended, Bun.sleep(150).then(() => "holds")])).toBe("holds");
  one.release();
});

it.skipIf(process.platform === "win32")("does not take a helper that runs on where it was refused for one that holds, unless it is the only one, and goes on without one that does not start", async () => {
  const folder = mkdtempSync(join(tmpdir(), "awake-hold-")), noted = join(folder, "pid"), broken = join(folder, "broken"), mute = { command: ["sh", "-c", `echo $$ > ${noted}; exec cat`], mute: true } as const;
  try {
    const pid = async (): Promise<number> => { let pid = 0; await until(() => { try { pid = Number(readFileSync(noted, "utf8")); } catch { /* not yet */ } return pid > 0; }); return pid; };
    const alone = holdBy([mute]), only = await pid();
    expect(await Promise.race([alone.ended, Bun.sleep(100).then(() => "holds")])).toBe("holds");
    alone.release();
    await until(() => !lives(only));
    rmSync(noted);
    // the other one tells that it was refused, and this one is let go of with that
    expect(await holdBy([{ command: ["sh", "-c", `while [ ! -s ${noted} ]; do sleep 0.01; done; exit 1`] }, mute]).ended).toEqual({ refused: true });
    const beside = await pid();
    await until(() => !lives(beside));
    // what a helper leaves behind that is over itself ends as well
    rmSync(noted);
    expect(await holdBy(by(["sh", "-c", `exec 3<&0; cat <&3 & echo $! > ${noted}; exit 1`])).ended).toEqual({ refused: true });
    const left = await pid();
    await until(() => !lives(left));
    // it is there, and what should run it is not
    writeFileSync(broken, "#!/ovis/no/such/interpreter\n");
    chmodSync(broken, 0o755);
    const other = holdBy(by(["cat"], [broken]));
    expect(await Promise.race([other.ended, Bun.sleep(100).then(() => "holds")])).toBe("holds");
    other.release();
    expect(await other.ended).toEqual({ refused: false });
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

// a lock that outlives its server would keep the PC awake for good
it.skipIf(process.platform === "win32")("ends with Ovis, also where that is killed and something it started goes on", async () => {
  const server = Bun.spawn([process.execPath, "-e", `
    const { holdBy } = await import(${JSON.stringify(join(import.meta.dir, "awake-hold.ts"))});
    holdBy([{ command: ["sh", "-c", "echo $$ >&2; exec cat"] }]);
    const other = Bun.spawn(["sleep", "20"], { stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true });
    const helper = Bun.spawnSync(["ps", "-o", "pid=,ppid=,comm=", "-A"]).stdout.toString().split("\\n").map((line) => line.trim().split(/\\s+/)).find(([, parent, name]) => parent === String(process.pid) && name.endsWith("cat"));
    console.log(JSON.stringify({ helper: Number(helper?.[0]), other: other.pid }));
    await Bun.sleep(60_000);
  `], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  const reader = server.stdout.getReader(), { helper, other } = JSON.parse(new TextDecoder().decode((await reader.read()).value)) as { helper: number; other: number };
  try {
    expect([lives(helper), lives(other)]).toEqual([true, true]);
    server.kill("SIGKILL");
    await server.exited;
    await until(() => !lives(helper));
    expect(lives(other)).toBe(true);
  } finally { server.kill("SIGKILL"); try { process.kill(other, "SIGKILL"); } catch { /* it is over */ } }
});

// seen with the real one of KDE 6.6: it gives its program a pipe that it never closes, and ends without it
it.if(process.platform === "linux")("lets go of KDE's helper with the program that it runs, and has both end with an Ovis that was killed", async () => {
  const folder = mkdtempSync(join(tmpdir(), "awake-kde-")), noted = join(folder, "pid"), stand = join(folder, "kde-inhibit");
  const program = async (): Promise<number> => { let pid = 0; await until(() => { try { pid = Number(readFileSync(noted, "utf8")); } catch { /* not yet */ } return pid > 0; }); rmSync(noted); return pid; };
  try {
    expect(Bun.spawnSync(["mkfifo", join(folder, "in")]).success).toBe(true);
    writeFileSync(stand, `#!/bin/sh\nshift\n"$@" <> ${join(folder, "in")} &\necho $! > ${noted}\nwait\n`);
    chmodSync(stand, 0o755);
    const hold = holdBy(holders("linux", process.pid, null).filter(({ mute }) => mute).map(({ command }) => ({ command: [stand, ...command.slice(1)], mute: true }))), ours = await program();
    expect(lives(ours)).toBe(true);
    hold.release();
    await until(() => !lives(ours));
    const server = Bun.spawn([process.execPath, "-e", `const { holdBy, holders } = await import(${JSON.stringify(join(import.meta.dir, "awake-hold.ts"))}); holdBy(holders("linux", process.pid, null).filter(({ mute }) => mute).map(({ command }) => ({ command: [${JSON.stringify(stand)}, ...command.slice(1)], mute: true }))); await Bun.sleep(60_000);`], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    try {
      const theirs = await program();
      expect(lives(theirs)).toBe(true);
      server.kill("SIGKILL");
      await until(() => !lives(theirs));
    } finally { server.kill("SIGKILL"); }
  } finally { rmSync(folder, { recursive: true, force: true }); }
}, 20_000);

const LISTS = ({ win32: ["powercfg", "/requests"], darwin: ["/usr/bin/pmset", "-g", "assertions"] } as Partial<Record<NodeJS.Platform, string[]>>)[process.platform];
const listed = (): { ok: boolean; text: string } => { const { success, stdout } = Bun.spawnSync(LISTS!, { stdin: "ignore", stdout: "pipe", stderr: "ignore" }); return { ok: success, text: stdout.toString() }; };
// Windows says that to an administrator alone, as one is in CI: there it is never left out
it.if(LISTS !== undefined && (process.env["CI"] !== undefined || listed().ok))("is what the system itself lists as Ovis's, until it is released", async () => {
  // a Mac names whom its helper does it for: `asserting on behalf of Process ID 15189`, or `'bun' (pid 15189)`
  const sign = process.platform === "win32" ? /Ovis: Agents are working/ : new RegExp(`(?:Process ID|\\(pid) ${process.pid}\\b`), isListed = (): boolean => sign.test(listed().text);
  expect(isListed()).toBe(false);
  const hold = await awakeHold()!();
  try { await until(isListed); } finally { hold.release(); }
  await until(() => !isListed());
});

it("makes one request of Windows, and clears only what was taken before it closes it", () => {
  const asked: unknown[][] = [];
  const api = (takes: number, handle = 7n): WindowsPowerApi => ({
    PowerCreateRequest(reason: Buffer) { asked.push(["create", reason.readUInt32LE(0), reason.readUInt32LE(4), reason.readBigUInt64LE(8) !== 0n]); return handle; },
    PowerSetRequest: (request: bigint, kind: number) => { asked.push(["set", request, kind]); return takes; }, PowerClearRequest: (request: bigint, kind: number) => { asked.push(["clear", request, kind]); return 1; }, CloseHandle: (request: bigint) => { asked.push(["close", request]); return 1; },
  }) as unknown as WindowsPowerApi;
  const hold = holdWindows(api(1));
  expect(asked.splice(0)).toEqual([["create", 0, 1, true], ["set", 7n, 1]]);
  hold.release();
  hold.release();
  expect(asked.splice(0)).toEqual([["clear", 7n, 1], ["close", 7n]]);
  expect(() => holdWindows(api(0))).toThrow("did not take");
  expect(asked.splice(0)).toEqual([["create", 0, 1, true], ["set", 7n, 1], ["close", 7n]]);
  expect(() => holdWindows(api(1, 0xffff_ffff_ffff_ffffn))).toThrow("made no power request");
  expect(asked.map(([what]) => what)).toEqual(["create"]);
});
