import { join } from "node:path";
import { AcpChildren } from "../acp/children.ts";
import { chmodSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { startHerdrCoreAdapter, type HerdrCoreAdapter } from "./adapter.ts";
import { HcConnection, HcReplyError } from "./connection.ts";
import { spawnHcConnect } from "./hc-connect.ts";
import { MachineScopedConnection } from "./machine-scope.ts";
import { SeenMarker } from "./seen-label.ts";
import { hcConfigPath, restoreScreenSupported, writeRestoreScreen } from "./restore-screen.ts";
import { answeredTerminalEnv, coreEnvironment, coreStartEnv, fixCoreEnvironment, terminalEnvFor, userTerminalEnv } from "./terminal-env.ts";
import { existsSync } from "node:fs";
import { createConnection } from "node:net";
import { coreSocket } from "./core-socket.ts";
import { herdrSocketPath } from "../herdr/client.ts";
import { BUNDLED_PROBE_TIMEOUT_MS, findHc, type FoundHc } from "./discovery.ts";
import { adapterAddress } from "./pipe.ts";
import { platformProcesses, ResumeReports } from "./resume-report.ts";
import { opencodeDatabasePath, opencodeRootSessions, opencodeSessionsTitled, opencodeTabsOn } from "../opencode.ts";
import { processEnvironment } from "../letta-store.ts";
import { HERDR_CORE, serveRuntime } from "../runtime/capabilities.ts";
import type { RuntimeName } from "../../shared/machines.ts";

export type Runtime = RuntimeName;

let chosen: Runtime | null = null;

export function setRuntime(runtime: Runtime | null): void {
  chosen = runtime;
}

export function runtime(): Runtime {
  if (chosen !== null) return chosen;
  const value = process.env["OVIS_RUNTIME"];
  if (value === undefined || value === "" || value === "herdr") return "herdr";
  if (value === "herdr-core" || value === "alt-runtime") return value;
  throw new Error(`OVIS_RUNTIME=${value} is not a runtime Ovis knows: use herdr (the default), herdr-core or alt-runtime`);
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
      if (core !== null && search === again) { found = core.bin; lost = false; }
    }, () => {}).finally(() => { recovering = null; });
  }
  if (lost) return HC_MOVED;
  return found ?? (process.env["OVIS_HC_BIN"] || "hc");
}

export function hcRecovery(): Promise<void> | null {
  return recovering;
}

export class NoHerdrCoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoHerdrCoreError";
  }
}

export class NoAltRuntimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoAltRuntimeError";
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

export function coreSocketPath(): string {
  return coreSocket({ env: hcEnv() ?? process.env }).path;
}

/**
 * The core that tells one herdr from the next, for what is kept per herdr (drafts, lens, finishes), while HERDR_SOCKET
 * names this runtime's adapter: that socket is made anew by every server start while the core and its terminals live
 * on. It is the core `hc connect` reached as the runtime started, fixed then as the adapter's address is: its socket as
 * hc names it and the pid it answered with, so a core behind a file that outlived another (a tunnel, an inode a
 * remount gave out again) is still another. null where HERDR_SOCKET's own file says it: another runtime, another
 * machine's terminals, Windows (the core's named pipe has no file), or a core that did not answer at the start.
 */
export function coreIdentity(): { socket: string; pid: number } | null {
  return reached !== null && herdrSocketPath() === adapterSocket ? reached : null;
}

/** how long a start waits for the core to say its pid; past it the adapter's socket names the herdr, as before herdr-core had one */
const REACHED_TIMEOUT_MS = 5_000;

async function reachedCore(hc: HcConnection): Promise<{ socket: string; pid: number } | null> {
  try {
    return { socket: coreSocketPath(), pid: (await hc.call("server.status", {}, REACHED_TIMEOUT_MS)).pid };
  } catch (error) {
    // a core that cannot be reached at all is reported by every call the server makes to it; one that answers without its pid only here
    if (error instanceof HcReplyError) console.warn(`[herdr-core] the core did not say its pid (${error.message}): drafts and views are kept for this server's run only`);
    return null;
  }
}

