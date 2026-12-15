import { join } from "node:path";
import { accessSync, constants, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { type AdapterOptions, coreWire } from "./core-wire.ts";
import { forwarding, serveWire } from "../herdr/wire.ts";
import { typingLeases } from "../terminal/typing-lease.ts";
import { holdPresence, type Presence } from "../platform/presence.ts";
import { HcConnection, HcError, HcReplyError, type HcTransport } from "../../../packages/hc/connection.ts";
import { spawnHcConnect } from "./hc-connect.ts";
import { MachineScopedConnection } from "./machine-scope.ts";
import { SeenMarker } from "../../../packages/hc/seen-label.ts";
import { SHARED_SESSION, appOwnsSession, readAppRecord } from "../../../packages/hc/app-session.ts";
import { sameSocket } from "../../../packages/hc/test-session.ts";
import { editHcConfig, hcConfigPath, withHistoryMb } from "./hc-config.ts";
import { writeRestoreScreen } from "./restore-screen.ts";
import { answeredTerminalEnv, coreEnvironment, coreStartEnv, lacksLoginEnv, shellHooksFor, terminalEnvFor, userTerminalEnv } from "./terminal-env.ts";
import { existsSync } from "node:fs";
import { coreAnswers, coreSocket, coreStateFolder } from "../../../packages/hc/core-socket.ts";
import { CoreResumeWords } from "./resume-words.ts";
import { herdrSocketPath } from "../herdr/client.ts";
import { BUNDLED_PROBE_TIMEOUT_MS, findHc, runningCoreFacts, setRunningCoreFacts, type FoundHc } from "./discovery.ts";
import { newerHcWaiting } from "./newer-hc.ts";
import { adapterAddress } from "./pipe.ts";
import { HERDR_CORE, serveRuntime } from "../runtime/capabilities.ts";
import { holdStateFolder, refuseStateFolderEntry, repairForHold, type StateFolderHold, StateFolderRefusal, stateFolderEntry } from "../platform/state-folder.ts";
import { HC_UPDATE_REQUIRED, supportedHcVersion } from "../../../packages/protocol/hc-version.ts";
import type { RuntimeName } from "../../../packages/protocol/machines.ts";
import { type CoreEndpoint, coreEndpoint, CoreLockRefusal, readServer, refusalText, ServerRecord, takeCoreLock } from "./core-lock.ts";

export type Runtime = RuntimeName;

let chosen: Runtime | null = null;

export function setRuntime(runtime: Runtime | null): void {
  chosen = runtime;
}

export function runtime(): Runtime {
  if (chosen !== null) return chosen;
  const value = process.env["OVIS_RUNTIME"];
  if (value === undefined || value === "" || value === "herdr") return "herdr";
  if (value === "herdr-core") return value;
  throw new Error(`OVIS_RUNTIME=${value} is not a runtime Ovis knows: use herdr (the default) or herdr-core`);
}

let found: string | null = null;

let search: (() => Promise<FoundHc | null>) | null = null;
let recovering: Promise<void> | null = null;
let lost = false;
/** a search that found nothing is not run again sooner: each one runs the login shell and every candidate */
const RECOVERY_GAP_MS = 10_000;
let searchedAt = 0;
/** what hcBin answers meanwhile: a path that cannot exist (/dev/null is no folder), so nothing unverified runs */
export const HC_MOVED = "/dev/null/herdr-core-moved";

/**
 * Once an update moved the one found, nothing but a freshly verified hc is handed out: the start's
 * own search runs again (the login shell's PATH included, every candidate asked `--version`
 * afresh), and until it finds one this answers HC_MOVED, which no spawn can run, so even a file
 * that reappears at the old path is not run unchecked.
 */
export function hcBin(): string {
  if (found !== null && search !== null && !lost && !existsSync(found)) lost = true;
  if (lost && search !== null && recovering === null && Date.now() - searchedAt >= RECOVERY_GAP_MS) {
    const again = search;
    searchedAt = Date.now();
    recovering = again().then((core) => {
      if (core !== null && supportedHcVersion(core.version) && search === again) { found = core.bin; lost = false; }
    }, () => {}).finally(() => { recovering = null; });
  }
  if (lost) return HC_MOVED;
  return found ?? (process.env["OVIS_HC_BIN"] || "hc");
}

export function hcRecovery(): Promise<void> | null {
  return recovering;
}

/**
 * herdr-core itself could not be found, started or reached. The only failure a found or saved herdr-core falls back
 * to herdr from (runtime-start.ts): any other start error, a refused state folder above all, stops the server.
 */
export class CoreStartFailed extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "CoreStartFailed";
  }
}

