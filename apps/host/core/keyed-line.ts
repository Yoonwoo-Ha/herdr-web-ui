import { PASTED_NOT_SENT_MESSAGE } from "../../../packages/protocol/submit-outcome.ts";
import { paneContext, typingRoots } from "../agents/common/pane-context.ts";
import { boxOnScreen } from "../dialogs/own-box.ts";
import { hcMachine } from "../herdr-core/runtime.ts";
import { HerdrError, paneRead } from "../herdr/client.ts";
import { parseInteractivePrompt } from "../panes/prompt-read.ts";
import { paneProcessRoots } from "../panes/transcript-paths.ts";
import { inputLedger } from "../terminal/input-ledger.ts";
import { farPidOf, withFarProgram } from "./far-program.ts";
import { hostTakesKeys, KeyedPaste, takesKeys } from "./keyed-paste.ts";
import { queueBoxAdds, queueBoxCut, queueBoxEnds, queueBoxKeeps } from "./native-queue.ts";

/**
 * The longest line the terminal's input line types raw; a longer one goes to the pane's agent as its prompt.
 * Typed raw, a line reaches the program in pty-sized reads, and Claude Code took each full one for a paste of
 * its own and dropped it before the Enter came: only the tail was sent (#1174). Lines of about 400 characters
 * still arrived whole; 200 (at most 600 bytes) stays well under the smallest read seen, 1,022 bytes.
 */
export const TYPED_LINE_MAX = 200;

const BOX_READ_MS = 2_000;
const unsent = (): HerdrError => new HerdrError("pasted_not_sent", PASTED_NOT_SENT_MESSAGE);

/**
 * A line of the terminal's own input line, with its Enter, for an agent that takes it as keys (keyed-paste.ts). Like the
 * keyboard it goes behind whatever stands in the box, so the waits ask only for a box that ends with it. Undefined, and the
 * line goes as it always did, for every other agent and host, for an Enter alone, and while the agent's box is not on the
 * screen: a question or a list there takes the line.
 */
export async function keyedLine(paneId: string, line: string, authorize: () => void) {
  // every pane of a server for another machine is there, on a PC of any system
  if ((!hostTakesKeys() && hcMachine() === null) || !line.trim()) return undefined;
  const roots = await paneProcessRoots(paneId, null);
  const { agent, cwd } = await paneContext(paneId, typingRoots(roots)).catch(() => ({ agent: null, cwd: null }));
  const processes = await withFarProgram(paneId, agent, cwd, roots.processes);
  if (agent === null || !takesKeys(agent, processes) || farPidOf(processes?.far, agent) === null) return undefined;
  const read = () => paneRead({ paneId, source: "detection", format: "text", timeoutMs: BOX_READ_MS }).then(({ text }) => text, () => null);
  const box = boxOnScreen(agent), first = await read();
  if (!box || first === null) return undefined;
  // a Side Chat has a box of its own beside the main one: the line goes, like the keyboard, to the one that takes the keys
  const { front, ...columns } = box.columns(first);
  if (front === null) return undefined;
  const before = columns[front];
  // the last message, over a question, has the mark of the box too
  const asks = (column: string): boolean => parseInteractivePrompt(agent, column) !== null;
  if (!box.drawn(before) || asks(before)) return undefined;
  const ends = (screen: string): boolean => {
    const now = box.columns(screen), column = now[front];
    return now.front === front && box.drawn(column, () => queueBoxAdds(agent, before, column, line)) && queueBoxEnds(agent, before, column, line);
  };
  /** Its box as the Enter was pressed: from there on the line is judged by all the box held, not by its own words. */
  let held: string | undefined;
  const keeps = (screen: string, had: string): boolean => {
    const column = box.columns(screen)[front], holds = () => queueBoxKeeps(agent, before, had, column);
    return !asks(column) && (queueBoxCut(agent, column) || (box.drawn(column, holds) && holds()));
  };
  const look = async () => {
    const screen = await read();
    if (screen === null) return "unread";
    return (held === undefined ? ends(screen) : keeps(screen, held)) ? "ours" : "other";
  };
  let mark: number | undefined;
  const still = (): boolean => {
    try { authorize(); } catch { return false; }
    return mark === inputLedger.inputMark(paneId);
  };
  const keyed = new KeyedPaste(look, still);
  return {
    unsent,
    /** Right behind the line: whatever is written into the pane from here on is somebody else's. */
    typed: (): void => { mark = inputLedger.inputMark(paneId); },
    /** The last look, right before the Enter. */
    holds: async (): Promise<boolean> => {
      const screen = await read();
      if (screen === null || !ends(screen)) return false;
      held = box.columns(screen)[front];
      return true;
    },
    async shown(): Promise<void> {
      if (await keyed.shown(line.length)) return;
      authorize();
      throw unsent();
    },
    async left(): Promise<void> {
      const box = await keyed.left();
      if (box === "unread") throw new HerdrError("timeout", "the pane did not confirm the line after its Enter");
      if (box === "ours") throw unsent();
    },
  };
}
