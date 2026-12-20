import { closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, readFileSync, readSync, realpathSync, type Stats } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import type { NetConnectOpts } from "node:net";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  PI_ASK_BRIDGE_DIRECTORY, PI_ASK_BRIDGE_VERSION, PI_ASK_SOCKET_PATH_MAX, type PiAskBridgeState, type PiBranchSelection, type PiBridgeCommands, type PiBridgeWindowsEndpoint,
} from "../../../../packages/protocol/pi-ask-bridge.ts";
import type { SlashCommand } from "../../../../packages/protocol/protocol.ts";
import { labelledAgent } from "../../../../packages/protocol/supported-agents.ts";
import { agentSessionKey } from "../../../../packages/protocol/live-session.ts";
import { registerCatalogSource } from "../common/catalog-sources.ts";
import { agentGet, paneProcessInfo } from "../../herdr/client.ts";
import { recentProcessTable, runsAgent } from "../common/agent-processes.ts";
import { processEnviron } from "../../platform/process-env.ts";
import { descendantProcesses, freshWindowsProcessTableEntry, tryWindowsProcessTable, windowsArgv, windowsTableWatermark, type ProcessRow } from "../../platform/windows-processes.ts";
import { readWindowsOwnerOnlyFile } from "../../platform/windows-private-acl.ts";
import { otherHostsShare } from "../../platform/windows-share.ts";
import { piAgentDir } from "./pi-models.ts";
import { authorizedTranscript, unwrittenSession } from "../common/transcript-store.ts";
import { PI_BUILTIN_REGISTRY } from "../../skills/pi.ts";
import { userHome } from "../../../../packages/protocol/user-home.ts";
import type { AgentSessionInfo } from "../../../../packages/protocol/runtime-api.ts";
import { processStartedAtAsync } from "../../platform/process-start.ts";
export { transcriptInStore as piTranscriptInStore, unwrittenSession } from "../common/transcript-store.ts";

/**
 * pi's session store. `PI_CODING_AGENT_SESSION_DIR` moves it, exactly as CODEX_HOME
 * moves Codex's, and `PI_CODING_AGENT_DIR` moves the agent directory it sits in (seen on
 * pi 0.87.1: the store is `<agent dir>/sessions`); pi's `--session-dir` flag and its
 * `sessionDir` setting move it too, but this process cannot see either, so a pane started
 * that way keeps the terminal.
 */
export const defaultPiSessionDir = (): string =>
  process.env["PI_CODING_AGENT_SESSION_DIR"] || join(piAgentDir(), "sessions");

/**
 * The session id in the name pi gives a session file (`<time>_<uuid>.jsonl`), or null for any
 * other name. pi writes the file only once the first answer is in (its SessionManager waits for
 * an assistant message), so until then the name is the only place to read the id from.
 */
export function piUnwrittenHeaderId(path: string): string | null {
  return /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/iu.exec(basename(path))?.[1] ?? null;
}

const PI_EXECUTABLE = /(^|[\\/])pi(?:\.exe|\.[cm]?js)?$/i;
export const PI_NPM_ENTRY = /(^|[\\/])node_modules[\\/]@earendil-works[\\/]pi-coding-agent[\\/]dist[\\/]bundle[\\/]cli\.js$/i;

type PiProcess = { pid?: number; name?: string; argv?: readonly string[] | null; cwd?: string | null };
type PiProcessInfoLike = { shell_pid?: number | null; foreground_processes?: readonly PiProcess[] };
export type PiTranscriptOptions = {
  agent?: Awaited<ReturnType<typeof agentGet>> | null;
  processInfo?: PiProcessInfoLike | null | undefined;
  processes?: readonly PiProcess[];
  shellPid?: number | null;
  environOf?: (pid: number) => readonly string[] | null;
  argvOf?: (pid: number) => readonly string[] | null;
  processesAfter?: () => Promise<readonly PiProcess[] | null>;
  /** herdr's agent record read again before a write check's last extension read (agentGet by default). */
  agentAfter?: () => Promise<Awaited<ReturnType<typeof agentGet>> | null>;
  /** Pending send: recheck a live extension after the foreground check. */
  confirmExtensionSession?: boolean;
  /** A writer must not switch agents while a foreground Pi bridge is still proving its branch. */
  onForegroundPi?: (() => void) | undefined;
  /**
   * The herdr agent records this lookup went by, each told as it arrives: its first read, and for a write check its last
   * round's read, also when the lookup then confirms nothing (a caller keeping herdr's report as evidence needs both).
   */
  onAgent?: ((agent: Awaited<ReturnType<typeof agentGet>>) => void) | undefined;
  /** A write check's last round is about to ask for herdr's record again: when it asked, for a caller that orders reads. */
  onRound?: (() => void) | undefined;
  /** A file-only legacy bridge cannot identify the branch for Chat. */
  requireBranch?: boolean;
  /**
   * A write check that may name a session Pi has not written yet (a fresh start whose own extension says its branch is
   * readable and empty), as `{ unwritten, fresh }`. Without it such a Pi names no session, as before.
   */
  allowFresh?: boolean;
  /** Also name the extension's process start in a written answer (`started`), for a pin that was made on a fresh start. */
  withStart?: boolean;
  /** A process's start as the OS tells it (processStartedAtAsync by default). */
  processStart?: (pid: number) => Promise<number | null>;
  /** The pane's pi processes this lookup went by, for a caller that names one of them alongside its answer. */
  onResolved?: ((pis: readonly { pid: number; cwd?: string | null }[]) => void) | undefined;
  /** The pane's one pi has no pi extension: nothing where its extension's socket would be (noExtensionSocket). */
  onNoExtension?: (() => void) | undefined;
  home?: string;
  platform?: NodeJS.Platform;
  processTable?: (fresh?: boolean) => Promise<readonly ProcessRow[] | null>;
};

