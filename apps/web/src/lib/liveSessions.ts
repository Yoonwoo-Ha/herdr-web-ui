import { OVIS_CLAUDE_SOURCE, OVIS_CODEX_SOURCE, paneSessionKey, sessionBinding } from "../../../../packages/protocol/live-session.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";

type ObservedPane = Pick<HerdrPane, "pane_id" | "agent" | "agent_session" | "cwd" | "foreground_cwd"> & Partial<Pick<HerdrPane, "terminal_id">>;
type Roster = { id: string; snapshot: { herdr_lifetime?: string; panes: readonly ObservedPane[] } | null };

export function codexTarget(pane: ObservedPane, lifetime?: string): string | null {
  return pane.agent_session?.source === OVIS_CODEX_SOURCE ? sessionBinding(pane, lifetime) : null;
}

export function claudeTarget(pane: ObservedPane, lifetime?: string): string | null {
  return pane.agent_session?.source === OVIS_CLAUDE_SOURCE ? sessionBinding(pane, lifetime) : null;
}

export function openCodeTarget(pane: ObservedPane, lifetime?: string): string | null {
  return pane.agent_session?.source === "herdr:opencode" ? sessionBinding(pane, lifetime) : null;
}

interface Scope {
  openCode: string | null;
  claude: string | null;
  codex: string | null;
  codexThread: string | undefined;
  session: string;
  commands: string;
  named: boolean;
}

export function paneKey(paneId: string, machineId: string): string {
  return `${machineId}\u0000${paneId}`;
}

const scopes = new Map<string, Map<string, Scope>>();
const moving = new Map<string, { token: string; event: number }>();
let events = 0;

export function paneSessionEvents(): number {
  return events;
}

export function paneScopesMoving(machineId: string): string | undefined {
  return moving.get(machineId)?.token;
}

export function beginSessionMove(machineId: string): void {
  events++;
  moving.set(machineId, { token: `moving:${events}`, event: events });
}

export function observePaneSessions(machines: readonly Roster[], readAfter?: number): void {
  for (const { id, snapshot } of machines) {
    if (snapshot === null) continue;
    const move = moving.get(id);
    // A pushed roster can replace a pane's command list immediately. Only a read
    // started after the move confirms that conversation prefetch is safe again.
    if (move && readAfter !== undefined) {
      if (readAfter < move.event) continue;
      moving.delete(id);
    }
    const panes = new Map<string, Scope>();
    for (const pane of snapshot.panes) {
      const session = `${snapshot.herdr_lifetime ?? ""}\u0000${paneSessionKey(pane)}`;
      const codex = codexTarget(pane, snapshot.herdr_lifetime);
      panes.set(pane.pane_id, {
        session,
        codex,
        claude: claudeTarget(pane, snapshot.herdr_lifetime),
        openCode: openCodeTarget(pane, snapshot.herdr_lifetime),
        codexThread: codex === null ? undefined : pane.agent_session?.value,
        commands: `${session}\u0000${pane.foreground_cwd ?? pane.cwd ?? ""}`,
        named: Boolean(pane.agent_session?.value),
      });
    }
    scopes.set(id, panes);
  }
}

export function currentCodexTarget(paneId: string, machineId: string): string | null {
  return scopes.get(machineId)?.get(paneId)?.codex ?? null;
}

export function currentComposerTarget(paneId: string, machineId: string): string | null {
  const scope = scopes.get(machineId)?.get(paneId);
  return scope?.claude ?? scope?.codex ?? scope?.openCode ?? null;
}

export function currentCodexThread(paneId: string, machineId: string): string | undefined {
  return scopes.get(machineId)?.get(paneId)?.codexThread;
}

export function paneCommandScope(paneId: string, machineId: string): string {
  return scopes.get(machineId)?.get(paneId)?.commands ?? "";
}

export function sessionNow(key: string): string | undefined {
  const split = key.indexOf("\u0000");
  const id = key.slice(0, split);
  const session = scopes.get(id)?.get(key.slice(split + 1))?.session;
  const move = paneScopesMoving(id);
  return move === undefined ? session : `${move}\u0000${session ?? ""}`;
}

export function namesSession(paneId: string, machineId: string): boolean {
  return !moving.has(machineId) && scopes.get(machineId)?.get(paneId)?.named === true;
}
