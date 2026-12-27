import { describe, expect, it, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { ODD_NAME, procFiles, statLine } from "./linux-process.fake.ts";
import { foregroundStamp, processStartedAt, processStartedAtAsync, processStartIdentity, processStartLowerBound, processStartUpperBound, processStartUpperBoundAsync } from "./process-start.ts";

describe("process start read without holding the event loop", () => {
  it.skipIf(process.platform !== "linux" && process.platform !== "darwin")("reads the same identity the synchronous read gives, with no child process", async () => {
    const child = Bun.spawn([process.execPath, "-e", "await Bun.sleep(5000)"]);
    // a ps here, even an awaited one, is what #1404 removed: the kernel answers on both platforms
    const spawn = spyOn(Bun, "spawn");
    const blocking = spyOn(Bun, "spawnSync");
    try {
      expect(await processStartedAtAsync(child.pid)).toBe(processStartedAt(child.pid));
      expect(await processStartedAtAsync(2147483647)).toBeNull();
      expect(spawn).not.toHaveBeenCalled();
      expect(blocking).not.toHaveBeenCalled();
    } finally {
      spawn.mockRestore();
      blocking.mockRestore();
      child.kill();
    }
  });
});

it.skipIf(process.platform !== "linux")("stamps a running process, and not one that ended and is not reaped, whose start /proc still tells", async () => {
  // the shell becomes a sleep, which never reaps the child it was given. That child ends at the line, sent only once the
  // shell is gone: a background job reads /dev/null unless told otherwise, and one that ends sooner is reaped by the shell.
  const child = Bun.spawn(["bash", "-c", "exec 3<&0; read -r line <&3 & echo $!; exec sleep 30"], { stdin: "pipe", stdout: "pipe" });
  const until = async (file: string, says: string) => {
    const deadline = Date.now() + 5_000;
    while (!readFileSync(file, "utf8").includes(says)) {
      expect(Date.now()).toBeLessThan(deadline);
      await Bun.sleep(10);
    }
  };
  try {
    expect(foregroundStamp(child.pid)).not.toBeNull();
    const { value } = await child.stdout.getReader().read();
    const zombie = Number(new TextDecoder().decode(value));
    await until(`/proc/${child.pid}/comm`, "sleep");
    await child.stdin.write("\n");
    await child.stdin.flush();
    await until(`/proc/${zombie}/stat`, ") Z ");
    expect(processStartIdentity(zombie)).toBeNumber();
    expect(foregroundStamp(zombie)).toBeNull();
  } finally { child.kill(); await child.exited; }
});

describe("process start time", () => {
  it("tells when a running process started, to the second", async () => {
    const child = Bun.spawn([process.execPath, "-e", "await Bun.sleep(5000)"]);
    try {
      const started = processStartedAt(child.pid);
      expect(started).not.toBeNull();
      expect(Math.abs(started! - Date.now())).toBeLessThan(2500);
    } finally { child.kill(); }
  });

  it.skipIf(process.platform !== "linux")("bounds a new Linux process closely enough to identify its first thread", async () => {
    const before = Date.now();
    const child = Bun.spawn([process.execPath, "-e", "await Bun.sleep(5000)"]);
    try {
      const upper = processStartUpperBound(child.pid);
      expect(upper).not.toBeNull();
      expect(upper!).toBeGreaterThanOrEqual(before);
      expect(upper!).toBeLessThanOrEqual(Date.now() + 25);
      expect(processStartUpperBound(2147483647)).toBeNull();
      const awaited = await processStartUpperBoundAsync(child.pid);
      expect(awaited).not.toBeNull();
      expect(awaited!).toBeGreaterThanOrEqual(before);
      expect(awaited!).toBeLessThanOrEqual(Date.now() + 25);
    } finally { child.kill(); }
  });

  it.skipIf(process.platform !== "linux" && process.platform !== "darwin")("bounds a process's start from below, closely enough to take in a thread made as it starts", async () => {
    const before = Date.now();
    const child = Bun.spawn([process.execPath, "-e", "await Bun.sleep(5000)"]);
    const spawned = Date.now();
    try {
      const lower = processStartLowerBound(child.pid);
      expect(lower).not.toBeNull();
      // never after the process started (it started by the time spawn returned) ...
      expect(lower!).toBeLessThanOrEqual(spawned);
      // ... and close: on Linux within btime's whole second and a tick, on macOS the kernel's own start
      expect(lower!).toBeGreaterThanOrEqual(before - (process.platform === "linux" ? 1030 : 5));
      expect(processStartLowerBound(2147483647)).toBeNull();
    } finally { child.kill(); }
  });

  it.skipIf(process.platform !== "linux")("keeps a Linux start the same on every read: it is the process's identity", async () => {
    const child = Bun.spawn([process.execPath, "-e", "await Bun.sleep(5000)"]);
    try {
      const reads = new Set(Array.from({ length: 20 }, () => processStartedAt(child.pid)));
      expect(reads.size).toBe(1);
      expect([...reads][0]).not.toBeNull();
    } finally { child.kill(); }
  });

  it.skipIf(process.platform !== "linux")("bounds a Linux start below both readings: btime's and the uptime's", async () => {
    // btime is whole seconds: processStartedAt may be up to a second early, the bound below it still
    const before = Date.now();
    const child = Bun.spawn([process.execPath, "-e", "await Bun.sleep(5000)"]);
    const spawned = Date.now();
    try {
      const started = processStartedAt(child.pid)!;
      const lower = processStartLowerBound(child.pid)!;
      expect(lower).toBeLessThanOrEqual(started - 10);
      expect(lower).toBeLessThanOrEqual(spawned);
      expect(lower).toBeGreaterThanOrEqual(before - 1030);
    } finally { child.kill(); }
  });
});

describe.skipIf(process.platform !== "linux")("a Linux start from the stat line", () => {
  const PID = 2147483640;
  const STAT = `/proc/${PID}/stat`;
  const boot = { "/proc/stat": "cpu 1 2 3\nbtime 1790000000\n", "/proc/uptime": "100.00 50.00\n" };
  const readings = () => [processStartedAt, processStartIdentity, processStartUpperBound, processStartLowerBound].map((read) => read(PID));

  it("asks when the host started once, and again only where the clock and the uptime say another time", () => {
    // the host started at 1 790 000 000.9 by the clock, and is up for 100 s
    const files = (boot: string | { code: string }) => procFiles({ "/proc/stat": boot, "/proc/uptime": "100.00 50.00\n", [STAT]: statLine() });
    using now = spyOn(Date, "now").mockReturnValue(1_790_000_100_900);
    { using _files = files("btime 1790000000\n"); expect(processStartedAt(PID)).toBe(1_790_000_042_420); }
    // it is not asked for, or this could not tell
    { using _files = files({ code: "EIO" }); expect(processStartedAt(PID)).toBe(1_790_000_042_420); }
    // the clock is set, on or back, by however little: no start is told later than it was
    // the last of them by a part of a tick, which the uptime does not tell
    for (const [set, boot] of [[3_600_000, 1_790_003_600], [-2_900, 1_789_999_998], [-1_000, 1_789_999_999], [1_000, 1_790_000_001], [-895, 1_789_999_999]] as const) {
      now.mockReturnValue(1_790_000_100_900);
      { using _files = files("btime 1790000000\n"); expect(processStartedAt(PID)).toBe(1_790_000_042_420); }
      now.mockReturnValue(1_790_000_100_900 + set);
      { using _files = files(`btime ${boot}\n`); expect([set, processStartedAt(PID)]).toEqual([set, boot * 1000 + 42_420]); }
    }
    // where the uptime cannot be read, the start is told all the same
    { using _files = procFiles({ "/proc/stat": "btime 1790000007\n", "/proc/uptime": { code: "EACCES" }, [STAT]: statLine() }); expect(processStartedAt(PID)).toBe(1_790_000_049_420); }
  });

  it("is read after the last ') ' of a name that holds one", () => {
    using _now = spyOn(Date, "now").mockReturnValue(1_790_000_100_000);
    for (const name of ["codex", ODD_NAME]) {
      using _files = procFiles({ ...boot, [STAT]: statLine({ name }) });
      expect(readings(), name).toEqual([1_790_000_042_420, 4242, 1_790_000_042_430, 1_790_000_042_410]);
      expect(foregroundStamp(PID), name).toBe("4242/34817/7/7");
    }
  });

  it.each([
    ["a process that is gone", { code: "ENOENT" }], ["one that ended during the read", { code: "ESRCH" }],
    ["one that cannot be read", { code: "EACCES" }], ["a line cut short", "7 (codex) S 1 7\n"], ["no stat line", ""],
  ])("is none for %s", (_what, stat) => {
    using _files = procFiles({ ...boot, [STAT]: stat });
    expect(readings()).toEqual([null, null, null, null]);
    expect(foregroundStamp(PID)).toBeNull();
  });

  it("stamps a process with no terminal, and none that ended or stands behind another job", () => {
    const stamp = (line: Parameters<typeof statLine>[0]) => {
      using _files = procFiles({ [STAT]: statLine(line) });
      return foregroundStamp(PID);
    };
    expect(stamp({ tty: 0, front: -1 })).toBe("4242/0/7/-1");
    expect(stamp({ front: 8 })).toBeNull();
    for (const state of ["Z", "X"]) expect(stamp({ state })).toBeNull();
  });
});