export function isPiProcess(argv: readonly string[]): boolean {
  return runsAgent(argv, PI_EXECUTABLE)
    || /(^|[\\/])(?:bun|node)(?:\.exe)?$/i.test(argv[0] ?? "") && PI_NPM_ENTRY.test(argv[1] ?? "");
}

/** Linux Herdr versions can omit argv; recover it from this foreground PID, never its name. */
export function processArgv(pid: number): readonly string[] | null {
  if (process.platform !== "linux") return null;
  try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean); }
  catch { return null; }
}

const UNREAD = "\0unread";

function bridgeAgentDirOwning(store: string): string | null {
  const agentDir = piAgentDir();
  try { return realpathSync(join(agentDir, "sessions")) === store ? agentDir : null; } catch { return null; }
}

type PiStoreResolution = { kind: "default" } | { kind: "store"; path: string; agentDir: string | null } | { kind: "reject" };
type VerifiedPiProcess = Omit<PiProcess, "argv" | "pid"> & { pid: number; argv: readonly string[] };

/**
 * A pi process's agent directory as pi resolves it from its own environment, and pi's normalizer
 * for its other paths: `~` against the process's home, then a file: URL decoded to its path.
 */
function piProcessPaths(environ: readonly string[], home: string, cwd: string) {
  const value = (name: string) => environ.find((word) => word.startsWith(`${name}=`))?.slice(name.length + 1) || null;
  const processHome = value("HOME") ?? value("USERPROFILE") ?? home;
  const absolute = (raw: string): string | null => {
    let expanded = raw === "~" ? processHome : raw.startsWith("~/") ? join(processHome, raw.slice(2)) : raw;
    if (/^file:\/\//.test(expanded)) {
      try { expanded = fileURLToPath(expanded); } catch { return null; }
    }
    return isAbsolute(expanded) ? resolve(expanded) : cwd ? resolve(join(cwd, expanded)) : null;
  };
  return { value, absolute, agentDir: absolute(value("PI_CODING_AGENT_DIR") || join(processHome, ".pi", "agent")) };
}

const WINDOWS_ENDPOINT_MAX_BYTES = 4096;

/** The endpoint record in `<pid>.sock`, or null: malformed, or another pid's record under this one's name. */
function parseWindowsBridgeEndpoint(text: string, socket: string): PiBridgeWindowsEndpoint | null {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return null; }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const version = record["version"];
  const pid = record["pid"];
  const port = record["port"];
  const token = record["token"];
  if (version !== PI_ASK_BRIDGE_VERSION) return null;
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0 || basename(socket) !== `${pid}.sock`) return null;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65_535) return null;
  if (typeof token !== "string" || !/^[0-9a-f]{64}$/i.test(token)) return null;
  return { version: PI_ASK_BRIDGE_VERSION, pid, port, token };
}

function readWindowsBridgeEndpoint(socket: string, checkShare: boolean): PiBridgeWindowsEndpoint | null {
  if (checkShare && otherHostsShare(socket, [userHome(), piAgentDir()])) return null;
  if (process.platform === "win32") {
    const bytes = readWindowsOwnerOnlyFile(socket, WINDOWS_ENDPOINT_MAX_BYTES);
    return bytes === null ? null : parseWindowsBridgeEndpoint(bytes.toString("utf8"), socket);
  }
  let fd: number | undefined;
  try {
    const dir = lstatSync(dirname(socket));
    if (!dir.isDirectory() || dir.isSymbolicLink()) return null;
    const before = lstatSync(socket);
    if (!before.isFile() || before.isSymbolicLink() || before.size <= 0 || before.size > WINDOWS_ENDPOINT_MAX_BYTES) return null;
    fd = openSync(socket, fsConstants.O_RDONLY);
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.size <= 0 || opened.size > WINDOWS_ENDPOINT_MAX_BYTES || opened.dev !== before.dev || opened.ino !== before.ino) return null;
    const buffer = Buffer.alloc(opened.size);
    let offset = 0;
    while (offset < buffer.length) {
      const read = readSync(fd, buffer, offset, buffer.length - offset, offset);
      if (read === 0) break;
      offset += read;
    }
    if (offset !== opened.size) return null;
    return parseWindowsBridgeEndpoint(buffer.subarray(0, offset).toString("utf8"), socket);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

async function readWindowsBridgeEndpointAsync(socket: string, checkShare: boolean): Promise<PiBridgeWindowsEndpoint | null> {
  if (checkShare && otherHostsShare(socket, [userHome(), piAgentDir()])) return null;
  if (process.platform === "win32") {
    const bytes = readWindowsOwnerOnlyFile(socket, WINDOWS_ENDPOINT_MAX_BYTES);
    return bytes === null ? null : parseWindowsBridgeEndpoint(bytes.toString("utf8"), socket);
  }
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    const [dir, before] = await Promise.all([lstat(dirname(socket)), lstat(socket)]);
    if (!dir.isDirectory() || dir.isSymbolicLink()) return null;
    if (!before.isFile() || before.isSymbolicLink() || before.size <= 0 || before.size > WINDOWS_ENDPOINT_MAX_BYTES) return null;
    handle = await open(socket, "r");
    const opened = await handle.stat();
    if (!opened.isFile() || opened.size <= 0 || opened.size > WINDOWS_ENDPOINT_MAX_BYTES || opened.dev !== before.dev || opened.ino !== before.ino) return null;
    const buffer = Buffer.alloc(opened.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== opened.size) return null;
    return parseWindowsBridgeEndpoint(buffer.subarray(0, offset).toString("utf8"), socket);
  } catch {
    return null;
  } finally {
    if (handle !== undefined) {
      try { await handle.close(); } catch {}
    }
  }
}

/**
 * Only a socket this user owns, in a directory only this user can enter, speaks for a pi: a
 * PI_CODING_AGENT_DIR another user can write to must not let them show a card, read its answer
 * or name a session. On Windows, `<pid>.sock` is a regular file holding `{ version, pid, port, token }`
 * whose directory and file are both non-reparse entries owned by this user, SYSTEM, or Administrators
 * with no allow ACE for any other principal, and never on a foreign network share.
 */