/**
 * Whether a core answers on `path`: a connect, not the file, decides, as a core that crashed or was
 * killed leaves its socket file (on macOS in the state folder, also across a reboot).
 */
function coreAnswers(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createConnection(path);
    const done = (answers: boolean) => { probe.destroy(); resolve(answers); };
    probe.setTimeout(1000, () => done(false));
    probe.once("connect", () => done(true));
    probe.once("error", () => done(false));
  });
}

/** HERDR_SOCKET as this process had it before startRuntime pointed it at the adapter (null until then): a core `hc connect` starts hands its env to every pane */
let herdrSocketBefore: { HERDR_SOCKET: string | undefined } | null = null;
let adapterSocket: string | null = null;
let reached: { socket: string; pid: number } | null = null;
let children: AcpChildren | null = null;

/** The registry of this runtime only, never a terminal with the same address on another core. */
export function coreAcp(): AcpChildren | null {
  return process.env["HERDR_SOCKET"] === adapterSocket ? children : null;
}

let terminalEnvironment: Record<string, string> = {};
/** a running core's environment is fixed once per server (fixCoreEnvironment), never again after its restart */
let coreEnvironmentFixed = false;
let coreFix: Promise<void> = Promise.resolve();
/**
 * Settles once a running core's environment was fixed or found right: what reads the core's terminals at the start (ACP
 * restore) waits for it, as the restart ends every connection to the core meanwhile.
 */
export function coreEnvironmentSettled(): Promise<void> {
  return coreFix;
}
/** the PATH the login shell gives this PC's terminals, where it differs from this server's: what an agent started in one finds */
export function terminalPath(): string | undefined { return terminalEnvironment["PATH"]; }

let connection: HcConnection | null = null;

let marker: SeenMarker | null = null;

export function coreSeenMarker(): SeenMarker {
  marker ??= new SeenMarker(coreConnection());
  return marker;
}

const REMOTE_HC_TIMEOUT_MS = 30_000;

export function coreConnection(): HcConnection {
  const spawn = () => spawnHcConnect(hcBin(), coreStartEnv({ ...(hcEnv() ?? process.env), ...herdrSocketBefore }, terminalEnvironment));
  const machine = hcMachine();
  connection ??= machine === null ? new HcConnection(spawn) : new MachineScopedConnection(spawn, machine.name, machine.id, { timeoutMs: REMOTE_HC_TIMEOUT_MS });
  return connection;
}

/**
 * Sets hc's `restore_screen` (restore-screen.ts) to the person's choice, on this PC's own core only, where it has the
 * key (hc 0.1.23) and its settings file is the one `hc help` names (Linux, macOS). Nothing else is written.
 */
export async function coreRestoreScreen(on: boolean): Promise<void> {
  if (runtime() !== "herdr-core" || connection === null || hcMachine() !== null || (process.platform !== "linux" && process.platform !== "darwin")) return;
  if (!restoreScreenSupported((await connection.hello()).version)) return;
  writeRestoreScreen(hcConfigPath(hcEnv() ?? process.env), on);
}

