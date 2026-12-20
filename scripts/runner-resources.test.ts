import { describe, expect, it } from "bun:test";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { cgroupMounts, folderOf, parsePressure, readSample, reportResources, resourceClock, resourcesBetween, resourcesLine, resourcesOf, type ReadFile } from "./runner-resources.ts";

const files = (map: Record<string, string>): ReadFile => (path) => map[path] ?? null;
const V2_MOUNT = (root: string) => `30 24 0:26 ${root} /sys/fs/cgroup rw,nosuid shared:4 - cgroup2 cgroup2 rw,nsdelegate\n`;
const cpuStat = (periods: number, throttled: number, throttledUsec = 0) =>
  `usage_usec 9000000\nuser_usec 6000000\nsystem_usec 3000000\nnr_periods ${periods}\nnr_throttled ${throttled}\nthrottled_usec ${throttledUsec}\n`;
const pressure = (someUsec: number, fullUsec: number) =>
  `some avg10=1.50 avg60=0.80 avg300=0.20 total=${someUsec}\nfull avg10=0.40 avg60=0.10 avg300=0.00 total=${fullUsec}\n`;
/** A v2 host or container: the parent folder holds other counters than the process's own, so reading the wrong one shows. */
const v2 = (cgroup: string, mountRoot: string, own: string, stat: string, memory: string | null = null): ReadFile => files({
  "/proc/self/cgroup": `0::${cgroup}\n`,
  "/proc/self/mountinfo": V2_MOUNT(mountRoot),
  "/sys/fs/cgroup/cpu.stat": cpuStat(999_999, 999_999),
  [`${own}/cpu.stat`]: stat,
  ...(memory === null ? {} : { [`${own}/memory.pressure`]: memory }),
});

describe("finding the cgroup's folder", () => {
  it("reads the process's own folder wherever the mount shows it, and nothing when no mount reaches it", () => {
    const own = (cgroup: string, root: string) => readSample(v2(cgroup, root, "/sys/fs/cgroup/x", cpuStat(50, 1)), 0).cpu;
    // the host, which mounts the whole tree
    expect(readSample(v2("/system.slice/runner.service", "/", "/sys/fs/cgroup/system.slice/runner.service", cpuStat(50, 1)), 0).cpu?.value).toEqual({ periods: 50, throttled: 1, throttledSeconds: 0 });
    // a private cgroup namespace: the container's own cgroup is the mount's root, a child of it is below
    expect(readSample(v2("/", "/", "/sys/fs/cgroup", cpuStat(70, 2)), 0).cpu?.value.periods).toBe(70);
    expect(own("/x", "/")?.value.periods).toBe(50);
    // a subtree of the host's mounted as the container's root, the process in a child of it
    expect(own("/system.slice/docker-abc.scope/x", "/system.slice/docker-abc.scope")?.value.periods).toBe(50);
    // a cgroup outside every mount: not read, rather than the mount root's counters in its place
    expect(own("/elsewhere", "/system.slice/docker-abc.scope")).toBeNull();
  });

  it("finds a v1 cpu controller by the mount that carries it, whatever the order of its controllers", () => {
    const read = files({
      "/proc/self/cgroup": "12:memory:/docker/abc\n4:cpuacct,cpu:/docker/abc\n0::/\n",
      "/proc/self/mountinfo": "40 30 0:36 / /sys/fs/cgroup/cpu,cpuacct rw - cgroup cgroup rw,cpuacct,cpu\n41 30 0:37 / /sys/fs/cgroup/memory rw - cgroup cgroup rw,memory\n",
      "/sys/fs/cgroup/cpu,cpuacct/docker/abc/cpu.stat": "nr_periods 40\nnr_throttled 4\nthrottled_time 4000000000\n",
    });
    expect(readSample(read, 0).cpu).toEqual({ source: "/sys/fs/cgroup/cpu,cpuacct/docker/abc/cpu.stat", value: { periods: 40, throttled: 4, throttledSeconds: 4 } });
  });

  it("goes on to a later mount when an earlier one that shows the cgroup holds no counters (a covered alias)", () => {
    const read = files({
      "/proc/self/cgroup": "0::/job\n",
      "/proc/self/mountinfo": "29 24 0:26 / /mnt/alias rw - cgroup2 cgroup2 rw\n30 24 0:26 / /sys/fs/cgroup rw - cgroup2 cgroup2 rw\n",
      "/sys/fs/cgroup/job/cpu.stat": cpuStat(80, 8),
      "/sys/fs/cgroup/job/memory.pressure": pressure(3, 0),
      "/proc/pressure/memory": pressure(999, 0),
    });
    const sample = readSample(read, 0);
    expect([sample.cpu?.source, sample.memory?.source]).toEqual(["/sys/fs/cgroup/job/cpu.stat", "/sys/fs/cgroup/job/memory.pressure"]);
  });

  it("reads mountinfo's escaped paths and keeps its cgroup mounts only", () => {
    const mounts = cgroupMounts("1 0 0:1 / / rw - ext4 /dev/sda rw\n30 24 0:26 /a\\040b /sys/fs/cgroup rw - cgroup2 cgroup2 rw\n");
    expect(mounts).toEqual([{ root: "/a b", point: "/sys/fs/cgroup", type: "cgroup2", options: ["rw"] }]);
    expect(folderOf(mounts[0]!, "/a b/c")).toBe("/sys/fs/cgroup/c");
    expect(folderOf(mounts[0]!, "/a b")).toBe("/sys/fs/cgroup");
    expect(folderOf({ ...mounts[0]!, root: "/" }, "/")).toBe("/sys/fs/cgroup");
    expect(folderOf(mounts[0]!, "/a bc")).toBeNull();
  });
});

