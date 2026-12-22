import { claudeClearableDraft, claudeDraftRows, claudeFoldedPasteMatches, claudeInputBoxContent, claudeInputDraft, claudePasteEndMatches, claudePasteMatches, claudeReaderPasteMatches, claudeReaderPrompt, claudeRestoredDraft, claudeSendAnywayMatches, foldedPlaceholder, isClaudeHeld } from "../agents/claude/claude-input.ts";
import { registry } from "../dialogs/registry.ts";
import { parseInteractivePrompt } from "../panes/prompt-read.ts";
import type { ClaudeBox, ClaudeRedraw } from "./claude-redraw.ts";
import type { PasteWatch } from "./paste-watch.ts";

/**
 * `withheld`: a paste left without its Enter, which Send it and Take it back answer only while the box holds exactly that.
 * `watch`: vouches for the rows a scrolled box does not show; without it such a box is never taken for the paste
 */
export type ClaudeInput = { restored: string } | { box: string } | { clear: string } | { pasted: string; over?: string | null | undefined; withheld?: true; watch?: PasteWatch };

/** The words in the box, or in the prompt of a Claude that draws none; or that the box holds more than the pane shows. */
export const claudeBoxWords = (screen: string, past?: readonly string[]): string | null =>
  claudeInputBoxContent(screen) ?? (claudeInputDraft(screen, null) ? "clipped" : claudeReaderPrompt(screen, past));

/** Whether the box holds exactly what `expected` names: the message this write is about, or the box the person saw. */
export function claudeBoxHolds(screen: string, colors: string | null, expected: ClaudeInput, redraw?: ClaudeRedraw): boolean {
  if (!claudeInputDraft(screen, colors) && claudeReaderPrompt(screen) === null) return false;
  if ("clear" in expected) return claudeClearableDraft(screen, colors) === expected.clear;
  if ("restored" in expected) return colors !== null && claudeDraftRows(screen) === expected.restored;
  if ("box" in expected) return claudeDraftRows(screen) === expected.box;
  if (expected.over) return claudeSendAnywayMatches(screen, expected.over, expected.pasted);
  if (claudeRestoredDraft(screen, colors, expected.pasted, true) !== null) return true;
  // A later draft can have the same visible wrap, last rows or folded placeholder.
  // Never use those as evidence to clear it or accept a withheld Enter.
  if (expected.withheld) return false;
  if (claudeReaderPasteMatches(screen, expected.pasted, redraw?.past)) return true;
  if (redraw && !redraw.only(claudeBoxWords(screen, redraw.past))) return false;
  return claudeFoldedPasteMatches(screen, expected.pasted, redraw?.past) || (colors !== null
    && (claudePasteMatches(screen, expected.pasted) || (claudePasteEndMatches(screen, expected.pasted) && expected.watch?.vouches() === true)));
}

/** What one plain read shows where Claude's box is. Only Claude's old hint over our own paste needs its colours. */
export function claudeBox(screen: string, colors: string | null, pasted: string | undefined): ClaudeBox {
  if (registry.waits("claude", screen)) return "waits";
  const prompt = parseInteractivePrompt("claude", screen);
  // Claude can leave its old invisible-character hint over our paste. Only our exact draft may take Enter.
  // Whitespace that ends a paste is cut from the row that shows it: hc's text read drops it at the row's end.
  const ours: readonly (string | null)[] = pasted === undefined ? [] : [pasted, pasted.trimEnd()];
  if (prompt && !(isClaudeHeld(prompt) && ours.includes(prompt.body) && ours.includes(claudeClearableDraft(screen, colors)))) return "waits";
  const words = claudeBoxWords(screen);
  if (!words) return "none";
  // a message taller than about half the pane is drawn as its last rows, without the `❯`
  if (!words.startsWith("❯")) return pasted !== undefined && claudePasteEndMatches(screen, pasted) ? "words" : "foreign";
  if (words === "❯") return "empty";
  if (claudeInputBoxContent(screen) === null) return "none";
  return foldedPlaceholder(words) ? "folded" : "words";
}
