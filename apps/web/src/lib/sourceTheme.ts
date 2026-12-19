import { registerCustomTheme } from "@pierre/diffs";

export const SOURCE_THEME = "herdr-source";
// A TextMate theme for Shiki: Pierre's own createCSSVariablesTheme builds its TextMate rules when the
// theme resolves, from options alone, so the heading rule below could not ride along. The rules before
// it are what Shiki 4.6.1's createCssVariablesTheme({ variablePrefix: "--herdr-code-", fontStyle: false })
// returns, written out so the app needs no direct Shiki dependency.
registerCustomTheme(SOURCE_THEME, async () => ({
  name: SOURCE_THEME,
  type: "dark" as const,
  colors: {
    "editor.foreground": "var(--herdr-code-foreground)",
    "editor.background": "var(--herdr-code-background)",
    "terminal.ansiBlack": "var(--herdr-code-ansi-black)",
    "terminal.ansiRed": "var(--herdr-code-ansi-red)",
    "terminal.ansiGreen": "var(--herdr-code-ansi-green)",
    "terminal.ansiYellow": "var(--herdr-code-ansi-yellow)",
    "terminal.ansiBlue": "var(--herdr-code-ansi-blue)",
    "terminal.ansiMagenta": "var(--herdr-code-ansi-magenta)",
    "terminal.ansiCyan": "var(--herdr-code-ansi-cyan)",
    "terminal.ansiWhite": "var(--herdr-code-ansi-white)",
    "terminal.ansiBrightBlack": "var(--herdr-code-ansi-bright-black)",
    "terminal.ansiBrightRed": "var(--herdr-code-ansi-bright-red)",
    "terminal.ansiBrightGreen": "var(--herdr-code-ansi-bright-green)",
    "terminal.ansiBrightYellow": "var(--herdr-code-ansi-bright-yellow)",
    "terminal.ansiBrightBlue": "var(--herdr-code-ansi-bright-blue)",
    "terminal.ansiBrightMagenta": "var(--herdr-code-ansi-bright-magenta)",
    "terminal.ansiBrightCyan": "var(--herdr-code-ansi-bright-cyan)",
    "terminal.ansiBrightWhite": "var(--herdr-code-ansi-bright-white)",
  },
  tokenColors: [
    { scope: ["keyword.operator.accessor", "meta.group.braces.round.function.arguments", "meta.template.expression", "markup.fenced_code meta.embedded.block"], settings: { foreground: "var(--herdr-code-foreground)" } },
    { scope: "emphasis", settings: {} },
    { scope: ["strong", "markup.heading.markdown", "markup.bold.markdown"], settings: {} },
    { scope: ["markup.italic.markdown"], settings: {} },
    { scope: "meta.link.inline.markdown", settings: { foreground: "var(--herdr-code-token-link)" } },
    { scope: ["string", "markup.fenced_code", "markup.inline"], settings: { foreground: "var(--herdr-code-token-string)" } },
    { scope: ["comment", "string.quoted.docstring.multi"], settings: { foreground: "var(--herdr-code-token-comment)" } },
    { scope: ["constant.numeric", "constant.language", "constant.other.placeholder", "constant.character.format.placeholder", "variable.language.this", "variable.other.object", "variable.other.class", "variable.other.constant", "meta.property-name", "meta.property-value", "support"], settings: { foreground: "var(--herdr-code-token-constant)" } },
    { scope: ["keyword", "storage.modifier", "storage.type", "storage.control.clojure", "entity.name.function.clojure", "entity.name.tag.yaml", "support.function.node", "support.type.property-name.json", "punctuation.separator.key-value", "punctuation.definition.template-expression"], settings: { foreground: "var(--herdr-code-token-keyword)" } },
    { scope: "variable.parameter.function", settings: { foreground: "var(--herdr-code-token-parameter)" } },
    { scope: ["support.function", "entity.name.type", "entity.other.inherited-class", "meta.function-call", "meta.instance.constructor", "entity.other.attribute-name", "entity.name.function", "constant.keyword.clojure"], settings: { foreground: "var(--herdr-code-token-function)" } },
    { scope: ["entity.name.tag", "string.quoted", "string.regexp", "string.interpolated", "string.template", "string.unquoted.plain.out.yaml", "keyword.other.template"], settings: { foreground: "var(--herdr-code-token-string-expression)" } },
    { scope: ["punctuation.definition.arguments", "punctuation.definition.dict", "punctuation.separator", "meta.function-call.arguments"], settings: { foreground: "var(--herdr-code-token-punctuation)" } },
    { scope: ["markup.underline.link", "punctuation.definition.metadata.markdown"], settings: { foreground: "var(--herdr-code-token-link)" } },
    { scope: ["beginning.punctuation.definition.list.markdown"], settings: { foreground: "var(--herdr-code-token-string)" } },
    { scope: ["punctuation.definition.string.begin.markdown", "punctuation.definition.string.end.markdown", "string.other.link.title.markdown", "string.other.link.description.markdown"], settings: { foreground: "var(--herdr-code-token-keyword)" } },
    { scope: ["markup.inserted", "meta.diff.header.to-file", "punctuation.definition.inserted"], settings: { foreground: "var(--herdr-code-token-inserted)" } },
    { scope: ["markup.deleted", "meta.diff.header.from-file", "punctuation.definition.deleted"], settings: { foreground: "var(--herdr-code-token-deleted)" } },
    { scope: ["markup.changed", "punctuation.definition.changed"], settings: { foreground: "var(--herdr-code-token-changed)" } },
    {
      scope: ["markup.heading", "punctuation.definition.heading", "punctuation.definition.list.begin.markdown"],
      settings: { foreground: "var(--herdr-code-token-link)" },
    },
  ],
}));

