import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { labelledAgent } from "../../../../packages/protocol/supported-agents.ts";
import { storeAgentVersion, type VersionSource } from "./agent-version.ts";
import { HerdrError, paneGet } from "../../herdr/client.ts";

export type PaneRoots = { omo: unknown; foregroundAgent?: string } | null | undefined;

/**
 * The label herdr gives a pane whose program reports its status over OSC 7501 without naming an app it knows
 * (herdr's `effective_agent_label`): a program is there, but the label says nothing of which.
 */
export const UNNAMED_AGENT = "agent";

/**
 * herdr labels an omo pane `pi` while it waits and `claude` while its claude-sdk child runs, so a pane
 * whose `roots` find omo is omo whatever the label says. herdr's generic `agent` label names no agent: the
 * pane's foreground process or its reported session say which, and it stands only when nothing else does.
 */
export function resolveAgent(
  pane: Pick<HerdrPane, "agent" | "agent_session">,
  roots?: PaneRoots,
  store: VersionSource | null = null,
): { agent: string | null; version: string | null } {
  const label = pane.agent === UNNAMED_AGENT ? null : pane.agent;
  const agent = roots?.omo ? "omo" : labelledAgent(label ?? roots?.foregroundAgent ?? pane.agent_session?.agent ?? pane.agent ?? null);
  return { agent, version: storeAgentVersion(agent, store) };
}

/**
 * For what is typed into a pane, omo outranks herdr's label only when an omo process there holds a
 * session (omo's own holder record). A script that merely runs from an omo-ai checkout, beside Claude or
 * in a shell, is no omo: herdr's label keeps its draft checks and its paste mode.
 */
export function typingRoots(roots: { omo: { held: boolean } | null }): PaneRoots {
  return roots.omo?.held ? roots : null;
}

export async function paneContext(paneId: string, roots?: PaneRoots): Promise<{ agent: string | null; cwd: string; pane: Awaited<ReturnType<typeof paneGet>> }> {
  const pane = await paneGet(paneId);
  const cwd = pane.foreground_cwd ?? pane.cwd;
  if (!cwd) throw new HerdrError("cwd_not_found", `pane ${paneId} has no working directory`);
  return { agent: resolveAgent(pane, roots).agent, cwd, pane };
}
