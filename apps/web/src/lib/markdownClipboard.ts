/** Rendered selection -> native or Markdown plain text and resource-free rich HTML.
 * HTML sanitization adapted from t3code's markdown-clipboard.ts (MIT).
 */
export interface ClipboardNode {
  readonly tag: string;
  readonly text?: string;
  readonly attrs?: Readonly<Record<string, string>>;
  readonly children?: readonly ClipboardNode[];
  readonly math?: "inline" | "block";
  readonly pre?: true;
}

export interface ClipboardPayload {
  readonly text: string;
  readonly html: string | null;
}

export function formatCopiedMath(tex: string, display: boolean): string {
  if (tex.trim() === "") return "";
  if (display) return tex.includes("\n") || /^\s|\s$/.test(tex) ? `$$\n${tex}\n$$` : `$$${tex}$$`;
  // packages/protocol/markdown.ts reads `$…$` only around a body with no edge space, `$` or backtick and no closing backslash
  if (DOLLAR_BODY.test(tex)) return `$${tex}$`;
  return tex.includes("\\)") ? `$$${tex}$$` : `\\(${tex}\\)`;
}
const DOLLAR_BODY = /^(?:[^\s$\\`]|[^\s$`][^\n\r\u2028\u2029$`]*[^\s$\\`])$/;

const OMIT = new Set(["BUTTON", "INPUT", "TEXTAREA", "SELECT", "SCRIPT", "STYLE", "TEMPLATE", "SVG", "IFRAME", "OBJECT", "EMBED", "LINK", "META"]);
const HTML_TAGS = new Set(["P", "BR", "HR", "PRE", "CODE", "STRONG", "B", "EM", "I", "DEL", "S", "A", "UL", "OL", "LI", "BLOCKQUOTE", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "H1", "H2", "H3", "H4", "H5", "H6"]);
const OMIT_CLASSES = new Set(["markdown-code-header", "markdown-code-error", "markdown-table-bar", "markdown-quote-bar", "chat-agent-head", "hl-note", "chat-turn-meta", "chat-meta", "sr-only"]);
const DOUBLE_BREAK_TAGS = new Set(["P", "PRE", "BLOCKQUOTE", "H1", "H2", "H3", "H4", "H5", "H6"]);
const SINGLE_BREAK_TAGS = new Set(["DIV", "LI", "TR", "UL", "OL", "TABLE", "THEAD", "TBODY", "HR", "SECTION", "ARTICLE", "DETAILS", "SUMMARY"]);
const MATH_SELECTOR = ".markdown-math, .markdown-math-display";
const ZERO_WIDTH = /[\u200B-\u200D\uFEFF]/g;
const RANGE_START_TO_START = 0;
const RANGE_END_TO_END = 2;

const attr = (node: ClipboardNode, name: string): string | undefined => node.attrs?.[name];
const children = (node: ClipboardNode): readonly ClipboardNode[] => node.children ?? [];
const visible = (node: ClipboardNode): boolean => (!OMIT.has(node.tag) || (node.tag === "BUTTON" && (attr(node, "data-raw-path") !== undefined || (attr(node, "class") ?? "").split(/\s+/).some((name) => name === "markdown-file" || name === "chat-tool-file-link" || name === "chat-turn-file-btn")))) && attr(node, "aria-hidden") !== "true" && attr(node, "hidden") !== "until-found" && !(attr(node, "class") ?? "").split(/\s+/).some((name) => OMIT_CLASSES.has(name));
const escapeHtml = (value: string): string => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const isElement = (node: Node | null): node is Element => node !== null && node.nodeType === 1;
const isText = (node: Node | null): node is Text => node !== null && node.nodeType === 3;
const rawText = (node: ClipboardNode): string => node.text ?? children(node).map(rawText).join("");

function inlineMarker(content: string, marker: string): string {
  return content.replace(/^(\s*)([\s\S]*?)(\s*)$/, (_, before: string, core: string, after: string) => core ? `${before}${marker}${core}${marker}${after}` : content);
}

