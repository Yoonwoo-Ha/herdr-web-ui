/**
 * How starved the runner was while the tests ran, read from the job's own cgroup: the CPU throttling of its quota
 * (`cpu.stat`: the share of the scheduler's periods in which the quota ran out) and the time its tasks stalled on
 * memory (`memory.pressure`, else the host's /proc/pressure/memory, which is said to be the host's). The test runners
 * (scripts/ci-tests.ts) take a sample when they start, and the job summary carries what
 * changed over the whole run. A run over INFRA_SUSPECT_PERCENT throttled is `infraSuspect`: the runner, not only the
 * test, may be to blame.
 *
 * The cgroup's folder is found through /proc/self/mountinfo: a cgroup filesystem mounted at P from its root R holds the
 * process's cgroup C at P + (C less R), and only when C is under R (a container sees its own cgroup at its mount's root;
 * a host sees the whole tree). A cgroup no mount reaches is not read, rather than a parent's or the host's in its place;
 * a limit set on an ancestor outside the container's view is not seen either. Each number is null where this host does
 * not tell it (no quota, PSI off, not Linux, a counter that went back), and a number is the difference of two samples
 * only when both came from the same file.
 */
import { appendFileSync, readFileSync } from "node:fs";

export const INFRA_SUSPECT_PERCENT = 5;

export type ReadFile = (path: string) => string | null;

const readText: ReadFile = (path) => {
  try { return readFileSync(path, "utf8"); } catch { return null; }
};

interface Counted<T> {
  readonly source: string;
  readonly value: T;
}

interface CpuStat {
  readonly periods: number;
  readonly throttled: number;
  readonly throttledSeconds: number;
}

interface MemoryPressure {
  readonly someSeconds: number;
  readonly fullSeconds: number | null;
}

export interface CgroupSample {
  readonly at: number;
  readonly cpu: Counted<CpuStat> | null;
  readonly memory: Counted<MemoryPressure> | null;
}

export interface Resources {
  readonly seconds: number;
  readonly throttledPercent: number | null;
  readonly throttledSeconds: number | null;
  readonly memorySomeSeconds: number | null;
  readonly memoryFullSeconds: number | null;
  /** "host" when the memory stalls are the whole host's (/proc/pressure/memory), not the job's cgroup's */
  readonly memoryScope?: "cgroup" | "host" | null;
  readonly infraSuspect: boolean;
}

const fields = (text: string): Map<string, number> =>
  new Map(text.split("\n").flatMap((line) => {
    const [key, value] = line.trim().split(/\s+/);
    return key && value !== undefined && /^\d+$/.test(value) ? [[key, Number(value)] as const] : [];
  }));

interface Mount {
  readonly root: string;
  readonly point: string;
  readonly type: string;
  readonly options: readonly string[];
}

/** /proc/self/mountinfo's cgroup mounts: `id parent dev root point options ... - type source super-options`. */
export function cgroupMounts(mountinfo: string): Mount[] {
  const unescape = (path: string): string => path.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(Number.parseInt(octal, 8)));
  return mountinfo.split("\n").flatMap((line) => {
    const [head, tail] = line.split(" - ");
    const before = head?.split(" ") ?? [];
    const [type, , superOptions] = tail?.split(" ") ?? [];
    if (before.length < 5 || (type !== "cgroup2" && type !== "cgroup")) return [];
    return [{ root: unescape(before[3]!), point: unescape(before[4]!), type, options: (superOptions ?? "").split(",") }];
  });
}

/** Where a mount shows cgroup `path`: its point plus the path below its root, or null when the path is not under it. */
export function folderOf(mount: Mount, path: string): string | null {
  const root = mount.root === "/" ? "" : mount.root.replace(/\/+$/, "");
  if (path !== root && !path.startsWith(`${root}/`)) return null;
  const below = path.slice(root.length).replace(/\/+$/, "");
  return `${mount.point.replace(/\/+$/, "")}${below}` || "/";
}

/**
 * Every folder that shows this process's cgroup, in mountinfo's order: v2's (`0::/path`), and v1's cpu controller's.
 * All of them, not the first: a mount listed earlier may be covered by another, and its folder then holds no counters.
 */
function cgroupFolders(read: ReadFile): { v2: string[]; v1cpu: string[] } {
  const mounts = cgroupMounts(read("/proc/self/mountinfo") ?? "");
  const showing = (type: string, path: string, carries: (mount: Mount) => boolean): string[] =>
    mounts.filter((mount) => mount.type === type && carries(mount)).flatMap((mount) => folderOf(mount, path) ?? []);
  let v2: string[] = [];
  let v1cpu: string[] = [];
  for (const line of (read("/proc/self/cgroup") ?? "").split("\n")) {
    const [id, controllers, ...rest] = line.split(":");
    const path = rest.join(":");
    if (id === "0" && controllers === "") v2 = showing("cgroup2", path, () => true);
    else if (controllers?.split(",").includes("cpu")) v1cpu = showing("cgroup", path, (mount) => mount.options.includes("cpu"));
  }
  return { v2, v1cpu };
}

