/**
 * The model controls of an agent's TUI in a terminal, through the data path beside it, as the terminal wire uses one
 * (terminal.ts): a Codex on the app server Ovis started for it (approvals/codex.ts: `thread/settings/update`, read back
 * with `thread/read`), else an OmO or pi terminal's control socket (omo-model.ts). A TUI with neither has none.
 */
import { servedModelChange, servedModels, servedStatus } from "../../approvals/codex.ts";
import { codexDisagrees, omoPaneSocket } from "../../command-data-send.ts";
import { paneGet } from "../../herdr/client.ts";
import { ModelChangeFailed, type ModelControl } from "./driver.ts";
import { omoModelControl } from "./omo-model.ts";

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

/** The model controls of the TUI in terminal pane `paneId`, or null where its agent cannot be asked as data. */
export async function terminalModelControl(paneId: string): Promise<ModelControl | null> {
  const pane = await paneGet(paneId);
  if (pane.agent === "codex") return codexModelControl(paneId);
  if (pane.agent !== "omo" && pane.agent !== "pi") return null;
  const socket = await omoPaneSocket(pane);
  return socket === null ? null : omoModelControl(socket);
}
