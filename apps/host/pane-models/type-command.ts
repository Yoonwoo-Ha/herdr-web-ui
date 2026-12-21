/**
 * Standalone safe terminal-command typing helper for composer model/effort switches (such as Claude Code's `/model`
 * and `/effort` commands). Serializes commands per pane and verifies the pane still runs the same foreground program
 * at an empty, unblocked prompt before asking herdr-core to type the single line.
 */
import { isAgentAtRest } from "../../../packages/protocol/agent-status.ts";
import { MAX_FIRST_MESSAGE_CHARS, hasNoControlCharacters } from "../../../packages/protocol/launch-rules.ts";
import { HcError, HcReplyError } from "../../../packages/hc/connection.ts";
import type { Terminal } from "../../../packages/hc/hc-api.generated.ts";
import { coreConnection } from "../herdr-core/runtime.ts";
import { ovisWriter, type Writer, admitted, inputController } from "../terminal/input-ledger.ts";
import type { CommandRefusal, CommandRefusalCode } from "../agents/common/model-control.ts";

const FREE_INPUT_MS = 5_000;

export interface TerminalCommandDeps {
  readonly heldApprovals: (paneId: string) => readonly unknown[];
  readonly freeInput: (paneId: string, kind: string, sent: string | null, deadline: number, mayType: () => boolean) => Promise<void>;
  readonly inputEmpty: (paneId: string, kind: string) => Promise<boolean | null>;
}

let activeDeps: TerminalCommandDeps | null = null;
const paneQueues = new Map<string, Promise<unknown>>();

const refusal = (code: CommandRefusalCode, message: string): CommandRefusal => ({ code, message });

/** Registers or clears the herdr-core dependencies needed to type commands safely into a terminal pane. */
export function useTerminalCommandDeps(deps: TerminalCommandDeps | null): void {
  activeDeps = deps;
}

/** Whether safe terminal-command typing is available on this server instance. */
export function canTypeTerminalCommand(): boolean {
  return activeDeps !== null;
}

function serializePane<T>(pane: string, task: () => Promise<T>): Promise<T> {
  const previous = paneQueues.get(pane) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  const tail = next.then(() => undefined, () => undefined);
  paneQueues.set(pane, tail);
  void tail.finally(() => {
    if (paneQueues.get(pane) === tail) paneQueues.delete(pane);
  });
  return next;
}

export async function getTerminal(pane: string): Promise<Terminal | null> {
  return await coreConnection().call("terminal.get", { terminal: pane }).catch((error: unknown) => {
    if (error instanceof HcError && error.kind === "not_found") return null;
    throw error;
  });
}

/**
 * Types one line of the agent's own (such as Claude's `/model <id>`) into terminal pane `pane`, only when the pane is
 * still running that agent at an empty, unblocked prompt with no approval card open. Returns null once typed, or a
 * refusal explaining why nothing was typed (`unconfirmed`: it may have been). The line is recorded in the input ledger as `writer`'s, held while hc may
 * still hold it (it waits for an idle agent).
 */
export function typeTerminalCommand(pane: string, harness: string, text: string, runs: (terminal: Terminal | null) => Promise<boolean>, writer: Writer = ovisWriter("composer")): Promise<CommandRefusal | null> {
  if (activeDeps === null) {
    return Promise.resolve(refusal("unavailable", "Safe terminal command typing is not running on this PC."));
  }
  return serializePane(pane, async (): Promise<CommandRefusal | null> => {
    const deps = activeDeps;
    if (deps === null) return refusal("unavailable", "The Ovis server did not answer.");

    if (!hasNoControlCharacters(text) || /[\r\n]/.test(text) || text.length > MAX_FIRST_MESSAGE_CHARS) {
      return refusal("bad_request", "A terminal command must be one line without control characters.");
    }
    let idle = false;
    let went = false;
    let late = null as CommandRefusal | null;
    let ready: () => Promise<CommandRefusal | undefined>;
    try {
      // every look at the agent the line rests on runs once the write gate admitted it, the admission held until the
      // line went: another connection's typing lease can hold it at the gate, and its holder may type into the box,
      // open an approval or start another program meanwhile (apps/host/terminal/input-ledger.ts)
      return await admitted(pane, writer, async (): Promise<CommandRefusal | undefined> => {
        const t = await getTerminal(pane);
        const program = t?.foreground?.pid;
        if (!await runs(t) || await deps.inputEmpty(pane, harness) !== true) {
          return refusal("busy", "The agent is not at its own prompt.");
        }
        if (!t || t.finished_ms != null) {
          return refusal("unsupported", "The agent no longer runs in this pane.");
        }
        if (t.status?.state === "blocked" || deps.heldApprovals(pane).length > 0) {
          return refusal("waiting_human", "A person must answer the agent first.");
        }
        if (!isAgentAtRest(t.status?.state)) {
          return refusal("busy", "The agent is not at its prompt.");
        }
        try {
          await deps.freeInput(pane, harness, null, Date.now() + FREE_INPUT_MS, () => activeDeps !== null);
        } catch (error) {
          const code = error instanceof Error && "code" in error ? String(error.code) : "";
          if (code === "taken_over" || code === "input_draft") {
            return refusal("taken_over", "The agent's input box holds text a person typed: it is theirs until they send or clear it.");
          }
          if (code === "rewind_dialog_open" || code === "agent_blocked") {
            return refusal("waiting_human", "A person must answer the agent first.");
          }
          return refusal("unavailable", "The agent's input box could not be read.");
        }
        // the checks above take time, and so does opening the line's connection: this runs after each of them
        ready = async () => {
          const [now, empty] = await Promise.all([getTerminal(pane), deps.inputEmpty(pane, harness)]);
          if (!now || now.finished_ms != null || now.created_ms !== t.created_ms || program === undefined || now.foreground?.pid !== program) {
            return refusal("unsupported", "The agent no longer runs in this pane.");
          }
          if (!isAgentAtRest(now.status?.state)) return refusal("busy", "The agent is not at its prompt.");
          // a dialog or a draft that came meanwhile takes the line as its own, and the agent's state need not tell
          if (empty !== true) return refusal("busy", "The agent is not at its own prompt.");
          // the conversation comes last: an empty box can be another conversation's
          if (!await runs(now)) return refusal("unsupported", "The agent no longer runs in this pane.");
          if (deps.heldApprovals(pane).length > 0) return refusal("waiting_human", "A person must answer the agent first.");
          idle = now.status.state === "idle";
          return undefined;
        };
        return await ready();
      }, async (): Promise<null> => {
        await inputController.terminalCommand(writer, pane, text, idle, async () => {
          late = await ready() ?? null;
          if (late) throw new HcError("cancelled", late.message);
        }, () => {
          if (deps.heldApprovals(pane).length > 0) throw new HcError("blocked", "the agent is blocked");
          went = true;
        });
        return null;
      });
    } catch (error) {
      if (late) return late;
      // only the core's own refusal, or a line that never left here, says that nothing was typed
      if (went && !(error instanceof HcReplyError)) return refusal("unconfirmed", "The core did not confirm the command. Check the agent's terminal.");
      return error instanceof Error && /is blocked/.test(error.message)
        ? refusal("waiting_human", "A person must answer the agent first.")
        : refusal("unavailable", "The command could not be typed. Check the agent's terminal.");
    }
  });
}
