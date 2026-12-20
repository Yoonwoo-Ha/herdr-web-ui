/**
 * Trims trailing horizontal whitespace (spaces/tabs) on each line and trailing blank lines
 * from copied terminal text, matching Ghostty's `clipboard-trim-trailing-spaces` default.
 * Preserves leading indentation, internal blank lines, and CRLF vs LF line endings.
 * Uses linear-time backward scans to avoid regex backtracking on long whitespace runs.
 */
function trimLineTrailingSpaces(line: string): string {
  let end = line.length;
  const hasCr = end > 0 && line.charCodeAt(end - 1) === 0x0d;
  if (hasCr) end--;
  let trimEnd = end;
  while (trimEnd > 0) {
    const ch = line.charCodeAt(trimEnd - 1);
    if (ch !== 0x20 && ch !== 0x09) break;
    trimEnd--;
  }
  if (trimEnd === end) return line;
  return hasCr ? `${line.slice(0, trimEnd)}\r` : line.slice(0, trimEnd);
}

export function trimCopiedText(text: string): string {
  if (text === "") return "";
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    lines[i] = trimLineTrailingSpaces(lines[i]!);
  }
  let last = lines.length;
  while (last > 0) {
    const line = lines[last - 1]!;
    if (line !== "" && line !== "\r") break;
    last--;
  }
  if (last === 0) return "";
  if (last < lines.length) {
    lines.length = last;
    // Strip the trailing CR from the new last line if the removed blank lines used CRLF.
    const tail = lines[last - 1]!;
    if (tail.endsWith("\r")) lines[last - 1] = tail.slice(0, -1);
  }
  return lines.join("\n");
}
