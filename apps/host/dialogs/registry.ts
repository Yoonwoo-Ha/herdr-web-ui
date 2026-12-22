import { isPiQuestionnaireScreen } from "./pi-questionnaire.ts";
import { readers } from "./index.ts";
import { claudeAskWaits, claudeModelListWaits, CLAUDE_EFFORT_GUARD_RE } from "./claude.ts";
import { codexModelListWaits } from "./codex.ts";
import { copilotOtherEditor } from "./copilot-question.ts";
import { hermesModalWaits } from "./hermes.ts";
import { agyApprovalLeftToTerminal, agyApprovalWaits, agyWriteInWaits } from "./agy.ts";
import { kiroApprovalLeftToTerminal, kiroApprovalWaits } from "./kiro.ts";
import type { DialogReader, OmoAsk } from "./shared.ts";
import { agentPickerOwnsScreen, lettaCommandCut } from "./fallback.ts";
export type { DialogReader } from "./shared.ts";

export interface ReaderContext {
  readonly agent: string;
  readonly omoAsk: OmoAsk | null;
  readonly omoTrusted: boolean;
  readonly omoOpen: readonly OmoAsk[];
  readonly sent: string | null;
  readonly working: boolean;
}

export const SCREEN_READ_AGENTS: ReadonlySet<string> = new Set(["claude", "omp", "codex", "omo", "pi", "gjc", "hermes", "cmd", "opencode", ""]);

/**
 * A picker of its own that has an agent's input while herdr may report it at rest (agentPickerOwnsScreen), for agents
 * no reader knows: a chat message would pick a row, so it is refused, and the fallback card answers the picker.
 */
export function agentPickerWaits(agent: string, screen: string): boolean {
  return !SCREEN_READ_AGENTS.has(agent) && (agentPickerOwnsScreen(screen) || (agent === "kiro" && kiroApprovalWaits(screen)) || (agent === "agy" && agyApprovalWaits(screen)));
}

export function readersFor(agent: string): readonly DialogReader[] {
  return readers.filter((reader) => reader.agents.includes(agent) || reader.agents.includes("*")).sort((a, b) => a.priority - b.priority);
}

export const registry = {
  readersFor,
  readerFor(responder: string): DialogReader | undefined {
    return readers.find((reader) => reader.id === responder);
  },
  /**
   * Whether the screen shows a prompt left to the terminal. `atRest`: a send asks about an agent reported at rest. Letta
   * keeps an answered approval in view and its open one is reported blocked or working, so there the screen alone would
   * hold messages for good.
   */
  waits(agent: string, screen: string, atRest = false): boolean {
    return (agent === "pi" && isPiQuestionnaireScreen(screen)) || claudeModelListWaits(screen) || claudeModelListWaits(screen, CLAUDE_EFFORT_GUARD_RE) || (agent === "codex" && codexModelListWaits(screen))
      || (agent === "claude" && claudeAskWaits(screen))
      || (agent === "copilot" && copilotOtherEditor(screen)) || (agent === "hermes" && hermesModalWaits(screen))
      || (agent === "agy" && (agyWriteInWaits(screen) || agyApprovalLeftToTerminal(screen))) || (agent === "kiro" && kiroApprovalLeftToTerminal(screen))
      || (agent === "letta" && !atRest && lettaCommandCut(screen));
  },
};
