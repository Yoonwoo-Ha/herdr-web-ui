/**
 * Whether this version's server would refuse this PC's herdr-core as too old, asked without starting a server or a
 * core. An update asks while the version before still serves (scripts/typecheck.ts): the reason then reaches the app
 * through an updater of any version, and nobody's server is stopped for a start that must fail.
 */
import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { HcConnection, HcError } from "../../../packages/hc/connection.ts";
import { connectCoreSocket } from "../../../packages/hc/socket-transport.ts";
import { HC_UPDATE_FIRST, HC_UPDATE_REQUIRED, supportedHcVersion } from "../../../packages/protocol/hc-version.ts";
import { SERVER_DOC } from "./core-lock.ts";
import { type FoundHc, findHc } from "./discovery.ts";
import { adapterAddress, isNamedPipe } from "./pipe.ts";
import { coreSocketPath, hcMachine } from "./runtime.ts";
import { chooseRuntime } from "./runtime-choice.ts";

const ANSWER_MS = 2_000;

export interface CoreCheck {
  stateDir: string;
  port: number;
  find?: () => Promise<FoundHc | null>;
  /** the running core's socket */
  socket?: string;
}

/** HC_UPDATE_FIRST, or null: also where the runtime cannot be told, which is the server's own start to say. */
export async function coreTooOld({ stateDir, port, find = findHc, socket }: CoreCheck): Promise<string | null> {
  if (hcMachine() !== null) return null; // another machine's core is looked at once it is connected
  try {
    if ((await chooseRuntime({ stateDir, port, env: startEnv(stateDir) })).runtime !== "herdr-core") return null;
    const installed = await find();
    // none this server may run, whatever core is still up: its start goes on with herdr, or says that itself
    if (installed === null) return null;
    return !supportedHcVersion(installed.version) || await runningOutdated(socket ?? coreSocketPath()) ? HC_UPDATE_FIRST : null;
  } catch {
    // not the error's words: an updater from before shown-failure.ts puts all this step prints in the app
    console.warn("herdr-core was not checked before the update; the new version's own start does it.");
    return null;
  }
}

/**
 * The environment the new version's start reads its runtime from, which is not this one's: under the Rust launcher the
 * updater runs in the server, whose HERDR_SOCKET names its own adapter once it serves herdr-core (runtime.ts), and would
 * read as herdr's TUI. OVIS_FIRST_RUNTIME is left out too: chooseRuntime saves it, which only a start may.
 */
function startEnv(stateDir: string): Record<string, string | undefined> {
  const { OVIS_FIRST_RUNTIME: _, HERDR_SOCKET: socket, ...env } = process.env;
  return !socket || ownAdapter(socket, stateDir) ? env : { ...env, HERDR_SOCKET: socket };
}

/** By real path: the server names its state folder as it was given, a release's scripts by where they are (macOS's /tmp, a linked home). */
function ownAdapter(socket: string, stateDir: string): boolean {
  const real = (path: string): string => { try { return realpathSync.native(path); } catch { return resolve(path); } };
  return (isNamedPipe(socket) ? socket : join(real(dirname(socket)), basename(socket))) === adapterAddress(real(stateDir));
}

/** Whether a core listens at `socket` and its hello names a version too old: no hc command is run, since all but `--version` start a core. */
async function runningOutdated(socket: string): Promise<boolean> {
  let hc: HcConnection | null = null;
  try {
    const transport = await connectCoreSocket(socket);
    hc = new HcConnection(() => transport);
    await hc.call("doc.get", { name: SERVER_DOC }, ANSWER_MS);
    return false;
  } catch (error) {
    return error instanceof HcError && error.kind === "bad_hello" && error.message === HC_UPDATE_REQUIRED;
  } finally {
    hc?.close();
  }
}
