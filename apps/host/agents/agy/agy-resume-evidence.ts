import { lstatSync, opendirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

interface Process {
  pid: number;
  state: string;
  parent: number;
  group: number;
  terminal: number;
  foreground: number;
  started: string;
}

export interface ResumeRecord { root: string; session: string; path: string; ledgerIdentity?: string | null | undefined }
const limit = 128;

function processOf(pid: number): Process {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  const fields = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/);
  const [state, parent, group, , terminal, foreground] = fields;
  const started = fields[19];
  if (!state || !started || !/^\d+$/.test(started)) throw new Error("Missing kernel process identity");
  return { pid, state, parent: Number(parent), group: Number(group), terminal: Number(terminal), foreground: Number(foreground), started };
}

const inFront = (process: Process): boolean => process.terminal !== 0 && process.parent > 1 && process.group === process.foreground
  && !["T", "t", "Z", "X"].includes(process.state);
const same = (one: Process, two: Process): boolean => one.pid === two.pid && one.started === two.started && one.parent === two.parent
  && one.group === two.group && one.terminal === two.terminal && one.foreground === two.foreground;
const stoppedBeside = (active: Process, stopped: Process): boolean => stopped.state === "T" && stopped.parent === active.parent
  && stopped.terminal === active.terminal && stopped.group !== active.group && stopped.foreground === active.group;

function databaseOf(pid: number, path: string): "open" | "closed" | "other" {
  const directory = dirname(path), dir = opendirSync(`/proc/${pid}/fd`);
  let found = false;
  try {
    let count = 0;
    for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
      if (++count > 4096) return "other";
      const descriptor = join(dir.path, entry.name);
      let file: string;
      try { file = readlinkSync(descriptor); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      if (dirname(file) !== directory || !file.endsWith(".db")) continue;
      if (file !== path) return "other";
      const open = statSync(descriptor, { bigint: true }), named = lstatSync(file, { bigint: true });
      if (!named.isFile() || named.dev !== open.dev || named.ino !== open.ino || realpathSync(file) !== file) return "other";
      found = true;
    }
    return found ? "open" : "closed";
  } finally { dir.closeSync(); }
}

/** Only a live foreground job and a suspended AGY job of the very same terminal can establish this read-only claim. */
export type ResumeEvidence = ResumeRecord & { pid: number; started: string; prior: string; closed: boolean };
export async function resumedAgyRecord(pid: number, owned: (pid: number) => Promise<ResumeRecord | null>,
  includeClosed = false): Promise<ResumeEvidence | null> {
  if (process.platform !== "linux") return null;
  try {
    const active = processOf(pid);
    if (!inFront(active)) return null;
    const list = readFileSync(`/proc/${active.parent}/task/${active.parent}/children`, "utf8").trim().split(/\s+/).map(Number);
    if (list.length > limit || !list.includes(pid)) return null;
    let match: { old: Process; record: ResumeRecord; database: string } | undefined;
    for (const candidate of list) {
      if (candidate === pid || !Number.isSafeInteger(candidate) || candidate <= 1) continue;
      let old: Process;
      try {
        if (!/^(?:agy|antigravity)$/.test(readFileSync(`/proc/${candidate}/comm`, "utf8").trim())) continue;
        old = processOf(candidate);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      if (!stoppedBeside(active, old)) continue;
      const record = await owned(candidate);
      if (!record?.ledgerIdentity) continue;
      const database = join(record.root, "conversations", `${record.session}.db`);
      const held = databaseOf(pid, database);
      if (held === "other" || (held === "closed" && !includeClosed)) continue;
      if (match) return null;
      match = { old, record, database };
    }
    if (!match) return null;
    const after = processOf(pid), oldNow = processOf(match.old.pid);
    if (!same(active, after) || !inFront(after) || !same(match.old, oldNow) || !stoppedBeside(after, oldNow)) return null;
    const lock = await owned(oldNow.pid);
    if (!lock || lock.path !== match.record.path || lock.ledgerIdentity !== match.record.ledgerIdentity) return null;
    const held = databaseOf(pid, match.database);
    if (held === "other" || (held === "closed" && !includeClosed)) return null;
    const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    return { ...match.record, pid, started: `${boot}:${active.started}`, prior: `${oldNow.pid}:${oldNow.started}`, closed: held === "closed" };
  } catch { return null; }
}
