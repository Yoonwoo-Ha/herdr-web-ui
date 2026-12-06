/**
 * Long-paste auto-attachment rules for the chat composer.
 *
 * Pasting large logs, stack traces, or multi-file snippets directly into a single-line-growing
 * textarea overwhelms the composer box. Past either threshold, the composer attaches the text
 * as a `.txt` file chip instead and offers a one-click "Paste as text" undo action.
 */
export const LONG_PASTE_CHARS = 1_500;
export const LONG_PASTE_LINES = 25;

export function countPasteLines(text: string): number {
  if (text.length === 0) return 0;
  return text.split(/\r\n|\r|\n/).length;
}

export function shouldAttachLongPaste(text: string): boolean {
  if (text.trim().length === 0) return false;
  return text.length >= LONG_PASTE_CHARS || countPasteLines(text) >= LONG_PASTE_LINES;
}

export function createPastedTextFile(text: string, index: number): File {
  const name = index <= 1 ? "pasted-text.txt" : `pasted-text-${index}.txt`;
  return new File([text], name, { type: "text/plain" });
}
