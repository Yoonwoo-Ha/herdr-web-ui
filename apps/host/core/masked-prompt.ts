import { displayWidth, secretPrompt } from "../../../packages/protocol/secret-prompt.ts";

/**
 * A masked prompt on `screen` at any width it could be wrapped at. A send need not be attached, and an attachment's width
 * can change during the read, so the widths tried are every one at which the row above the last reaches the right edge
 * (secretPrompt joins only such a row): fail closed rather than trust a width the screen was not drawn at.
 */
export function maskedPromptAtAnyWidth(screen: string): boolean {
  const rows = screen.split(/\r?\n/u);
  while (rows.length > 0 && !rows.at(-1)!.trim()) rows.pop();
  const above = displayWidth(rows.at(-2)?.trimEnd() ?? "");
  return [Infinity, ...(above > 0 ? [above, above + 1] : [])].some((columns) => secretPrompt(screen, columns) !== null);
}

export function maskedPrompt(screen: string, cols: number | undefined): boolean {
  return cols === undefined ? maskedPromptAtAnyWidth(screen) : secretPrompt(screen, cols) !== null;
}