describe("what changed between two samples", () => {
  const at = (periods: number, throttled: number, throttledUsec: number, some: number, full: number, now: number) =>
    readSample(v2("/job", "/", "/sys/fs/cgroup/job", cpuStat(periods, throttled, throttledUsec), pressure(some, full)), now);

  it("gives the job's throttling and memory stalls, and marks a share over 5% infra-suspect", () => {
    expect(resourcesBetween(at(1000, 10, 500_000, 1_000_000, 200_000, 0), at(3000, 130, 6_500_000, 4_500_000, 1_200_000, 60_000)))
      .toEqual({ seconds: 60, throttledPercent: 6, throttledSeconds: 6, memorySomeSeconds: 3.5, memoryFullSeconds: 1, memoryScope: "cgroup", infraSuspect: true });
  });

  it("judges the share as shown to two places: 126 of 2,500 (5.04%) is over 5%, 125 of 2,500 and 501 of 10,010 (5.005%) are not", () => {
    expect(resourcesBetween(at(0, 0, 0, 0, 0, 0), at(2500, 126, 0, 0, 0, 1000))).toMatchObject({ throttledPercent: 5.04, infraSuspect: true });
    expect(resourcesBetween(at(0, 0, 0, 0, 0, 0), at(2500, 125, 0, 0, 0, 1000))).toMatchObject({ throttledPercent: 5, infraSuspect: false });
    expect(resourcesBetween(at(0, 0, 0, 0, 0, 0), at(10_010, 501, 0, 0, 0, 1000))).toMatchObject({ throttledPercent: 5, infraSuspect: false });
  });

  it("reports nothing for a counter that went back, and no share without periods (no quota)", () => {
    expect(resourcesBetween(at(3000, 50, 0, 9_000_000, 0, 0), at(100, 1, 0, 1_000_000, 0, 1000))).toMatchObject({ throttledPercent: null, memorySomeSeconds: null, infraSuspect: false });
    expect(resourcesBetween(at(0, 0, 0, 0, 0, 0), at(0, 0, 0, 0, 0, 1000)).throttledPercent).toBeNull();
  });

  it("says the stalls are the host's when the cgroup has no PSI file, and subtracts nothing across two files", () => {
    const host = (stall: number) => files({ "/proc/self/cgroup": "0::/job\n", "/proc/self/mountinfo": V2_MOUNT("/"), "/sys/fs/cgroup/job/cpu.stat": cpuStat(0, 0), "/proc/pressure/memory": pressure(stall, 0) });
    const resources = resourcesBetween(readSample(host(0), 0), readSample(host(2_000_000), 1000));
    expect(resources).toMatchObject({ memorySomeSeconds: 2, memoryScope: "host" });
    expect(resourcesLine(resources)).toContain("the host's memory stalls 2s some");
    const cgroupFirst = readSample(v2("/job", "/", "/sys/fs/cgroup/job", cpuStat(0, 0), pressure(0, 0)), 0);
    expect(resourcesBetween(cgroupFirst, readSample(host(2_000_000), 1000))).toMatchObject({ memorySomeSeconds: null, memoryScope: null });
  });

  it("reports nothing where the host tells nothing", () => {
    const none = readSample(files({}), 0);
    expect(resourcesBetween(none, none)).toEqual({ seconds: 0, throttledPercent: null, throttledSeconds: null, memorySomeSeconds: null, memoryFullSeconds: null, memoryScope: null, infraSuspect: false });
  });

  it("measures from the clock it is given, and the first failure keeps the numbers of its moment", () => {
    let now = 0;
    let periods = 100;
    const read: ReadFile = (path) => ({ "/proc/self/cgroup": "0::/\n", "/proc/self/mountinfo": V2_MOUNT("/"), "/sys/fs/cgroup/cpu.stat": cpuStat(periods, periods / 10) } as Record<string, string>)[path] ?? null;
    const clock = resourceClock(read, () => now);
    now = 5_000; periods = 1100;
    const atFailure = clock.since();
    now = 9_000; periods = 5100;
    expect(atFailure).toMatchObject({ seconds: 5, throttledPercent: 10 });
    expect(clock.since()).toMatchObject({ seconds: 9 });
  });
});

