import { agentDisplayName } from "../../../../packages/protocol/agent-names.ts";
import type { MoveNode, MovePane, MovePlan, MovePlanResponse, MoveStatus, MoveVerdict } from "../../../../packages/protocol/runtime-move.ts";
import { ApiError } from "@ovis/sdk/host";
import type { Translate } from "./i18n.ts";

/** what a failed move request says: the server's own words where it answered */
export const said = (reason: unknown): string => reason instanceof ApiError ? reason.detail : reason instanceof Error ? reason.message : String(reason);

/** `import`: the desktop app brings herdr's work into its own core, with no switch; `move`: this PC moves to herdr-core */
export type MoveMode = "move" | "import";

export const moveModeOf = (answer: MovePlanResponse): MoveMode => answer.mode === "import" ? "import" : "move";

export type MoveTone = "ok" | "plain" | "warn" | "wait" | "you";

export interface MoveTag { text: string; tone: MoveTone }

export function agentName(kind: string): string {
  return agentDisplayName(kind);
}

export function verdictTag(t: Translate, verdict: MoveVerdict): MoveTag {
  switch (verdict.kind) {
    case "resume": return { text: t("Continues the same conversation"), tone: "ok" };
    case "fresh": return { text: t("Starts new (no conversation found)"), tone: "warn" };
    case "shell": return { text: t("New shell in the same folder"), tone: "plain" };
    case "needs_you": return { text: t("End it yourself"), tone: "you" };
    case "busy": {
      switch (verdict.reason) {
        case "agent_working": return { text: t("Answering"), tone: "wait" };
        case "agent_waiting": return { text: t("Waiting for an answer"), tone: "you" };
        case "command_running": return { text: verdict.command === null ? t("A command is running") : t("{command} running", { command: verdict.command }), tone: "wait" };
        default: return unreachable(verdict.reason);
      }
    }
    default: return unreachable(verdict);
  }
}

export function paneAgent(pane: MovePane): string | null {
  const { verdict } = pane;
  switch (verdict.kind) {
    case "resume": case "fresh": case "needs_you": case "busy": return verdict.agent;
    case "shell": return null;
    default: return unreachable(verdict);
  }
}

export function paneTitle(t: Translate, pane: MovePane): string {
  if (pane.name !== null) return pane.name;
  const agent = paneAgent(pane);
  return agent === null ? t("Shell") : agentName(agent);
}

export function blockingPanes(plan: MovePlan): MovePane[] {
  return plan.panes.filter((pane) => pane.verdict.kind === "busy" || pane.verdict.kind === "needs_you");
}

export function runningCommands(plan: MovePlan): MovePane[] {
  return plan.panes.filter((pane) => pane.verdict.kind === "busy" && pane.verdict.reason === "command_running");
}

export function tabPaneIds(node: MoveNode): string[] {
  return "pane" in node ? [node.pane] : [...tabPaneIds(node.first), ...tabPaneIds(node.second)];
}

export function moveInProgress(status: MoveStatus): boolean {
  return status.state === "waiting" || status.state === "moving";
}

export function moveStepText(t: Translate, step: Extract<MoveStatus, { state: "moving" }>["step"], mode: MoveMode): string {
  switch (step) {
    case "ending_agents": return t("Ending the agents in herdr");
    case "building": return mode === "import" ? t("Rebuilding the workspaces, tabs and splits in the app") : t("Rebuilding the workspaces, tabs and splits on herdr-core");
    case "starting_agents": return mode === "import" ? t("Reopening the agents in the app") : t("Reopening the agents on herdr-core");
    case "switching": return t("Switching Ovis to herdr-core");
    default: return unreachable(step);
  }
}

function unreachable(value: never): never {
  throw new Error(`unexpected value ${JSON.stringify(value)}`);
}

export function moveReasonText(t: Translate, reason: string, mode: MoveMode): string {
  if (mode === "import" && reason === "previous_move_running") return t("An earlier import's terminals already run in the app.");
  if (mode === "import" && reason === "resume_unconfirmed") return t("An agent did not reopen its conversation in the app.");
  if (reason === "herdr_stopped") return t("herdr stopped answering, so the import stopped before anything was built.");
  if (reason === "source_changed") return t("herdr on this PC is now found in another place, so the import stopped before anything was built. Look again.");
  if (reason === "agent_busy") return t("An agent started working again.");
  if (reason === "input_left") return t("Text was left in an agent's input box.");
  if (reason === "agent_did_not_exit" || reason === "no_exit_command") return t("An agent did not end in time.");
  if (reason === "plan_changed" || reason === "not_ready") return t("The panes changed since you looked: look again.");
  if (reason === "herdr_app") return t("The Herdr app arranges herdr-core on this PC.");
  if (reason.startsWith("switch_refused")) return t("The switch to herdr-core was refused.");
  if (reason === "switch_not_started") return t("The switch to herdr-core did not come up. Switch again in Settings.");
  if (reason === "core_taken") return t("The switch to herdr-core did not complete because another Ovis took that core. Ovis had already ended these agents in herdr.");
  if (reason === "resume_unconfirmed") return t("An agent did not reopen its conversation on herdr-core.");
  if (reason === "runtime_switching") return t("The server was switching its runtime.");
  if (reason === "previous_move_running") return t("An earlier move's terminals still run on herdr-core.");
  if (reason === "previous_move_unknown") return t("herdr-core could not be checked for an earlier move's terminals.");
  if (reason === "server_stopped") return t("A server stopped partway; nothing was put back. Check the agents listed below.");
  if (reason === "journal_unreadable") return t("Ovis could not read the record of the last move in its state folder. It is kept as it is: a new move sets it aside, never deleted.");
  if (reason === "failed: journal_busy" || reason === "failed: journal_taken") return t("Another Ovis on this PC has a move under way. Look again once it ends.");
  return t("Something failed: {detail}", { detail: reason.replace(/^failed: /, "") });
}

export function moveWhyText(t: Translate, why: string): string {
  if (why === "agent_still_there") return t("It is running again.");
  if (why === "pane_gone") return t("Its pane is gone.");
  if (why === "conversation_open_elsewhere") return t("Its conversation is open in another pane.");
  if (why === "herdr_core_not_cleared") return t("What was started on herdr-core could not be ended.");
  return t("It could not start: {detail}", { detail: why.replace(/^start_failed: /, "") });
}
