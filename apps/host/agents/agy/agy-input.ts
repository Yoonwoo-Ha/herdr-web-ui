import { isCustomAgyStatusRow } from "../../dialogs/agy.ts";
import { paneRead } from "../../herdr/client.ts";
import { promptBoxEmpty, promptBoxHintOnly } from "../common/start-screen.ts";

/** Agy can show a muted mode hint in an empty editor. Read colors last because
 * typing the hint's own words changes its color while leaving the text unchanged. */
export async function agyInputEmpty(paneId: string, initial?: string): Promise<boolean | null> {
  try {
    const live = async () => (await paneRead({ paneId, source: "detection", format: "text" })).text;
    const screen = initial ?? await live();
    const empty = promptBoxEmpty(screen, ">", "", isCustomAgyStatusRow);
    if (empty !== false) return empty;
    // Grey alone cannot rule out a folded paste. Match the mode row inside the live box.
    const hint = /^[ \t]*> ((?:Auto|Accept-edits|Plan|Best-of-N) mode: .+(?:\n  \S.*)?)$/mu.exec(screen)?.[1]?.trimEnd();
    if (!hint || promptBoxEmpty(screen, ">", hint, isCustomAgyStatusRow) !== true) return false;
    if (await live() !== screen) return false;
    const ansi = (await paneRead({ paneId, source: "visible", format: "ansi" })).text;
    return promptBoxHintOnly(screen, ansi, ">");
  } catch { return false; }
}