export class NoHerdrCoreError extends CoreStartFailed {
  constructor(message: string) {
    super(message);
    this.name = "NoHerdrCoreError";
  }
}

export function hcMachine(): { name: string; id: string } | null {
  const name = process.env["OVIS_HC_MACHINE"];
  const id = process.env["OVIS_HC_MACHINE_ID"];
  return name && id ? { name, id } : null;
}

export function hcEnv(): Record<string, string | undefined> | undefined {
  const kept = process.env["OVIS_HC_ENV"];
  return kept ? { ...process.env, ...(JSON.parse(kept) as Record<string, string>) } : undefined;
}

/**
 * The core this process's server holds (core-lock.ts), as the start that won its lock named it, until that start ends.
 * It only says which core that is: the line to it is pinned by the start's own connection (connectionTo), which a
 * start that lost the lock never touches.
 */
let heldEndpoint: string | null = null;

export function coreSocketPath(): string {
  return heldEndpoint ?? coreSocket({ env: hcEnv() ?? process.env }).path;
}

/** The core this process's server holds, or null while it holds none: never hc's settings read again. */
export function heldCoreEndpoint(): string | null {
  return heldEndpoint;
}

/**
 * The core that tells one herdr from the next, for what is kept per herdr (drafts, lens, finishes), while HERDR_SOCKET
 * names this runtime's adapter: that socket is made anew by every server start while the core and its terminals live
 * on. It is the core `hc connect` reached as the runtime started, fixed then as the adapter's address is: its socket as
 * hc names it and the pid it answered with, so a core behind a file that outlived another (a tunnel, an inode a
 * remount gave out again) is still another. null where HERDR_SOCKET's own file says it: another runtime, another
 * machine's terminals, Windows (the core's named pipe has no file), or an answering core that did not say its pid at
 * the start.
 */
export function coreIdentity(): { socket: string; pid: number } | null {
  return reached !== null && herdrSocketPath() === adapterSocket ? reached : null;
}

/** how long a start waits for the core to answer `server.status` before failing as CoreStartFailed */
const REACHED_TIMEOUT_MS = 5_000;

