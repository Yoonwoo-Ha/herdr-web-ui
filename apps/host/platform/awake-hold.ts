/**
 * Keeps this PC from falling asleep by itself. Its screen still goes dark, and whoever sends it to sleep, or closes its lid,
 * does. Which helper does it on which system, and that a helper is let go of as a whole, is adapted from GOAT 2
 * (`goat-si/goat`, MIT), crates/goat2-host-kit/src/keep_awake.rs and keep_awake/power.rs.
 *
 * On Linux it differs from there. A lock of `systemd-inhibit` in mode `block` refuses since systemd 257 also the person who
 * presses Suspend, as it is their own: `block-weak` does not. That one, and any before 257, does not count for a desktop
 * that puts the PC to sleep by itself either, which is told by a helper of its own. And a helper ends with the pipe that Ovis
 * holds, also where Ovis was killed: only that of KDE looks every second whether Ovis is there still, as all of them do there.
 * It gives its program a pipe of its own, and never ends that.
 */
import { dlopen, FFIType, ptr } from "bun:ffi";
import { release as kernelOf } from "node:os";

export interface AwakeHold {
  release(): void;
  /** Over once nothing holds it any more that nobody released. `refused`: the system does not allow it, and would not the next time. */
  readonly ended: Promise<{ refused: boolean }>;
}

const WHO = "Ovis", WHY = "Agents are working";
/** The first systemd whose `block` holds also against the person who took it. */
const STRICT_SYSTEMD = 257;

/** A program that holds it as long as it runs. `mute`: it runs on where the system refused, so that it runs says nothing. */
export interface Holder { command: readonly string[]; mute?: true }

/** What holds it, one beside the other: none of them knows whether another one is enough. `systemd`: its version, null where there is none. */
export function holders(platform: NodeJS.Platform, pid: number, systemd: number | null): Holder[] {
  if (platform === "darwin") return [{ command: ["/usr/bin/caffeinate", "-i", "-w", String(pid)] }];
  if (platform !== "linux") return [];
  return [
    ...systemd === null ? [] : [{ command: ["systemd-inhibit", "--what=sleep", `--who=${WHO}`, `--why=${WHY}`, `--mode=${systemd >= STRICT_SYSTEMD ? "block-weak" : "block"}`, "cat"] }],
    { command: ["gnome-session-inhibit", "--app-id", WHO, "--reason", WHY, "--inhibit", "suspend", "cat"] },
    { command: ["kde-inhibit", "--power", "tail", `--pid=${pid}`, "-f", "/dev/null"], mute: true },
  ];
}

/** Runs them, each with a pipe that ends with Ovis and in a group of its own. One that is not installed, or does not start, is none. */
export function holdBy(all: readonly Holder[]): AwakeHold {
  const children = all.flatMap(({ command, mute }) => {
    if (Bun.which(command[0]!) === null) return [];
    try {
      const child = Bun.spawn([...command], { stdin: "pipe", stdout: "ignore", stderr: "ignore", detached: true });
      child.unref();
      return [{ child, mute }];
    } catch { return []; }
  }), telling = children.filter(({ mute }) => !mute);
  const release = (): void => {
    // with what it runs, which it does not end itself. The group of one that is over may be another one's by now
    for (const { child } of children) if (child.exitCode === null && child.signalCode === null) try { process.kill(-child.pid, "SIGTERM"); } catch { /* it ended just now */ }
  };
  // a mute one is asked where it is the only one. One that was killed says nothing of what the system allows
  const over = Promise.all((telling.length > 0 ? telling : children).map(({ child }) => child.exited.then((code) => code !== 0 && child.signalCode === null)));
  return { release, ended: over.then((refusals) => { release(); return { refused: refusals.every(Boolean) }; }) };
}

const openPower = () => dlopen("kernel32.dll", {
  PowerCreateRequest: { args: [FFIType.ptr], returns: FFIType.u64 },
  PowerSetRequest: { args: [FFIType.u64, FFIType.i32], returns: FFIType.i32 },
  PowerClearRequest: { args: [FFIType.u64, FFIType.i32], returns: FFIType.i32 },
  CloseHandle: { args: [FFIType.u64], returns: FFIType.i32 },
}).symbols;
export type WindowsPowerApi = Pick<ReturnType<typeof openPower>, "PowerCreateRequest" | "PowerSetRequest" | "PowerClearRequest" | "CloseHandle">;
let windowsApi: WindowsPowerApi | undefined;
const INVALID_HANDLE = 0xffff_ffff_ffff_ffffn, SYSTEM_REQUIRED = 1, SIMPLE_STRING = 1;
/** Kept, as Windows reads it at an address that nothing else tells of. */
const REASON = Buffer.from(`${WHO}: ${WHY}\0`, "utf16le");

/** Windows keeps it by a request of this process, which ends with the process, and lists it in `powercfg /requests`. */
export function holdWindows(api: WindowsPowerApi = windowsApi ??= openPower()): AwakeHold {
  // REASON_CONTEXT of 64-bit Windows: its version (0), what is in it, and where the words are
  const context = Buffer.alloc(32);
  context.writeUInt32LE(SIMPLE_STRING, 4);
  context.writeBigUInt64LE(BigInt(ptr(REASON)), 8);
  const request = BigInt(api.PowerCreateRequest(context));
  if (request === INVALID_HANDLE || request === 0n) throw new Error("Windows made no power request");
  if (api.PowerSetRequest(request, SYSTEM_REQUIRED) === 0) { api.CloseHandle(request); throw new Error("Windows did not take the power request"); }
  let held = true;
  return {
    release() {
      if (!held) return;
      held = false;
      api.PowerClearRequest(request, SYSTEM_REQUIRED);
      api.CloseHandle(request);
    },
    ended: new Promise(() => { /* it is this process' own */ }),
  };
}

let systemd: Promise<number | null> | undefined;
/** Asked once: what `systemd-inhibit --version` begins with, `systemd 259 (259.9-0ubuntu0.1)`. */
const systemdVersion = (): Promise<number | null> => systemd ??= (async () => {
  if (Bun.which("systemd-inhibit") === null) return null;
  const said = await new Response(Bun.spawn(["systemd-inhibit", "--version"], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 2_000 }).stdout).text().catch(() => "");
  return Number(/^systemd (\d+)/.exec(said)?.[1] ?? 0);
})();

/** What keeps a PC of this kind awake; null where nothing does. `kernel`: a Linux within Windows (WSL) holds only itself, while Windows puts the PC to sleep. `has`: whether a program is there. */
export function awakeHold(platform: NodeJS.Platform = process.platform, kernel: string = kernelOf(), has = (program: string): boolean => Bun.which(program) !== null): (() => Promise<AwakeHold>) | null {
  if (platform === "win32") return async () => holdWindows();
  if (platform === "darwin") return async () => holdBy(holders(platform, process.pid, null));
  return platform === "linux" && !/microsoft/i.test(kernel) && holders(platform, process.pid, 0).some(({ command }) => has(command[0]!)) ? async () => holdBy(holders(platform, process.pid, await systemdVersion())) : null;
}