function codeMarker(code: string, minimum: number): string {
  return "`".repeat(Math.max(minimum, ...[...(code.match(/`+/g) ?? [])].map((run) => run.length + 1)));
}

function markdown(node: ClipboardNode): string {
  if (!visible(node)) return "";
  if (node.text !== undefined) return node.text;
  const content = children(node).map((child) => (node.tag === "LI" && (child.tag === "UL" || child.tag === "OL") ? "\n" : "") + markdown(child)).join("");
  const heading = /(?:^|\s)markdown-h([1-6])(?:\s|$)/.exec(attr(node, "class") ?? "")?.[1] ?? /^H([1-6])$/.exec(node.tag)?.[1];
  if (heading) return `${"#".repeat(Number(heading))} ${content.trim()}\n\n`;
  switch (node.tag) {
    case "BR": return "\n";
    case "HR": return "---\n\n";
    case "P": return `${content.trim()}\n\n`;
    case "PRE": {
      const code = rawText(node);
      const fence = codeMarker(code, 3);
      return `${fence}${attr(node, "data-language") ?? ""}\n${code}\n${fence}\n\n`;
    }
    case "CODE": {
      if (content.includes("\n") || children(node).some((child) => (attr(child, "class") ?? "").split(" ").includes("hl-line"))) return content;
      const fence = codeMarker(content, 1);
      const pad = content.startsWith("`") || content.endsWith("`") ? " " : "";
      return `${fence}${pad}${content}${pad}${fence}`;
    }
    case "STRONG": case "B": return inlineMarker(content, "**");
    case "EM": case "I": return inlineMarker(content, "*");
    case "DEL": case "S": return inlineMarker(content, "~~");
    case "A": {
      const href = attr(node, "href") ?? "";
      // a compact link chip copies its full URL when taken whole (withRawToolPaths), and the part taken otherwise
      if ((attr(node, "class") ?? "").split(/\s+/).includes("is-chip")) return content;
      return /^(https?:\/\/|mailto:)/i.test(href) && content.trim() && content !== href ? `[${content}](${href})` : content;
    }
    case "IMG": return `![${attr(node, "alt") ?? ""}](${attr(node, "src") ?? ""})`;
    case "UL": case "OL": {
      const start = Number.parseInt(attr(node, "start") ?? "1", 10) || 1;
      return children(node).filter((child) => child.tag === "LI").map((item, index) => {
        const checkbox = children(item).find((child) => attr(child, "role") === "checkbox");
        const task = checkbox ? `[${attr(checkbox, "aria-checked") === "true" ? "x" : " "}] ` : "";
        const marker = node.tag === "OL" ? `${start + index}. ${task}` : `- ${task}`;
        const lines = markdown(item).trim().split("\n");
        return lines.map((line, lineIndex) => lineIndex === 0 ? marker + line : line ? " ".repeat(marker.length) + line : "").join("\n");
      }).join("\n") + "\n\n";
    }
    case "BLOCKQUOTE": return content.trim().split("\n").map((line) => line ? `> ${line}` : ">").join("\n") + "\n\n";
    case "TABLE": {
      const rows = children(node).flatMap((child) => child.tag === "TR" ? [child] : children(child).filter((row) => row.tag === "TR"));
      return rows.map((row, index) => {
        const cells = children(row).filter((cell) => cell.tag === "TH" || cell.tag === "TD");
        const line = `| ${cells.map((cell) => markdown(cell).trim().replace(/\n+/g, " ").replaceAll("|", "\\|")).join(" | ")} |`;
        return index === 0 ? `${line}\n| ${cells.map(() => "---").join(" | ")} |` : line;
      }).join("\n") + "\n\n";
    }
    case "DIV": case "SECTION": case "ARTICLE": return content && !content.endsWith("\n") ? content + "\n\n" : content;
    default: return content;
  }
}

function markdownText(nodes: readonly ClipboardNode[]): string {
  const pres: ClipboardNode[] = [];
  let other = false;
  const scan = (node: ClipboardNode): void => {
    if (!visible(node)) return;
    if (node.tag === "PRE") { pres.push(node); return; }
    if (node.text?.trim() || node.tag === "IMG" || node.tag === "HR") other = true;
    children(node).forEach(scan);
  };
  nodes.forEach(scan);
  const soleCode = !other && pres.length === 1 ? pres[0] : undefined;
  return soleCode ? rawText(soleCode) : nodes.map(markdown).join("").trim();
}

/** Rebuild, rather than scrub arbitrary HTML: attributes cannot smuggle resources or handlers. */
function richHtml(node: ClipboardNode, inPre = false): string {
  if (!visible(node)) return "";
  if (node.math !== undefined) {
    const escaped = escapeHtml(node.text ?? "");
    return node.math === "block"
      ? `<p style="white-space:pre-wrap">${escaped.replaceAll("\n", "<br>")}</p>`
      : `<span style="white-space:pre-wrap">${escaped}</span>`;
  }
  if (node.text !== undefined) {
    const escaped = escapeHtml(node.text);
    return !inPre && node.pre === true
      ? `<span style="white-space:pre-wrap">${escaped.replaceAll("\n", "<br>")}</span>`
      : escaped;
  }
  if (node.tag === "IMG") return escapeHtml(attr(node, "alt") ?? "");
  const childPre = inPre || node.tag === "PRE";
  const content = children(node).map((child) => richHtml(child, childPre)).join("");
  if (!HTML_TAGS.has(node.tag)) return content;
  const tag = node.tag.toLowerCase();
  let attributes = "";
  const href = attr(node, "href");
  if (node.tag === "A" && href && /^(https?:\/\/|mailto:)/i.test(href)) attributes = ` href="${escapeHtml(href)}"`;
  const start = attr(node, "start");
  if (node.tag === "OL" && start && /^\d+$/.test(start)) attributes = ` start="${start}"`;
  const value = attr(node, "value");
  if (node.tag === "LI" && value && /^\d+$/.test(value)) attributes = ` value="${value}"`;
  return node.tag === "BR" || node.tag === "HR" ? `<${tag}>` : `<${tag}${attributes}>${content}</${tag}>`;
}

export function renderedClipboardPayload(nodes: readonly ClipboardNode[], text: string): ClipboardPayload & { readonly html: string } {
  return { text, html: nodes.map((node) => richHtml(node)).join("") };
}

function plainTextFromNodes(nodes: readonly ClipboardNode[]): string {
  let out = "";
  let pendingBreaks = 0;
  let hadBlockBreak = false;
  let rawFloor = 0;

  const trimTrailingSpace = () => {
    let end = out.length;
    while (end > rawFloor && (out[end - 1] === " " || out[end - 1] === "\t")) end--;
    if (end < out.length) out = out.slice(0, end);
  };

  const flushBreaks = () => {
    if (pendingBreaks === 0) return;
    if (out.length > 0) {
      trimTrailingSpace();
      const existing = out.endsWith("\n\n") ? 2 : out.endsWith("\n") ? 1 : 0;
      if (pendingBreaks > existing) out += "\n".repeat(pendingBreaks - existing);
      hadBlockBreak = true;
    }
    pendingBreaks = 0;
  };

  const emitRaw = (value: string) => {
    if (value.length === 0) return;
    flushBreaks();
    out += value;
    rawFloor = out.length;
    hadBlockBreak = false;
  };

  const emitCollapsed = (value: string) => {
    let collapsed = value.replace(/[ \t\r\n\f]+/g, " ");
    if (pendingBreaks > 0 || hadBlockBreak) collapsed = collapsed.replace(/^ /, "");
    if (collapsed.length === 0) return;
    flushBreaks();
    if (out.length > rawFloor && collapsed.startsWith(" ") && out.endsWith(" ")) collapsed = collapsed.slice(1);
    out += collapsed;
    hadBlockBreak = false;
  };

  const walk = (node: ClipboardNode, preserve: boolean) => {
    if (!visible(node)) return;
    if (node.math !== undefined) {
      if (node.math === "block" && out.length > 0) pendingBreaks = Math.max(pendingBreaks, 2);
      emitRaw(node.text ?? "");
      if (node.math === "block" && out.length > 0) pendingBreaks = Math.max(pendingBreaks, 2);
      return;
    }
    if (node.text !== undefined) {
      if (preserve || node.pre === true) emitRaw(node.text);
      else emitCollapsed(node.text);
      return;
    }
    if (node.tag === "BR") {
      if (out.length > 0 || pendingBreaks > 0) {
        flushBreaks();
        out += "\n";
        rawFloor = out.length;
        hadBlockBreak = true;
      }
      return;
    }
    if (node.tag === "IMG") {
      emitCollapsed(attr(node, "alt") ?? "");
      return;
    }
    const breakCount = DOUBLE_BREAK_TAGS.has(node.tag) ? 2 : SINGLE_BREAK_TAGS.has(node.tag) ? 1 : 0;
    if (breakCount > 0 && out.length > 0) pendingBreaks = Math.max(pendingBreaks, breakCount);
    const nextPreserve = preserve || node.tag === "PRE" || node.pre === true;
    if (node.tag === "TR") {
      let cellIndex = 0;
      for (const child of children(node)) {
        if (child.tag === "TD" || child.tag === "TH") {
          if (cellIndex > 0) {
            flushBreaks();
            trimTrailingSpace();
            out += "\t";
            rawFloor = out.length;
            hadBlockBreak = true;
          }
          for (const grandchild of children(child)) walk(grandchild, nextPreserve);
          cellIndex++;
        } else {
          walk(child, nextPreserve);
        }
      }
    } else {
      for (const child of children(node)) walk(child, nextPreserve);
    }
    if (breakCount > 0 && out.length > 0) pendingBreaks = Math.max(pendingBreaks, breakCount);
  };

  for (const node of nodes) walk(node, false);
  return out;
}

function elementAttrs(element: Element): Record<string, string> {
  return Object.fromEntries([...element.attributes].map((entry) => [entry.name, entry.value]));
}

/** The whole path or URL a shortened label stands for (`data-raw-path`), where the label shows it shortened as its one text; else null. */
function rawPathOf(element: Element): string | null {
  const raw = (element as HTMLElement).dataset?.["rawPath"];
  const only = element.childNodes.length === 1 ? element.firstChild : null;
  return raw !== undefined && raw !== "" && isText(only) && only.data !== raw ? raw : null;
}

/**
 * `node` as copied. local patch 24: with `whole` (a quote's own copy), math is its source as a selection copies it, a
 * code block is its code whole with its fence language, also where the chat folds it (CodeBlock `data-full-code`), a
 * shortened link or path label its whole URL or path, as a selection taking it whole copies it (rawPathOf), and in a
 * table cell (`cell`) a line break is the `<br>` it was written with and a `<br>` read as written stays so (`\<br>`), as
 * the table's own Markdown copy has them; code and math keep their text.
 */
function fromDom(node: Node, whole?: CopyMemo, cell = false): ClipboardNode {
  if (!isElement(node)) {
    const text = isText(node) ? node.textContent ?? "" : "";
    return { tag: "", text: cell ? text.replace(/(\\?)(<br\s*\/?>)/gi, (whole, escaped: string, tag: string) => (escaped ? whole : `\\${tag}`)).replace(/\r\n?|\n/g, "<br>") : text, children: [] };
  }
  if (whole !== undefined) {
    if (cell && node.tagName === "BR") return { tag: "", text: "<br>" };
    const raw = rawPathOf(node);
    if (raw !== null) return { tag: node.tagName, attrs: elementAttrs(node), children: [{ tag: "", text: raw }] };
    const math = mathInfo(node, whole);
    if (math !== null) {
      const source: ClipboardNode = { tag: "", text: formatCopiedMath(math.tex, math.display), math: math.display ? "block" : "inline" };
      // a display formula stands as a block of its own, the blocks after it apart
      return math.display ? { tag: "DIV", children: [source] } : source;
    }
    if (node.classList.contains("markdown-code")) {
      const code = node.getAttribute("data-full-code") ?? node.querySelector("pre")?.textContent ?? "";
      return { tag: "PRE", attrs: { "data-language": node.getAttribute("data-language") ?? "" }, children: [{ tag: "", text: code }] };
    }
  }
  const attrs = elementAttrs(node);
  if (node.tagName === "PRE") attrs["data-language"] = node.closest("[data-language]")?.getAttribute("data-language") ?? "";
  const inCell = whole !== undefined && (node.tagName === "TD" || node.tagName === "TH" || (cell && node.tagName !== "CODE"));
  return { tag: node.tagName, attrs, children: [...node.childNodes].map((child) => fromDom(child, whole, inCell)) };
}

/**
 * local patch 24: what a chat quote says, as Markdown, its own `>` left out: each block as a Markdown selection copies
 * it (a quote inside keeps its `>`, `>` in text or code stays), a lone code block still fenced with its language.
 */
export function quoteMarkdown(quote: Element): string {
  const whole = copyMemo();
  return [...quote.childNodes].map((node) => markdown(fromDom(node, whole))).join("").trim();
}

function withRawToolPaths<T>(selection: Selection, scope: ParentNode, cache: CopyMemo, read: (grew: boolean) => T): T {
  const swapped: { text: Text; prev: string; head: number; ends: Range[] }[] = [];
  const ranges = selectionRanges(selection);
  try {
    for (const label of scope.querySelectorAll<HTMLElement>("[data-raw-path]")) {
      const text = label.firstChild;
      const raw = label.dataset["rawPath"] ?? "";
      if (!isText(text) || label.childNodes.length !== 1 || raw === "" || text.data === "" || text.data === raw) continue;
      const whole = ranges.some((range) => range.comparePoint(text, 0) === 0 && range.comparePoint(text, text.length) === 0);
      if (!whole || !isLeafVisible(label, cache)) continue;
      const prev = text.data;
      const ends = ranges.filter((range) => range.endContainer === text && range.endOffset === prev.length);
      if (raw.endsWith(prev)) {
        const head = raw.slice(0, raw.length - prev.length);
        text.insertData(0, head);
        for (const range of ends) if (range.endOffset !== raw.length) range.setEnd(text, raw.length);
        swapped.push({ text, prev, head: head.length, ends });
      } else {
        text.insertData(0, raw);
        text.deleteData(raw.length, prev.length);
        for (const range of ends) if (range.endOffset !== raw.length) range.setEnd(text, raw.length);
        swapped.push({ text, prev, head: -1, ends });
      }
    }
    return read(swapped.length > 0);
  } finally {
    for (const { text, prev, head, ends } of swapped) {
      if (head >= 0) text.deleteData(0, head);
      else {
        const rawLength = text.length;
        text.insertData(0, prev);
        text.deleteData(prev.length, rawLength);
      }
      for (const range of ends) if (range.endOffset !== prev.length) range.setEnd(text, prev.length);
    }
  }
}

type MathInfo = { readonly tex: string; readonly display: boolean };
/** One copy's answers per element: a long selection asks again for every ancestor, which costs a style lookup each. */
interface CopyMemo {
  readonly math: Map<Element, MathInfo | null>;
  readonly style: Map<Element, CSSStyleDeclaration>;
  readonly shown: Map<Element, boolean>;
  readonly rendered: Map<Element, boolean>;
  readonly selectable: Map<Element, boolean>;
}
const copyMemo = (): CopyMemo => ({ math: new Map(), style: new Map(), shown: new Map(), rendered: new Map(), selectable: new Map() });

function styleOf(element: Element, cache: CopyMemo): CSSStyleDeclaration {
  let style = cache.style.get(element);
  if (style === undefined) {
    style = getComputedStyle(element);
    cache.style.set(element, style);
  }
  return style;
}

/** Not [hidden] nor display: none, and not past the summary of a closed <details>, up the whole ancestor chain. */
function shownChain(element: Element, cache: CopyMemo): boolean {
  const known = cache.shown.get(element);
  if (known !== undefined) return known;
  const parent = element.parentElement;
  let shown = !element.hasAttribute("hidden") && styleOf(element, cache).display !== "none";
  if (shown && parent !== null) {
    shown = parent.tagName === "DETAILS" && !parent.hasAttribute("open") && element !== parent.querySelector(":scope > summary")
      ? false
      : shownChain(parent, cache);
  }
  cache.shown.set(element, shown);
  return shown;
}

function isContainerRendered(element: Element, cache: CopyMemo): boolean {
  const known = cache.rendered.get(element);
  if (known !== undefined) return known;
  const rendered = shownChain(element, cache)
    && !(styleOf(element, cache).display !== "contents" && document.documentElement.getClientRects().length > 0 && element.getClientRects().length === 0);
  cache.rendered.set(element, rendered);
  return rendered;
}

function isLeafVisible(element: Element | null, cache: CopyMemo): boolean {
  if (element === null || !isContainerRendered(element, cache)) return false;
  const visibility = styleOf(element, cache).visibility;
  return visibility !== "hidden" && visibility !== "collapse";
}

function isSelectable(element: Element | null, cache: CopyMemo): boolean {
  if (element === null) return true;
  const known = cache.selectable.get(element);
  if (known !== undefined) return known;
  const style = styleOf(element, cache);
  const value = style.userSelect || style.getPropertyValue("-webkit-user-select");
  const selectable = value === "text" || value === "all" ? true : value === "none" ? false : isSelectable(element.parentElement, cache);
  cache.selectable.set(element, selectable);
  return selectable;
}

function mathInfo(element: Element, cache: CopyMemo): MathInfo | null {
  if (cache.math.has(element)) return cache.math.get(element) ?? null;
  if (!element.classList.contains("markdown-math") && !element.classList.contains("markdown-math-display")) return null;
  const tex = element.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
  const info = tex === undefined || tex === null ? null : { tex, display: element.classList.contains("markdown-math-display") };
  cache.math.set(element, info);
  return info;
}

const mathVisual = (element: Element): Element => element.querySelector(".katex-html") ?? element;

function rangeSelectsElement(range: Range, element: Element): boolean {
  if (!range.intersectsNode(element)) return false;
  const bounds = document.createRange();
  bounds.selectNodeContents(element);
  const startsBeforeOrAt = range.compareBoundaryPoints(RANGE_START_TO_START, bounds) <= 0;
  const endsAfterOrAt = range.compareBoundaryPoints(RANGE_END_TO_END, bounds) >= 0;
  if (startsBeforeOrAt && endsAfterOrAt) return true;
  const intersection = document.createRange();
  if (startsBeforeOrAt) intersection.setStart(element, 0);
  else intersection.setStart(range.startContainer, range.startOffset);
  if (endsAfterOrAt) intersection.setEnd(element, element.childNodes.length);
  else intersection.setEnd(range.endContainer, range.endOffset);
  // KaTeX inserts U+200B spacers (e.g. `.vlist-s` after a fraction numerator) that carry no glyph.
  return !intersection.collapsed && intersection.toString().replace(ZERO_WIDTH, "").length > 0;
}

function preservesWhiteSpace(element: Element | null, cache: CopyMemo): boolean {
  if (element === null) return false;
  const value = styleOf(element, cache).whiteSpace;
  return value === "pre" || value === "pre-wrap" || value === "break-spaces";
}

function extractMath(element: Element, range: Range, cache: CopyMemo, info = mathInfo(element, cache)): ClipboardNode | null {
  if (info === null || !isLeafVisible(element, cache) || !isSelectable(element, cache)) return null;
  if (!rangeSelectsElement(range, mathVisual(element))) return null;
  const formatted = formatCopiedMath(info.tex, info.display);
  if (formatted === "") return null;
  return { tag: "", text: formatted, math: info.display ? "block" : "inline" };
}

/** `node` intersects `range`: the range's common ancestor, or a child the loop below kept. */
function extractNode(node: Node, range: Range, cache: CopyMemo): ClipboardNode | null {
  if (isText(node)) {
    if (!isLeafVisible(node.parentElement, cache) || !isSelectable(node.parentElement, cache)) return null;
    const start = range.startContainer === node ? range.startOffset : 0;
    const end = range.endContainer === node ? range.endOffset : node.length;
    const slice = node.data.slice(start, end);
    if (slice.length === 0) return null;
    return preservesWhiteSpace(node.parentElement, cache) ? { tag: "", text: slice, pre: true } : { tag: "", text: slice };
  }
  if (!isElement(node)) return null;
  if (node.tagName === "BR") {
    if (node.getAttribute("hidden") === "until-found" || !isContainerRendered(node.parentElement ?? node, cache)) return null;
    return { tag: "BR", attrs: elementAttrs(node) };
  }
  const attrs = elementAttrs(node);
  const candidate: ClipboardNode = { tag: node.tagName, attrs };
  if (!visible(candidate) || !isContainerRendered(node, cache)) return null;
  const info = mathInfo(node, cache);
  if (info !== null) return extractMath(node, range, cache, info);
  if (node.tagName === "IMG") return isLeafVisible(node, cache) && isSelectable(node, cache) ? candidate : null;
  if (node.tagName === "HR") return candidate;

  const rawPath = rawPathOf(node);
  const onlyChild = node.firstChild;
  if (rawPath !== null && isText(onlyChild)
    && isLeafVisible(node, cache) && isSelectable(node, cache)
    && range.comparePoint(onlyChild, 0) === 0 && range.comparePoint(onlyChild, onlyChild.length) === 0) {
    return { tag: node.tagName, attrs, children: [{ tag: "", text: rawPath }] };
  }

  const first = range.startContainer === node ? range.startOffset : 0;
  const last = range.endContainer === node ? range.endOffset : node.childNodes.length;
  // Children before the one holding the range's start, and after the one holding its end, lie outside it. Found by
  // walking in order: range.intersectsNode per child finds each child's index again, quadratic over long replies.
  let started = range.startContainer === node || !node.contains(range.startContainer);
  const holdsEnd = range.endContainer !== node && node.contains(range.endContainer);
  const extracted: ClipboardNode[] = [];
  for (let index = first; index < last; index++) {
    const child = node.childNodes[index]!;
    if (!started) {
      if (!child.contains(range.startContainer)) continue;
      started = true;
    }
    const copied = extractNode(child, range, cache);
    if (copied !== null) extracted.push(copied);
    if (holdsEnd && child.contains(range.endContainer)) break;
  }
  if (extracted.length === 0 && node.tagName !== "TD" && node.tagName !== "TH") return null;
  return preservesWhiteSpace(node, cache) ? { tag: node.tagName, attrs, children: extracted, pre: true } : { tag: node.tagName, attrs, children: extracted };
}

function wrapInMarkdownAncestors(nodes: readonly ClipboardNode[], start: Element | null): readonly ClipboardNode[] {
  if (nodes.length === 0 || !start?.closest(".markdown")) return nodes;
  let wrapped = nodes;
  for (let current: Element | null = start; current && !current.classList.contains("markdown"); current = current.parentElement) {
    wrapped = [{ tag: current.tagName, attrs: elementAttrs(current), children: wrapped }];
  }
  return wrapped;
}

function extractRange(range: Range, cache: CopyMemo): { plain: readonly ClipboardNode[]; rich: readonly ClipboardNode[] } {
  const ancestor = range.commonAncestorContainer;
  const ancestorEl = isElement(ancestor) ? ancestor : ancestor.parentElement;
  const enclosingMath = ancestorEl?.closest(MATH_SELECTOR) ?? null;
  if (enclosingMath !== null) {
    const math = extractMath(enclosingMath, range, cache);
    const leaves = math === null ? [] : [math];
    return { plain: leaves, rich: wrapInMarkdownAncestors(leaves, enclosingMath.parentElement) };
  }
  const node = extractNode(ancestor, range, cache);
  const nodes = node === null ? [] : [node];
  return { plain: nodes, rich: wrapInMarkdownAncestors(nodes, ancestor.parentElement) };
}

function selectionRanges(selection: Selection): Range[] {
  const ranges: Range[] = [];
  for (let index = 0; index < selection.rangeCount; index++) ranges.push(selection.getRangeAt(index));
  return ranges;
}

function selectionTouchesMath(ranges: readonly Range[], scope: ParentNode, requireSelected: boolean, cache: CopyMemo): boolean {
  for (const element of scope.querySelectorAll(MATH_SELECTOR)) {
    if (!ranges.some((range) => range.intersectsNode(element))) continue;
    if (mathInfo(element, cache) === null) continue;
    if (!requireSelected) return true;
    if (isLeafVisible(element, cache) && isSelectable(element, cache) && ranges.some((range) => rangeSelectsElement(range, mathVisual(element)))) return true;
  }
  return false;
}

/**
 * Plain-text extraction for a single range when it intersects rendered KaTeX; returns null
 * otherwise so callers keep native `selection.toString()`.
 */
export function chatMathRangeText(range: Range, root: Element): string | null {
  if (range.collapsed) return null;
  const ranges = [range];
  const memo = copyMemo();
  if (!selectionTouchesMath(ranges, root, false, memo)) return null;
  return plainTextFromNodes(extractRange(range, memo).plain);
}

/** Keep native copy in a file preview unless the selection touches rendered math or a compact link chip. */
export function markdownMathSelectionClipboardPayload(selection: Selection, root: Element): ClipboardPayload | null {
  if (selection.isCollapsed || selection.rangeCount === 0) return null;
  const ranges = selectionRanges(selection);
  if (ranges.some((range) => !root.contains(range.startContainer) || !root.contains(range.endContainer))) return null;
  const memo = copyMemo();
  if (!selectionTouchesMath(ranges, root, false, memo)) {
    // local patch 1: a file preview keeps the native text, as before the chat's Markdown copy choice
    return withRawToolPaths(selection, root, memo, (grew) => grew ? selectionPayload(selection, true) : null);
  }
  return mathClipboardPayload(ranges, memo);
}

/**
 * Claim ranges wholly in this chat. A selection reaching past it (Select All, a drag out of the
 * chat) is claimed only when it takes a shown, shortened tool-file label whole or a rendered math
 * expression, so the copy carries clean text; any other keeps native copy, as composer fields and
 * the terminal do. That claim is the browser's plain text alone: rebuilding HTML from the whole
 * page would carry what the plain text leaves out (a composer's unsent draft, a hidden chat).
 * The optional shown mode deliberately keeps native text and shortened labels instead, except for rendered math.
 */
export function chatSelectionClipboardPayload(selection: Selection, root: Element, asShown = false): ClipboardPayload | null {
  if (selection.isCollapsed || selection.rangeCount === 0) return null;
  const ranges = selectionRanges(selection);
  const memo = copyMemo();
  for (const range of ranges) {
    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
      if (asShown) return null;
      // a selection with no part in this chat is another chat's (which copies it with its HTML),
      // or the page's: whichever chat's listener runs first must not take it over
      if (!ranges.some((other) => other.intersectsNode(root))) return null;
      if (selectionTouchesMath(ranges, document, true, memo)) {
        const text = ranges.map((part) => plainTextFromNodes(extractRange(part, memo).plain)).join("");
        return { text, html: null };
      }
      return withRawToolPaths(selection, document, memo, (grew) => grew ? { text: selection.toString(), html: null } : null);
    }
  }
  if (!selectionTouchesMath(ranges, root, false, memo)) {
    // Read shown text before any temporary path expansion, including native multi-range separators.
    return asShown ? selectionPayload(selection, true) : withRawToolPaths(selection, root, memo, () => selectionPayload(selection, false));
  }
  return mathClipboardPayload(ranges, memo);
}

function mathClipboardPayload(ranges: readonly Range[], memo: CopyMemo): ClipboardPayload | null {
  const richNodes: ClipboardNode[] = [];
  const plainParts: string[] = [];
  for (const range of ranges) {
    const ancestor = range.commonAncestorContainer;
    const element = isElement(ancestor) ? ancestor : ancestor.parentElement;
    if (element?.closest("input, textarea, [contenteditable=true]")) return null;
    const extracted = extractRange(range, memo);
    plainParts.push(plainTextFromNodes(extracted.plain));
    richNodes.push(...extracted.rich);
  }
  return renderedClipboardPayload(richNodes, plainParts.join(""));
}

function selectionPayload(selection: Selection, asShown: boolean): ClipboardPayload | null {
  const nodes: ClipboardNode[] = [];
  const texts: string[] | null = asShown ? null : [];
  for (let index = 0; index < selection.rangeCount; index++) {
    const range = selection.getRangeAt(index);
    const ancestor = range.commonAncestorContainer;
    const element = isElement(ancestor) ? ancestor : ancestor.parentElement;
    if (element?.closest("input, textarea, [contenteditable=true]")) return null;
    const container = document.createElement("div");
    container.append(range.cloneContents());
    // cloneContents drops the common ancestor and all its formatting.
    let wrapped: Node = container;
    if (element?.closest(".markdown")) {
      for (let current: Element | null = element; current && !current.classList.contains("markdown"); current = current.parentElement) {
        const wrapper = current.cloneNode(false);
        while (wrapped.firstChild) wrapper.appendChild(wrapped.firstChild);
        const parent = document.createElement("div");
        parent.appendChild(wrapper);
        wrapped = parent;
      }
    }
    const rangeNodes = [...wrapped.childNodes].map((node) => fromDom(node));
    nodes.push(...rangeNodes);
    if (texts) {
      const converted = markdownText(rangeNodes);
      const nativeText = selection.rangeCount === 1 ? selection.toString() : range.toString();
      const plain = converted.replace(/\n+/g, "\n") === nativeText.trim().replace(/\n+/g, "\n");
      const text = element?.closest("pre") || plain ? nativeText : converted;
      if (text) texts.push(text);
    }
  }
  const text = texts ? texts.join("\n\n") : selection.toString();
  // An image-only range can have no plain text; still intercept it so native copy cannot
  // bypass the resource-free HTML representation.
  return renderedClipboardPayload(nodes, text);
}