export function ownSocket(socket: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === "win32") return readWindowsBridgeEndpoint(socket, process.platform === "win32") !== null;
  try { return ownedSocket(lstatSync(dirname(socket)), lstatSync(socket)); } catch { return false; }
}

/** ownSocket off the event loop: a pi profile on a stalled mount must not hold every other request. */
async function ownSocketAsync(socket: string, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  if (platform === "win32") return (await readWindowsBridgeEndpointAsync(socket, process.platform === "win32")) !== null;
  try { return ownedSocket(await lstat(dirname(socket)), await lstat(socket)); } catch { return false; }
}

function ownedSocket(directory: Stats, file: Stats): boolean {
  const uid = process.getuid?.();
  return uid !== undefined && directory.isDirectory() && directory.uid === uid && (directory.mode & 0o077) === 0 && file.isSocket() && file.uid === uid;
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

/**
 * Direct loopback HTTP request via `node:http` (`agent: false`), which does not use Bun fetch's
 * `HTTP_PROXY` / `ALL_PROXY` environment variables (including on Bun 1.4.2), preventing bearer
 * token leakage to a system proxy while streaming the response body and preserving AbortSignal reasons.
 */
function fetchWindowsLoopback(port: number, path: string, token: string, init: RequestInit): Promise<Response> {
  const signal = init.signal ?? undefined;
  if (signal?.aborted) return Promise.reject(signal.reason);
  const headers: Record<string, string> = {};
  new Headers(init.headers).forEach((value, key) => { headers[key] = value; });
  headers["authorization"] = `Bearer ${token}`;
  return new Promise<Response>((resolveResponse, rejectResponse) => {
    let settled = false;
    const req = httpRequest({
      hostname: "127.0.0.1",
      port,
      path,
      method: init.method ?? "GET",
      headers,
      agent: false,
      ...(signal ? { signal } : {}),
    }, (res) => {
      if (settled) { res.destroy(); return; }
      settled = true;
      const status = res.statusCode ?? 502;
      const responseHeaders = new Headers();
      for (const [name, value] of Object.entries(res.headers)) {
        if (Array.isArray(value)) {
          for (const item of value) responseHeaders.append(name, item);
        } else if (typeof value === "string") {
          responseHeaders.set(name, value);
        }
      }
      if (NULL_BODY_STATUSES.has(status)) {
        res.destroy();
        resolveResponse(new Response(null, { status, headers: responseHeaders }));
        return;
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          let done = false;
          const finish = () => {
            done = true;
            signal?.removeEventListener("abort", onAbort);
          };
          const fail = (error: unknown) => {
            if (done) return;
            finish();
            controller.error(signal?.aborted ? (signal.reason ?? error) : error);
          };
          const onAbort = () => {
            res.destroy();
            fail(signal?.reason ?? new Error("Aborted"));
          };
          if (signal) {
            if (signal.aborted) { onAbort(); return; }
            signal.addEventListener("abort", onAbort, { once: true });
          }
          res.on("data", (chunk: Buffer) => {
            if (!done) controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
          });
          res.on("end", () => {
            if (done) return;
            finish();
            controller.close();
          });
          res.on("aborted", () => fail(new Error("Response aborted")));
          res.on("error", (error) => fail(error));
        },
        cancel() {
          res.destroy();
        },
      });
      resolveResponse(new Response(stream, { status, headers: responseHeaders }));
    });
    req.on("error", (error) => {
      if (settled) return;
      settled = true;
      rejectResponse(signal?.aborted ? (signal.reason ?? error) : error);
    });
    const body = init.body;
    if (typeof body === "string") req.end(body);
    else if (body instanceof Uint8Array) req.end(body);
    else if (body instanceof ArrayBuffer) req.end(new Uint8Array(body));
    else req.end();
  });
}

/**
 * Where a request written by hand (pi-model.ts's change, which asks its write gate once connected) reaches the bridge:
 * the unix socket on POSIX, or the loopback port with its bearer token on Windows; null for an endpoint not trusted.
 */
export async function piBridgeConnection(
  socket: string,
  platform: NodeJS.Platform = process.platform,
): Promise<{ options: NetConnectOpts; authorization: string | null } | null> {
  if (platform !== "win32") return { options: { path: socket }, authorization: null };
  const endpoint = await readWindowsBridgeEndpointAsync(socket, process.platform === "win32");
  return endpoint === null ? null : { options: { host: "127.0.0.1", port: endpoint.port }, authorization: `Bearer ${endpoint.token}` };
}

/** Sends an HTTP request to the pi extension bridge over a unix socket (POSIX) or authenticated loopback TCP (Windows). */
export async function fetchPiBridge(
  socket: string,
  path: string,
  init: RequestInit = {},
  platform: NodeJS.Platform = process.platform,
): Promise<Response> {
  if (platform !== "win32") return fetch(`http://localhost${path}`, { ...init, unix: socket });
  const endpoint = await readWindowsBridgeEndpointAsync(socket, process.platform === "win32");
  if (endpoint === null) throw new Error("Untrusted or invalid pi bridge endpoint");
  return fetchWindowsLoopback(endpoint.port, path, endpoint.token, init);
}

const STATE_READ_MS = 1_000;

export async function bridgeState(socket: string, signal?: AbortSignal, platform: NodeJS.Platform = process.platform): Promise<PiAskBridgeState | null> {
  try {
    const timeout = AbortSignal.timeout(STATE_READ_MS);
    const response = await fetchPiBridge(socket, "/v1/state", { headers: { "x-ovis-branch": "1" }, signal: signal ? AbortSignal.any([signal, timeout]) : timeout }, platform);
    if (!response.ok) return null;
    const state = await response.json() as PiAskBridgeState;
    return typeof state === "object" && state !== null && state.version === 1 && Array.isArray(state.flows) ? state : null;
  } catch {
    return null; // no extension listening (a socket a crashed pi left), or too slow: the terminal
  }
}