describe("numbers read back from a warning", () => {
  const good = { seconds: 60, throttledPercent: 0, throttledSeconds: 0, memorySomeSeconds: 0.4, memoryFullSeconds: null, memoryScope: "host" as const, infraSuspect: true };

  it("keep only possible values, and the suspect mark is worked out from the share, not taken", () => {
    expect(resourcesOf(good)).toEqual({ ...good, infraSuspect: false });
    expect(resourcesOf({ ...good, throttledPercent: 12.5 })?.infraSuspect).toBe(true);
    for (const bad of [{ ...good, throttledPercent: 120 }, { ...good, seconds: -1 }, { ...good, memorySomeSeconds: "1" }, { ...good, throttledSeconds: Number.NaN }, null, "x"]) {
      expect(resourcesOf(bad)).toBeNull();
    }
  });
});

describe("the job summary", () => {
  it("is best effort: one that cannot be written changes nothing but a line in the log", () => withTempDir("runner-resources-", (dir) => {
    const lines: string[] = [];
    reportResources("unit", resourcesBetween(readSample(files({}), 0), readSample(files({}), 0)), { GITHUB_STEP_SUMMARY: dir }, (line) => lines.push(line));
    expect(lines[0]).toStartWith("unit: runner CPU throttling not reported");
    expect(lines[1]).toStartWith("unit: the job summary could not be written");
  }));
});

describe("parsePressure", () => {
  it("reads a PSI file without a full line", () => {
    expect(parsePressure("some avg10=0.00 avg60=0.00 avg300=0.00 total=1500000\n")).toEqual({ someSeconds: 1.5, fullSeconds: null });
  });
});

describe.skipIf(process.platform !== "linux")("on this Linux host", () => {
  it("reads a cpu.stat of a cgroup mount, or none, and does not throw", () => {
    const sample = readSample();
    expect(sample.cpu === null || sample.cpu.source.endsWith("/cpu.stat")).toBe(true);
  });
});
