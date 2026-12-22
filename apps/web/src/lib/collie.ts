/**
 * A project's Collie: the one agent of it that hands the work to agents in ordinary worktrees and tabs, checks what comes
 * back, and asks the person only what they must decide. It is an ordinary conversation in an ordinary terminal. The PC
 * knows which pane it is (apps/host/core/collies.ts) and says so on its snapshot; this device shows it with the switch in
 * Settings → Experimental on, which is off until chosen.
 */
import { ASK_AGENTS } from "../../../../packages/protocol/ask.ts";
import { TASK_AGENTS } from "../../../../packages/protocol/native-task.ts";
import type { SessionSnapshot, WorkspaceInfo } from "../../../../packages/protocol/protocol.ts";
import type { Translate } from "./i18n.ts";
import type { Settings } from "./settings-model.ts";
import { useSettingsSelector } from "./settingsSelectors.ts";

/** The agents that can hand work to another one, as they can be handed it. */
export const canBeCollie = (agent: string | null | undefined): boolean => TASK_AGENTS.some((kind) => kind === agent);

/** Why an agent asks in its replies and not with question cards, for the dialog. */
export function cardsNote(agent: string, label: string, t: Translate): string {
  const cards = ASK_AGENTS[agent];
  if (cards === undefined || cards === "work") return "";
  return cards === "refused" ? t("Question cards do not work with {agent} yet: it asks you in its replies.", { agent: label }) : t("Nobody has tested question cards with {agent} yet: it asks you in its replies.", { agent: label });
}

const NONE: readonly string[] = [];
type Switch = Pick<Settings, "collie">;

/** The panes this device shows as Collies. */
export const shownCollies = (settings: Switch, snapshot: Pick<SessionSnapshot, "collies"> | null | undefined): readonly string[] =>
  settings.collie ? snapshot?.collies ?? NONE : NONE;

export function useIsCollie(snapshot: Pick<SessionSnapshot, "collies"> | null | undefined, paneId: string): boolean {
  const on = useSettingsSelector((settings) => settings.collie);
  return on && snapshot?.collies?.includes(paneId) === true;
}

/** The tabs the row draws first (lib/tabPins.ts). */
export const collieTabs = (settings: Switch, snapshot: Pick<SessionSnapshot, "collies" | "panes"> | null | undefined): ReadonlySet<string> => {
  const shown = shownCollies(settings, snapshot);
  return new Set(shown.length === 0 ? NONE : snapshot!.panes.filter((pane) => shown.includes(pane.pane_id)).map((pane) => pane.tab_id));
};

const projectOf = (workspace: Pick<WorkspaceInfo, "workspace_id" | "worktree">): string => workspace.worktree?.repo_key ?? workspace.workspace_id;

/**
 * What a project's row offers: calling its Collie (`null`), showing the one it has (its pane), or neither (`undefined`): a
 * worktree listed under its repository is no project, and a PC with an older Ovis names no Collies.
 */
export function collieOffer(settings: Switch, workspace: WorkspaceInfo, snapshot: SessionSnapshot | null): string | null | undefined {
  if (!settings.collie || !snapshot?.collies) return undefined;
  const project = projectOf(workspace);
  if (workspace.worktree?.is_linked_worktree && snapshot.workspaces.some((other) => other.worktree?.is_linked_worktree === false && projectOf(other) === project)) return undefined;
  const members = new Set(snapshot.workspaces.filter((other) => projectOf(other) === project).map((other) => other.workspace_id));
  return snapshot.collies.find((id) => snapshot.panes.some((pane) => pane.pane_id === id && members.has(pane.workspace_id))) ?? null;
}

/** What the agent is told, as an ordinary first message: the person reads it in Chat before their own words. */
export function collieMessage(words: string, agent: string, t: Translate): string {
  const role = `${t("You are the Collie of this project. Split the work, hand each part to an agent in its own worktree or tab, and check what comes back. Ask me only what I have to decide.")} ${t("Ask me before you delete anything that loses work, deploy or spend money.")}${ASK_AGENTS[agent] === "work" ? ` ${t("When you ask me, use an Ovis question card, not your own question tool. ovis sdk guide orchestration says how.")}` : ""}`;
  return words.trim() === "" ? role : `${role}\n\n${words.trim()}`;
}

/** The most that goes before the person's words: a draft keeps when another agent is picked. */
export const collieLead = (t: Translate): number => Math.max(...TASK_AGENTS.map((agent) => collieMessage("x", agent, t).length)) - 1;