export async function startRuntime(stateDir: string, find: (onRefused?: (bin: string, reason: string) => void) => Promise<FoundHc | null> = (onRefused) => findHc(onRefused ? { onRefused } : {}),
  terminalEnv: () => Promise<Record<string, string>> = () => userTerminalEnv(hcEnv() ?? process.env)): Promise<HerdrCoreAdapter | null> {
  if (runtime() === "alt-runtime") throw new NoAltRuntimeError("this Ovis cannot start alt-runtime yet");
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
  try {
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
    // the app's own hc did not answer: say which one runs instead, once, as the server starts
    if (core.insteadOf) console.warn(`[herdr-core] the app's own hc (${core.insteadOf}) did not answer \`--version\` within ${BUNDLED_PROBE_TIMEOUT_MS / 1000}s; using ${core.bin} (hc ${core.version}) instead`);
    found = core.bin;
    search = find;
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    // Windows has no owner uid or mode bits to check: the folder is in the user's own profile
    if (unix && statSync(stateDir).uid !== process.geteuid?.()) throw new Error("the herdr-core state directory is not owned by this user");
    if (unix) chmodSync(stateDir, 0o700);
  } catch (error) {
    await reading;
    throw error;
  }
  // a core this server's `hc connect` may start keeps the environment it is started in: wait for the read.
  // One already running has its own, and its terminals wait for the read themselves (terminalEnvFor), so
  // the server does not wait on a slow profile at its start
  const coreRuns = await coreAnswers(coreSocketPath());
  if (!coreRuns) terminalEnvironment = await reading;
  const hc = coreConnection();
  if (coreRuns) void reading.then((env) => { if (connection === hc) terminalEnvironment = env; });
  // a core someone else started (an agent's `hc server start`) hands its own NO_COLOR or short PATH to the terminals hc
  // starts by itself: restarted once with the login's, its programs running on, where the login shell was read
  if (coreRuns && unix && hcMachine() === null && !coreEnvironmentFixed) {
    coreEnvironmentFixed = true;
    coreFix = reading.then(async () => {
      const source = hcEnv() ?? process.env;
      const read = answeredTerminalEnv(source);
      if (read === null || connection !== hc) return;
      // the read keeps only what differs from this server's own: a PATH it left out is this server's
      const login = { ...(source["PATH"] ? { PATH: source["PATH"] } : {}), ...read };
      if (await fixCoreEnvironment(hc, login)) console.log("[herdr-core] restarted the running core with the login shell's PATH and colour; its programs kept running");
    }).catch((error: unknown) => console.warn(`[herdr-core] the running core's environment could not be fixed: ${error instanceof Error ? error.message : String(error)}`));
  }
  // on Windows the pipe is named after the folder itself: a junction or a short (8.3) spelling of it names the same pipe
  const acp = hcMachine() === null ? new AcpChildren(join(stateDir, "acp"), { hc }) : null;
  const adapter = await startHerdrCoreAdapter(hc, adapterAddress(unix ? stateDir : realpathSync.native(stateDir), platform), (address, turn, labels) => coreSeenMarker().observe(address, turn, labels),
    // another machine's OpenCode keeps its sessions there: none of its panes is bound to one here
    hcMachine() !== null ? { otherMachine: true } : { acp, opencodeTitled: (title) => opencodeSessionsTitled(opencodeDatabasePath(), title), opencodeRoots: (ids, pid) => opencodeTabsOn((pid === null ? null : processEnvironment(pid)) ?? process.env) ? [] : opencodeRootSessions(opencodeDatabasePath(), ids), terminalEnv: terminalEnvFor(hc, reading, hcEnv() ?? process.env, coreEnvironment, unix ? join(stateDir, "shell") : undefined) });
  if (unix) chmodSync(adapter.socketPath, 0o600);
  // how its Claude or Codex comes back after hc lost a kept terminal, read off this PC's processes: another machine's are not here
  const processes = hcMachine() === null ? platformProcesses(platform) : null;
  const resumes = processes === null ? null : new ResumeReports({ hc, processes });
  if (herdrSocketBefore === null || process.env["HERDR_SOCKET"] !== adapterSocket) herdrSocketBefore = { HERDR_SOCKET: process.env["HERDR_SOCKET"] };
  adapterSocket = adapter.socketPath;
  children = acp;
  process.env["HERDR_SOCKET"] = adapter.socketPath;
  // before the server reads its first snapshot: what it names the herdr by is fixed for the run
  reached = unix && hcMachine() === null ? await reachedCore(hc) : null;
  serveRuntime(HERDR_CORE);
  // its first call starts `hc connect`, which takes HERDR_SOCKET as it was before the adapter's (herdrSocketBefore)
  resumes?.start();
  return {
    socketPath: adapter.socketPath,
    stop: (options) => {
      resumes?.stop();
      children?.close();
      children = null;
      const drained = adapter.stop(options);
      if (drained) return drained.finally(finish);
      finish();
    },
  };

  function finish(): void {
    hc.close();
    connection = null;
    marker = null;
    terminalEnvironment = {};
    serveRuntime(null);
    reached = null;
    found = null;
    search = null;
    lost = false;
    searchedAt = 0;
  }
}
