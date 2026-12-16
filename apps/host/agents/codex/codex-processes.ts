/** A pane's Codex processes, and the rollouts they hold open or their own app server runs. */
import { readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import nodePath, { join } from "node:path";
import { processStartIdentity } from "../../platform/process-start.ts";
import type { AgentInfo } from "../../../../packages/protocol/runtime-api.ts";
import { agentGet, HerdrError, paneGet, paneProcessInfo, type ProcessInfo } from "../../herdr/client.ts";
import { kiroCodexProcess, kiroNested, kiroWrapper } from "./kiro-terminal.ts";
import { servedConversations } from "../../approvals/codex.ts";
import { launchFolder } from "../../approvals/codex-server-wire.ts";
import { codexAppServerSocket, type CodexConversationMode, isCodexExecutable, isCodexInterpreter, optionValue } from "./codex-executable.ts";
import { tmuxCodexProcess, tmuxWrapper } from "./tmux-terminal.ts";
import { codexUnixPeer } from "./codex-unix-peer.ts";
import { codexLoopbackPeer, loopbackAddress } from "./codex-loopback-peer.ts";
import { descriptorTargets, sameDescriptors, socketInodes } from "../../platform/unix-peer.ts";
import { recentProcessTable } from "../common/agent-processes.ts";
import { descendantProcesses, windowsProcessStarted, type ProcessRow } from "../../platform/windows-processes.ts";
import { heldThreadIds, WRITER_LOCK } from "./codex-held-threads.ts";
import { localCodexCommand, windowsCodexCommand } from "./codex-resume-argv.ts";
import { ROLLOUT_NAME, codexRolloutPath } from "./codex-rollout-paths.ts";

export interface LinuxProcReader {
  readFile(path: string): string;
  readdir(path: string): string[];
}

const defaultLinuxProc: LinuxProcReader = {
  readFile: (path) => readFileSync(path, "utf8"),
  readdir: (path) => readdirSync(path),
};

interface LinuxProcessStat {
  readonly name: string;
  readonly state: string;
  readonly parent: number;
  readonly group: number;
  readonly session: number;
  readonly tty: number;
  readonly front: number;
  readonly birth: number;
}

const LINUX_JOB_SCAN_LIMIT = 64;

/** Parse /proc/<pid>/stat safely even when comm contains spaces or parentheses. */
function readLinuxStat(pid: number, proc: LinuxProcReader): LinuxProcessStat | null {
  let text: string;
  try { text = proc.readFile(`/proc/${pid}/stat`); } catch { return null; }
  const open = text.indexOf("(");
  const close = text.lastIndexOf(") ");
  if (open < 0 || close <= open) return null;
  const fields = text.slice(close + 2).trimEnd().split(" ");
  if (fields.length <= 19) return null;
  const state = fields[0] ?? "";
  const parent = Number(fields[1]);
  const group = Number(fields[2]);
  const session = Number(fields[3]);
  const tty = Number(fields[4]);
  const front = Number(fields[5]);
  const birth = Number(fields[19]);
  if (state.length !== 1 || ![parent, group, session, tty, front, birth].every(Number.isSafeInteger)) return null;
  return { name: text.slice(open + 1, close), state, parent, group, session, tty, front, birth };
}

function readLinuxCmdline(pid: number, proc: LinuxProcReader): string[] | null {
  let raw: string;
  try { raw = proc.readFile(`/proc/${pid}/cmdline`); } catch { return null; }
  if (raw === "") return null;
  const argv = raw.split("\0");
  if (argv.at(-1) === "") argv.pop();
  return argv.length > 0 && argv[0] !== "" ? argv : null;
}

function readLinuxChildren(pid: number, proc: LinuxProcReader): number[] | null {
  const readOnce = (): number[] => {
    const tasks = proc.readdir(`/proc/${pid}/task`);
    const children: number[] = [];
    for (const task of tasks) {
      const text = proc.readFile(`/proc/${pid}/task/${task}/children`).trim();
      if (!text) continue;
      for (const word of text.split(/\s+/)) {
        const child = Number(word);
        if (Number.isSafeInteger(child) && child > 1) children.push(child);
      }
    }
    return children;
  };
  try { return readOnce(); }
  catch {
    try { return readOnce(); } catch { return null; }
  }
}

function sameLinuxProcess(before: LinuxProcessStat, after: LinuxProcessStat | null): boolean {
  return after !== null
    && after.state !== "Z"
    && after.parent === before.parent
    && after.group === before.group
    && after.front === before.front
    && after.session === before.session
    && after.tty === before.tty
    && after.birth === before.birth
    && after.name === before.name;
}

function sameLinuxShell(owner: LinuxProcessStat, after: LinuxProcessStat | null): boolean {
  return after !== null
    && after.state !== "Z"
    && after.birth === owner.birth
    && after.front === owner.front
    && after.tty === owner.tty
    && after.session === owner.session;
}

interface LinuxCodexCandidate {
  readonly pid: number;
  readonly argv: string[];
  readonly stat: LinuxProcessStat;
}

function isCodexForegroundCandidate(argv: readonly string[]): boolean {
  return isCodexExecutable(argv) && codexAppServerSocket(argv) === null;
}

/**
 * Accept either a single Codex process in the foreground group, or the recognized npm-launcher +
 * native-child pair (`isCodexInterpreter` parent with its single native Codex child). Any other
 * combination of multiple Codex processes in the same foreground group is ambiguous and rejected.
 */
function resolveUniqueLinuxCodex(candidates: readonly LinuxCodexCandidate[]): {
  readonly primary: LinuxCodexCandidate;
  readonly verify: readonly LinuxCodexCandidate[];
} | null {
  if (candidates.length === 1) return { primary: candidates[0]!, verify: candidates };
  if (candidates.length !== 2) return null;
  const [first, second] = candidates;
  const firstIsInterpreter = isCodexInterpreter(first!.argv[0] ?? "");
  const secondIsInterpreter = isCodexInterpreter(second!.argv[0] ?? "");
  if (firstIsInterpreter === secondIsInterpreter) return null;
  const launcher = firstIsInterpreter ? first! : second!;
  const native = firstIsInterpreter ? second! : first!;
  return native.stat.parent === launcher.pid ? { primary: launcher, verify: [launcher, native] } : null;
}

/**
 * On Linux, herdr-core can report `shell_pid` with an empty `foreground_processes` list when
 * Codex disables dumpability (`PR_SET_DUMPABLE=0`). Recover either a directly launched Codex
 * (`shell_pid` leads its own foreground process group) or a unique Codex in the shell's active
 * terminal foreground process group (`tpgid`), verifying session, TTY, process group, parent,
 * start time, foreground uniqueness, and stability across reads. Fail closed on ambiguity or
 * unreadable procfs.
 */
export function linuxShellCodex(
  shellPid: number,
  proc: LinuxProcReader = defaultLinuxProc,
): { pid: number; argv: string[] }[] {
  if (!Number.isSafeInteger(shellPid) || shellPid <= 1) return [];
  const owner = readLinuxStat(shellPid, proc);
  if (owner === null || owner.state === "Z" || owner.tty === 0 || owner.birth <= 0 || owner.session !== shellPid) return [];
  const tpgid = owner.front;
  if (!Number.isSafeInteger(tpgid) || tpgid <= 1) return [];

  const matchesForegroundMember = (stat: LinuxProcessStat | null): stat is LinuxProcessStat =>
    stat !== null
    && stat.state !== "Z"
    && stat.group === tpgid
    && stat.front === tpgid
    && stat.session === shellPid
    && stat.tty === owner.tty
    && stat.birth >= owner.birth;

  const visited = new Set<number>([shellPid]);
  const queue: number[] = [shellPid];
  const candidates: LinuxCodexCandidate[] = [];

  if (tpgid === shellPid) {
    if (owner.group !== shellPid) return [];
    const argv = readLinuxCmdline(shellPid, proc);
    if (argv === null || !isCodexForegroundCandidate(argv)) return [];
    candidates.push({ pid: shellPid, argv, stat: owner });
  } else {
    const leader = readLinuxStat(tpgid, proc);
    if (leader !== null) {
      if (!matchesForegroundMember(leader)) return [];
      const argv = readLinuxCmdline(tpgid, proc);
      if (argv === null) return [];
      visited.add(tpgid);
      queue.push(tpgid);
      if (isCodexForegroundCandidate(argv)) candidates.push({ pid: tpgid, argv, stat: leader });
    }
  }

  let scanned = 0;

  while (queue.length > 0) {
    const parent = queue.shift()!;
    const children = readLinuxChildren(parent, proc);
    if (children === null) return [];
    for (const childPid of children) {
      if (visited.has(childPid)) continue;
      visited.add(childPid);
      if (++scanned > LINUX_JOB_SCAN_LIMIT) return [];
      const stat = readLinuxStat(childPid, proc);
      if (stat === null) continue;
      if (stat.parent !== parent || !matchesForegroundMember(stat)) continue;
      const argv = readLinuxCmdline(childPid, proc);
      if (argv === null) return [];
      if (isCodexForegroundCandidate(argv)) {
        candidates.push({ pid: childPid, argv, stat });
        if (candidates.length > 2) return [];
      }
      queue.push(childPid);
    }
  }

  const resolved = resolveUniqueLinuxCodex(candidates);
  if (resolved === null) return [];
  if (!resolved.verify.every((entry) => sameLinuxProcess(entry.stat, readLinuxStat(entry.pid, proc)))
    || !sameLinuxShell(owner, readLinuxStat(shellPid, proc))) return [];
  return [{ pid: resolved.primary.pid, argv: resolved.primary.argv }];
}

type CodexProcess = { pid: number; argv?: string[]; argvState?: CodexConversationMode; started?: number };

export function codexProcessKey(list: readonly CodexProcess[]): string {
  return [...list].sort((a, b) => a.pid - b.pid).map(({ pid, started }) => started === undefined ? pid : `${pid}:${started}`).join(",");
}

// The table can predate herdr's answer. A recycled parent breaks the connection to the pane even if its old child still runs.
function currentWindowsProcesses<T extends { pid: number }>(rows: ProcessRow[], list: T[], roots: number[]): (T & { started: number })[] | null {
  const byPid = new Map(rows.map(row => [row.pid, row]));
  const starts = new Map<number, number>();
  for (const entry of list) {
    const candidate = byPid.get(entry.pid);
    if (!candidate || windowsCodexCommand(candidate) !== "interactive") return null;
    let pid = entry.pid;
    while (!starts.has(pid)) {
      const row = byPid.get(pid);
      if (row?.started === undefined || windowsProcessStarted(pid) !== row.started) return null;
      starts.set(pid, row.started);
      if (roots.includes(pid)) break;
      pid = row.parent;
    }
  }
  return list.map(entry => ({ ...entry, started: starts.get(entry.pid)! }));
}

/**
 * On Windows, herdr names only the shell (`pwsh.exe`) in `foreground_processes`, so Codex
 * started inside a shell is resolved from that shell's descendants in the process table.
 */
export async function windowsShellCodex(
  shellPid: number,
  table: () => Promise<ProcessRow[]> = recentProcessTable,
): Promise<{ pid: number; argv: string[]; started: number }[] | null> {
  const rows = await table();
  if (rows.length === 0) return null;
  const candidates = descendantProcesses(rows, shellPid).filter(
    (entry) => Number.isSafeInteger(entry.pid) && entry.pid > 1 && isCodexExecutable(entry.argv),
  );
  return currentWindowsProcesses(rows, candidates, [shellPid]);
}

/**
 * The native Codex each npm launcher (`node codex.js`) among these runs as its direct child. On Windows herdr can name
 * the launcher alone, and only the child holds the rollout, its lock and the store.
 */
async function windowsNativeCodex(launchers: CodexProcess[], table: () => Promise<ProcessRow[]>): Promise<CodexProcess[]> {
  const rows = await table();
  const parents = new Map(rows.map((row) => [row.pid, row.parent]));
  const natives = launchers.flatMap(({ pid }) => descendantProcesses(rows, pid).filter((entry) => parents.get(entry.pid) === pid
    && isCodexExecutable(entry.argv) && !isCodexInterpreter(entry.argv[0] ?? "")));
  if (!natives.length) return launchers;
  return currentWindowsProcesses(rows, [...launchers, ...natives], launchers.map(({ pid }) => pid)) ?? [];
}

export async function codexProcessesOf(
  paneId: string,
  known?: ProcessInfo | null,
  platform = process.platform,
  table: () => Promise<ProcessRow[]> = recentProcessTable,
  linuxProc: LinuxProcReader = defaultLinuxProc,
): Promise<{ list: CodexProcess[]; key: string }> {
  const processInfo = known !== undefined ? known ?? undefined : await paneProcessInfo(paneId);
  if (tmuxWrapper(processInfo)) {
    const attached = await tmuxCodexProcess(processInfo);
    return attached === null ? { list: [], key: "" } : { list: [attached], key: `tmux:${attached.identity}` };
  }
  // herdr's schema allows `argv: null`; this reader has always read argv as absent or a list
  // (the cast is the inline result type herdrRpc was given before the typed seam)
  const rawForeground = (processInfo?.foreground_processes ?? []) as { pid: number; argv?: string[] }[];
  const list = rawForeground
    .map((foreground) => {
      if (foreground.argv?.length || platform !== "linux" || processInfo?.other_machine) return foreground;
      // herdr can report only pid/name. Read this process, never infer argv from
      // its name; an exited or inaccessible process provides no binding evidence.
      try {
        return { ...foreground, argv: readFileSync(`/proc/${foreground.pid}/cmdline`, "utf8").split("\0") };
      } catch { return foreground; }
    })
    .filter((foreground) => isCodexExecutable(Array.isArray(foreground.argv) ? foreground.argv : []));
  if (platform === "win32" && list.some(({ argv }) => localCodexCommand(argv) !== "interactive")) return { list: [], key: "" };
  if (list.length === 0 && platform === "linux" && !processInfo?.other_machine && rawForeground.length === 0) {
    const shell = processInfo?.shell_pid;
    if (typeof shell === "number" && Number.isSafeInteger(shell) && shell > 1) {
      const recovered = linuxShellCodex(shell, linuxProc);
      if (recovered.length > 0) {
        return { list: recovered, key: codexProcessKey(recovered) };
      }
    }
  }
  if (list.length === 0 && platform === "win32") {
    const shell = processInfo?.shell_pid;
    if (typeof shell === "number" && Number.isSafeInteger(shell) && shell > 1) {
      const descendants = await windowsShellCodex(shell, table);
      if (descendants && descendants.length > 0) {
        return { list: descendants, key: codexProcessKey(descendants) };
      }
    }
  }
  if (list.length > 0 && platform === "win32" && !processInfo?.other_machine && list.every((process) => isCodexInterpreter(process.argv?.[0] ?? ""))) {
    const processes = await windowsNativeCodex(list, table);
    return { list: processes, key: codexProcessKey(processes) };
  }
  if (list.length === 0) {
    const nested = await kiroCodexProcess(processInfo);
    // A PID can be reused between reads: the verified births identify the whole nested chain.
    if (nested !== null) return { list: [nested], key: `kiro:${nested.identity}` };
  }
  return { list, key: codexProcessKey(list) };
}

export async function codexAgentInfo(paneId: string): Promise<Pick<AgentInfo, "terminal_title" | "terminal_title_stripped" | "cwd" | "foreground_cwd"> & { agent_session?: AgentInfo["agent_session"] | undefined; nestedTerminal?: true; unlabelled?: true; processRead?: { info: ProcessInfo | undefined } }> {
  try {
    const agent = await agentGet(paneId);
    let processRead: { info: ProcessInfo | undefined } | undefined;
    const info = await paneProcessInfo(paneId).then((answer) => (processRead = { info: answer }).info, () => undefined);
    return { ...agent, ...kiroNested(info, agent.agent === "codex") ? { nestedTerminal: true as const } : {}, ...processRead ? { processRead } : {} };
  }
  catch (error) {
    if (!(error instanceof HerdrError) || error.code !== "agent_not_found") throw error;
    let processRead: { info: ProcessInfo | undefined } | undefined;
    const info = await paneProcessInfo(paneId).then((answer) => (processRead = { info: answer }).info, () => undefined);
    if (kiroWrapper(info)) {
      const pane = await paneGet(paneId);
      // Never revive an earlier occupant's session report through a shell wrapper.
      return { ...pane, agent_session: undefined, nestedTerminal: true };
    }
    const pane = await paneGet(paneId);
    return { ...pane, ...(pane.agent_session?.agent === "codex" ? {} : { agent_session: undefined }), unlabelled: true as const,
      ...(kiroNested(info, false) ? { nestedTerminal: true as const } : {}), ...(processRead ? { processRead } : {}) };
  }
}

/** The pane's Codex processes, and the rollouts they hold open (lsof on macOS, /proc elsewhere): one alone is the pane's. */
export async function openRollouts(paneId: string, home: string, known?: ProcessInfo | null) {
  const { list: codexProcesses, key: processes } = await codexProcessesOf(paneId, known);
  return { codexProcesses, processes, ...await readHeldRollouts(codexProcesses, home) };
}

export async function readHeldRollouts(codexProcesses: readonly { readonly pid: number }[] | "all-codex", home: string) {
  const open = new Set<string>();
  // the exact dev:ino of the file each held rollout is, as the process holds it: a rename over its path cannot change it (#3402)
  const held = new Map<string, string>();
  const conflicted = new Set<string>();
  let complete = true;
  if (globalThis.process.platform === "darwin" && codexProcesses.length > 0) {
    // lsof is available on macOS, where /proc does not exist. Keep the same
    // canonical-store and unambiguous-open-file checks as the Linux path. One run
    // for every Codex process of the pane (a wrapper and the binary are two), and
    // -b keeps lsof off the stat calls it does not need for a name: a chat reads this up
    // to every 2 s while its transcript changes, the conversation monitor every 5 s, and
    // each run costs about 20 ms of process start and kernel walk
    // D and i (device and inode of each file) come from the open file itself, as with -b lsof makes no stat call (#3402)
    let text: string;
    try {
      const select = codexProcesses === "all-codex" ? ["-c", "codex"] : ["-p", codexProcesses.map((process) => process.pid).join(",")];
      const child = Bun.spawn(["/usr/sbin/lsof", "-nPbw", "-a", ...select, "-FfnDi"], { stdout: "pipe", stderr: "ignore", timeout: 3000 });
      text = await new Response(child.stdout).text();
      if (await child.exited !== 0) return { open, held, complete: false };
    } catch { return { open, held, complete: false }; }
    // each file's D and i lines come before its name; a new descriptor or process starts a new file
    let device: bigint | null = null;
    let inode: bigint | null = null;
    let numbered = false;
    for (const line of text.split("\n")) {
      if (line.startsWith("f") || line.startsWith("p")) {
        device = null; inode = null; numbered = /^f\d+$/.test(line);
        continue;
      }
      if (line.startsWith("D")) { try { device = BigInt(line.slice(1)); } catch { device = null; } continue; }
      if (line.startsWith("i")) { try { inode = BigInt(line.slice(1)); } catch { inode = null; } continue; }
      if (!line.startsWith("n")) continue;
      // a name ends its file: its D and i never carry over to the next one
      const identity = device !== null && inode !== null ? `${device}:${inode}` : null;
      device = null;
      inode = null;
      if (!numbered || !line.endsWith(".jsonl")) continue;
      const path = codexRolloutPath(line.slice(1), home);
      if (!path) continue;
      open.add(path);
      // a file lsof named without both, or two files under one path, prove nothing
      if (identity === null || conflicted.has(path) || (held.has(path) && held.get(path) !== identity)) { held.delete(path); conflicted.add(path); }
      else held.set(path, identity);
    }
  }
  if (codexProcesses === "all-codex") return { open, held, complete };
  for (const process of codexProcesses) {
    if (globalThis.process.platform === "darwin") continue;
    let descriptors: string[];
    try { descriptors = readdirSync(`/proc/${process.pid}/fd`); } catch { complete = false; continue; }
    if (descriptors.length > 512) complete = false;
    for (const descriptor of descriptors.slice(0, 512)) {
      try {
        const link = `/proc/${process.pid}/fd/${descriptor}`;
        const target = readlinkSync(link);
        if (!target.endsWith(".jsonl")) continue;
        const path = codexRolloutPath(target, home);
        if (!path) continue;
        open.add(path);
        // stat through the descriptor link names the open file itself, not what its path names now; the name read
        // again after it must be the same, or the descriptor was closed and reused in between and proves nothing
        let identity: string | null = null;
        try {
          const proven = statSync(link, { bigint: true });
          if (readlinkSync(link) === target) identity = `${proven.dev}:${proven.ino}`;
        } catch {}
        // two files held under one path, or one whose identity could not be read, prove nothing
        if (identity === null || conflicted.has(path) || (held.has(path) && held.get(path) !== identity)) { held.delete(path); conflicted.add(path); }
        else held.set(path, identity);
      } catch { complete = false; }
    }
  }
  return { open, held, complete };
}

type RolloutDescriptorProof = { readonly path: string; readonly identity: string; readonly server?: string };

function linuxParent(pid: number): number {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
}

/** Herdr can report both the npm launcher and its native child. Only the child owns the connection. */
function remoteClient(processes: readonly { pid: number; argv?: string[] }[], endpoint: string): number | null {
  if (processes.some(({ argv = [] }) => optionValue(argv, "--remote") !== endpoint)) return null;
  if (processes.length === 1) return processes[0]!.pid;
  if (processes.length !== 2) return null;
  const launcher = processes.find(({ argv }) => isCodexInterpreter(argv?.[0] ?? ""));
  const native = processes.find(({ argv }) => !isCodexInterpreter(argv?.[0] ?? ""));
  if (!launcher || !native) return null;
  try { return linuxParent(native.pid) === launcher.pid ? native.pid : null; } catch { return null; }
}

/**
 * The rollout the Codex app server for a pane's TUI holds, with the identity of the held file. A TUI on
 * `codex --remote unix://<socket>` holds no rollout: the server its launcher started beside it does
 * (apps/host/approvals/codex.ts). The server can be a sibling, a child, or the writer of the resumed thread. Its
 * command line names the socket the TUI names, and the kernel shows that TUI is its sole connected client (on a kernel
 * that names no peers, that the server has one client and Ovis launched it for this TUI: codexUnixPeer).
 * null when no such server is proven: the lookup goes on as before. "unproven" when it is, but does not say which
 * conversation the TUI shows: it holds more or other than one rollout and that thread's write flock (a /new not
 * written yet, a resume), or its descriptors or its birth changed while they were read. Linux only.
 */
export async function ownServerRollout(codexProcesses: readonly { pid: number; argv?: string[] }[], home: string,
  resume?: { paneId: string; thread: string }): Promise<RolloutDescriptorProof | "unproven" | null> {
  if (globalThis.process.platform !== "linux") return null;
  const servers = new Map<number, string>();
  for (const tui of codexProcesses) {
    const remote = optionValue(tui.argv ?? [], "--remote");
    if (remote === null || !remote.startsWith("unix:///")) continue;
    try {
      for (const owner of [tui.pid, linuxParent(tui.pid)]) {
        let children: number[];
        try { children = readFileSync(`/proc/${owner}/task/${owner}/children`, "utf8").trim().split(/\s+/).map(Number); }
        catch { continue; }
        for (const pid of children) {
          if (pid === tui.pid || !Number.isInteger(pid) || pid <= 0) continue;
          let argv: string[];
          try { argv = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0"); } catch { continue; }
          if (codexAppServerSocket(argv) === remote) servers.set(pid, remote);
        }
      }
    } catch { return null; }
  }
  const external = servers.size === 0 ? resume : undefined;
  if (external) {
    // A launcher can manage the server separately. The resume id only locates a potential writer.
    const endpoint = optionValue(codexProcesses[0]?.argv ?? [], "--remote");
    if (!endpoint || (!endpoint.startsWith("unix:///") && !loopbackAddress(endpoint))) return null;
    try {
      const pid = (await heldThreadIds(home))?.get(external.thread.toLowerCase())?.pid;
      if (!pid) return null;
      const argv = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      if (codexAppServerSocket(argv) !== endpoint) return null;
      servers.set(pid, endpoint);
    } catch { return null; }
  }
  if (servers.size !== 1) return null;
  const [entry] = servers;
  if (entry === undefined) return null;
  const [server, endpoint] = entry;
  const tui = remoteClient(codexProcesses, endpoint);
  if (tui === null || tui === server) return "unproven";
  const born = processStartIdentity(server);
  const tuiBorn = processStartIdentity(tui);
  const before = descriptorTargets(server);
  const tuiBefore = descriptorTargets(tui);
  if (born === null || tuiBorn === null || before === null || tuiBefore === null) return "unproven";
  let lockFolder: string;
  let table: string;
  let peer: string | null;
  try {
    lockFolder = join(realpathSync(home), "thread-writer-locks");
    const sockets = { server: socketInodes(before), tui: socketInodes(tuiBefore) };
    if (endpoint.startsWith("unix:///")) {
      const socket = endpoint.slice("unix://".length);
      // Codex 0.171 makes the socket a link to the one it listens on.
      peer = await codexUnixPeer({ path: realpathSync(socket), ...sockets, launched: !external && launchFolder(nodePath.dirname(socket)) });
    } else {
      peer = await codexLoopbackPeer(endpoint, server, sockets);
    }
    if (peer === null) return "unproven";
    if (resume) {
      const { list } = await codexProcessesOf(resume.paneId);
      if (remoteClient(list, endpoint) !== tui) return "unproven";
    }
    table = readFileSync("/proc/locks", "utf8");
  } catch { return "unproven"; }
  const rollouts = new Map<string, string | null>();
  const opened = new Set<string>();
  for (const [descriptor, target] of before) {
    try {
      const link = `/proc/${server}/fd/${descriptor}`;
      if (nodePath.dirname(target) === lockFolder) {
        if (!WRITER_LOCK.test(nodePath.basename(target))) return "unproven";
        opened.add(statSync(link, { bigint: true }).ino.toString());
        continue;
      }
      if (!target.endsWith(".jsonl")) continue;
      const path = codexRolloutPath(target, home);
      if (path === null) continue;
      // as openRollouts: the file the descriptor holds, its name read again after the stat
      const proven = statSync(link, { bigint: true });
      const identity = readlinkSync(link) === target ? `${proven.dev}:${proven.ino}` : null;
      // two files held under one path prove nothing
      rollouts.set(path, rollouts.has(path) && rollouts.get(path) !== identity ? null : identity);
    } catch { return "unproven"; }
  }
  // each lock file it has open must be its own write flock in the kernel's table: an open file alone is no lock
  const flocked = new Set(table.split("\n").flatMap((line) => {
    const lock = /^\d+:\s+FLOCK\s+\S+\s+WRITE\s+(\d+)\s+[0-9a-f]+:[0-9a-f]+:(\d+)\s/.exec(line);
    return lock !== null && Number(lock[1]) === server ? [lock[2]!] : [];
  }));
  if (!sameDescriptors(before, descriptorTargets(server)) || !sameDescriptors(tuiBefore, descriptorTargets(tui))
    || processStartIdentity(server) !== born || processStartIdentity(tui) !== tuiBorn || rollouts.size !== 1 || opened.size !== 1) return "unproven";
  const [path, identity] = [...rollouts][0]!;
  const id = ROLLOUT_NAME.exec(nodePath.basename(path))?.[1]?.toLowerCase();
  if (external && id !== external.thread.toLowerCase()) return "unproven";
  const [lockInode] = [...opened];
  let lockOfThread: string;
  try { lockOfThread = statSync(join(lockFolder, `${id}.lock`), { bigint: true }).ino.toString(); } catch { return "unproven"; }
  if (identity === null || id === undefined || lockOfThread !== lockInode || !flocked.has(lockInode!)) return "unproven";
  return { path, identity, server: `${server}:${born}:${peer}` };
}

/**
 * The conversations the Codex server Ovis started beside a pane's one TUI holds for it, as that server says
 * (approvals/codex.ts servedConversations): only that TUI is on it, so none is another pane's. `only` for the one it
 * holds, written in `home` under its own name, with the identity of its file; `among` for the written ones of `home`
 * when it holds more (a /new, a /resume of a thread still loaded), none written yet, or it did not tell. null where Ovis
 * has no connection to such a server: the lookup goes on as before.
 */
export async function servedRollouts(paneId: string, codexProcesses: readonly { argv?: string[] }[], home: string): Promise<{ only: { path: string; identity: string } } | { among: string[]; running?: true } | null> {
  if (codexProcesses.length !== 1) return null;
  const threads = await servedConversations(paneId, codexProcesses[0]!.argv ?? []);
  if (threads === null) return null;
  // the pane's server did not tell: no folder or screen evidence stands in for it
  if (threads === "unknown") return { among: [] };
  // one that runs a turn now may show an answer its rollout does not hold yet
  const among = threads.flatMap(({ threadId, path }) => {
    const rollout = path === null ? null : codexRolloutPath(path, home);
    // the file the store resolves the path to must be that thread's, not one a link in the store leads to
    return rollout !== null && ROLLOUT_NAME.exec(nodePath.basename(rollout))?.[1]?.toLowerCase() === threadId.toLowerCase() ? [rollout] : [];
  });
  if (threads.length === 1 && among.length === 1) {
    try {
      const file = statSync(among[0]!, { bigint: true });
      return { only: { path: among[0]!, identity: `${file.dev}:${file.ino}` } };
    } catch { return { among: [] }; }
  }
  return { among, ...(threads.some(({ running }) => running) ? { running: true as const } : {}) };
}

/** The only native histories behind tmux are those proved by descriptors, while still attached. */
export async function tmuxRollout(paneId: string, home: string, found: Awaited<ReturnType<typeof openRollouts>>): Promise<{ path: string; identity: string } | null> {
  const { codexProcesses, processes } = found;
  const [tui] = codexProcesses;
  if (tui === undefined) return null;
  const readProof = async (scan?: Awaited<ReturnType<typeof readHeldRollouts>>): Promise<RolloutDescriptorProof | "unproven" | null> => {
    if (tui.argvState === "remote") return ownServerRollout(codexProcesses, home);
    if (tui.argvState !== "local") return null;
    const { open, held, complete } = scan ?? await readHeldRollouts(codexProcesses, home);
    const [path] = open;
    if (!complete || open.size !== 1 || path === undefined) return null;
    const identity = held.get(path);
    return identity === undefined ? null : { path, identity };
  };
  const proof = await readProof(found);
  if (proof === null || proof === "unproven") return null;
  const again = await codexProcessesOf(paneId).catch(() => null);
  if (again?.key !== processes) return null;
  const after = await readProof();
  return after !== null && after !== "unproven" && after.path === proof.path && after.identity === proof.identity && after.server === proof.server ? after : null;
}
