/**
 * The control boundary of a pane: the one place that decides how the chat reaches the agent a terminal pane runs. Where
 * the agent serves a channel into that very process, an action goes there as data (live); where it does not, it is
 * typed into the pane as before (typed); where neither is safe, the chat says so (the terminal).
 *
 * Today it holds the model and the reasoning effort (ModelControl): a Codex on the app server Ovis started for it
 * (approvals/codex.ts: `thread/settings/update`, read back with `thread/read`), else an OmO or pi terminal's control
 * socket (omo-model.ts), else a plain pi's web UI extension (pi-model.ts). Claude Code and Antigravity have neither:
 * each takes its own `/model` typed safely into the pane when herdr-core runs locally (type-command.ts), confirmed
 * from what it reports back (claude-model.ts: its transcript; agy-model.ts: its status row). Any other TUI has none.
 *
 * A live control is bound to what it was resolved for (Binding): the pane's terminal and the thread, socket or process
 * its channel belongs to. A change runs at the pane's write gate like a typed one (terminal/input-ledger.ts
 * `admitted`): it waits out another connection's typing lease, checks its binding there, and is told to the input
 * ledger once, when its request goes. A change whose binding no longer holds sends nothing and is never typed instead.
 */
import { agentDriver } from "../agents/agent-driver.ts";
import { modelBinding, type LiveControl } from "../agents/agent-model.ts";
import { agyShown } from "../agents/agy/agy-store.ts";
import { startScreenMetadata } from "../agents/common/start-screen.ts";
import { paneRead } from "../herdr/client.ts";
import { omoPaneSocket } from "../panes/omo-pane-socket.ts";
import { paneConversation } from "../panes/conversation.ts";
import { selectedPane as paneGet } from "../agents/claude/claude-selection.ts";
import { ovisWriter, type Writer, admitted, inputController } from "../terminal/input-ledger.ts";
import { samePaneSession } from "../../../packages/protocol/live-session.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { offersChange, type PaneModelSelection } from "../../../packages/protocol/pane-model.ts";
import { agyModelControl, agyModelList } from "./agy-model.ts";
import { claudeModelControl, claudeModelList } from "./claude-model.ts";
import type { TypedModelSources } from "./typed-model.ts";
import { CHOICE_LOST, ModelChangeFailed, type ModelControl } from "../agents/common/model-control.ts";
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

/**
 * What a typed control reads of its pane each time: what the agent reports, the process it reports for where the
 * terminal's own pid does not tell it apart, and the conversation it shows (null: none yet).
 */
interface Look extends PaneModelSelection { process: string | null; conversation: string | null }

interface Typed {
  readonly agent: "claude" | "agy";
  /** rejects where the agent's report or the conversation it shows cannot be read for the process `pid` */
  look(pid: number): Promise<Look>;
  /**
   * A process that has shown no conversation yet may take up its first one under the control it was listed by, once
   * this control's own line went: a conversation that opened before that is someone else's.
   */
  readonly takesFirst?: true;
  control(sources: TerminalSources): ModelControl;
}

/** What a typed control is made of here: its pane's report and its write gate. `shows`: whether the pane still shows what the control last read, read fresh. */
interface TerminalSources {
  readonly reported: TypedModelSources["reported"];
  readonly type: TypedModelSources["type"];
  readonly shows: () => Promise<boolean>;
}

/**
 * A control that types the agent's own command (typed-model.ts), bound to the terminal, the process in front of it and
 * the conversation that process shows: a pick listed for one of them is never typed into another.
 */
