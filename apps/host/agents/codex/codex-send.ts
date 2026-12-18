import { agentSessionKey, OVIS_CODEX_SOURCE, samePaneSession } from "../../../../packages/protocol/live-session.ts";
import type { CommandForm, HerdrPane, SlashCommand } from "../../../../packages/protocol/protocol.ts";
import { isPlainCodexText } from "../../../../packages/protocol/submit.ts";
import { servedConnection, servedPlan, servedSelection, servedStatus, servedTurn, servesCommands } from "../../approvals/codex.ts";
import { withCheck } from "../../herdr/channel.ts";
import { HerdrError, paneGet } from "../../herdr/client.ts";
import { closeMention, type CommandDataRoute, type DataSent, type TextSent } from "../common/command-driver.ts";
import { codexCommand, readCommands } from "./codex-command.ts";

/** The app server can observe a switch away and back while a request awaits its last lookup. */
export function codexSelectionCurrent(pane: Pick<HerdrPane, "agent_session" | "pane_id">): boolean {
  const session = pane.agent_session;
  if (session?.agent !== "codex") return true;
  if (session.source === OVIS_CODEX_SOURCE) {
    const current = servedSelection(pane.pane_id);
    return current !== null && current.threadId === session.value && current.selection === session.selection;
  }
  // An ordinary Herdr pane has no Ovis peer. Its prompt and command reads still use Herdr's own report.
  if (!servesCommands(pane.pane_id)) return true;
  const current = servedSelection(pane.pane_id);
  return current !== null && !!session.value && !codexDisagrees(pane, current.threadId);
}

/**
 * Undefined is unbound: a Codex Ovis did not start on its own server, whatever herdr reports of it. Null is a bound launch
 * whose selection cannot be proven.
 */
export function codexMessageSelection(pane: HerdrPane): string | null | undefined {
  const session = pane.agent_session;
  if (session?.source === OVIS_CODEX_SOURCE) return session.selection ?? null;
  const selected = servedSelection(pane.pane_id);
  if (!selected && !servesCommands(pane.pane_id)) return undefined;
  if (session?.agent === "codex" && !session.value) return null;
  if (!selected) return null;
  return codexDisagrees(pane, selected.threadId) ? null : selected.selection;
}

/** The captured choice must still own the pane and be the thread Codex can address. */
export async function confirmCodexMessage(paneId: string, identity: {
  codexSelection?: string | null | undefined; terminalId: string; session: string | null;
}): Promise<boolean> {
  const token = identity.codexSelection;
  if (token === undefined) {
    // A local TUI can change threads or switch to Cloud without changing the foreground process.
    if (identity.session !== null) {
      const live = await paneGet(paneId).catch(() => null);
      if (!live || live.agent !== "codex" || live.terminal_id !== identity.terminalId || agentSessionKey(live.agent_session) !== identity.session) return false;
    }
    return servedSelection(paneId) === null && !servesCommands(paneId);
  }
  if (!token) return false;
  const live = await paneGet(paneId).catch(() => null);
  const connection = servedConnection(paneId);
  const current = connection?.selection();
  return !!live && live.agent === "codex" && live.terminal_id === identity.terminalId
    && (identity.session === null || agentSessionKey(live.agent_session) === identity.session)
    && !!connection && current?.selection === token && !codexDisagrees(live, current.threadId)
    && await connection.confirmsSelection(token);
}

const targetChanged = (check: string) => withCheck(new HerdrError("pending_target_changed", "The pane changed. Check the agent session before sending."), check);

async function shownThread(pane: HerdrPane, forUse?: "message"): Promise<string | null> {
  const threadId = servedStatus(pane.pane_id, forUse)?.threadId;
  if (threadId === undefined || codexDisagrees(pane, threadId)) {
    if (forUse === "message" && (!codexSelectionCurrent(pane)
      || (pane.agent_session?.agent === "codex" && !threadId && !servedSelection(pane.pane_id) && servesCommands(pane.pane_id)))) throw targetChanged("codex-selection-not-current");
    return null;
  }
  const now = await paneGet(pane.pane_id);
  if (pane.agent_session?.source === OVIS_CODEX_SOURCE && !samePaneSession(pane, now)) throw targetChanged("codex-session-replaced");
  if (now.agent === "codex" && !codexDisagrees(now, threadId)) return threadId;
  if (forUse === "message") throw targetChanged("codex-thread-changed");
  return null;
}

const unanswered = () => new HerdrError("timeout", "Codex did not answer the command sent to its server; check the terminal before sending it again");

const BARE: CommandForm = { match: "bare", interaction: "none" };

/**
 * The catalog of a pane on the Codex server Ovis started for it: `/plan` listed again, and, once that server named
 * the thread the pane shows (`selected`), the commands it answers there: a bare `/review`, which reviews the
 * uncommitted changes where the TUI would open its picker, and the commands that only read.
 */
