import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_PORT } from "../../packages/protocol/protocol.ts";
import { defaultStateDir } from "../host/platform/update-state.ts";
import { adoptLegacyEnv } from "../host/platform/legacy-env.ts";
import { desktopCommandRecord } from "./plugin-settings.ts";

/** Tried in order after the default: far apart, so one reserved range cannot hold them all. */
export const FALLBACK_PORTS = [17317, 27317, 37317, 47317];

export function savedPort(file: string): number | null {
  let text: string;
  try { text = readFileSync(file, "utf8"); } catch { return null; }
  const port = Number(text.trim());
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
}

/** The port the app listens on as the plugin settles it: PORT, else the one a start kept (`plugin-port` in its state folder), else the default. */
export function settledPort(env: Readonly<Record<string, string | undefined>>, portFile?: string): number {
  return env["PORT"] ? Number(env["PORT"]) : savedPort(portFile ?? join(defaultStateDir(env), "plugin-port")) ?? DEFAULT_PORT;
}

/** The app's address on `host` (HOST, else loopback; a bind to every address is reached on loopback). */
export function originOf(host: string, port: number): string {
  return `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${port}`;
}

/** Where the app answers for these settings, as `ovis status` reaches it over TCP. */
export function appOrigin(env: Readonly<Record<string, string | undefined>>, home: string): string {
  const config = env["XDG_CONFIG_HOME"] || join(home, ".config");
  const host = env["HOST"] ?? "127.0.0.1";
  return originOf(host === "::1" ? "[::1]" : host, settledPort({ ...env, XDG_CONFIG_HOME: config }));
}

/**
 * The Ovis a command belongs to, found as `ovis status` finds it. The desktop app's own command (its launcher sets
 * OVIS_DESKTOP_COMMAND and PORT from desktop.json) asks the app's live listener: `origin` is null while the app is closed
 * or its server on that port is another one. Any other command reads the address its settings name (appOrigin), with the
 * caller's old names as the server it started reads them. `desktop`: the desktop command's record and that listener's
 * identity, for a caller that later asks whether it is still the same server.
 */
export async function commandServer(caller: Readonly<Record<string, string | undefined>>, settings: () => Readonly<Record<string, string | undefined>>, home: string): Promise<{ origin: string | null; desktop: { record: string; identity: string | null } | null }> {
  if (caller["OVIS_DESKTOP_COMMAND"] === "1") {
    const record = desktopCommandRecord(caller);
    const listener = record ? await (await import("../../packages/protocol/desktop-command-listener.ts")).desktopCommandListener(record) : null;
    const live = listener !== null && String(listener.port) === caller["PORT"] ? listener : null;
    return { origin: live === null ? null : `http://127.0.0.1:${live.port}`, desktop: { record: record ?? "", identity: live?.identity ?? null } };
  }
  const named: Record<string, string | undefined> = { ...caller };
  adoptLegacyEnv(named);
  return { origin: appOrigin({ ...named, ...settings() }, home), desktop: null };
}

/** A port inside a range Windows reserves (Hyper-V, WSL2, Docker) fails although nothing listens on it. */
export async function canBind(hostname: string, port: number): Promise<boolean> {
  try {
    await Bun.serve({ hostname, port, fetch: () => new Response() }).stop(true);
    return true;
  } catch {
    return false;
  }
}

export async function canServe(hostname: string, port: number, ipv6Loopback: boolean): Promise<boolean> {
  if (!await canBind(hostname, port)) return false;
  return !ipv6Loopback || hostname !== "127.0.0.1" || canBind("::1", port);
}

export async function freePort(failed: number, defaultPort: number, opens: (port: number) => Promise<boolean>): Promise<number | null> {
  for (const port of [defaultPort, ...FALLBACK_PORTS]) {
    if (port !== failed && await opens(port)) return port;
  }
  return null;
}