async function reachedCore(hc: HcConnection, timeoutMs = REACHED_TIMEOUT_MS, warnMissingPid = true): Promise<{ socket: string; pid: number } | null> {
  try {
    const { pid } = await hc.call("server.status", {}, timeoutMs);
    if (typeof pid !== "number") {
      if (warnMissingPid) console.warn("[herdr-core] the core did not say its pid: drafts and views are kept for this server's run only");
      return null;
    }
    return { socket: coreSocketPath(), pid };
  } catch (error) {
    // An incompatible core answered. Its terminals must not be replaced with a different runtime.
    if (error instanceof HcError && (error.kind === "live_core_refused" || error.kind === "bad_hello")) throw error;
    // A refusal of server.status alone still proves that the core answered.
    if (error instanceof HcReplyError) {
      if (warnMissingPid) console.warn(`[herdr-core] the core did not say its pid (${error.message}): drafts and views are kept for this server's run only`);
      return null;
    }
    throw new CoreStartFailed(`herdr-core did not answer: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

/** HERDR_SOCKET as this process had it before startRuntime pointed it at the adapter (null until then): a core `hc connect` starts hands its env to every pane */
let herdrSocketBefore: { HERDR_SOCKET: string | undefined } | null = null;
let adapterSocket: string | null = null;
let reached: { socket: string; pid: number } | null = null;

let terminalEnvironment: Record<string, string> = {};
/** the run of the server's core that is current: what an earlier run found of its core is dropped */
let run = 0;
let facts: Promise<void> = Promise.resolve();
/** Settles once what this run finds of its running core for Settings (discovery.ts runningCoreFacts) is told. */
export function coreFactsSettled(): Promise<void> {
  return facts;
}

let connection: HcConnection | null = null;

/** the runtime this process serves, from its start's return until its stop let go of the core */
let current: ServedRuntime | null = null;

/**
 * Stops the runtime this process serves, if any: the one way out for a server whose start failed after the runtime
 * started, whatever failed (the entry's boundary), so the core's record is cleared and its lock let go of in order.
 */
export function stopServedRuntime(): Promise<void> {
  return current?.stop() ?? Promise.resolve();
}

let marker: SeenMarker | null = null;

export function coreSeenMarker(): SeenMarker {
  marker ??= new SeenMarker(coreConnection());
  return marker;
}

const REMOTE_HC_TIMEOUT_MS = 30_000;

/**
 * A line to the core whose every `hc connect`, reconnects included, runs with HC_SOCKET=`endpoint` where one is given
 * (a later change of hc's settings or of HC_SOCKET reaches no other core), and none once `revoked` says so: a run that
 * ended opens nothing again.
 */
function connectionTo(endpoint: string | null, revoked: () => boolean, connect: (bin: string, env?: Record<string, string | undefined>) => HcTransport = spawnHcConnect, local?: RuntimeAgents["localConnection"]): HcConnection {
  const spawn = () => {
    if (revoked()) throw new HcError("closed", "this server no longer serves the core: its line is not opened again");
    return connect(hcBin(), { ...coreStartEnv({ ...(hcEnv() ?? process.env), ...herdrSocketBefore }, terminalEnvironment), ...(endpoint === null ? {} : { HC_SOCKET: endpoint }) });
  };
  const machine = hcMachine();
  if (!machine && endpoint && local && process.platform !== "win32") return local(spawn, endpoint, revoked);
  return machine === null ? new HcConnection(spawn) : new MachineScopedConnection(spawn, machine.name, machine.id, { timeoutMs: REMOTE_HC_TIMEOUT_MS });
}

/** The line of the runtime this process serves, or one to the core hc's settings name where none runs. */
export function coreConnection(): HcConnection {
  connection ??= connectionTo(null, () => false);
  return connection;
}

/**
 * Sets hc's `restore_screen` (restore-screen.ts) to the person's choice, on this PC's own core only, where it has the
 * key (hc 0.1.23) and its settings file is the one `hc help` names (Linux, macOS). Nothing else is written.
 */
export async function coreRestoreScreen(on: boolean): Promise<void> {
  if (runtime() !== "herdr-core" || connection === null || hcMachine() !== null || (process.platform !== "linux" && process.platform !== "darwin")) return;
  await connection.hello();
  writeRestoreScreen(hcConfigPath(hcEnv() ?? process.env), on);
}

/**
 * Writes hc's `history_mb` (hc-config.ts withHistoryMb) where this PC's own core's settings file names none, as
 * coreRestoreScreen writes its key. hc starts the terminals that come after with it; a running hc is not restarted.
 */
export function coreHistoryBudget(): void {
  if (runtime() !== "herdr-core" || connection === null || hcMachine() !== null || (process.platform !== "linux" && process.platform !== "darwin")) return;
  editHcConfig(hcConfigPath(hcEnv() ?? process.env), withHistoryMb);
}

/**
 * What a start writes into hc's settings file by itself: `history_mb` where it names none (coreHistoryBudget), and the
 * person's saved `restore_screen` again (coreRestoreScreen). The desktop app's server writes neither unless the core it
 * serves is positively the app's: its session one the app owns (app-session.ts appOwnsSession: the shared session never
 * is) and the endpoint the app recorded for it the very one this server locked and serves (heldCoreEndpoint), never
 * hc's settings read again, which may name another socket by then. No held endpoint or no record: no write.
 * Otherwise that file is the person's own hc's, changed only when they change the setting here. A write that fails is logged.
 */
export async function startCoreConfig(restoreLostScreen: unknown, env: Record<string, string | undefined> = process.env): Promise<void> {
  const file = env["OVIS_DESKTOP_APP"] === "1" ? env["OVIS_APP_SESSION_FILE"] : undefined;
  if (file !== undefined) {
    const held = heldCoreEndpoint();
    const session = (hcEnv() ?? env)["HC_SESSION"]?.trim() || SHARED_SESSION;
    const record = readAppRecord(file);
    if (held === null || record === null || !appOwnsSession(session, record.session) || record.endpoint === null || sameSocket(record.endpoint) !== sameSocket(held)) return;
  }
  try { coreHistoryBudget(); }
  catch (error) { console.warn(`herdr-core: history_mb could not be written: ${error instanceof Error ? error.message : String(error)}`); }
  if (typeof restoreLostScreen === "boolean") await coreRestoreScreen(restoreLostScreen).catch((error: unknown) => console.warn(`herdr-core: restore_screen could not be written: ${error instanceof Error ? error.message : String(error)}`));
}

/** A herdr-core this server serves: the address its calls name (HERDR_SOCKET), and its stop, which may first let the labels it is writing finish. */
export interface ServedRuntime {
  socketPath: string;
  /** ends it in order (startRuntime's finish): settled once the core's lock is let go of; asked again, the same stop */
  /** this server's hold on its state folder, which claimStateFolder checks the folder at the path against */
  held: StateFolderHold;
  stop: (options?: { drain?: boolean }) => Promise<void>;
  /** where this server opens, named in the core's record for a second server it refuses (core-lock.ts); never fails */
  listening: (url: string) => Promise<void>;
}

/**
 * What herdr-core reads off this PC's agents, handed in by the entry: the two OpenCode readers the adapter is given
 * (AdapterOptions) and the maker of the resume reports (null where this PC's processes cannot be read). Neither is
 * called for another machine's terminals.
 */
export interface RuntimeAgents {
  localConnection?: (spawn: () => HcTransport, endpoint: string, revoked: () => boolean) => HcConnection;
  adapter: Required<Omit<AdapterOptions, "otherMachine" | "platform" | "processTable" | "terminalEnv" | "codexSession">>;
  codexSession?: (shellHost: string | undefined) => NonNullable<AdapterOptions["codexSession"]>;
  resumeReports: (hc: HcConnection, platform: NodeJS.Platform) => { start(): void; stop(): Promise<void> } | null;
  /**
   * local patch 15: serves what this PC's programs reported about themselves (`words`, hc's records) with what this
   * server wrote for them under `stateDir` (agents/codex/codex-self-report.ts), from the start to the stop. None: no
   * report of a program's own is read.
   */
  selfReports?: { start: (stateDir: string, words: Pick<CoreResumeWords, "read">) => void; stop: () => void };
}

/** whether this process may read the folder `dir`, as its hold must open it to lock it */
const readable = (dir: string): boolean => {
  try { accessSync(dir, constants.R_OK); return true; } catch { return false; }
};

export interface StartRuntimeOptions {
  connect?: (bin: string, env?: Record<string, string | undefined>) => HcTransport;
  reachedTimeoutMs?: number;
}

export async function startRuntime(stateDirGiven: string, agents: RuntimeAgents, find: (onRefused?: (bin: string, reason: string) => void) => Promise<FoundHc | null> = (onRefused) => findHc(onRefused ? { onRefused } : {}),
  terminalEnv: () => Promise<Record<string, string>> = () => userTerminalEnv(hcEnv() ?? process.env),
  options?: StartRuntimeOptions): Promise<ServedRuntime | null> {
  if (runtime() !== "herdr-core") return null;
  const platform = process.platform;
  if (platform !== "linux" && platform !== "darwin" && platform !== "win32") {
    throw new Error(`OVIS_RUNTIME=herdr-core is served on Linux, macOS and Windows, not ${platform}`);
  }
  // The terminals' environment is read while hc is looked for (both run a login shell); another machine's
  // terminals are not this PC's user's, and keep that machine's own.
  const failed = (error: unknown): Record<string, string> => {
    console.warn(`[herdr-core] terminals start without the login shell's environment: ${error instanceof Error ? error.message : String(error)}`);
    return {};
  };
  const reading = hcMachine() === null ? terminalEnv().catch(failed) : Promise.resolve({});
  const unix = platform !== "win32";
  const stateDir = stateFolderEntry(stateDirGiven, platform);
  // this start's hold on the state folder, let go of by its own failure or stop only
  let release: () => void = () => {};
  // the folder hold itself, which claimStateFolder checks the folder at the path against (ServedRuntime.held)
  let folderHeld: StateFolderHold = () => {};
  let address: string;
  /** the core this start holds the lock of and pins its line to: null for another machine's core, which takes none */
  let endpoint: CoreEndpoint | null = null;
  // a server of the previous version takes no lock: its adapter's socket (or this version's presence) says it serves the
  // folder. Asked before this server reaches the core, so a refused start restarts nothing there
  const refuseServedAddress = async (): Promise<string> => {
    // on Windows the pipe is named after the folder itself: a junction or a short (8.3) spelling of it names the same pipe
    const at = adapterAddress(unix ? stateDir : realpathSync.native(stateDir), platform);
    if (await coreAnswers(at)) throw new StateFolderRefusal("Another Ovis owns this state directory: the herdr-core socket is still listening");
    return at;
  };
  try {
    // the folder as it is now is checked before the core is looked for, so no failure to find one (a core gone since the
    // server's choice included) skips a refusal: a server only ever falls back to herdr on a folder found safe. Read
    // only, so a start that finds no core makes nothing
    if (lstatSync(stateDir, { throwIfNoEntry: false }) !== undefined) {
      refuseStateFolderEntry(stateDir, platform);
      await refuseServedAddress();
    }
    // before the first `hc connect`: the plugin's or a service's PATH may not hold hc, or hold another one
    const refused: string[] = [];
    const core = await find((bin, reason) => { refused.push(`${bin}: ${reason}`); });
    if (core === null) {
      const passedOver = refused.length === 0 ? "" : ` Passed over as another account could change them: ${refused.join("; ")}. ${unix ? "Make the folder yours alone (`chmod g-w <folder>`)" : "Keep hc inside your profile folder"} or set OVIS_HC_BIN to the hc you trust.`;
      const named = process.env["OVIS_HC_BIN"];
      if (named && process.env["OVIS_HC_BIN_BUNDLED"] === "1") throw new NoHerdrCoreError(`no herdr-core found: the app's own hc (OVIS_HC_BIN=${named}) did not answer \`--version\` with \`hc …\` within ${BUNDLED_PROBE_TIMEOUT_MS / 1000}s, nor did herdr-core or hc in ~/.local/bin, /opt/homebrew/bin, /usr/local/bin, mise, Nix, cargo, the PATH or the login shell's PATH. Reinstall the app, or install herdr-core (https://herdr.dev/core).${passedOver}`);
      if (named) throw new NoHerdrCoreError(`no herdr-core found: OVIS_HC_BIN (${named}) did not answer \`--version\` with \`hc …\`, and no other hc is run while it is set. Fix OVIS_HC_BIN or unset it.${passedOver}`);
      throw new NoHerdrCoreError(`no herdr-core found: no OVIS_HC_BIN, nor herdr-core or hc in ~/.local/bin, /opt/homebrew/bin, /usr/local/bin, mise, Nix, cargo, the PATH or the login shell's PATH, answered \`--version\` with \`hc …\` (one in a folder another account can change is not run). Install herdr-core (https://herdr.dev/core) or set OVIS_HC_BIN to its full path.${passedOver}`);
    }
    if (!supportedHcVersion(core.version)) throw new Error(HC_UPDATE_REQUIRED);
    // the app's own hc did not answer: say which one runs instead, once, as the server starts
    if (core.insteadOf) console.warn(`[herdr-core] the app's own hc (${core.insteadOf}) did not answer \`--version\` within ${BUNDLED_PROBE_TIMEOUT_MS / 1000}s; using ${core.bin} (hc ${core.version}) instead`);
    // the folder this start makes or keeps is checked again
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    // a link, a junction or another account's folder is refused before anything is changed (its lock never follows one
    // either), so that refusal changes nothing
    refuseStateFolderEntry(stateDir, platform);
    // an owner's folder it may not read cannot be opened to be held: that one alone is made readable first, on that very
    // folder on Linux (repairForHold); a readable folder's mode is changed only once held
    if (unix && !readable(stateDir)) repairForHold(stateDir, platform);
    // one server serves herdr-core from a state folder: a second one's labels, resumes and moves would race the first's.
    // Taken before this server touches the core; the adapter's socket still refuses a server of the previous version,
    // which takes no such lock
    const folderHold = holdStateFolder(stateDir, platform);
    folderHeld = folderHold;
    release = folderHold;
    // made the owner's alone once held, on the very folder held: a start another Ovis's hold refuses changes no mode
    folderHold.chmod?.(0o700);
    address = await refuseServedAddress();
    // one Ovis serves a core (core-lock.ts): its lock is taken before this server reaches the core at all, and held
    // until it ends. Another machine's core is that machine's own server's to hold
    if (hcMachine() === null) {
      // the core as this start's own settings name it: a start that loses the lock changes nothing of the holder's
      const named = coreEndpoint(coreSocket({ env: hcEnv() ?? process.env }).path, platform);
      const letGoOfCore = takeCoreLock(named, platform);
      // the holder named as its record says, read over the socket itself: nothing here starts a core
      if (letGoOfCore === null) throw new CoreLockRefusal(refusalText(await readServer(named.path), named.path));
      // a predecessor's typing leases on this core are unknown here: no write until they have surely run out
      typingLeases.fence();
      endpoint = named;
      const letGoOfFolder = release;
      release = () => {
        try { letGoOfCore(); }
        finally { letGoOfFolder(); }
      };
    }
    // the hc this server runs, once it won the core: a refused start leaves the holder's as it was
    found = core.bin;
    search = find;
  } catch (error) {
    // the hold this start took is let go of with its failure, so a later start in this process begins afresh
    const letGo = release;
    release = () => {};
    try { letGo(); }
    catch (releaseError) { console.warn(`[herdr-core] a failed start did not let go of the state folder: ${releaseError instanceof Error ? releaseError.message : String(releaseError)}`); }
    await reading;
    throw error;
  }
  let core: ReturnType<typeof coreWire> | null = null;
  let unserve: (() => void) | null = null;
  let presence: Presence | null = null;
  let resumes: ReturnType<RuntimeAgents["resumeReports"]> = null;
  let hc: HcConnection | null = null;
  let record: ServerRecord | null = null;
  /** once this start ends, nothing more is asked of the core for Settings; `asking`: what it asked and has no answer to yet */
  let ending = false;
  const asking = new Set<Promise<unknown>>();
  /** the adapter's calls handed over and not answered yet: one may still write to the core (a shell's terminal.run) */
  const handed = new Set<Promise<unknown>>();
  /** once the run let go of the core, its line opens nothing again */
  let revoked = false;
  let stopping: Promise<void> | null = null;
  /** what this start returns, once it does: a failed start never had one */
  let mine: ServedRuntime | null = null;
  let coreRuns = false;
  try {
    // a core this server's `hc connect` may start keeps the environment it is started in: wait for the read.
    // One already running has its own, and its terminals wait for the read themselves (terminalEnvFor), so
    // the server does not wait on a slow profile at its start
    coreRuns = await coreAnswers(endpoint?.path ?? coreSocketPath());
    if (!coreRuns) terminalEnvironment = await reading;
    // the line to the core and its answers: what fails here is herdr-core itself (CoreStartFailed), which a found or
    // saved herdr-core falls back to herdr from; nothing else in this start is
    if (endpoint !== null) heldEndpoint = endpoint.path;
    try {
      hc = connectionTo(endpoint?.path ?? null, () => revoked, options?.connect, options?.connect ? undefined : agents.localConnection);
      connection = hc;
      const reached_ = hc;
      if (coreRuns) void reading.then((env) => { if (connection === reached_) terminalEnvironment = env; });
      // herdr-core's answers (core-wire.ts): this server's own calls reach them in this process at the address
      // (apps/host/herdr/wire.ts), and nothing of herdr-core listens for another process
      const local = hcMachine() === null;
      const starter = local ? hcEnv() ?? process.env : process.env;
      const hooks = local && unix ? shellHooksFor(join(stateDir, "shell"), starter) : undefined;
      core = coreWire(hc, (terminal, turn, labels) => coreSeenMarker().observe(terminal, turn, labels),
        local ? {
          ...agents.adapter,
          ...(agents.codexSession && { codexSession: agents.codexSession(hooks?.codexHost) }),
          terminalEnv: terminalEnvFor(hc, reading, starter, coreEnvironment, hooks),
        } : { otherMachine: true });
    } catch (error) {
      throw new CoreStartFailed(`herdr-core could not be reached: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    // which Ovis holds the core's lock, for a second server's message: first written once this server listens (listening),
    // past every check that may still refuse its start, so a refused start writes nothing there
    if (hcMachine() === null) record = new ServerRecord(hc!, { pid: process.pid, state: realpathSync.native(stateDir), desktop: process.env["OVIS_DESKTOP_APP"] === "1" });
    // A presence at the address (platform/presence.ts), which speaks nothing, is what an SSH peer checks and what keeps a
    // server of the previous version, which takes no folder lock, out: its probe (POSIX) or its bind (a Windows pipe)
    // finds it held
    presence = await holdPresence(address, platform, folderHeld);
    unserve = serveWire(address, forwarding(core.wire, (call) => {
      handed.add(call);
      const done = () => handed.delete(call);
      call.then(done, done);
    }));
    // how its Claude or Codex comes back after hc lost a kept terminal, read off this PC's processes: another machine's are not here
    // local patch 15: the reports hc keeps (read only, its state folder for this core) and the ones this server wrote (its own)
    if (hcMachine() === null && agents.selfReports !== undefined) {
      const reachedHc = hc;
      agents.selfReports.start(stateDir, new CoreResumeWords(coreStateFolder({ env: hcEnv() ?? process.env, platform }), () => reachedHc.hello().then((hello) => hello.core.id, () => null)));
    }
    resumes = hcMachine() === null ? agents.resumeReports(hc, platform) : null;
    if (herdrSocketBefore === null || process.env["HERDR_SOCKET"] !== adapterSocket) herdrSocketBefore = { HERDR_SOCKET: process.env["HERDR_SOCKET"] };
    // before the server reads its first snapshot: confirm the core answers, and (on Unix) fix what it names the herdr
    // by for the run; HERDR_SOCKET stays untouched if the core fails to answer so a fallback to herdr keeps the old one
    const identity = hcMachine() === null ? await reachedCore(hc, options?.reachedTimeoutMs, unix) : null;
    reached = unix ? identity : null;
    adapterSocket = address;
    process.env["HERDR_SOCKET"] = address;
    serveRuntime(HERDR_CORE);
    // its first call starts `hc connect`, which takes HERDR_SOCKET as it was before the adapter's (herdrSocketBefore)
    resumes?.start();
  } catch (error) {
    // a start that fails leaves nothing it started: no adapter, no line to the core, no hold on the folder, so a later
    // start in this process begins afresh. The start's own failure is what the caller is told; one in cleaning up
    // after it is logged. Its resume reports' sweep is waited for in finish
    void resumes?.stop();
    agents.selfReports?.stop();
    unserve?.();
    if (presence !== null) await Promise.resolve().then(() => presence!.stop()).catch((stopError: unknown) => console.warn(`[herdr-core] a failed start's presence did not stop: ${stopError instanceof Error ? stopError.message : String(stopError)}`));
    if (core !== null) await Promise.resolve().then(() => core!.stop()).catch((stopError: unknown) => console.warn(`[herdr-core] a failed start's answers did not stop: ${stopError instanceof Error ? stopError.message : String(stopError)}`));
    // awaited, so the core's record is cleared before the caller exits on this failure
    try { await finish(); }
    catch (cleanupError) { console.warn(`[herdr-core] a failed start did not let go of everything: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`); }
    throw error;
  }
  const won = hc!;
  // what this start asks of the core for Settings: refused once this start ends, and each call it made is waited for
  const asked: Pick<HcConnection, "call" | "hello"> = {
    hello: () => {
      if (ending) return Promise.reject(new HcError("cancelled", "this server is stopping: it asks the core nothing more"));
      const hello = won.hello();
      asking.add(hello);
      const done = () => asking.delete(hello);
      hello.then(done, done);
      return hello;
    },
    call: (method, params, timeoutMs, cancel) => {
      if (ending) return Promise.reject(new HcError("cancelled", "this server is stopping: it asks the core nothing more"));
      const call = won.call(method, params, timeoutMs, cancel);
      asking.add(call);
      const done = () => asking.delete(call);
      call.then(done, done);
      return call;
    },
  };
  // What Settings says of this PC's running core, found once per run and dropped with it. No core is restarted: no
  // process of Ovis starts one as its own child (`hc connect` and `hc server start` leave it to a process of its own), so
  // nothing here can prove which core a restart would reach. A core that hands the terminals it starts by itself a
  // NO_COLOR the login does not set keeps it until it stops; Ovis's own terminals get colour back meanwhile (forCore)
  if (unix && hcMachine() === null) {
    const current = ++run;
    const source = hcEnv() ?? process.env;
    const told = (found: { newer_waiting?: true; login_env_missing?: true }) => { if (current === run) setRunningCoreFacts({ ...runningCoreFacts(), ...found }); };
    facts = Promise.all([
      asked.hello().then((hello) => newerHcWaiting(hello.version, process.env, source)).then((newer) => told(newer ? { newer_waiting: true } : {})),
      reading.then(async () => {
        const login = answeredTerminalEnv(source);
        const core = coreRuns && login !== null ? await coreEnvironment(asked) : null;
        if (core !== null && login !== null && lacksLoginEnv(core, login)) told({ login_env_missing: true });
      }),
    ]).then(() => {}, (error: unknown) => {
      // a start that is ending refuses the reads itself (asked): that is no failure to tell
      if (!ending) console.warn(`[herdr-core] what Settings says of the running core could not be read: ${error instanceof Error ? error.message : String(error)}`);
    });
  }
  const held = presence;
  const answers = core!;
  const unserved = unserve!;
  const served = address!;
  const publishing = record;
  mine = {
    socketPath: served,
    held: folderHeld,
    listening: (url) => publishing?.publish(url) ?? Promise.resolve(),
    // once: a stop asked again (a failed start's boundary after a branch that stopped already) is the same stop
    stop: (options) => stopping ??= (async () => {
      // no new work: no report, no call through the adapter, no new viewer, and no read for Settings while it drains
      ending = true;
      void resumes?.stop();
      agents.selfReports?.stop();
      let failed: { error: unknown } | null = null;
      try {
        unserved();
        held?.stop();
        // the labels it is still writing are let finish first when asked to (sessionLabeler's drain)
        await answers.stop(options);
      } catch (error) { failed = { error }; }
      await finish();
      if (failed !== null) throw failed.error;
    })(),
  };
  current = mine;
  return mine;

  /**
   * Ends this start, in order, on every way out: the core is asked nothing new (Settings' reads are refused and the
   * calls they made are answered, the resume reports' sweep is over, every adapter call already handed over has its
   * answer), this server's record is cleared, the line is closed for good, and only then is the core's lock let go of,
   * with the state folder's. So the next server reaches a core no write of this one can still reach.
   */
  async function finish(): Promise<void> {
    const letGo = release;
    release = () => {};
    try {
      ending = true;
      await resumes?.stop();
      await Promise.allSettled([...asking]);
      await Promise.allSettled([...handed]);
      await record?.clear();
      record = null;
    } finally {
      revoked = true;
      try { hc?.close(); }
      finally {
        try { clearRun(); }
        finally { letGo(); }
      }
    }
  }

  function clearRun(): void {
    if (mine !== null && current === mine) current = null;
    if (endpoint !== null && heldEndpoint === endpoint.path) heldEndpoint = null;
    if (connection === hc) connection = null;
    marker = null;
    terminalEnvironment = {};
    serveRuntime(null);
    run++;
    setRunningCoreFacts({});
    reached = null;
    found = null;
    search = null;
    lost = false;
    searchedAt = 0;
  }
}