export function servedCatalog(commands: SlashCommand[], selected: boolean): SlashCommand[] {
  const builtin = (row: SlashCommand): boolean => row.source === "builtin" && (row.trigger ?? "/") === "/";
  const offered = commands.map((row): SlashCommand => {
    if (!builtin(row)) return row;
    if (row.name === "plan") {
      const { chatPaletteHidden: _, ...plan } = row;
      return plan;
    }
    if (selected && row.name === "review" && !row.forms?.some((form) => form.match === "bare")) return { ...row, forms: [BARE, ...(row.forms ?? [])] };
    return row;
  });
  if (!selected) return offered;
  for (const [name, description] of Object.entries(readCommands)) {
    if (offered.some((row) => builtin(row) && row.name === name)) continue;
    offered.push({ name, description, source: "builtin", forms: [BARE], visibility: "offered", provenance: { transport: "static", verified: true } });
  }
  return offered;
}

export const codexCommands = {
  sessionBound: true as const,
  route(name: string, text: string): CommandDataRoute | null {
    return name === "plan" && /^\/plan\s*$/u.test(text) ? { agent: "codex", kind: "plan" } : codexCommand(name, text);
  },
  liveCatalog(paneId: string, commands: SlashCommand[]): SlashCommand[] {
    return servesCommands(paneId) ? servedCatalog(commands, servedSelection(paneId) !== null) : commands;
  },
  async send({ pane, mayWrite, confirm }: { pane: HerdrPane; mayWrite: () => boolean; confirm?: (() => Promise<boolean>) | undefined }, route: CommandDataRoute): Promise<DataSent | null> {
    if (route.agent !== "codex") return null;
    if (route.kind !== "plan") {
      const connection = servedConnection(pane.pane_id);
      const selected = connection?.selection() ?? null;
      // no thread of Ovis's own server to address: typed as before, under the composer's own check of the target
      if (!connection || !selected) return null;
      if (!codexSelectionCurrent(pane) || await shownThread(pane) !== selected.threadId || connection.selection() !== selected) throw targetChanged("codex-command-selection-changed");
      const at = Date.now();
      const answer = await connection.command(route, mayWrite, confirm);
      if (answer === "unsent") return null;
      if (answer === "changed") throw targetChanged("codex-command-changed");
      // nothing ran, wherever the pane went since: Chat says why, and nothing is typed instead
      if (typeof answer !== "string" && "refused" in answer) throw new HerdrError("agent_refused", `Codex refused the review: ${answer.refused}`);
      if (answer === "unknown" || connection.selection() !== selected) throw unanswered();
      return { at, ran: true, ...(answer.text === undefined ? {} : { resultText: answer.text }), ...(answer.over === undefined ? {} : { over: answer.over }) };
    }
    const threadId = await shownThread(pane);
    if (threadId === null) return null;
    const at = Date.now();
    const answer = await servedPlan(pane.pane_id, threadId, mayWrite, confirm);
    if (answer === "unsent") return null;
    if (answer === "changed") throw targetChanged("codex-plan-changed");
    if (answer === "unknown") throw unanswered();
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
  sent === text && closeMention(sent) === text && isPlainCodexText(text);

/**
 * A plain chat message for a Codex on the server Ovis started for it, as a new turn of the thread the pane shows
 * (Connection.startTurn). Null allows typing when no thread was bound or the same thread takes no turn now.
 * A lost binding or an unconfirmed write must never fall back to the terminal.
 */
export async function sendCodexTextAsData(pane: HerdrPane, text: string, mayWrite: () => boolean, clientId: string = crypto.randomUUID(), confirm?: () => Promise<boolean>): Promise<TextSent | null> {
  const threadId = await shownThread(pane, "message");
  if (threadId === null) return null;
  const at = Date.now();
  const answer = await servedTurn(pane.pane_id, threadId, text, clientId, mayWrite, confirm);
  if (answer === "unsent") return null;
  if (answer === "changed") throw targetChanged("codex-turn-changed");
  if (answer === "unknown") throw new HerdrError("submit_changed", "The message went to Codex's server, which did not confirm it. Check the terminal before sending again.");
  return answer.turn === "started" ? { ...answer, at } : answer;
}

/** Whether herdr reports a Codex session in `pane` other than `threadId` (by its id, or by its rollout file's name). */
export function codexDisagrees(pane: Pick<HerdrPane, "agent_session">, threadId: string): boolean {
  const session = pane.agent_session;
  if (session?.agent !== "codex" || !session.value) return false;
  return session.kind === "id" ? session.value !== threadId : !(session.kind === "path" && session.value.endsWith(`-${threadId}.jsonl`));
}