/**
 * The session file the pane's one pi process names through the web UI's extension, or null: herdr-core
 * runs no herdr pi integration, so its agent.get names no session (#2935). Only that process's own
 * socket, in its own agent directory, answering for its pid, counts; the store checks still follow.
 */
async function extensionSession(pi: PiForegroundBridge, confirm: boolean, platform: NodeJS.Platform = process.platform, allowFresh = false) {
  const state = await bridgeState(pi.socket, undefined, platform);
  if (state?.pid !== pi.pid || typeof state.sessionFile !== "string" || !state.sessionFile.trim()) return null;
  if (!await pi.still()) return null;
  const again = await bridgeState(pi.socket, undefined, platform);
  if (again?.pid !== pi.pid || again.sessionFile !== state.sessionFile) return null;
  const { selection } = again;
  // A session that has just started: both reads say so explicitly, and neither names a branch. Only a caller that asks
  // for it (`allowFresh`) sees it; for any other the empty branch is no session, as before.
  if (allowFresh && selection === null && state.selection === null && state.fresh === true && again.fresh === true) {
    const firstGen = state.freshGeneration, secondGen = again.freshGeneration;
    if (firstGen !== undefined || secondGen !== undefined) {
      if (typeof firstGen !== "string" || !/^\S{1,128}$/.test(firstGen) || firstGen !== secondGen) return null;
      return { path: state.sessionFile, selection: undefined, fresh: true as const, freshGeneration: firstGen };
    }
    return { path: state.sessionFile, selection: undefined, fresh: true as const, freshGeneration: undefined };
  }
  if (selection !== undefined && (!selection || typeof selection.leaf !== "string" || !selection.leaf.trim()
    || selection.leaf.length > 256 || typeof selection.generation !== "string" || !/^\S{1,128}$/.test(selection.generation))) return null;
  if (confirm && selection?.generation !== state.selection?.generation) return null;
  return { path: state.sessionFile, selection, fresh: false as const };
}

/** Where the web UI extension of this pi process opens its socket, in that process's own agent directory; null when that directory cannot be told. */
function extensionSocketPath(pi: { pid: number; cwd?: string | null }, environ: readonly string[] | null, home: string): string | null {
  const agentDir = environ === null ? piAgentDir() : piProcessPaths(environ, home, pi.cwd ?? "").agentDir;
  return agentDir === null ? null : join(agentDir, PI_ASK_BRIDGE_DIRECTORY, `${pi.pid}.sock`);
}

/** The web UI extension's socket of this pi process, in that process's own agent directory, when it is the user's own. */
async function extensionSocket(
  pi: { pid: number; cwd?: string | null },
  environ: readonly string[] | null,
  home: string,
  platform: NodeJS.Platform = process.platform,
): Promise<string | null> {
  const socket = extensionSocketPath(pi, environ, home);
  return socket !== null && await ownSocketAsync(socket, platform) ? socket : null;
}

/**
 * Nothing at all where this pi's web UI extension would have its socket: the extension (integrations/pi-ask.ts) opens
 * `<agent dir>/herdr-web-ui-ask/<pid>.sock` when pi's session starts and removes it when the session ends, so this pi runs
 * none (none is installed, or pi started before it was). A socket there that is not trusted or does not answer is something
 * else, and so is a path too long for a unix socket, where the extension opens none. The agent directory is the process's
 * own where the OS tells its environment (Linux), else this server's.
 */
async function noExtensionSocket(pi: { pid: number; cwd?: string | null }, environ: readonly string[] | null, home: string, platform: NodeJS.Platform): Promise<boolean> {
  const socket = extensionSocketPath(pi, environ, home);
  if (socket === null || (platform !== "win32" && Buffer.byteLength(socket) > PI_ASK_SOCKET_PATH_MAX)) return false;
  return lstat(socket).then(() => false, (error: NodeJS.ErrnoException) => error.code === "ENOENT");
}

/** The pane's one foreground pi and the web UI extension's socket in that process's own agent directory. */
export interface PiForegroundBridge {
  pid: number;
  socket: string;
  /** Whether that pi is still the pane's one foreground pi: asked again, never cached. */
  still(): Promise<boolean>;
}

function nearestPiProcesses<T extends { pid: number }>(rows: readonly ProcessRow[], matches: T[]): T[] {
  if (matches.length <= 1) return matches;
  const below = new Set<number>();
  for (const entry of matches) {
    for (const child of descendantProcesses(rows, entry.pid)) below.add(child.pid);
  }
  return matches.filter((entry) => !below.has(entry.pid));
}

function windowsRowArgv(row: ProcessRow): string[] {
  const argv = windowsArgv(row.commandLine ?? "");
  return row.path ? [row.path, ...argv.slice(1)] : argv;
}

const CONSOLE_HOST = /(^|[\\/])(conhost|openconsole)(\.exe)?$/i;

/**
 * The processes with a console host of their own as a child: started in a console of their own (`start pi`), which
 * another window shows; one in the pane shares the console herdr hosts (omo.ts withOmoDescendants, live-verified).
 */
function ownConsoles(rows: readonly ProcessRow[]): ReadonlySet<number> {
  const started = new Map(rows.map((row) => [row.pid, row.started]));
  return new Set(rows.filter((row) => {
    if (!CONSOLE_HOST.test(row.path ?? windowsArgv(row.commandLine ?? "")[0] ?? "")) return false;
    // a host older than the process now holding its parent's number was that number's earlier owner's
    const parentStarted = started.get(row.parent);
    return row.started === undefined || parentStarted === undefined || row.started >= parentStarted;
  }).map((row) => row.parent));
}

