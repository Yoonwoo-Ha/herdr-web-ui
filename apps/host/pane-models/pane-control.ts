/**
 * The control boundary of a pane: the one place that decides how the chat reaches the agent a terminal pane runs. Where
 * the agent serves a channel into that very process, an action goes there as data (live); where it does not, it is
 * typed into the pane as before (typed); where neither is safe, the chat says so (the terminal).
 *
 * Today it holds the model and the reasoning effort (ModelControl): a Codex on the app server Ovis started for it
 * (approvals/codex.ts: `thread/settings/update`, read back with `thread/read`), else an OmO or pi terminal's control
 * socket (omo-model.ts), else a plain pi's web UI extension (pi-model.ts). Claude Code has neither: it takes its own
 * `/model` typed safely into the pane when herdr-core runs locally (type-command.ts), confirmed from its transcript
 * (claude-model.ts). Any other TUI has none.
 *
 * A live control is bound to what it was resolved for (Binding): the pane's terminal and the thread, socket or process
 * its channel belongs to. A change runs at the pane's write gate like a typed one (terminal/input-ledger.ts
 * `admitted`): it waits out another connection's typing lease, checks its binding there, and is told to the input
 * ledger once, when its request goes. A change whose binding no longer holds sends nothing and is never typed instead.
 */
import { agentDriver } from "../agents/agent-driver.ts";
import { modelBinding, type LiveControl } from "../agents/agent-model.ts";
import { omoPaneSocket } from "../panes/omo-pane-socket.ts";
import { paneConversation } from "../panes/conversation.ts";
import { selectedPane as paneGet } from "../agents/claude/claude-selection.ts";
import { ovisWriter, type Writer, admitted, inputController } from "../terminal/input-ledger.ts";
import { samePaneSession } from "../../../packages/protocol/live-session.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { claudeModelControl, claudeModelList } from "./claude-model.ts";
import { CHOICE_LOST, ModelChangeFailed, offersChange, type ModelControl } from "../agents/common/model-control.ts";
import { omoModelControl } from "./omo-model.ts";
import { piModelControl } from "./pi-model.ts";
import { canTypeTerminalCommand, getTerminal, typeTerminalCommand } from "./type-command.ts";

/** The pane's input lane (core/input.ts `serialize`): one write into a pane at a time, in the order they came. */
export type PaneLane = <T>(paneId: string, task: () => Promise<T>) => Promise<T>;

/**
 * A live control as the pane's other writers meet it: a change takes its turn in the pane's input lane, is admitted at
 * the pane's write gate as `writer` there, checks its binding, and is told to the input ledger when its request goes
 * (a reply that refuses it after included).
 */
function atTheGate(paneId: string, lane: PaneLane, writer: Writer, live: LiveControl): ModelControl {
  const { binding } = live;
  const control = live.control(() => binding.connected() && inputController.liveRequest(paneId, writer));
  let shown: string | undefined;
  const read = async (refresh = false) => {
    const state = await control.read(refresh);
    if (state === null || !await binding.holds()) return null;
    const token = state.binding ?? binding.token;
    shown ??= token;
    return token === shown ? { ...state, binding: token } : null;
  };
  return {
    read,
    change: async (change) => {
      const lost = await lane(paneId, () => admitted(paneId, writer, async () => {
        if (!await binding.holds()) return binding.lost;
        if (shown !== undefined) {
          const current = await read(true);
          if (current === null) return binding.lost;
          if (!offersChange(current, change)) return CHOICE_LOST;
        }
        return undefined;
      }, () => control.change(change)));
      if (typeof lost === "string") throw new ModelChangeFailed(lost);
    },
  };
}

type ConfirmModelSwitch = (paneId: string, label: string, card: string | null) => Promise<{ card: string; answered: boolean } | null>;

async function claudeTerminalControl(pane: HerdrPane, confirm: ConfirmModelSwitch | undefined): Promise<ModelControl | null> {
  const paneId = pane.pane_id;
  const terminal = await getTerminal(paneId);
  const pid = terminal?.foreground?.pid;
  if (!terminal || terminal.finished_ms != null || pid === undefined) return null;
  // herdr-core may leave the session unnamed. The transcript distinguishes /resume and /clear in one process.
  // A pending read keeps the last model and its history together for display. Only a fresh read may authorize a write.
  let history: string | null = null;
  let fresh = false;
  let shown: string | undefined;
  const token = () => modelBinding(pane, "claude", terminal.created_ms, pid, history);
  const sameHistory = () => fresh && (shown === undefined || token() === shown);
  const holds = async (now: typeof terminal | null) => now?.foreground?.pid === pid && now.created_ms === terminal.created_ms
    && now.finished_ms == null && samePaneSession(pane, await paneGet(paneId).catch(() => null));
  const control: ModelControl = claudeModelControl({
    offered: () => claudeModelList(),
    ...(confirm && { confirm: async (label, card) => {
      if (!sameHistory() || !await holds(await getTerminal(paneId))) return null;
      return await confirm(paneId, label, card);
    } }),
    reported: async () => {
      fresh = false;
      const { metadata, history_id } = await paneConversation(paneId, undefined, { prompts: 1 });
      history = history_id;
      fresh = true;
      return { model: metadata.model, effort: metadata.reasoning_effort };
    },
    // Claude takes only a typed command. Check the choice inside that command's own write gate.
    type: (text, change) => typeTerminalCommand(paneId, "claude", text, async (now) => {
      if (!await holds(now)) return false;
      const state = await control.read();
      return state !== null && sameHistory() && offersChange(state, change);
    }),
  });
  return {
    read: async () => {
      const state = await control.read();
      if (state === null || !await holds(await getTerminal(paneId))) return null;
      const binding = token();
      shown ??= binding;
      return binding === shown ? { ...state, binding } : null;
    },
    change: change => control.change(change),
  };
}

export async function terminalModelReason(paneId: string): Promise<string | null> {
  const driver = agentDriver((await paneGet(paneId)).agent);
  return driver.terminalModelReason?.(canTypeTerminalCommand()) ?? null;
}

/**
 * The controls of the agent in terminal pane `paneId`, resolved now, or null where it cannot be asked as data. A live
 * one changes as `writer` in the pane's input `lane`, at its write gate; Claude Code's typed `/model` goes through its
 * own (type-command.ts).
 */
export async function paneControl(paneId: string, lane: PaneLane, confirm?: ConfirmModelSwitch, writer: Writer = ovisWriter("http")): Promise<ModelControl | null> {
  const pane = await paneGet(paneId);
  const { model } = agentDriver(pane.agent);
  if (!model) return null;
  return model(pane, {
    live: channel => atTheGate(paneId, lane, writer, channel),
    omoSocket: omoPaneSocket, omo: omoModelControl, pi: piModelControl,
    claude: () => canTypeTerminalCommand() ? claudeTerminalControl(pane, confirm) : Promise.resolve(null),
  });
}
