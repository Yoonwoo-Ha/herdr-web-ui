/**
 * Standalone safe terminal-command typing helper for composer model/effort switches (such as Claude Code's `/model`
 * and `/effort` commands). Serializes commands per pane and verifies the pane still runs the same foreground program
 * at an empty, unblocked prompt before asking herdr-core to type the single line.
 */
import { MAX_FIRST_MESSAGE_CHARS, hasNoControlCharacters } from "../../shared/launch-rules.ts";
import { HcError } from "../herdr-core/connection.ts";
import type { Terminal } from "../herdr-core/hc-api.generated.ts";
import { coreConnection } from "../herdr-core/runtime.ts";
import type { CommandRefusal, CommandRefusalCode } from "./model-control.ts";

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

async function getTerminal(pane: string): Promise<Terminal | null> {
  return await coreConnection().call("terminal.get", { terminal: pane }).catch((error: unknown) => {
    if (error instanceof HcError && error.kind === "not_found") return null;
    throw error;
  });
}

/**
 * Types one line of the agent's own (such as Claude's `/model <id>`) into terminal pane `pane`, only when the pane is
 * still running that agent at an empty, unblocked prompt with no approval card open. Returns null once typed, or a
 * refusal explaining why nothing was typed.
 */
export function typeTerminalCommand(pane: string, harness: string, text: string, runs: () => Promise<boolean>): Promise<CommandRefusal | null> {
  if (activeDeps === null) {
    return Promise.resolve(refusal("unavailable", "Safe terminal command typing is not running on this PC."));
  }
  return serializePane(pane, async (): Promise<CommandRefusal | null> => {
    const deps = activeDeps;
    if (deps === null) return refusal("unavailable", "The Ovis server did not answer.");

    const t = await getTerminal(pane);
    const program = t?.foreground?.pid;
    if (!await runs() || await deps.inputEmpty(pane, harness) !== true) {
      return refusal("busy", "The agent is not at its own prompt.");
    }
    if (!t || t.finished_ms != null) {
      return refusal("unsupported", "The agent no longer runs in this pane.");
    }
    if (t.status?.state === "blocked" || deps.heldApprovals(pane).length > 0) {
      return refusal("waiting_human", "A person must answer the agent first.");
    }
    if (!hasNoControlCharacters(text) || /[\r\n]/.test(text) || text.length > MAX_FIRST_MESSAGE_CHARS) {
      return refusal("bad_request", "A terminal command must be one line without control characters.");
    }
    if (t.status?.state !== "idle" && t.status?.state !== "done") {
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

    const now = await getTerminal(pane);
    if (!now || now.finished_ms != null || program === undefined || now.foreground?.pid !== program) {
      return refusal("unsupported", "The agent no longer runs in this pane.");
    }
    if (now.status?.state !== "idle" && now.status?.state !== "done") {
      return refusal("busy", "The agent is not at its prompt.");
    }
    try {
      await coreConnection().call("terminal.send", {
        terminal: pane,
        text,
        ...(now.status.state === "idle" && { if: "idle" as const }),
      });
      return null;
    } catch (error) {
      return error instanceof Error && /is blocked/.test(error.message)
        ? refusal("waiting_human", "A person must answer the agent first.")
        : refusal("unavailable", "The command could not be typed. Check the agent's terminal.");
    }
  });
}