/**
 * On Windows, herdr and herdr-core can name the shell, `cmd.exe /c pi.cmd`, or `herdr-core.exe __resume`
 * in `foreground_processes` (or omit argv on a direct-launched pi) while the `node.exe` running pi sits
 * at or below those roots in the process table. Returns the nearest pi process(es) at or below the pane's
 * foreground/shell roots, or null when the process table cannot be read. A pi below a root counts only in
 * the pane's console: neither it nor a process between the root and it has a console of its own. Where herdr
 * names something in front besides the shell, a lone pi counts only on that thing's line (it, what it runs, or
 * what runs it, as a pi running a tool): one started in the background beside an editor in front is not the
 * pane's. Several pis are all returned, and every caller then refuses them.
 */
export async function windowsPanePiProcesses(
  info: PiProcessInfoLike | null | undefined,
  table: () => Promise<readonly ProcessRow[] | null> = recentProcessTable,
): Promise<VerifiedPiProcess[] | null> {
  const roots = new Set<number>();
  if (typeof info?.shell_pid === "number" && Number.isSafeInteger(info.shell_pid) && info.shell_pid > 1) {
    roots.add(info.shell_pid);
  }
  for (const entry of info?.foreground_processes ?? []) {
    if (typeof entry.pid === "number" && Number.isSafeInteger(entry.pid) && entry.pid > 1) {
      roots.add(entry.pid);
    }
  }
  if (roots.size === 0) return [];
  const rows = await table();
  if (!rows || rows.length === 0) return null;
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const seen = new Set<number>();
  const candidates: VerifiedPiProcess[] = [];
  const consider = (pid: number, argv: readonly string[]) => {
    if (!seen.has(pid) && Number.isSafeInteger(pid) && pid > 1 && isPiProcess(argv)) {
      seen.add(pid);
      candidates.push({ pid, argv: [...argv] });
    }
  };
  for (const rootPid of roots) {
    const row = byPid.get(rootPid);
    if (row) consider(rootPid, windowsRowArgv(row));
  }
  const parentOf = new Map(rows.map((row) => [row.pid, row.parent]));
  const consoles = ownConsoles(rows);
  const inPaneConsole = (pid: number, root: number): boolean => {
    for (let at: number | undefined = pid, steps = 0; at !== root; at = parentOf.get(at), steps++) {
      if (at === undefined || steps > rows.length || consoles.has(at)) return false;
    }
    return true;
  };
  for (const rootPid of roots) {
    for (const entry of descendantProcesses(rows, rootPid)) {
      if (inPaneConsole(entry.pid, rootPid)) consider(entry.pid, entry.argv);
    }
  }
  const nearest = nearestPiProcesses(rows, candidates);
  const named = [...roots].filter((pid) => pid !== info?.shell_pid);
  if (nearest.length !== 1 || named.length === 0) return nearest;
  const line = new Set<number>();
  for (const pid of named) {
    line.add(pid);
    for (const entry of descendantProcesses(rows, pid)) line.add(entry.pid);
    // what runs it, up the table: a parent that started after its child holds an earlier owner's number
    for (let at = pid, steps = 0; steps <= rows.length; steps++) {
      const row = byPid.get(at);
      const parent = row === undefined ? undefined : byPid.get(row.parent);
      if (row === undefined || parent === undefined || (row.started !== undefined && parent.started !== undefined && row.started < parent.started)) break;
      line.add(parent.pid);
      at = parent.pid;
    }
  }
  return line.has(nearest[0]!.pid) ? nearest : [];
}

async function panePidsAndPis(
  info: PiProcessInfoLike | null | undefined,
  options: Omit<PiTranscriptOptions, "agent">,
  fresh: boolean,
  syntheticList: boolean,
  freshAfter = -1,
): Promise<{ pids: number[] | null; pis: VerifiedPiProcess[] | null }> {
  if (!info) return { pids: null, pis: null };
  const argvOf = options.argvOf ?? processArgv;
  const foregroundPids: number[] = [];
  const directPis: VerifiedPiProcess[] = [];
  for (const entry of info.foreground_processes ?? []) {
    if (typeof entry.pid !== "number") continue;
    foregroundPids.push(entry.pid);
    const argv = entry.argv?.length ? entry.argv : argvOf(entry.pid);
    if (argv?.length && isPiProcess(argv)) directPis.push({ ...entry, pid: entry.pid, argv });
  }
  const platform = options.platform ?? process.platform;
  const allowWindowsTable = platform === "win32" && (!syntheticList || options.processTable !== undefined);
  if (directPis.length > 0 || !allowWindowsTable) {
    return { pids: [...new Set(foregroundPids)], pis: directPis };
  }
  const readTable = options.processTable
    ? () => options.processTable!(fresh)
    : fresh
      ? () => freshWindowsProcessTableEntry(() => tryWindowsProcessTable(), freshAfter).rows
      : recentProcessTable;
  const windowsPis = await windowsPanePiProcesses(info, readTable);
  if (windowsPis === null) return { pids: null, pis: null };
  return {
    pids: [...new Set([...foregroundPids, ...windowsPis.map((entry) => entry.pid)])],
    pis: windowsPis,
  };
}

/** The pane's foreground PIDs plus any Windows descendant pi PIDs below a shell/wrapper, or null when unreadable. */
export async function piPaneForegroundPids(paneId: string, fresh = false): Promise<number[] | null> {
  const freshAfter = fresh ? windowsTableWatermark() : -1;
  const info = await paneProcessInfo(paneId).catch(() => null);
  return (await panePidsAndPis(info, {}, fresh, false, freshAfter)).pids;
}

async function initialProcessInfo(
  paneId: string,
  options: Omit<PiTranscriptOptions, "agent">,
): Promise<{ info: PiProcessInfoLike | null | undefined; syntheticList: boolean }> {
  if (options.processInfo !== undefined) return { info: options.processInfo, syntheticList: false };
  if (options.processes !== undefined) {
    return { info: { shell_pid: options.shellPid ?? null, foreground_processes: [...options.processes] }, syntheticList: true };
  }
  return { info: await paneProcessInfo(paneId).catch(() => undefined), syntheticList: false };
}

