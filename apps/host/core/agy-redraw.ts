import { agyUnusedProcess, agyVisit, agyVisitStore } from "../agents/agy/agy-store.ts";
import { agyStartScreenCleared } from "../agents/common/start-screen.ts";
import { isCustomAgyStatusRow } from "../dialogs/agy.ts";
import { agySelection } from "../panes/agy-selection.ts";
import { inputLedger } from "../terminal/input-ledger.ts";
import { type ClaudeInputLook, REDRAW_WAIT_MS, RedrawWait } from "./claude-redraw.ts";

/**
 * agySelection for a send: an unused Agy caught between clearing its start screen and drawing it again is looked at
 * again (RedrawWait). Where the first look names the process in front before it reads the screen, only that process may be
 * selected, by that look or a later one. Another process or conversation, any other screen, somebody typing in the pane,
 * or a runtime that does not answer in time ends the wait.
 *
 * Herdr 1 keeps a column of a pane for its scrollbar and reports the pane's size without saying so. Ovis's first attach
 * to the pane, often the send's own, then makes the terminal a column wider, and Agy 1.6.2 clears its screen and draws
 * it again for about 170 ms, just as the send looks.
 */
export async function agySelectionToSend(paneId: string, pasted?: string): Promise<string | null> {
  const typed = inputLedger.inputMark(paneId), conversed = agyVisitStore(paneId) !== null;
  let screen: string | undefined, unused: string | undefined;
  let selection = await agySelection(paneId, pasted, (text, process) => { screen = text; unused = process; });
  // No screen was read, or no process was named before it: there is nothing to compare or to wait for
  if (screen === undefined || unused === undefined) return selection;
  const visit = agyVisit(paneId), own = `${unused}:${visit}`;
  if (selection !== null) return selection === own ? selection : null;
  if (conversed) return null;
  const until = performance.now() + REDRAW_WAIT_MS;
  /** The answer, or null once the wait is over: a call to the runtime has a far longer limit of its own. */
  const inTime = async <T>(answer: Promise<T>): Promise<T | null> => {
    const late = Promise.withResolvers<null>();
    const timer = setTimeout(() => late.resolve(null), Math.max(0, until - performance.now()));
    return await Promise.race([answer, late.promise]).finally(() => clearTimeout(timer));
  };
  let first = true;
  const look = async (): Promise<ClaudeInputLook> => {
    if (!first) {
      screen = undefined;
      selection = await inTime(agySelection(paneId, pasted, text => { screen = text; }));
      if (selection !== null) return selection === own ? "ready" : "refused";
    }
    first = false;
    if (screen === undefined || !agyStartScreenCleared(screen, isCustomAgyStatusRow)) return "refused";
    return await inTime(agyUnusedProcess({ agent: "agy", pane_id: paneId })) === unused ? "redrawing" : "refused";
  };
  return await new RedrawWait().passes(look, () => agyVisit(paneId) === visit && inputLedger.inputMark(paneId) === typed) ? selection : null;
}
