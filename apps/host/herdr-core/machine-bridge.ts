import { entryCommand, ROOT } from "../platform/entries.ts";
import { checkStateFolder, stateSubfolder } from "../platform/state-folder.ts";
import type { HcConnection } from "../../../packages/hc/connection.ts";
import { hcBin } from "./runtime.ts";
import { HC_UPDATE_REQUIRED, supportedHcVersion } from "../../../packages/protocol/hc-version.ts";
import { logoutWarning } from "../../../packages/protocol/logout-warning.ts";
import type { LogoutWarning } from "../../../packages/protocol/protocol.ts";

/**
 * Another machine this PC's core reaches (`hc machine add`), as machine.list tells it. A temporary
 * one (a sandbox for a task) is not a PC: it is left out. Nor is a member of the core's network
 * (`herdr network`) it cannot call: a blocked one, or one that only calls in (herdr-core network/rpc.rs),
 * listed under its network key (`net:<key>`) until its core is known.
 */
export interface HcMachine {
  /** the other core's permanent id: the PC's id, which a rename keeps */
  id: string;
  /** what this core calls it: its terminals are `<name>/t3` */
  name: string;
  connected: boolean;
  why: string | null;
  logoutWarning?: LogoutWarning;
}

/** the states of a network member this core cannot call (herdr-core network/rpc.rs) */
const UNCALLABLE = new Set(["blocked", "inbound_only"]);

/**
 * A machine id its server's state folder may be named by (`hc-machines/<id>`): a core's permanent id. A network
 * member whose core is not known yet stands under its key (`net:<64 hex>`), which changes to its core's id once it is,
 * and `:` names a stream of a file on Windows: such an id, or one holding any character a folder name on Windows or
 * POSIX cannot, makes no folder.
 */
function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function callableId(id: string): boolean {
  return id !== "" && id !== "." && id !== ".." && !id.startsWith("net:") && !hasControlChar(id) && !/[\\/:*?"<>|]/u.test(id) && !/[. ]$/u.test(id);
}

export async function listHcMachines(hc: Pick<HcConnection, "call">): Promise<HcMachine[]> {
  const { machines } = await hc.call("machine.list", {});
  return machines.filter((machine) => machine.temporary !== true && !UNCALLABLE.has(machine.state) && callableId(machine.id))
    .map((machine) => {
      const supported = supportedHcVersion(machine.version);
      if (machine.state === "connected" && !supported) return { id: machine.id, name: machine.name, connected: false, why: HC_UPDATE_REQUIRED };
      const warning = supported ? logoutWarning(machine) : undefined;
      return { id: machine.id, name: machine.name, connected: machine.state === "connected", why: machine.why ?? (machine.state === "connected" ? null : machine.state), ...(warning ? { logoutWarning: warning } : {}) };
    });
}

/** A machine's own server (machine-entry.ts), on loopback for this one, and how to end it. */
export interface MachineBridge {
  endpoint: { url: string; token: string };
  exited: Promise<unknown>;
  stop: () => Promise<void>;
}

const CORE_ENV = /^(?:HC_.*|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|XDG_RUNTIME_DIR|XDG_CONFIG_HOME|XDG_STATE_HOME)$/;
const PROGRAM_ENV = /^(?:PATH|PATHEXT|LANG|LC_.*|TMPDIR|TEMP|TMP|SystemRoot|SYSTEMROOT|WINDIR|ComSpec|COMSPEC)$/;
const READY_MS = 30_000;
// EOF lets the child drain its label writes and read receipts. One that does not stop is killed at this deadline,
// below the 4 s the stopping server waits (apps/host/index.ts SHUTDOWN_DRAIN_MS): a child that outlived it could
// still replace seen.json under the next server's bridge for the same machine
const STOP_MS = 3_000;

/**
 * Starts a machine's server: this server's own code, in a process of its own, serving herdr's API from
 * that machine's terminals over this PC's core (machine-scope.ts). It runs with an empty home folder
 * of its own and none of this server's settings: the agents' files and processes here are not that
 * machine's, so no transcript of this PC can be taken for one of its panes. Its state lives under
 * `stateDir`; it ends with this server (it holds the stdin this one keeps open).
 */
export async function startMachineBridge(machine: Pick<HcMachine, "id" | "name">, stateDir: string, signal?: AbortSignal): Promise<MachineBridge> {
  if (!callableId(machine.id)) throw new Error(`The server for ${machine.name} was not started: its id ${JSON.stringify(machine.id)} names no core this PC can keep a folder for yet`);
  // made under this server's own checked folder one level at a time, never through a link planted on the way
  const dir = stateSubfolder(stateSubfolder(stateDir, "hc-machines"), machine.id);
  // the machine's own folder is checked as a server checks its state folder (its child serves from it) before home is
  // made in it: one another Ovis serving herdr-core holds is refused, with what to do
  checkStateFolder(dir);
  const home = stateSubfolder(dir, "home");
  const pick = (pattern: RegExp) => Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => pattern.test(entry[0]) && entry[1] !== undefined));
  const env: Record<string, string> = {
    ...pick(PROGRAM_ENV),
    HOME: home,
    ...(process.platform === "win32" ? { USERPROFILE: home } : {}),
    OVIS_RUNTIME: "herdr-core",
    OVIS_HC_MACHINE: machine.name,
    OVIS_HC_MACHINE_ID: machine.id,
    OVIS_HC_MACHINE_STATE: dir,
    OVIS_HC_BIN: hcBin(),
    OVIS_HC_ENV: JSON.stringify(pick(CORE_ENV)),
  };
  const ready = Promise.withResolvers<{ port: number; token: string }>();
  const child = Bun.spawn(entryCommand("machine"), {
    cwd: ROOT, env, windowsHide: true, stdin: "pipe", stdout: "inherit", stderr: "inherit",
    ipc(message) {
      if (message?.type === "ready" && Number.isInteger(message.port) && typeof message.token === "string") ready.resolve({ port: message.port, token: message.token });
    },
  });
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    if (stopTimer === undefined && child.exitCode === null && child.signalCode === null) {
      stopTimer = setTimeout(() => child.kill("SIGKILL"), STOP_MS);
      stopTimer.unref();
      try { Promise.resolve(child.stdin.end()).catch(() => child.kill()); } catch { child.kill(); }
    }
    return child.exited.then(() => undefined);
  };
  void child.exited.then((code) => {
    clearTimeout(stopTimer);
    ready.reject(new Error(`The server for ${machine.name} stopped before it answered (exit ${code})`));
  });
  const timer = setTimeout(() => ready.reject(new Error(`The server for ${machine.name} did not start within ${READY_MS / 1000}s`)), READY_MS);
  // this server is stopping: a child that has not answered yet is not waited for until READY_MS
  const abort = () => ready.reject(new Error(`The server for ${machine.name} was stopped before it answered`));
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort, { once: true });
  try {
    const { port, token } = await ready.promise;
    return { endpoint: { url: `http://127.0.0.1:${port}`, token }, exited: child.exited, stop };
  } catch (error) {
    // It never opened for requests and may not have reached the stdin reader.
    child.kill("SIGKILL");
    await child.exited;
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}
