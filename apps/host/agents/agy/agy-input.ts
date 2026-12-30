import { isCustomAgyStatusRow } from "../../dialogs/agy.ts";
import { paneRead } from "../../herdr/client.ts";
import { AGY_MODES, agyPromptBoxBare, agyStartScreenUnused, promptBoxEmpty, promptBoxHintOnly } from "../common/start-screen.ts";

const AGY_MODE_HINT_RE = new RegExp(`^[ \\t]*> ((?:${AGY_MODES}) mode: [^()]*?\\(shift\\+tab\\s+to\\s+cycle\\))$`, "mu");

/** Agy can show a muted mode hint in an empty editor. Read colors last because
 * typing the hint's own words changes its color while leaving the text unchanged. */
export async function agyInputEmpty(paneId: string, initial?: string): Promise<boolean | null> {
  try {
    const live = async () => (await paneRead({ paneId, source: "detection", format: "text" })).text;
    const screen = initial ?? await live();
    const empty = promptBoxEmpty(screen, ">", "", isCustomAgyStatusRow);
    if (empty === true) return true;
    const footerless = empty === null;
    if (footerless && !agyStartScreenUnused(screen, undefined, isCustomAgyStatusRow)) return null;
    // Grey alone cannot rule out a folded paste. Match the mode row inside the live box.
    const hint = AGY_MODE_HINT_RE.exec(screen)?.[1];
    // a box that holds more than its `>` is empty only where its colors say so
    if (!hint) return footerless && agyPromptBoxBare(screen);
    if (!footerless && promptBoxEmpty(screen, ">", hint, isCustomAgyStatusRow) !== true) return false;
    if (await live() !== screen) return false;
    const ansi = (await paneRead({ paneId, source: "visible", format: "ansi" })).text;
    return promptBoxHintOnly(screen, ansi, ">", footerless);
  } catch { return false; }
}