function cpuStat(read: ReadFile, folders: ReturnType<typeof cgroupFolders>): Counted<CpuStat> | null {
  const candidates = [...folders.v2.map((folder) => [folder, 1e6, "throttled_usec"] as const), ...folders.v1cpu.map((folder) => [folder, 1e9, "throttled_time"] as const)];
  for (const [folder, unit, key] of candidates) {
    const source = `${folder}/cpu.stat`;
    const text = read(source);
    const values = text === null ? null : fields(text);
    if (values?.has("nr_periods")) return { source, value: { periods: values.get("nr_periods")!, throttled: values.get("nr_throttled") ?? 0, throttledSeconds: (values.get(key) ?? 0) / unit } };
  }
  return null;
}

/** PSI's cumulative stall time, `some ... total=<usec>` and `full ... total=<usec>`. */
export function parsePressure(text: string): MemoryPressure | null {
  const total = (kind: string): number | null => {
    const match = new RegExp(`^${kind}\\b.*\\btotal=(\\d+)`, "m").exec(text);
    return match ? Number(match[1]) / 1e6 : null;
  };
  const some = total("some");
  return some === null ? null : { someSeconds: some, fullSeconds: total("full") };
}

const HOST_PRESSURE = "/proc/pressure/memory";

function memoryPressure(read: ReadFile, folders: ReturnType<typeof cgroupFolders>): Counted<MemoryPressure> | null {
  for (const source of [...folders.v2.map((folder) => `${folder}/memory.pressure`), HOST_PRESSURE]) {
    const text = read(source);
    const value = text === null ? null : parsePressure(text);
    if (value !== null) return { source, value };
  }
  return null;
}

export function readSample(read: ReadFile = readText, now = performance.now()): CgroupSample {
  const folders = cgroupFolders(read);
  return { at: now, cpu: cpuStat(read, folders), memory: memoryPressure(read, folders) };
}

const rounded = (value: number, places = 1): number => Math.round(value * 10 ** places) / 10 ** places;
/** a difference of two counters of one file, or null when they came from two files or the counter went back */
const delta = (start: number | null | undefined, end: number | null | undefined): number | null =>
  start == null || end == null || end < start ? null : end - start;

export function resourcesBetween(start: CgroupSample, end: CgroupSample): Resources {
  const cpu = start.cpu && end.cpu && start.cpu.source === end.cpu.source ? { start: start.cpu.value, end: end.cpu.value } : null;
  const periods = delta(cpu?.start.periods, cpu?.end.periods);
  const throttled = delta(cpu?.start.throttled, cpu?.end.throttled);
  const share = periods !== null && throttled !== null && periods > 0 && throttled <= periods ? (100 * throttled) / periods : null;
  const memory = start.memory && end.memory && start.memory.source === end.memory.source ? { start: start.memory.value, end: end.memory.value, source: start.memory.source } : null;
  // the mark follows the share as shown, to two places: a share that rounds to 5.00% (5.004%, say) is not over the line
  const throttledPercent = share === null ? null : rounded(share, 2);
  const throttledSeconds = delta(cpu?.start.throttledSeconds, cpu?.end.throttledSeconds);
  const memorySome = delta(memory?.start.someSeconds, memory?.end.someSeconds);
  const memoryFull = delta(memory?.start.fullSeconds, memory?.end.fullSeconds);
  return {
    seconds: rounded(Math.max(0, end.at - start.at) / 1000),
    throttledPercent,
    throttledSeconds: throttledSeconds === null ? null : rounded(throttledSeconds),
    memorySomeSeconds: memorySome === null ? null : rounded(memorySome, 2),
    memoryFullSeconds: memoryFull === null ? null : rounded(memoryFull, 2),
    memoryScope: memory === null ? null : memory.source === HOST_PRESSURE ? "host" : "cgroup",
    infraSuspect: throttledPercent !== null && throttledPercent > INFRA_SUSPECT_PERCENT,
  };
}

export function resourceClock(read: ReadFile = readText, now: () => number = () => performance.now()): { since: () => Resources } {
  const start = readSample(read, now());
  return { since: () => resourcesBetween(start, readSample(read, now())) };
}

/** The run's line in the log and, best effort, the job summary: a summary that cannot be written changes no result. */
export function reportResources(label: string, resources: Resources, env: Record<string, string | undefined> = process.env, log: (line: string) => void = console.log): void {
  log(`${label}: runner ${resourcesLine(resources)}`);
  const summary = env["GITHUB_STEP_SUMMARY"];
  if (!summary) return;
  try { appendFileSync(summary, `### Runner resources (${label})\n\nFrom the runner's start: ${resourcesLine(resources)}\n`); }
  catch (error) { log(`${label}: the job summary could not be written (${error instanceof Error ? error.message : String(error)})`); }
}

export function resourcesLine(resources: Resources): string {
  const throttle = resources.throttledPercent === null
    ? "CPU throttling not reported (no quota, or no cgroup cpu.stat)"
    : `CPU throttled in ${resources.throttledPercent}% of periods (${resources.throttledSeconds ?? "-"}s)`;
  const memory = resources.memorySomeSeconds === null
    ? "memory pressure not reported (PSI off)"
    : `${resources.memoryScope === "host" ? "the host's " : ""}memory stalls ${resources.memorySomeSeconds}s some, ${resources.memoryFullSeconds ?? "-"}s full`;
  return `${throttle}; ${memory}; over ${resources.seconds}s${resources.infraSuspect ? `; over ${INFRA_SUSPECT_PERCENT}% throttled: infra-suspect` : ""}`;
}
