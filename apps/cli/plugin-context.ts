/**
 * What apps/cli/plugin.ts settles at import, before any of its commands runs (settleContext): the command line it parsed,
 * its settings, its state folder and its port. The parts its commands are split into read them here as live bindings, so
 * the port a start moves to (movePort, followSavedPort) and the state folder settled again in a turn (settleStateDir) are
 * what every part reads next. Only plugin.ts settles it: a part imported without plugin.ts finds nothing here.
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { DEFAULT_PORT } from "../../packages/protocol/protocol.ts";
import type { Parsed } from "./plugin-cli.ts";
import { originOf, savedPort } from "./plugin-port.ts";
import { LEGACY_PLUGIN_ID, PLUGIN_ID } from "./plugin-settings.ts";

/**
 * The OVIS_STATE_DIR this command was run with, which a settings file may set over (stateDirWayOut). A command handed on
 * to the release Settings installed (handOn) is told it apart: its own environment is the merged one.
 */
export const GIVEN_STATE_DIR_VARIABLE = "OVIS_PLUGIN_GIVEN_STATE_DIR";

/** What plugin.ts settled at import, handed over once (the origin follows from host and port); `pluginFile` is plugin.ts itself, the file a command runs as. */
export interface Settled {
  readonly early: Parsed;
  readonly desktopPort: number | null;
  readonly CONFIG_DIR: string;
  readonly ROOT: string;
  readonly LIFECYCLE_LOCK: string;
  readonly CONFIG_FILES: string[];
  readonly fileVars: Record<string, string>[];
  readonly shadowed: string[];
  readonly env: Record<string, string | undefined>;
  readonly GIVEN_STATE_DIR: string;
  readonly configuredSocketValue: string;
  readonly configuredSocket: boolean;
  readonly PATH_KEY: string;
  readonly APP_STATE_DIR: string;
  readonly PORT_FILE: string;
  readonly portSet: boolean;
  readonly port: number;
  readonly host: string;
  readonly ipv6Loopback: boolean;
  readonly machineProfile: boolean;
  readonly pluginFile: string;
}

export let early: Parsed;
export let desktopPort: number | null;
export let CONFIG_DIR: string;
export let ROOT: string;
export let REQUESTED_STATE_DIR: string;
export let LIFECYCLE_LOCK: string;
export let CONFIG_FILES: string[];
export let fileVars: Record<string, string>[];
export let shadowed: string[];
export let env: Record<string, string | undefined>;
export let GIVEN_STATE_DIR: string;
export let configuredSocketValue: string;
export let configuredSocket: boolean;
export let PATH_KEY: string;
export let APP_STATE_DIR: string;
export let PORT_FILE: string;
export let portSet: boolean;
export let port: number;
export let host: string;
export let ipv6Loopback: boolean;
export let origin: string;
export let machineProfile: boolean;
export let pluginFile: string;

export function settleContext(settled: Settled): void {
  ({ early, desktopPort, CONFIG_DIR, ROOT, LIFECYCLE_LOCK, CONFIG_FILES, fileVars, shadowed, env, GIVEN_STATE_DIR, configuredSocketValue, configuredSocket, PATH_KEY, APP_STATE_DIR, PORT_FILE, portSet, port, host, ipv6Loopback, machineProfile, pluginFile } = settled);
  origin = originOf(host, port);
}

export let STATE_DIR: string;
export let PID_FILE: string;
export let LOG_FILE: string;
export let OWNER_FILE: string;
/**
 * The dir plugin.ts settled the state folder from, and the record's dir as it stands then: plugin.ts calls this where it
 * finds that dir, before it reads its settings, so the first look at the pid files comes before every later file read.
 */
export function settleRequestedStateDir(requested: string): void {
  REQUESTED_STATE_DIR = requested;
  settleStateDir();
}
export function settleStateDir(): void {
  STATE_DIR = runningStateDir(REQUESTED_STATE_DIR);
  PID_FILE = join(STATE_DIR, "server.pid");
  LOG_FILE = join(STATE_DIR, "server.log");
  OWNER_FILE = join(STATE_DIR, "server.owner");
}

/** The port a start chose and saved (a fallback when the default was taken), unless PORT sets one. */
export function followSavedPort(): void {
  if (portSet) return;
  const kept = savedPort(PORT_FILE) ?? DEFAULT_PORT;
  if (kept !== port) {
    port = kept;
    origin = originOf(host, port);
  }
}

/** A start that moved to another port: every part asks the server there from now on. */
export function movePort(next: number): void {
  port = next;
  origin = originOf(host, port);
}

/**
 * herdr keeps a plugin's state dir by its id too. A server started under the old id keeps its pid
 * in the old id's dir until it stops (the installer stops it before moving the install to the new
 * id; `herdr plugin update` never moves the id), so `stop` and `status` read that dir while it runs.
 */
export function runningStateDir(dir: string): string {
  if (basename(dir) !== PLUGIN_ID || pidIn(join(dir, "server.pid")) !== null) return dir;
  const legacy = join(dirname(dir), LEGACY_PLUGIN_ID);
  return pidIn(join(legacy, "server.pid")) !== null ? legacy : dir;
}

export function pidIn(file: string): number | null {
  if (!existsSync(file)) return null;
  const pid = Number(readFileSync(file, "utf8").trim());
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
}

/** names the keys only, never their values: a token must not reach herdr's log */
export function warnShadowed(): void {
  if (shadowed.length === 0) return;
  process.stdout.write(`both env and .env in ${CONFIG_DIR} set ${shadowed.join(", ")}; .env wins. Merge them into one file.\n`);
}
