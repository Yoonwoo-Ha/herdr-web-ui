import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import type { MachineManager } from "./machines.ts";
import { PC_MOVE_PATH } from "./remote-move.ts";

/**
 * Another PC's own "Adding a PC of your account" routes (docs/account.md), asked through this PC: that PC answers by
 * this server's row there, which for a PC added from the account only watches (read_only), as for any write.
 */
const ACCOUNT_PC_PATH = /^machines\/relay\/account\/(?:check|start|pair)$/;
const WINDOW_PC_PATH = /^\/api\/machines\/relay\/account\/(open|close|signs|sign)$/;

/**
 * Worktree creation and session resume may wait for an agent to start. A move install gets 200 s.
 */
export const slowMachinePath = (path: string): boolean => path === "worktree/create" || path === "workspace/clone" || path === "sessions/resume" || path === "sessions/stopped" || path === "runtime/move/install" || path === "pane/side-question"
  // a read of the delegated tasks may wait for a change
  || path === "delegations" || path === "commands/worker" || path === "commands/jobs";

/**
 * A path no route is spelled as: an empty segment (`//`, or a trailing `/`) or an encoded separator.
 * Admission and forwarding must check exactly the same literal segments.
 */
export const nonCanonicalPath = (pathname: string): boolean => pathname.includes("//") || (pathname.length > 1 && pathname.endsWith("/")) || /%2f|%5c/i.test(pathname);
// account/status: a Disconnect here has that PC read its account now (removeDevice.ts refreshConnectedPcs), as the hosted
// list does over its own session; read-only, and refused to a watching device below as that PC refuses one (account/routes.ts)
// relay/usage: what that PC counted of its own relay traffic, read there by GET alone; nothing else of its relay is forwarded
// browser-panels: a paired PC's own panels, read, closed and taken over by a window here (pc-browser-panels.ts says by which methods)
export const MACHINE_PROXY_PATH = /^(?:session(?:\/passive)?|delegations|commands\/(?:exec|jobs|worker|artifact)|browser-panels(?:\/[A-Za-z0-9_-]{8,64}(?:\/control(?:\/(?:input|hand-back))?)?)?|account\/status|sessions\/(?:history|resume|stopped)|agents(?:\/models)?|agent-catalog(?:\/install)?|integrations|system|relay\/usage|usage\/(?:shared|statusline)|pane\/(?:read|scroll|find|selection|conversation(?:\/image|\/tool-output)?|summary|commands|files|docs|omo-tasks|background-agent|plan|artifacts|btw|side-question(?:\/close)?|model|prompt|prompt\/answer|input|keys|close|rename|image|split|zoom|swap|move|resize|clear|focus)|workspace\/(?:create|rename|move|close|directories|git-resolve|clone|prs|diff\/files|diff\/file|diff\/refs|git\/log|git\/branches|git\/show|pr|pr\/log|pr\/merge|github\/status|github\/sign-in)|worktree\/(?:create|list|inventory|open|remove)|tab\/(?:create|rename|close|move|move-to-workspace)|layout\/ratio|agent\/(?:rename|commands)|plugins\/actions|plugin\/action|fs\/(?:stat|file|favicon|text))$/;

const LOCAL_API = /^\/api\/(session|commands\/(?:exec|jobs|worker|artifact)$|delegations(?:\/create|\/cancel)?$|agents|agent-catalog$|agent-catalog\/install$|integrations|pane\/|workspace\/|worktree\/|tab\/|layout\/ratio$|agent\/(?:rename|commands)$|plugins\/actions$|plugin\/action$|sessions\/(?:history|resume|stopped)$)/;

/** Keep the original machine segment for admission. A local alias is translated only after admission. */
export interface MachineRoute {
  readonly kind: "machines";
  readonly pathname: string;
  readonly parts: readonly string[];
  readonly id: string | undefined;
  readonly path: string;
  readonly windowAction: string | undefined;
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
  const windowAction = WINDOW_PC_PATH.exec(pathname)?.[1];
  const localAlias = id === LOCAL_MACHINE && parts.length > 1;
  const localPath = localAlias && LOCAL_API.test("/api/" + path) ? "/api/" + path : null;
  // Hold the inbound request longer than the PC proxy waits for the response.
  const timeoutSeconds = pathname === "/api/machines/events" || windowAction === "signs" ? 0
    : path === "runtime/move/install" || path === "machines/relay/account/pair" ? 210
    : slowMachinePath(path) || pathname === "/api/machines/relay/account/pair" ? 180 : 80;
  return { kind: "machines", pathname, parts, id, path, windowAction, localAlias, localPath, timeoutSeconds };
}

export type ForwardKind = "api" | "account-records" | "account-pc" | "window-links" | "move";

/** The subset of machine requests served by a second PC. Other requests stay with this registry. */
export function forwardKind(route: MachineRoute, method: string, manager: Pick<MachineManager, "ownWindowDrives">,
  accountOpensAll: boolean, ownWindow: boolean): ForwardKind | null {
  const { path, id } = route;
  if (MACHINE_PROXY_PATH.test(path)) return "api";
  if (method === "POST" && accountOpensAll && path === "account/records") return "account-records";
  if (method === "POST" && ACCOUNT_PC_PATH.test(path)) return "account-pc";
  if (method === "GET" && ownWindow && path === "pc-links" && manager.ownWindowDrives(id ?? "")) return "window-links";
  if (PC_MOVE_PATH.test(path)) return "move";
  return null;
}
