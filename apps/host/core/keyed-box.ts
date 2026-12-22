import { inputRowState, screenFromAnsi } from "../../../packages/protocol/input-row.ts";
import { boxOnScreen } from "../dialogs/own-box.ts";
import { paneRead } from "../herdr/client.ts";
import { showsLive } from "./composer.ts";
import { KEYED_POLL_MS } from "./keyed-paste.ts";
import { boxShowsHint, queueBoxHolds } from "./native-queue.ts";

/** How long the box may take to come up empty: Codex draws it a moment after its start, and again as a turn ends. */
const EMPTY_WAIT_MS = 1_000;

/**
 * The box of an agent that takes our text as keys (keyed-paste.ts), before the text: `empty` once it was seen with nothing
 * but the agent's hint, `text` with anything else in it (a shell command's `!` too, and `sent` from an earlier try),
 * `covered` with no box on the screen.
 * Behind a text there, ours could not be told from it any more, and would stay. Read from the live bottom rows, which a
 * view scrolled up does not move and which need no colours; only a hint in other words asks for its dim style.
 */
export async function keyedBox(paneId: string, agent: string | null, sent: string): Promise<"empty" | "text" | "covered"> {
  const until = performance.now() + EMPTY_WAIT_MS;
  for (;;) {
    const live = (await paneRead({ paneId, source: "detection", format: "text" })).text;
    const shown = boxOnScreen(agent)?.shown(live, () => queueBoxHolds(agent, live, sent)) === true;
    if (shown && boxShowsHint(agent, live)) return "empty";
    if (shown) {
      const view = (await paneRead({ paneId, source: "visible", format: "ansi" })).text;
      if (showsLive(view, live) && inputRowState(agent, screenFromAnsi(view)) === "ready") return "empty";
    }
    if (performance.now() >= until) return shown ? "text" : "covered";
    await Bun.sleep(KEYED_POLL_MS);
  }
}
