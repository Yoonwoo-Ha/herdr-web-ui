import { describe, expect, it, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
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