/**
 * The pane's one foreground pi process with its extension socket, or null: no pi, more than one, or
 * no socket of the user's own. Whatever it answers speaks for the pane only while `still()` holds.
 */
export async function piForegroundBridge(
  paneId: string,
  signal?: AbortSignal,
  options: Omit<PiTranscriptOptions, "agent"> = {},
): Promise<PiForegroundBridge | null> {
  const { info, syntheticList } = await initialProcessInfo(paneId, options);
  const { pis } = await panePidsAndPis(info, options, false, syntheticList);
  if (pis === null || pis.length !== 1 || signal?.aborted) return null;
  const pi = pis[0]!;
  const socket = await extensionSocket(pi, (options.environOf ?? processEnviron)(pi.pid), options.home ?? userHome(), options.platform ?? process.platform);
  if (socket === null) return null;
  const still = async (): Promise<boolean> => {
    const freshAfter = windowsTableWatermark();
    const afterInfo = options.processesAfter
      ? (() => options.processesAfter!().then((list) => list === null ? null : { shell_pid: options.shellPid ?? null, foreground_processes: list }))()
      : paneProcessInfo(paneId).catch(() => null);
    const now = await panePidsAndPis(await afterInfo, options, true, options.processesAfter !== undefined, freshAfter);
    return now.pis !== null && now.pis.length === 1 && now.pis[0]!.pid === pi.pid;
  };
  return { pid: pi.pid, socket, still };
}

const COMMANDS_MAX = 1_000;
const PI_BUILTIN_NAMES: ReadonlySet<string> = new Set(PI_BUILTIN_REGISTRY.keys());

/**
 * The commands pi's extensions and packages registered, which no file scan can know (#1448), as the
 * pane's one foreground pi lists them through the web UI's extension (`pi.getCommands()`), or null:
 * no such pi, no extension (or one from before this route), pi could not say, or that pi left the
 * front while it answered. As pi's own menu does, a command named after a builtin is left out:
 * typed, pi runs its own.
 */
