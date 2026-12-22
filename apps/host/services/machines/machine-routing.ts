import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import { LOCAL_STARTS, routesWhere } from "../access/route-table.ts";

/** What is asked of another PC, and how: route-table.ts has a row for each path. */
export const MACHINE_PROXY_PATH = routesWhere((row) => row.pc === "api" || row.pc === "panel");
const PC_MOVE_PATH = routesWhere((row) => row.pc === "move");
const ACCOUNT_RECORDS_PATH = routesWhere((row) => row.pc === "account-records");
const LONG_WAIT_PATH = routesWhere((row) => row.pc !== null && row.wait === "long");
const INSTALL_PATH = routesWhere((row) => row.pc !== null && row.wait === "install");
const LOCAL_PATH = routesWhere((row) => row.local === true);

/** The PC is waited for longer than usual: 165 s, a move install 200 s (machine-proxy.ts). */
export const slowMachinePath = (path: string): boolean => LONG_WAIT_PATH.test(path) || INSTALL_PATH.test(path);

/**
 * A path no route is spelled as: an empty segment (`//`, or a trailing `/`) or an encoded separator.
 * Admission and forwarding must check exactly the same literal segments.
 */
export const nonCanonicalPath = (pathname: string): boolean => pathname.includes("//") || (pathname.length > 1 && pathname.endsWith("/")) || /%2f|%5c/i.test(pathname);

/** Keep the original machine segment for admission. A local alias is translated only after admission. */
export interface MachineRoute {
  readonly kind: "machines";
  readonly pathname: string;
  readonly parts: readonly string[];
  readonly id: string | undefined;
  readonly path: string;
  readonly localAlias: boolean;
  readonly localPath: string | null;
  readonly timeoutSeconds: number;
}

export type HostTarget = { kind: "host" } | { kind: "socket"; id: string | null } | MachineRoute;

/** Only the terminal socket takes its destination from the query. HTTP routing uses the literal path. */
export function hostTarget(url: URL): HostTarget {
  const { pathname } = url;
  if (pathname === "/ws") {
    const id = url.searchParams.get("machine_id");
    return { kind: "socket", id: id && id !== LOCAL_MACHINE ? id : null };
  }
  if (pathname === "/api/machines" || pathname.startsWith("/api/machines/")) return machineRoute(pathname);
  return { kind: "host" };
}

export function machineRoute(pathname: string): MachineRoute {
  const parts = pathname === "/api/machines" ? [] : pathname.slice("/api/machines/".length).split("/");
  const id = parts[0] || undefined;
  const path = parts.slice(1).join("/");
  const localAlias = id === LOCAL_MACHINE && parts.length > 1;
  const localPath = localAlias && (LOCAL_PATH.test(path) || LOCAL_STARTS.test(path)) ? "/api/" + path : null;
  // Hold the inbound request longer than the PC proxy waits for the response.
  const timeoutSeconds = pathname === "/api/machines/events" ? 0
    : INSTALL_PATH.test(path) ? 210
    : LONG_WAIT_PATH.test(path) ? 180 : 80;
  return { kind: "machines", pathname, parts, id, path, localAlias, localPath, timeoutSeconds };
}

export type ForwardKind = "api" | "account-records" | "move";

/** The subset of machine requests served by a second PC. Other requests stay with this registry. */
export function forwardKind(route: MachineRoute, method: string, accountOpensAll: boolean): ForwardKind | null {
  const { path } = route;
  if (MACHINE_PROXY_PATH.test(path)) return "api";
  if (method === "POST" && accountOpensAll && ACCOUNT_RECORDS_PATH.test(path)) return "account-records";
  if (PC_MOVE_PATH.test(path)) return "move";
  return null;
}
