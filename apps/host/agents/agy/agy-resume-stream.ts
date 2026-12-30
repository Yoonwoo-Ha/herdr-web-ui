import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { heldPaths } from "./agy-presence.ts";
import { resumedAgyRecord, type ResumeRecord } from "./agy-resume-evidence.ts";

const accepts = new Set(["--resume", "--conversation", "-r"]);
function requested(pid: number, session: string): boolean {
  const args = readFileSync("/proc/" + pid + "/cmdline", "utf8").split("\0").slice(1);
  if (!/^(?:agy|antigravity)$/.test(readFileSync("/proc/" + pid + "/comm", "utf8").trim())) return false;
  let found = false;
  for (const [i, arg] of args.entries()) {
    const [key, value] = arg.split("=", 2);
    if (["--", "-c", "--continue", "--remote-agent", "--print", "-p"].includes(key!)) return false;
    if (!accepts.has(key!)) continue;
    if (found || (value === undefined ? args[i + 1] !== session : arg !== key + "=" + session)) return false;
    found = true;
  }
  return found;
}

// Read only the live CLI's own writer, never the newest file in a profile. AGY duplicates
// its log descriptor. All copies must identify the same regular file at the writer's offset.
function streamFile(pid: number, root: string): string | null {
  const dir = "/proc/" + pid + "/fd";
  const names = readdirSync(dir);
  if (names.length > 4096) return null;
  let writer: string | undefined, path: string | undefined;
  for (const name of names) {
    const fd = join(dir, name);
    let file: string;
    try { file = readlinkSync(fd); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (dirname(file) !== join(root, "log") || !/^cli-\d{8}_\d{6}\.log$/.test(basename(file))) continue;
    const info = readFileSync("/proc/" + pid + "/fdinfo/" + name, "utf8");
    if ((Number.parseInt(/^flags:\s+([0-7]+)/m.exec(info)?.[1] ?? "0", 8) & 3) !== constants.O_WRONLY) continue;
    if ((path && path !== file) || /^pos:\s+(\d+)/m.exec(info)?.[1] !== String(statSync(fd).size)) return null;
    path = file;
    writer = fd;
  }
  return writer ?? null;
}

interface Progress { offset: number; stage: number }
const streams = new Map<string, Progress>();
const MAX_READ = 512 * 1024;

// Accept the initial foreground stream only. In particular /clear leaves the old
// SQLite handle open. Starting a switch invalidates this visit, even on A -> B -> A.
function advance(progress: Progress, lines: string, id: string): boolean {
  for (const line of lines.split("\n")) {
    const event = /^I\d{4} \d\d:\d\d:\d\d\.\d+ +\d+ (common|conversation_manager|server|manager)\.go:\d+\] (.+)$/.exec(line);
    if (!event) continue;
    const [, source, text] = event;
    if (/^(?:Starting new conversation|Stopping conversation stream|Stream goroutine exited for|project: switching to conversation)/.test(text!)) return false;
    if (source === "common" && text!.startsWith("Resuming conversation ")) {
      if (progress.stage !== 0 || text !== "Resuming conversation " + id) return false;
      progress.stage = 1;
    } else if (source === "conversation_manager" && text!.startsWith("Streaming conversation ")) {
      if (progress.stage !== 1 || text !== "Streaming conversation " + id) return false;
      progress.stage = 2;
    } else if (source === "server" && text!.startsWith("Starting conversation update stream for ")) {
      if (progress.stage !== 2 || text !== "Starting conversation update stream for " + id) return false;
      progress.stage = 3;
    } else if (source === "manager" && text!.startsWith("Full redraw completed (RerenderAll) for conversation ")) {
      if (progress.stage < 3 || !text!.startsWith("Full redraw completed (RerenderAll) for conversation " + id + " (")) return false;
      progress.stage = 4;
    }
  }
  return true;
}

function selected(pid: number, started: string, record: ResumeRecord): string | null {
  const writer = streamFile(pid, record.root);
  if (!writer) return null;
  const path = readlinkSync(writer), original = statSync(writer, { bigint: true });
  if (!original.isFile() || original.nlink !== 1n || realpathSync(path) !== path) return null;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const file = fstatSync(fd, { bigint: true });
    if (file.dev !== original.dev || file.ino !== original.ino || !file.isFile()) return null;
    const key = [pid, started, record.session, file.dev, file.ino].join(":");
    const state = streams.get(key) ?? { offset: 0, stage: 0 };
    // Catch up in bounded steps after a restart. Never skip a possible switch.
    const left = Number(file.size) - state.offset;
    if (left < 0) state.stage = -1;
    if (state.stage < 0) return null;
    const length = Math.min(MAX_READ, left);
    const data = Buffer.alloc(length);
    if (length && readSync(fd, data, 0, length, state.offset) !== length) return null;
    const complete = data.lastIndexOf(10) + 1;
    if (length && !complete) return null;
    const info = readFileSync(writer.replace("/fd/", "/fdinfo/"), "utf8");
    if (/^pos:\s+(\d+)/m.exec(info)?.[1] !== String(file.size) || readlinkSync(writer) !== path) return null;
    const now = statSync(writer, { bigint: true });
    if (now.dev !== file.dev || now.ino !== file.ino || now.size !== file.size || now.ctimeNs !== file.ctimeNs) return null;
    if (!advance(state, data.toString("utf8", 0, complete), record.session)) state.stage = -1;
    state.offset += complete;
    if (!streams.has(key) && streams.size >= 128) streams.delete(streams.keys().next().value!);
    streams.set(key, state);
    return complete === left && state.stage === 4 ? key : null;
  } finally { closeSync(fd); }
}

/** The stopped job identifies a candidate, never the destination. Require the
 * foreground CLI's own completed subscription, including while SQLite is idle. */
export async function verifiedAgyResume(pid: number, owned: (pid: number) => Promise<ResumeRecord | null>) {
  if (process.platform !== "linux" || !Number.isSafeInteger(pid) || pid <= 1) return null;
  try {
    const first = await resumedAgyRecord(pid, owned, true);
    if (!first || !requested(pid, first.session) || (await heldPaths(pid))?.length !== 0) return null;
    const db = join(first.root, "conversations", first.session + ".db"), file = lstatSync(db, { bigint: true });
    if (!file.isFile() || file.nlink !== 1n || realpathSync(db) !== db) return null;
    const stream = selected(pid, first.started, first);
    if (!stream) return null;
    const last = await resumedAgyRecord(pid, owned, true);
    if (!last || first.started !== last.started || first.prior !== last.prior || first.path !== last.path ||
      first.ledgerIdentity !== last.ledgerIdentity || (await heldPaths(pid))?.length !== 0) return null;
    const check = lstatSync(db, { bigint: true });
    if (file.dev !== check.dev || file.ino !== check.ino || selected(pid, last.started, last) !== stream) return null;
    return { ...last, resume: [stream, last.prior, file.dev, file.ino, last.ledgerIdentity].join(":") };
  } catch { return null; }
}