export async function piExtensionCommands(
  paneId: string,
  signal?: AbortSignal,
  options: Omit<PiTranscriptOptions, "agent"> = {},
): Promise<SlashCommand[] | null> {
  const pi = await piForegroundBridge(paneId, signal, options);
  if (pi === null) return null;
  const { socket } = pi;
  let rows: SlashCommand[];
  try {
    const timeout = AbortSignal.timeout(STATE_READ_MS);
    const response = await fetchPiBridge(socket, "/v1/commands", { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!response.ok) return null;
    const reply = await response.json() as Partial<PiBridgeCommands> | null;
    if (reply?.version !== 1 || reply.pid !== pi.pid || !Array.isArray(reply.commands)) return null;
    rows = reply.commands.slice(0, COMMANDS_MAX).flatMap((command): SlashCommand[] => {
      const name: unknown = command?.name;
      if (typeof name !== "string" || !/^\S{1,200}$/u.test(name) || PI_BUILTIN_NAMES.has(name)) return [];
      const source = command.scope === "project" ? "project" : command.origin === "package" ? "plugin" : "user";
      return [{ name, description: typeof command.description === "string" ? command.description : "", source }];
    });
  } catch {
    return null;
  }
  // the answer is that pi's: one that left the front while it was asked, or now shares it with
  // another pi, no longer speaks for the pane
  return await pi.still() ? rows : null;
}

// pi runs an extension command before it expands a prompt template of the same name
registerCatalogSource({ agent: "pi", owns: [], shadows: true, rows: (pane, _cwd, signal) => piExtensionCommands(pane.pane_id, signal) });

/**
 * Resolve only stores the pane's Pi process identifies; an unseen CLI override is unsafe. The
 * agent directory comes with it: pi reads its model catalogs from there, not from the bridge's.
 */
function piSessionDirForProcess(
  argv: readonly string[],
  environ: readonly string[] | null,
  home: string,
  cwd: string,
): PiStoreResolution {
  if (!isPiProcess(argv)) return { kind: "reject" };
  if (argv.some((word) => word === "--session-dir" || word.startsWith("--session-dir="))) return { kind: "reject" };
  if (environ === null) return { kind: "default" };
  const { value, absolute, agentDir } = piProcessPaths(environ, home, cwd);
  const sessionEntry = value("PI_CODING_AGENT_SESSION_DIR");
  const path = sessionEntry ? absolute(sessionEntry) : agentDir === null ? null : join(agentDir, "sessions");
  if (path === null) return { kind: "reject" };
  return { kind: "store", path, agentDir };
}

/**
 * The pane's foreground pids and the agent directories its pi may use, whatever its session: the
 * directory each identified pi process names, and the bridge's own for processes whose environment
 * says nothing (or that are not identified as pi). Nothing here is a card's authority; it says only
 * where the pane's pi would answer if it runs the web UI's extension.
 */
export async function piPaneAgentDirs(
  paneId: string,
  options: Omit<PiTranscriptOptions, "agent"> = {},
): Promise<{ pids: number[] | null; agentDirs: string[] }> {
  const { info, syntheticList } = await initialProcessInfo(paneId, options);
  const home = options.home ?? userHome();
  const environOf = options.environOf ?? processEnviron;
  const agentDirs = new Set<string>([piAgentDir()]);
  const { pids, pis } = await panePidsAndPis(info, options, false, syntheticList);
  if (pids === null) return { pids: null, agentDirs: [...agentDirs] };
  for (const entry of pis ?? []) {
    // whatever its session store (a --session-dir the bridge cannot follow), the agent directory is pi's own
    const environ = environOf(entry.pid);
    const agentDir = environ === null ? null : piProcessPaths(environ, home, entry.cwd ?? "").agentDir;
    if (agentDir !== null) agentDirs.add(agentDir);
  }
  return { pids, agentDirs: [...agentDirs] };
}

/**
 * pi's transcript for a pane, or the session it has not written yet. Prefer the foreground
 * extension's live branch over a path-only report. Without a socket a native herdr report
 * still names a file, but cannot attest a selection. Linux process metadata ties a custom store to this pane.
 * Where the OS cannot expose that process environment, only the bridge's default store is used.
 *
 * A written session comes with the agent directory of the same process, where pi keeps the
 * catalogs its context window is read from (`piContextWindow`), or null when that is not known:
 * the pane's Pi processes name different ones, or none of them could be read (no Pi process
 * identified, or its environment unreadable, as on macOS). In that last case the session was
 * found in the bridge's own store, so the bridge's agent directory stands only when that store
 * is the one inside it: a store shared through PI_CODING_AGENT_SESSION_DIR says nothing of the
 * profile a pane writes to it from. A pi that named its session through its extension did say:
 * the extension's socket sits in that pi's own agent directory.
 */
export async function piTranscriptPath(
  paneId: string,
  sessionDir = defaultPiSessionDir(),
  options: PiTranscriptOptions = {},
): Promise<{ path: string; agentDir: string | null; identity: string; selection?: PiBranchSelection;
  /** a write check's: the file as the extension named it, as Pi wrote it (herdr's own report names exactly this) */
  named?: string;
  /** the extension's Pi process, with its start, when the lookup asked for it (`withStart`) */
  process?: { pid: number; started: number } } | { unwritten: { id: string; path: string };
  /** the file as the extension named it, the one Pi process (with its start) whose extension said its branch is empty, and that bridge's branch generation */
  fresh?: { named: string; pid: number; started: number; generation?: string } } | null> {
  const agent = options.agent === undefined ? await agentGet(paneId).catch(() => null) : options.agent;
  // every record herdr gave is told, also one this lookup then refuses (another label, another report)
  if (agent) options.onAgent?.(agent);
  if (!agent || labelledAgent(agent.agent) !== "pi") return null;
  const session = agent.agent_session;
  const absent = session === undefined || session === null;
  if (!absent && (session.agent !== "pi" || session.source !== "herdr:pi" || session.kind !== "path" || typeof session.value !== "string")) return null;

  const { info, syntheticList } = await initialProcessInfo(paneId, options);
  const home = options.home ?? userHome();
  const environOf = options.environOf ?? processEnviron;
  const resolved = info === undefined
    ? { pids: null, pis: [] as VerifiedPiProcess[] }
    : await panePidsAndPis(info, options, false, syntheticList);
  if (absent && resolved.pis === null) return null;
  const piProcesses: VerifiedPiProcess[] = resolved.pis ?? [];
  options.onResolved?.(piProcesses);
  const platform = options.platform ?? process.platform;
  if (piProcesses.length > 0) options.onForegroundPi?.();
  // the pis just resolved, not the pane snapshot they were resolved from
  const bridge = piProcesses.length === 1 ? await piForegroundBridge(paneId, undefined, { ...options, processInfo: undefined, processes: piProcesses }) : null;
  if (bridge === null && piProcesses.length === 1 && options.onNoExtension
    && await noExtensionSocket(piProcesses[0]!, environOf(piProcesses[0]!.pid), home, platform)) options.onNoExtension();
  const live = bridge && await extensionSession(bridge, options.confirmExtensionSession === true, platform, options.allowFresh === true);
  const fresh = live?.fresh === true;
  // A reported file alone can serve history, never authorize a pending write.
  if (options.requireBranch && options.confirmExtensionSession && !live?.selection && !fresh) return null;
  if (bridge && (!live || ((options.requireBranch || options.confirmExtensionSession) && !live.selection && !fresh))) return null;
  if (options.confirmExtensionSession && live && !absent && live.path !== session.value) return null;
  const reported = live?.path ?? (absent ? null : session.value);
  if (reported === null) return null;

  const processStores = new Set<string>();
  const agentDirs = new Map<string | null, string | null>();
  for (const process of piProcesses) {
    const resolved = piSessionDirForProcess(process.argv ?? [], environOf(process.pid!), home, process.cwd ?? "");
    if (resolved.kind === "reject") return null;
    processStores.add(resolved.kind === "store" ? resolved.path : sessionDir);
    const agentDir = resolved.kind === "store" ? resolved.agentDir : UNREAD;
    let canonical = agentDir;
    if (agentDir !== null) try { canonical = realpathSync(agentDir); } catch { }
    if (!agentDirs.has(canonical)) agentDirs.set(canonical, agentDir);
  }
  const canonicalProcessStores = new Set<string>();
  for (const store of processStores) {
    try { canonicalProcessStores.add(realpathSync(store)); } catch { }
  }
  if (canonicalProcessStores.size > 1) return null;
  const canonicalStores = new Set<string>();
  // A process-owned custom profile replaces the bridge default. Including both would let a
  // stale report from the bridge's unrelated profile appear valid for this pane.
  const candidateStores = piProcesses.length === 0 ? [sessionDir] : [...canonicalProcessStores];
  for (const store of candidateStores) {
    try { canonicalStores.add(realpathSync(store)); } catch { }
  }
  // Preserve default-store behavior on platforms where process_info names only the shell or
  // process environments cannot be read. A custom store is never guessed in those cases.
  // each store's proof is taken once: the file it opened is the one returned, with its exact dev:ino (`identity`)
  const proofs = new Map([...canonicalStores].map((store) => [store, authorizedTranscript(reported, store)]));
  const matches = [...canonicalStores].filter((store) => proofs.get(store) !== null || unwrittenSession(reported, store) !== null);
  if (matches.length !== 1) return null;
  const authorized = proofs.get(matches[0]!) ?? null;
  const named = piProcesses.length === 0 ? UNREAD : agentDirs.size === 1 ? [...agentDirs.values()][0] ?? null : null;
  const agentDir = named !== UNREAD ? named : bridge && live ? dirname(dirname(bridge.socket)) : bridgeAgentDirOwning(matches[0]!);
  if (fresh) return freshSession(paneId, options, { agent, session, bridge: bridge!, live: live!, reported, store: matches[0]!, platform });
  if (authorized !== null) {
    if (authorized.size === 0n) return null;
    const proc = options.withStart && bridge ? await startedProcess(bridge.pid, options.processStart) : undefined;
    if (options.withStart && !proc) return null;
    if (options.confirmExtensionSession && bridge && live?.selection) {
      // One last round before a write: herdr's record (report and terminal), the pane's one Pi in front, and the extension's
      // branch proof are read at once; then the file is authorized again without yielding. A change from before this round
      // is seen. One during it is not: herdr cannot compare and write in one call, and this round is the window left.
      options.onRound?.();
      const [again, front, last, started] = await Promise.all([
        (options.agentAfter ?? (() => agentGet(paneId)))().catch(() => null).then((record) => {
          if (record) options.onAgent?.(record);
          return record;
        }),
        bridge.still().catch(() => false),
        bridgeState(bridge.socket, undefined, platform),
        proc ? startedProcess(bridge.pid, options.processStart) : Promise.resolve(undefined),
      ]);
      const before = agentSessionKey(session ?? null), after = agentSessionKey(again?.agent_session ?? null);
      // A report that appeared meanwhile passes when it is herdr's own, of the extension's file.
      const appeared = before === null && after !== null && again?.agent_session?.agent === "pi" && again.agent_session.source === "herdr:pi"
        && again.agent_session.kind === "path" && again.agent_session.value === live.path;
      if (!again || labelledAgent(again.agent) !== "pi" || again.terminal_id !== agent.terminal_id || (after !== before && !appeared) || !front) return null;
      if (last?.pid !== bridge.pid || last.sessionFile !== live.path || last.selection?.generation !== live.selection.generation
        || typeof last.selection.leaf !== "string" || !last.selection.leaf.trim() || last.selection.leaf.length > 256) return null;
      if (proc && (started == null || started.started !== proc.started)) return null;
      const file = authorizedTranscript(reported, matches[0]!);
      if (file?.path !== authorized.path || file.identity !== authorized.identity || file.size === 0n) return null;
      return { path: authorized.path, named: reported, agentDir, identity: authorized.identity, selection: last.selection, ...(proc ? { process: proc } : {}) };
    }
    return { path: authorized.path, agentDir, identity: authorized.identity, ...(live?.selection ? { selection: live.selection } : {}) };
  }
  if (live?.selection) return null;
  const unwritten = unwrittenSession(reported, matches[0]!);
  return unwritten === null ? null : { unwritten };
}

/** A Pi process's pid with its start, or null when the start cannot be read: nothing binds to a process that cannot be told apart from its pid's next user. */
async function startedProcess(pid: number, startOf: (pid: number) => Promise<number | null> = processStartedAtAsync): Promise<{ pid: number; started: number } | null> {
  const started = await startOf(pid).catch(() => null);
  return started === null ? null : { pid, started };
}

/**
 * A Pi that has just started: its own extension said, twice, that its branch is readable and holds no entry, so
 * nothing is written and no branch exists to pin. The session is the prospective file the extension names, and only that
 * (`unwrittenSession`: absent, in this process's store, named as Pi names a session file), bound to the one Pi process
 * (pid and start). A last round, before the answer is used, reads the extension, the front and herdr's record again;
 * anything that moved meanwhile, or a file that now exists, names no session (a later lookup finds the written one).
 */
async function freshSession(
  paneId: string,
  options: PiTranscriptOptions,
  { agent, session, bridge, live, reported, store, platform }: {
    agent: NonNullable<Awaited<ReturnType<typeof agentGet>>>; session: AgentSessionInfo | null | undefined;
    bridge: PiForegroundBridge; live: { path: string; freshGeneration?: string | undefined }; reported: string; store: string; platform: NodeJS.Platform;
  },
): Promise<{ unwritten: { id: string; path: string }; fresh: { named: string; pid: number; started: number; generation?: string } } | null> {
  // only a write check that confirms the extension twice, with the branch required, takes an unwritten session
  if (!options.confirmExtensionSession || !options.requireBranch) return null;
  const unwritten = unwrittenSession(reported, store);
  if (unwritten === null || piUnwrittenHeaderId(unwritten.path) === null) return null;
  const before = await startedProcess(bridge.pid, options.processStart);
  if (before === null) return null;
  options.onRound?.();
  const [again, front, last, started] = await Promise.all([
    (options.agentAfter ?? (() => agentGet(paneId)))().catch(() => null).then((record) => {
      if (record) options.onAgent?.(record);
      return record;
    }),
    bridge.still().catch(() => false),
    bridgeState(bridge.socket, undefined, platform),
    startedProcess(bridge.pid, options.processStart),
  ]);
  const key = agentSessionKey(session ?? null), after = agentSessionKey(again?.agent_session ?? null);
  const appeared = key === null && after !== null && again?.agent_session?.agent === "pi" && again.agent_session.source === "herdr:pi"
    && again.agent_session.kind === "path" && again.agent_session.value === live.path;
  if (!again || labelledAgent(again.agent) !== "pi" || again.terminal_id !== agent.terminal_id || (after !== key && !appeared) || !front) return null;
  if (last?.pid !== bridge.pid || last.sessionFile !== live.path || last.fresh !== true || last.selection !== null) return null;
  if (last.freshGeneration !== live.freshGeneration) return null;
  if (started === null || started.started !== before.started) return null;
  // still absent after the last read, still where Pi's store is
  const still = unwrittenSession(reported, store);
  if (still === null || still.path !== unwritten.path) return null;
  return {
    unwritten: still,
    fresh: { named: reported, pid: before.pid, started: before.started, ...(live.freshGeneration !== undefined ? { generation: live.freshGeneration } : {}) },
  };
}