/**
 * The app's tokens for the rows inside the virtualizer's shadow root, where the document's rules do
 * not reach but its custom properties do. The hooks are the package's own theming properties, in
 * its `unsafe` layer, so neither Pierre's white nor its black code background is painted here.
 */
export const SHADOW_CSS = `
:host {
  --herdr-code-foreground: var(--text);
  --herdr-code-background: var(--bg);
  --herdr-code-token-comment: var(--syntax-comment);
  --herdr-code-token-keyword: var(--syntax-keyword);
  --herdr-code-token-constant: var(--syntax-number);
  --herdr-code-token-string: var(--syntax-string);
  --herdr-code-token-string-expression: var(--syntax-string);
  --herdr-code-token-function: var(--syntax-function);
  --herdr-code-token-parameter: var(--syntax-variable);
  --herdr-code-token-punctuation: var(--text);
  --herdr-code-token-link: var(--syntax-meta);
  --herdr-code-token-inserted: var(--syntax-inserted);
  --herdr-code-token-deleted: var(--syntax-deleted);
  --herdr-code-token-changed: var(--syntax-meta);
  --diffs-light-bg: var(--bg);
  --diffs-dark-bg: var(--bg);
  --diffs-light: var(--text);
  --diffs-dark: var(--text);
  --diffs-fg-number-override: var(--line-number);
  --diffs-bg-selection-override: var(--accent-tint);
  --diffs-bg-selection-number-override: var(--accent-tint);
  --diffs-selection-number-fg: var(--accent);
  --diffs-font-family: var(--font-mono);
  /* --source-scale: Settings → File text size on a file's own source (VirtualSource.css); 1 in a diff */
  --diffs-font-size: calc(var(--fs-xs) * var(--source-scale, 1));
  --diffs-line-height: calc(var(--fs-xs) * var(--source-scale, 1) * var(--lh-base));
}
`;

export const SCROLL_CONFIG = { overscrollSize: 600, intersectionObserverMargin: 1200 };

/**
 * The highlighter runs in the package's own worker, never on the page: the whole file is colored
 * at once, and 8 MiB of it measured 54 s of blocked page without one. Two workers color one file
 * at a time; the pool is created with the first virtualized source (plain rows use its manager's
 * windowed rows) or diff, and ended after the last. Its two
 * result caches (files, diffs) hold 12 entries each, not the package's 100: one colored file can
 * be megabytes of heap, and stepping through a repository's changes keeps the pool alive.
 */
export const POOL_OPTIONS = { workerFactory: (): Worker => new Worker(new URL("@pierre/diffs/worker/worker.js", import.meta.url), { type: "module" }), poolSize: 2, totalASTLRUCacheSize: 12 };
/**
 * tokenizeMaxLineLength 0 draws every row whole: past its limit Pierre cuts a row to a prefix and a
 * "show full line" button, so Find's match (and a copy) past column 1 000 would not be on the page.
 * The pool's value wins over the component's. A colored file or diff is held to
 * VIRTUAL_HIGHLIGHT_CHARS in all, so no line the worker colors is longer than that.
 */
export const HIGHLIGHTER_OPTIONS = { theme: SOURCE_THEME, preferredHighlighter: "shiki-js" as const, tokenizeMaxLineLength: 0 };

/** A key for the worker's highlight cache: two contents of one name and length must not share one (FNV-1a, 32 bit). */
export function contentKey(name: string, text: string): string {
  let hash = 0x811c9dc5;
  for (let at = 0; at < text.length; at++) {
    hash ^= text.charCodeAt(at);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${name}:${text.length}:${(hash >>> 0).toString(16)}`;
}

/**
 * A blank source line is an empty span in its row, which the browser's text serializer skips: a
 * selection over it loses the line. A line break inside the span keeps the line's newline in a
 * copy, without changing the row's height. Colored rows arrive with one; plain rows get it here.
 */
export function keepEmptyRows(shadow: ShadowRoot): void {
  for (const span of shadow.querySelectorAll<HTMLElement>("[data-line] > span")) {
    if (span.textContent === "" && span.firstElementChild === null) span.append(document.createElement("br"));
  }
}
