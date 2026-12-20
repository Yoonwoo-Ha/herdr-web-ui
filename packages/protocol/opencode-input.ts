/**
 * Kilo 7.8.27 and OpenCode 2.2.2 and 2.4.3 share a box with a left edge
 * of `┃` above a `╹▀…` row. The last row inside names the agent and model.
 * Autocomplete can extend the box above the input.
 */
export function openCodeBounds(rows: readonly string[]) {
  let end = rows.length - 1;
  while (end >= 0 && !/^\s*╹▀+$/u.test(rows[end]!)) end--;
  if (end < 2) return null;
  let start = end;
  while (start > 0 && /^\s*┃/u.test(rows[start - 1]!)) start--;
  return start < end - 1 ? { start, end } : null;
}

/**
 * OpenCode 2.x's live editor on the home and session screens. The border,
 * blank padding and model row identify the editor even when the messages or
 * animation above it differ between the ANSI viewport and the live read.
 * The home hint can be cut short by a narrow terminal. A hint alone gives
 * no permission to queue and no positive evidence of a typed draft.
 */
export function openCodeEditor(rows: readonly string[]): { state: "empty" | "hint" | "draft"; model: string } | null {
  const box = openCodeBounds(rows);
  if (!box || box.end - box.start < 4) return null;
  const { start, end } = box;
  const edge = /^( *)╹▀{10,}$/u.exec(rows[end]!);
  if (!edge) return null;
  const bar = edge[1]! + "┃";
  const modelRow = rows[end - 1]!;
  if (!modelRow.startsWith(bar + " ") || rows[end - 2] !== bar) return null;
  const model = modelRow.slice(bar.length).trim();
  if (!model) return null;
  const editor = rows.slice(start, end - 2);
  if (editor[0] !== bar || !editor.every(row => row.startsWith(bar))) return null;
  const content = editor.map(row => row.slice(bar.length).trim()).filter(Boolean);
  if (!content.length) return { state: "empty", model };
  const hint = content.length === 1 && /^(?:Ask anything|Run a command)…(?: "|$)/u.test(content[0]!);
  return { state: hint ? "hint" : "draft", model };
}
