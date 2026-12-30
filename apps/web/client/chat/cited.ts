import type { TokenizerAndRendererExtension } from "marked";

const CITES = ":codex-file-citation{", CITED = /^:codex-file-citation\{(?:[ \t]*[a-z_]+="(?:[^"\\\n]|\\[^\n])*")+[ \t]*\}/;
/** The file that such a citation names; null where it names another thing, or more than one. */
function fileOf(citation: string): string | null {
  const said = new Map<string, string>();
  for (const [, name, value] of citation.matchAll(/([a-z_]+)=("(?:[^"\\]|\\.)*")/g)) {
    if (said.has(name!)) return null;
    try { said.set(name!, JSON.parse(value!) as string); } catch { return null; }
  }
  const path = said.get("path") ?? "";
  // only on this PC: to look at a path of a network, however it is written, a PC with Windows would call that network
  return /^(?:\/(?![\\/])|[A-Za-z]:[\\/])/.test(path) && !/\p{Cc}/u.test(path) && /^(?:source|output)$/.test(said.get("purpose") ?? "") && !said.has("mode") ? path : null;
}

/**
 * A file that Codex made or read, as it names one among its words: `:codex-file-citation{path="/tmp/My report.pdf" purpose="output"}`.
 * That is a link to it, by its name. No sign in it means another one, and `:12` at its end is no line: a line has a word of its own there.
 */
export const cited: TokenizerAndRendererExtension = {
  name: "cited", level: "inline", start: (text) => { const at = text.indexOf(CITES); return at < 0 ? undefined : at; }, tokenizer(text) {
    const raw = CITED.exec(text)?.[0], path = raw ? fileOf(raw) : null, name = path?.split(/[\\/]/).at(-1);
    return raw && path && name ? { type: "cited", raw, path, tokens: [{ type: "escape", raw: name, text: name }] } : undefined;
  },
};
