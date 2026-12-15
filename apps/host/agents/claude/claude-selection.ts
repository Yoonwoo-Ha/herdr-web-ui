import { OVIS_CLAUDE_SOURCE } from "../../../../packages/protocol/live-session.ts";
import type { AgentSessionInfo, PaneInfo } from "../../../../packages/protocol/runtime-api.ts";
import { paneGet, snapshotProcessInfo, type ProcessInfo } from "../../herdr/client.ts";
import { claudeGeneration, observeClaude } from "./claude-generation.ts";
import { claudeForegroundSession } from "./claude-sessions.ts";
import { claudeProcesses } from "./transcript-claude.ts";

export { claudeGeneration, claudeObservationEpoch, forgetAbsentClaudePanes } from "./claude-generation.ts";

/** Hooks and runtime reads share one generation. A late read cannot undo a newer observed switch. */
export async function foregroundChoice(paneId: string, known?: ProcessInfo | null, capture?: (unchanged: () => boolean) => void) {
  const observe = observeClaude(paneId);
  const front = await claudeProcesses(paneId, known);
  const only = front.length === 1 ? front[0] : undefined;
  const value = only ? await claudeForegroundSession(front, undefined, capture) : null;
  return observe(only?.pid, value);
}

export async function selectedPane(paneId: string): Promise<PaneInfo> {
  return selectedClaudePane(await paneGet(paneId));
}

export function claudeSelectionCurrent(pane: Pick<PaneInfo, "pane_id" | "agent_session">): boolean {
  const session = pane.agent_session;
  if (session?.source !== OVIS_CLAUDE_SOURCE) return true;
  return session.selection !== undefined && claudeGeneration(pane.pane_id, session.value) === session.selection;
}

export function localClaude(agent: string | null | undefined): boolean {
  return agent === "claude" && !process.env["OVIS_HC_MACHINE"];
}

export async function selectedClaudePane(pane: PaneInfo, known?: ProcessInfo | null): Promise<PaneInfo> {
  if (!localClaude(pane.agent)) return pane;
  const current = await foregroundChoice(pane.pane_id, known === undefined ? snapshotProcessInfo(pane) : known);
  if (!current) return pane;
  const { value, selection } = current;
  const session: AgentSessionInfo = { agent: "claude", kind: "id", source: OVIS_CLAUDE_SOURCE, value, selection };
  return { ...pane, agent_session: session };
}

/** The generation belongs to the caller, never to the later read that authorizes a write. */
export function claudeWriteTarget(paneId: string, selection: string | undefined) {
  const selected = () => selection !== undefined && claudeGeneration(paneId) === selection;
  let unchanged: (() => boolean) | undefined;
  const current = () => selected() && unchanged?.() !== false;
  const confirm = async (dialog?: () => Promise<boolean>): Promise<boolean> => {
    if (!selected()) return false;
    const live = await foregroundChoice(paneId, undefined, check => { unchanged = check; }).catch(() => null);
    if (!live || live.selection !== selection) return false;
    return (!dialog || await dialog()) && current();
  };
  return { current, confirm };
}

export function claudePaneTarget(pane: Pick<PaneInfo, "pane_id" | "agent" | "agent_session">) {
  if (!localClaude(pane.agent)) return undefined;
  const session = pane.agent_session;
  return claudeWriteTarget(pane.pane_id, session?.source === OVIS_CLAUDE_SOURCE ? session.selection : undefined);
}
