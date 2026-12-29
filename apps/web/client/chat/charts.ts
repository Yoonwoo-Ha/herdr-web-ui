export interface Chart { path: string; title: string | null; name: string }

/** Words of an agent in one line: no sign that hides or turns round what is read. A long one is cut in its middle, so that the end, which says what file it is, stays. */
function oneLine(text: string, most: number): string {
  const signs = Array.from(text.replace(/\p{Cf}/gu, "").replace(/[\p{Cc}\s]+/gu, " ").trim());
  return signs.length <= most ? signs.join("") : `${signs.slice(0, most - 17).join("")}…${signs.slice(-16).join("")}`;
}

/** The page that Codex made and names in a line of its own. A line that is not whole, or names something else, is none. */
export function chartOf(line: string): Chart | null {
  const text = line.trim();
  if (text.length > 16_384 || !text.startsWith("\uE200visualize\uE202") || !text.endsWith("\uE201")) return null;
  let said: { path?: unknown; title?: unknown } | null;
  try { said = JSON.parse(text.slice(11, -1)) as typeof said; } catch { return null; }
  const path = said?.path, words = said?.title ?? "";
  // only on this PC: to look at a path of a network, however it is written, a PC with Windows would call that network
  if (typeof path !== "string" || !/^(?:\/(?![\\/])|[A-Za-z]:[\\/])/.test(path) || /\p{Cc}/u.test(path) || !/\.html?$/i.test(path) || typeof words !== "string" || words.length > 200) return null;
  const name = oneLine(path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1), 80), title = oneLine(words, 120);
  return { path, title: title === "" || title === name ? null : title, name };
}
