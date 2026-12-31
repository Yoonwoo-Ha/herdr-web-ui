/**
 * What the desktop app of 0.5 left in its own folder. It ran an Ovis of its own there, apart from one that an installer had
 * put on the PC, with its own settings, account and paired devices. The app that takes its place has none of its own: it
 * hands that folder on as the state of the one Ovis of this PC (install.ts), where nothing is copied or moved, so the
 * former app finds it as it was, should somebody go back to it.
 */
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** What an Ovis has that somebody would miss, for whoever has to choose between two. */
export interface Has { readonly devices: number; /** It is in an account. */ readonly account: boolean }

export interface Former extends Has {
  /** the app's own folder */
  readonly app: string;
  /** what its Ovis kept there: settings, account, devices */
  readonly state: string;
  readonly port: number | null;
  /** hc's session its terminals run in */
  readonly session: string;
}

/** Written once its state has been handed on, or somebody kept the other Ovis: it is not asked for again. */
const TAKEN = "handed-on";
/** Its choice of a session, and the record of the one it started its core on. */
const CHOICE = "core-session", RECORD = "hc-session";
/** hc's name for a session (packages/hc/test-session.ts). */
const SESSION = /^[A-Za-z0-9_-]{1,64}$/;

const text = (file: string): string => { try { return readFileSync(file, "utf8"); } catch { return ""; } };
const json = (file: string): unknown => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };
const isFolder = (path: string): boolean => { try { return lstatSync(path).isDirectory(); } catch { return false; } };

/** By the folder with an Ovis's state. */
export function hasIn(state: string): Has {
  const { devices } = (json(join(state, "devices.json")) ?? {}) as { devices?: unknown }, { binding } = (json(join(state, "account-pc.json")) ?? {}) as { binding?: unknown };
  return { devices: Array.isArray(devices) ? devices.length : 0, account: typeof binding === "object" && binding !== null };
}

/** By its choice; an install from before it had one ran on `ovis`, and says so by the record of a start or its copies of hc. */
function sessionOf(app: string): string {
  const [chosen = ""] = text(join(app, CHOICE)).split("\n");
  if (SESSION.test(chosen.trim())) return chosen.trim();
  return existsSync(join(app, RECORD)) || existsSync(join(app, "bin")) ? "ovis" : "default";
}

/** Null where there was none, or where it has been taken over already. */
export function formerApp(app: string): Former | null {
  const state = join(app, "server");
  if (existsSync(join(app, TAKEN)) || !isFolder(state) || readdirSync(state).length === 0) return null;
  const { port } = (json(join(app, "desktop.json")) ?? {}) as { port?: unknown };
  return { app, state, session: sessionOf(app), port: typeof port === "number" && Number.isInteger(port) && port > 0 && port < 65536 ? port : null, ...hasIn(state) };
}

/** `to`: whose state the one Ovis has now. */
export const markTaken = (app: string, to: "app" | "installed"): void => writeFileSync(join(app, TAKEN), `${to}\n`);

/** The server that a former app which was killed left behind: it holds that state, and another one would not start on it. */
export function leftoverServer(app: string): { readonly pid: number; readonly program: string } | null {
  const { server } = (json(join(app, "desktop.json")) ?? {}) as { server?: { pid?: unknown; bun?: unknown } | null };
  return typeof server?.pid === "number" && Number.isSafeInteger(server.pid) && server.pid > 1 && typeof server.bun === "string" ? { pid: server.pid, program: server.bun } : null;
}
