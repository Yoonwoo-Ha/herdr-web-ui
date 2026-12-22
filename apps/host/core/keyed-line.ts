import { PASTED_NOT_SENT_MESSAGE } from "../../../packages/protocol/submit-outcome.ts";
import { codexSidebarVisible } from "../agents/codex/codex-display-screen.ts";
import { paneContext, typingRoots } from "../agents/common/pane-context.ts";
import { boxOnScreen } from "../dialogs/own-box.ts";
import { HerdrError, paneRead } from "../herdr/client.ts";
import { parseInteractivePrompt } from "../panes/prompt-read.ts";
import { paneProcessRoots } from "../panes/transcript-paths.ts";
import { inputLedger } from "../terminal/input-ledger.ts";
import { hostTakesKeys, KeyedPaste, takesKeys } from "./keyed-paste.ts";
import { queueBoxCut, queueBoxEnds, queueBoxKeeps } from "./native-queue.ts";

/**
 * The longest line the terminal's input line types raw; a longer one goes to the pane's agent as its prompt.
 * Typed raw, a line reaches the program in pty-sized reads, and Claude Code took each full one for a paste of
 * its own and dropped it before the Enter came: only the tail was sent (#1174). Lines of about 400 characters
 * still arrived whole; 200 (at most 600 bytes) stays well under the smallest read seen, 1,022 bytes.
 */
export const TYPED_LINE_MAX = 200;

const BOX_READ_MS = 2_000;
/** A line that starts so looks like a row of a list there: boxOnScreen then knows no box that could show it. */
const NUMBERED = /^\s*\d+\./u;
const unsent = (): HerdrError => new HerdrError("pasted_not_sent", PASTED_NOT_SENT_MESSAGE);

/**
 * A line of the terminal's own input line, with its Enter, for an agent that takes it as keys (keyed-paste.ts). Like the
 * keyboard it goes behind whatever stands in the box, so the waits ask only for a box that ends with it. Undefined, and the
 * line goes as it always did, for every other agent and host, for an Enter alone and a line that starts with a number, and
 * while the agent's box is not on the screen (a question or a list there takes the line) or a Side Chat is: one of the two
 * boxes takes it, and we cannot tell which.
 */
export async function keyedLine(paneId: string, line: string, authorize: () => void) {
  if (!hostTakesKeys() || !line.trim() || NUMBERED.test(line)) return undefined;
  const roots = await paneProcessRoots(paneId, null);
  const agent = await paneContext(paneId, typingRoots(roots)).then((pane) => pane.agent, () => null);
  if (agent === null || !takesKeys(agent, roots.processes)) return undefined;
  const read = () => paneRead({ paneId, source: "detection", format: "text", timeoutMs: BOX_READ_MS }).then(({ text }) => text, () => null);
  const boxShown = (screen: string): boolean => boxOnScreen(agent)?.shown(screen) === true;
  // the last message, over a question, has the mark of the box too
  const asks = (screen: string): boolean => parseInteractivePrompt(agent, screen) !== null;
  const before = await read();
  if (before === null || !boxShown(before) || asks(before) || codexSidebarVisible(before)) return undefined;
  const ends = (screen: string): boolean => boxShown(screen) && queueBoxEnds(agent, before, screen, line);
  /** The screen the Enter was pressed on: from there on the line is judged by all the box held, not by its own words. */
  let held: string | undefined;
  const keeps = (screen: string, had: string): boolean =>
    !asks(screen) && (queueBoxCut(agent, screen) || (boxShown(screen) && queueBoxKeeps(agent, before, had, screen)));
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
      held = screen;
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