async function typedTerminalControl(pane: HerdrPane, typed: Typed): Promise<ModelControl | null> {
  const paneId = pane.pane_id;
  const terminal = await getTerminal(paneId);
  const pid = terminal?.foreground?.pid;
  if (!terminal || terminal.finished_ms != null || pid === undefined) return null;
  // herdr-core may leave the session unnamed. The agent's own record distinguishes /resume and /clear in one process.
  // A pending read keeps the last model and its conversation together for display. Only a fresh read may authorize a write.
  let seen: Pick<Look, "process" | "conversation"> = { process: null, conversation: null };
  let fresh = false;
  let bound: typeof seen | undefined;
  let sent = false;
  const continues = () => bound === undefined || (seen.process === bound.process
    && (seen.conversation === bound.conversation || (sent && typed.takesFirst === true && bound.conversation === null)));
  const sameConversation = () => fresh && continues();
  const holds = async (now: typeof terminal | null) => now?.foreground?.pid === pid && now.created_ms === terminal.created_ms
    && now.finished_ms == null && samePaneSession(pane, await paneGet(paneId).catch(() => null));
  const control: ModelControl = typed.control({
    shows: async () => sameConversation() && await holds(await getTerminal(paneId)),
    reported: async () => {
      fresh = false;
      const { process, conversation, ...now } = await typed.look(pid);
      seen = { process, conversation };
      fresh = true;
      return now;
    },
    // The agent takes only a typed command. Check the choice inside that command's own write gate.
    type: async (text, change) => {
      const refused = await typeTerminalCommand(paneId, typed.agent, text, async (now) => {
        if (!await holds(now)) return false;
        const state = await control.read();
        return state !== null && sameConversation() && offersChange(state, change);
      });
      sent ||= refused === null;
      return refused;
    },
  });
  return {
    read: async () => {
      const state = await control.read();
      if (state === null || !await holds(await getTerminal(paneId)) || !continues()) return null;
      bound = seen;
      return { ...state, binding: modelBinding(pane, typed.agent, terminal.created_ms, pid, seen.process, seen.conversation) };
    },
    change: change => control.change(change),
  };
}

const claudeTerminalControl = (pane: HerdrPane, confirm: ConfirmModelSwitch | undefined): Promise<ModelControl | null> => typedTerminalControl(pane, {
  agent: "claude",
  look: async () => {
    const { metadata, history_id } = await paneConversation(pane.pane_id, undefined, { prompts: 1 });
    return { model: metadata.model, effort: metadata.reasoning_effort, process: null, conversation: history_id };
  },
  control: ({ shows, ...sources }) => claudeModelControl({
    ...sources, offered: () => claudeModelList(),
    ...(confirm && { confirm: async (label, card) => await shows() ? await confirm(pane.pane_id, label, card) : null }),
  }),
});

/**
 * Agy's model is its process's, read off the status row of its live screen: the row counts only for the one Agy in
 * front of the pane, which must be the process the terminal names, and with the conversation its lock names (agyShown).
 * Its first `/model` in a new process opens that process's first conversation, which the control then takes up.
 */
const agyTerminalControl = (pane: HerdrPane): Promise<ModelControl | null> => typedTerminalControl(pane, {
  agent: "agy", takesFirst: true,
  look: async (pid) => {
    const shown = await agyShown(pane);
    if (shown?.pid !== pid) throw new Error("no single Agy in front of this terminal");
    const row = startScreenMetadata("agy-transcript", (await paneRead({ paneId: pane.pane_id, source: "detection", format: "text" })).text);
    if (row.model === null) throw new Error("Agy's status row names no model");
    return { model: row.model, effort: row.reasoning_effort, process: shown.started, conversation: shown.session };
  },
  control: ({ reported, type }) => agyModelControl({ reported, type, offered: () => agyModelList() }),
});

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
  const { model, typedModel } = agentDriver(pane.agent);
  if (!model || (typedModel === true && !canTypeTerminalCommand())) return null;
  return model(pane, {
    live: channel => atTheGate(paneId, lane, writer, channel),
    omoSocket: omoPaneSocket, omo: omoModelControl, pi: piModelControl,
    claude: () => claudeTerminalControl(pane, confirm),
    agy: () => agyTerminalControl(pane),
  });
}
