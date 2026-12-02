/**
 * The model controls of an agent's TUI in a terminal, through the data path beside it, as the terminal wire uses one
 * (terminal.ts): a Codex on the app server Ovis started for it (approvals/codex.ts: `thread/settings/update`, read back
 * with `thread/read`), else an OmO or pi terminal's control socket (omo-model.ts), else a plain pi's web UI extension
 * (pi-model.ts). Claude Code has neither: it takes
 * its own `/model` typed by the terminal driver where Ovis runs agent tools, confirmed from its transcript
 * (claude-model.ts). Any other TUI has none.
 */
import { servedModelChange, servedModels, servedStatus } from "../../approvals/codex.ts";
import { codexDisagrees, omoPaneSocket } from "../../command-data-send.ts";
import { refuse } from "../../../shared/harness-tool.ts";
import { paneConversation } from "../../conversation.ts";
import { paneGet } from "../../herdr/client.ts";
import { piForegroundBridge } from "../../pi.ts";
import { fapRunning, typeAgentCommand } from "../launch.ts";
import { claudeModelControl, claudeModelList } from "./claude-model.ts";
import { ModelChangeFailed, type ModelControl } from "./driver.ts";
import { omoModelControl } from "./omo-model.ts";
import { piModelControl } from "./pi-model.ts";

const codexWords: Record<"refused" | "unsent" | "unknown", string> = {
  refused: "Codex refused the change",
  unsent: "Codex shows another conversation in this pane now; change the model in its terminal",
  unknown: "Codex did not answer the change; check its terminal",
};

function codexModelControl(paneId: string): ModelControl {
  // the thread herdr says the pane shows, asked again before each call: the pane may have left Codex meanwhile
  const thread = async (): Promise<string | null> => {
    const threadId = servedStatus(paneId)?.threadId;
    const now = await paneGet(paneId);
    return threadId !== undefined && now.agent === "codex" && !codexDisagrees(now, threadId) ? threadId : null;
  };
  return {
    read: async () => await thread() === null ? null : await servedModels(paneId),
    change: async (change) => {
      const threadId = await thread();
      const answer = threadId === null ? "unsent" : await servedModelChange(paneId, threadId, change);
      if (answer !== "applied") throw new ModelChangeFailed(codexWords[answer]);
    },
  };
}

type ConfirmModelSwitch = (paneId: string, label: string, card: string | null) => Promise<{ card: string; answered: boolean } | null>;

function claudeTerminalControl(paneId: string, confirm: ConfirmModelSwitch | undefined): ModelControl {
  return claudeModelControl({
    offered: () => claudeModelList(),
    ...(confirm && { confirm: (label, card) => confirm(paneId, label, card) }),
    reported: async () => {
      const { metadata } = await paneConversation(paneId, undefined, { prompts: 1 });
      return { model: metadata.model, effort: metadata.reasoning_effort };
    },
    // asked again in the pane's queue (with Claude's box drawn and empty, AgentToolHub.typeCommand): the pane may have
    // left Claude since it was read
    type: async (text) => {
      const typing = typeAgentCommand(paneId, "claude", text, async () => (await paneGet(paneId)).agent === "claude");
      return typing === null ? refuse("unavailable", "Agent tools are not running on this PC") : await typing;
    },
  });
}

/**
 * Why the model of the TUI in a pane with no controls is picked in its terminal, for the agents that have a `/model` of
 * their own but no safe way here to list and confirm it; null for any other.
 */
const IN_TERMINAL: Record<string, string> = {
  // omp's model catalog may refresh its sign-in, which Ovis never starts (conversation.ts)
  omp: "omp lists its models only by refreshing its sign-in: pick one in its terminal with /model",
  copilot: "Copilot lists its models only in a new session: pick one in its terminal with /model",
  claude: "Ovis types /model for Claude Code only where it runs agent tools: pick one in its terminal",
};
/** where Ovis runs agent tools but Claude Code gave it no models to pick from (claude-model.ts) */
const CLAUDE_UNLISTED = "Ovis could not read Claude Code's models: pick one in its terminal with /model";
export async function terminalModelReason(paneId: string): Promise<string | null> {
  const agent = (await paneGet(paneId)).agent ?? "";
  return agent === "claude" && fapRunning() ? CLAUDE_UNLISTED : IN_TERMINAL[agent] ?? null;
}

/** The model controls of the TUI in terminal pane `paneId`, or null where its agent cannot be asked as data. */
export async function terminalModelControl(paneId: string, confirm?: ConfirmModelSwitch): Promise<ModelControl | null> {
  const pane = await paneGet(paneId);
  if (pane.agent === "codex") return codexModelControl(paneId);
  if (pane.agent === "claude") return fapRunning() ? claudeTerminalControl(paneId, confirm) : null;
  if (pane.agent !== "omo" && pane.agent !== "pi") return null;
  const socket = await omoPaneSocket(pane);
  if (socket !== null) return omoModelControl(socket);
  if (pane.agent !== "pi") return null;
  // found again before each call, as long as the pane still shows the same terminal running pi
  return piModelControl(paneId, async () => {
    const now = await paneGet(paneId).catch(() => null);
    return now?.agent === "pi" && now.terminal_id === pane.terminal_id ? await piForegroundBridge(paneId) : null;
  });
}
