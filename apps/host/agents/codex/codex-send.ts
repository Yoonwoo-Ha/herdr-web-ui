import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { servedPlan, servedStatus, servedTurn, servesCommands } from "../../approvals/codex.ts";
import { HerdrError, paneGet } from "../../herdr/client.ts";
import { closeMention, type CommandDataRoute, type DataSent, type TextSent } from "../common/command-driver.ts";

export const codexCommands = {
  sessionBound: true as const,
  // /compact stays typed. Compacting through the server aborts a turn Ovis may not have heard of yet.
  route(name: string, text: string): CommandDataRoute | null {
    return name === "plan" && /^\/plan\s*$/u.test(text) ? { agent: "codex", kind: "plan" } : null;
  },
  offers(paneId: string, name: string): boolean {
    return name === "plan" && servesCommands(paneId);
  },
  async send({ pane, mayWrite }: { pane: HerdrPane; mayWrite: () => boolean }, route: CommandDataRoute): Promise<DataSent | null> {
    if (route.agent !== "codex") return null;
    const threadId = servedStatus(pane.pane_id)?.threadId;
    // never a thread herdr says the pane does not show, read again right before the request (herdr-core reports none)
    if (threadId === undefined || codexDisagrees(pane, threadId) || codexDisagrees(await paneGet(pane.pane_id), threadId)) return null;
    const at = Date.now();
    const answer = await servedPlan(pane.pane_id, threadId, mayWrite);
    if (answer === "unsent") return null;
    if (answer === "unknown") throw new HerdrError("timeout", "Codex did not answer the command sent to its server; check the terminal before sending it again");
    return { at, ran: true };
  },
};

/**
 * Whether a chat message may go to Codex as data (its server's turn/start or turn/steer) rather than typed: sent as it
 * was written (`sent`, after the agent's own shaping), and nothing the TUI reads itself: a shell command, a slash
 * command, a mention, a $skill, or a path (a pasted picture, which the TUI attaches), also one named by a picture's
 * file name alone, quoted or relative.
 */
export const codexTakesAsData = (text: string, sent: string): boolean =>
  sent === text && closeMention(sent) === text && !/(?:^|\s)[!/@$]\S*/u.test(text)
  && !/\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic|svg)(?![\p{L}\p{N}_])/iu.test(text);

/**
 * A plain chat message for a Codex on the server Ovis started for it, as a new turn of the thread the pane shows
 * (Connection.startTurn) rather than typed. Null when nothing reached Codex and its server names no turn in the way
 * (no such thread, a question waiting, another thread loaded): the caller types it. Throws when it went without an
 * answer, so it is not typed again. `clientId` comes back on the thread's user message.
 */
export async function sendCodexTextAsData(pane: HerdrPane, text: string, mayWrite: () => boolean, clientId: string = crypto.randomUUID()): Promise<TextSent | null> {
  const threadId = servedStatus(pane.pane_id)?.threadId;
  if (threadId === undefined || codexDisagrees(pane, threadId)) return null;
  // read again right before the request: the pane may have left Codex (its server's connection outlives that)
  const now = await paneGet(pane.pane_id);
  if (now.agent !== "codex" || codexDisagrees(now, threadId)) return null;
  const at = Date.now();
  const answer = await servedTurn(pane.pane_id, threadId, text, clientId, mayWrite);
  if (answer === "unsent") return null;
  if (answer === "unknown") throw new HerdrError("submit_changed", "The message went to Codex's server, which did not confirm it. Check the terminal before sending again.");
  return answer.turn === "started" ? { turn: "started", at, over: answer.over } : { turn: "running", over: answer.over };
}

/** Whether herdr reports a Codex session in `pane` other than `threadId` (by its id, or by its rollout file's name). */
export function codexDisagrees(pane: Pick<HerdrPane, "agent_session">, threadId: string): boolean {
  const session = pane.agent_session;
  if (session?.agent !== "codex" || !session.value) return false;
  return session.kind === "id" ? session.value !== threadId : !(session.kind === "path" && session.value.endsWith(`-${threadId}.jsonl`));
}
