import { afterEach, expect, test } from "bun:test";
import { createRowsRenderer, cursorStyleName } from "./renderer.ts";
import { paintUnderline } from "./layers.ts";
import { GhosttyVt, STYLE_BOLD, STYLE_INVERSE, STYLE_UNDERLINE_MASK, type GhosttyRun } from "./vt.ts";
import { activeBuffer } from "./screenRows.ts";
import { selectionText } from "./selection.ts";
import { rowHtml } from "../terminalFold.ts";
import { stubGlobals } from "../../../next/bridge/lib/test-helpers.ts";
import { testTerminal } from "./testTerminal.test-support.ts";

interface FakeElement {
  tagName: string;
  className: string;
  innerHTML: string;
  hidden?: boolean;
  scrollTop: number;
  clientHeight: number;
  readonly scrollHeight: number;
  children: FakeElement[];
  style: Record<string, string> & { setProperty(name: string, value: string): void };
  attributes: Record<string, string>;
  get textContent(): string;
  set textContent(value: string);
  append(...nodes: FakeElement[]): void;
  insertBefore(node: FakeElement, before: FakeElement | null): FakeElement;
  remove(): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
  scrollTo(opts: { top: number; behavior?: string }): void;
  getBoundingClientRect(): { width: number; height: number };
  getContext(): { font: string; measureText(text: string): { width: number; fontBoundingBoxAscent?: number; fontBoundingBoxDescent?: number }; putImageData(): void; drawImage(): void };
}

function makeElement(tagName: string): FakeElement {
  let text = "";
  const style: FakeElement["style"] = Object.assign({} as Record<string, string>, {
    setProperty(name: string, value: string) {
      style[name] = value;
    },
  });
  const el: FakeElement = {
    tagName,
    className: "",
    innerHTML: "",
    scrollTop: 0,
    clientHeight: 0,
    get scrollHeight() {
      const spacer = el.children.find((child) => child.className === "ghostty-scroll-spacer");
      const h = spacer ? Number.parseFloat(spacer.style["height"] ?? "0") : 0;
      return Number.isFinite(h) ? h : 0;
    },
    children: [],
    style,
    attributes: {},
    get textContent() {
      return text;
    },
    set textContent(value: string) {
      text = value;
      if (value === "") el.children = [];
    },
    append(...nodes: FakeElement[]) {
      el.children.push(...nodes);
    },
    insertBefore(node: FakeElement, before: FakeElement | null) {
      const existing = el.children.indexOf(node);
      if (existing >= 0) el.children.splice(existing, 1);
      if (before === null) el.children.push(node);
      else {
        const at = el.children.indexOf(before);
        if (at >= 0) el.children.splice(at, 0, node);
        else el.children.push(node);
      }
      return node;
    },
    remove() {},
    setAttribute(name: string, value: string) {
      el.attributes[name] = value;
    },
    addEventListener() {},
    removeEventListener() {},
    scrollTo(opts: { top: number; behavior?: string }) {
      const max = Math.max(0, el.scrollHeight - el.clientHeight);
      el.scrollTop = Math.max(0, Math.min(max, opts.top));
    },
    getBoundingClientRect() {
      return { width: text.length * 8, height: 16 };
    },
    getContext() {
      return {
        font: "",
        measureText(value: string) {
          return { width: value.length * 24 };
        },
        putImageData() {},
        drawImage() {},
      };
    },
  };
  return el;
}

const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");

afterEach(() => {
  if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
  else delete (globalThis as { document?: unknown }).document;
});

function renderRows(rows: GhosttyRun[][], selection: (y: number) => readonly [number, number] | null = () => null, next: GhosttyRun[][] = rows) {
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { createElement: (tag: string) => makeElement(tag) },
  });
  const screen = makeElement("div");
  let frameIndex = 0;
  const vt = {
    setColors() {},
    frame(draw: (y: number, runs: GhosttyRun[]) => void) {
      const drawn = frameIndex === 0 ? rows : next;
      for (let y = 0; y < drawn.length; y++) draw(y, drawn[y]!);
      frameIndex++;
      return frameIndex > 0;
    },
    cursor() {
      return { visible: false, x: 0, y: 0, style: 1 };
    },
    placedImages() {
      return null;
    },
  } as unknown as GhosttyVt;

  const renderer = createRowsRenderer(screen as unknown as HTMLElement, vt, () => ({
    fontFamily: "monospace",
    fontSize: 13,
    minimumContrastRatio: 4.5,
  }));
  renderer.fit(40, rows.length, 8, 16);
  renderer.draw(selection, true, true);
  // the second draw announces the lines `next` changed
  renderer.draw(selection, true, true);
  const layer = screen.children[0]!;
  const textLayer = layer.children[1]!;
  const announcer = layer.children[4]!;
  const html = textLayer.children.map((row) => row.innerHTML);
  const announced = announcer.textContent;
  renderer.dispose();
  return { html, announced };
}

const placeholder = "\u{10eeee}\u0305\u0305";
const nextCol = "\u{10eeee}\u0305\u030d";
/** each painted span of a row: its style and its text */
const spans = (html: string): { style: string; text: string }[] =>
  [...html.matchAll(/<span style="([^"]*)">([^<]*)<\/span>/g)].map((m) => ({ style: m[1]!, text: m[2]! }));

test("hides Kitty Unicode placeholders in the text layer while preserving columns, backgrounds and following text", () => {
  const { html } = renderRows([
    [{ x: 1, fg: "#000001", bg: null, flags: STYLE_UNDERLINE_MASK, cells: [{ text: placeholder, wide: false }, { text: nextCol, wide: false }, { text: " ", wide: false }, { text: "O", wide: false }, { text: "K", wide: false }] }],
    [{ x: 0, fg: "#000002", bg: "#112233", flags: 0, cells: [{ text: placeholder, wide: false }, { text: nextCol, wide: false }] }],
  ]);
  expect(html.join("")).not.toContain("\u{10eeee}");
  expect(html[0]).not.toContain("ghostty-icon");
  const [blank, text] = spans(html[0]!);
  expect(blank!.text).toBe("  ");
  expect(blank!.style).toContain("left:calc(var(--ghostty-cw)*1)");
  expect(blank!.style).not.toContain("underline");
  expect(text!.text).toBe(" OK");
  expect(text!.style).toContain("left:calc(var(--ghostty-cw)*3)");
  expect(text!.style).toContain("underline");
  expect(spans(html[1]!).map((span) => span.text)).toEqual(["  "]);
  expect(html[1]).toContain("background:#112233");
});

test("a narrow glyph wider than its cell takes one cell, so the rest of its run stays on the grid", () => {
  const cells = "\u23bf  Wrote ".split("").map((text) => ({ text, wide: false }));
  const { html } = renderRows([[{ x: 2, fg: null, bg: null, flags: 0, cells }]]);
  expect(html[0]).toBe('<span style="left:calc(var(--ghostty-cw)*2)"><span class="ghostty-cell">\u23bf</span>  Wrote </span>');
});

test("a placeholder under reverse video paints the background its neighbour of the same style paints", () => {
  const { html } = renderRows([[{ x: 0, fg: "#aabbcc", bg: "#112233", flags: STYLE_INVERSE, cells: [{ text: placeholder, wide: false }, { text: "x", wide: false }] }]]);
  const backgrounds = spans(html[0]!).map((span) => /background:([^;]*)/.exec(span.style)?.[1]);
  expect(backgrounds).toEqual(["#aabbcc", "#aabbcc"]);
});

test("omits placeholder background on selected cells", () => {
  const { html } = renderRows(
    [[{ x: 0, fg: "#000001", bg: "#112233", flags: 0, cells: [{ text: placeholder, wide: false }, { text: placeholder, wide: false }] }]],
    (y) => (y === 0 ? [0, 1] : null),
  );
  const [selected, unselected] = spans(html[0]!);
  expect(selected!.style).not.toContain("background");
  expect(unselected!.style).toContain("background:#112233");
});

test("announces a new line without its placeholders", () => {
  const row = (text: string): GhosttyRun[] => [{ x: 0, fg: null, bg: null, flags: 0, cells: [{ text: placeholder, wide: false }, ...[...text].map((ch) => ({ text: ch, wide: false }))] }];
  const { announced } = renderRows([row("")], () => null, [row(" done")]);
  expect(announced).toContain("done");
  expect(announced).not.toContain("\u{10eeee}");
});

test("folded row HTML replaces Kitty Unicode placeholders with spaces", async () => {
  using term = await testTerminal({ cols: 20, rows: 4 });
  term.write("\x1b[38;2;0;0;1m\u{10eeee}\u0305\u0305\u{10eeee}\u0305\u030d\x1b[0m Swarm");
  const rows = term.buffer.active;
  const line = rows.getLine(rows.baseY);
  if (!line) throw new Error("missing line");
  const html = rowHtml(line, 20, { foreground: "#d4d4d4", background: "#1e1e1e" }, rows.getNullCell(), 4.5);
  expect(html).not.toContain("\u{10eeee}");
  expect(html.replace(/<[^>]*>/g, "")).toBe("   Swarm");
});

const textRow = (text: string): GhosttyRun[] => [{ x: 0, fg: null, bg: null, flags: 0, cells: [...text].map((ch) => ({ text: ch, wide: false })) }];
/** one row per letter, from the top */
const letterRows = (letters: string): [number, GhosttyRun[]][] => [...letters].map((ch, y) => [y, textRow(ch)]);

/** the real renderer over an engine whose next frame reports only the rows last queued, as libghostty's dirty rows do */
function queuedRenderer() {
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { createElement: (tag: string) => makeElement(tag) },
  });
  const screen = makeElement("div");
  let pendingRows = new Map<number, GhosttyRun[]>();
  const vt = {
    setColors() {},
    frame(draw: (y: number, runs: GhosttyRun[]) => void) {
      const had = pendingRows.size > 0;
      for (const [y, runs] of pendingRows) draw(y, runs);
      pendingRows = new Map();
      return had;
    },
    cursor() { return { visible: false, x: 0, y: 0, style: 1 }; },
    placedImages() { return null; },
  } as unknown as GhosttyVt;
  const renderer = createRowsRenderer(screen as unknown as HTMLElement, vt, () => ({
    fontFamily: "monospace",
    fontSize: 13,
    minimumContrastRatio: 4.5,
  }));
  const layer = screen.children[0]!;
  const textLayer = layer.children[1]!;
  return {
    renderer,
    textLayer,
    announcer: layer.children[4]!,
    queue: (rows: Iterable<[number, GhosttyRun[]]>) => {
      pendingRows = new Map(rows);
    },
    /** the text each grid row shows, top to bottom */
    shown: () => textLayer.children.filter((el) => el.className === "ghostty-row").map((el) => el.innerHTML.replace(/<[^>]*>/g, "")),
  };
}

test("row recycling preserves unchanged subtrees on a one-cell edit and rotates genuine scroll regions", () => {
  const { renderer, textLayer, queue } = queuedRenderer();
  const initial = "ABCDEFGXBCJKLMN".split("");
  renderer.fit(10, initial.length, 8, 16);
  queue(letterRows(initial.join("")));
  renderer.draw(() => null, true, false);
  const beforeNodes = [...textLayer.children];

  // One-character edit repainted across all 15 rows must keep all 14 unchanged DOM row nodes in place.
  const edited = "ABCDEFGABCJKLMN".split("");
  queue(letterRows(edited.join("")));
  renderer.draw(() => null, true, false);
  let sameNodes = 0;
  for (let y = 0; y < edited.length; y++) if (textLayer.children[y] === beforeNodes[y]) sameNodes++;
  expect(sameNodes).toBe(15);

  // Genuine DECSTBM scroll up by 1 within rows 2..11 reuses the shifted row DOM elements in place.
  const preScroll = [...textLayer.children];
  const scrollUp = new Map<number, GhosttyRun[]>();
  for (let y = 2; y <= 10; y++) scrollUp.set(y, textRow(edited[y + 1]!));
  scrollUp.set(11, textRow("Z"));
  queue(scrollUp);
  renderer.draw(() => null, true, false);
  expect(textLayer.children[2]).toBe(preScroll[3]);
  expect(textLayer.children[10]).toBe(preScroll[11]);
  expect(textLayer.children[0]).toBe(preScroll[0]);
  expect(textLayer.children[12]).toBe(preScroll[12]);

  // Genuine DECSTBM scroll down by 1 within rows 2..11 reuses the shifted row DOM elements in place.
  const preDown = [...textLayer.children];
  const scrollDown = new Map<number, GhosttyRun[]>();
  scrollDown.set(2, textRow("Y"));
  for (let y = 3; y <= 11; y++) scrollDown.set(y, textRow(y === 11 ? "K" : edited[y]!));
  queue(scrollDown);
  renderer.draw(() => null, true, false);
  expect(textLayer.children[3]).toBe(preDown[2]);
  expect(textLayer.children[10]).toBe(preDown[9]);

  renderer.dispose();
});

test("a multi-row scroll reuses the text but applies selection at its new position and repaints style-only edits", () => {
  const { renderer, textLayer, queue, shown } = queuedRenderer();
  renderer.fit(10, 10, 8, 16);
  const lines = (letters: string): [number, GhosttyRun[]][] =>
    letterRows(letters).map(([y, runs]) => [y, [{ ...runs[0]!, bg: "#112233" }]]);
  const selection = (y: number) => y === 3 ? [0, 1] as const : null;
  const html = (y: number) => textLayer.children[y]!.innerHTML;
  queue(lines("ABCDEFGHIJ"));
  renderer.draw(selection, true, false);
  const selected = textLayer.children[3]!;
  expect(html(3)).not.toContain("background");

  queue(lines("DEFGHIJKLM"));
  renderer.draw(selection, true, false);
  expect(shown()).toEqual("DEFGHIJKLM".split(""));
  expect(textLayer.children[0]).toBe(selected);
  expect(html(0)).toContain("background:#112233");
  expect(html(3)).not.toContain("background");

  queue([[0, [{ ...textRow("D")[0]!, bg: "#554433" }]]]);
  renderer.draw(() => null, true, false);
  expect(html(0)).toContain("background:#554433");
  expect(html(3)).toContain("background:#112233");
  renderer.dispose();
});

test("a refit resizes wide glyphs even when the terminal has no new output", () => {
  const { renderer, textLayer, queue } = queuedRenderer();
  const html = () => textLayer.children[0]!.innerHTML;
  renderer.fit(10, 1, 12, 16);
  queue([[0, [{ x: 0, fg: null, bg: null, flags: 0, cells: [{ text: "한", wide: true }] }]]]);
  renderer.draw(() => null, true, false);
  expect(html()).toContain("한");
  const original = html();
  expect(original).not.toContain("font-size:");
  renderer.fit(10, 1, 17, 16);
  expect(html()).toContain(`font-size:${13 * 1.16}px`);
  expect(html()).not.toContain("scaleX");
  renderer.fit(10, 1, 12, 16);
  expect(html()).toBe(original);
  renderer.dispose();
});

test("a shifted frame after the grid grows, restyles or shrinks paints every row", () => {
  const { renderer, queue, shown } = queuedRenderer();
  renderer.fit(10, 5, 8, 16);
  queue(letterRows("ABCDE"));
  renderer.draw(() => null, true, false);
  // taller (a window resize, a phone keyboard closing), then the old rows shifted up by one with new rows under them
  renderer.fit(10, 8, 8, 16);
  queue(letterRows("BCDEAFGH"));
  renderer.draw(() => null, true, false);
  expect(shown()).toEqual([..."BCDEAFGH"]);

  // a restyle right after growing, before the new rows were ever drawn
  renderer.fit(10, 5, 8, 16);
  queue(letterRows("ABCDE"));
  renderer.draw(() => null, true, false);
  renderer.fit(10, 8, 8, 16);
  renderer.restyle();
  queue(letterRows("BCDEAFGH"));
  renderer.draw(() => null, true, false);
  expect(shown()).toEqual([..."BCDEAFGH"]);

  // shorter, then shifted again
  renderer.fit(10, 5, 8, 16);
  queue(letterRows("CDEAB"));
  renderer.draw(() => null, true, false);
  expect(shown()).toEqual([..."CDEAB"]);
  renderer.dispose();
});

test("screen reader does not re-announce old lines after shrinking the grid", () => {
  const { renderer, announcer, queue } = queuedRenderer();
  renderer.fit(4, 3, 8, 16);
  queue([[0, textRow("A")], [1, textRow("B")], [2, textRow("")]]);
  renderer.draw(() => null, true, true);
  // Shrink to 4x2 without dirty rows, draw at bottom, then write Z on row 1.
  renderer.fit(4, 2, 8, 16);
  renderer.draw(() => null, true, false);
  queue([[1, textRow("Z")]]);
  renderer.draw(() => null, true, true);
  expect(announcer.textContent).toBe("Z");
  renderer.dispose();
});

test("screen reader tells nothing from scrollback and, back at the bottom, only the next new line", () => {
  const { renderer, announcer, queue } = queuedRenderer();
  renderer.fit(4, 4, 8, 16);
  queue(letterRows("AB  "));
  renderer.draw(() => null, true, true);
  queue([[2, textRow("C")]]);
  renderer.draw(() => null, true, true);
  expect(announcer.textContent).toBe("C");
  // scrolled back while output came: the rows shown are older lines, not new ones
  queue(letterRows("WXYZ"));
  renderer.draw(() => null, false, true);
  expect(announcer.textContent).toBe("C");
  // back at the unchanged bottom screen: nothing is told again
  queue(letterRows("ABC "));
  renderer.draw(() => null, true, false);
  expect(announcer.textContent).toBe("C");
  queue([[3, textRow("D")]]);
  renderer.draw(() => null, true, true);
  expect(announcer.textContent).toBe("D");
  renderer.dispose();
});

interface RenderedTerminal {
  vt: GhosttyVt;
  screen: FakeElement;
  renderer: ReturnType<typeof createRowsRenderer>;
}

async function withRenderer(
  { rows, scrollback, page }: { rows: number; scrollback?: number; page?: object },
  check: (terminal: RenderedTerminal) => void | Promise<void>,
) {
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: makeElement, ...page } });
  const vt = await GhosttyVt.create(20, rows);
  try {
    vt.resize(20, rows, 8, 16);
    if (scrollback !== undefined) vt.setScrollback(scrollback);
    const screen = makeElement("div");
    const renderer = createRowsRenderer(screen as unknown as HTMLElement, vt, () => ({
      fontFamily: "monospace",
      fontSize: 13,
      minimumContrastRatio: 4.5,
    }));
    try {
      renderer.fit(20, rows, 8, 16);
      await check({ vt, screen, renderer });
    } finally { renderer.dispose(); }
  } finally { vt.dispose(); }
}

test("toggling native scroll off on mouse-mode entry repaints the primary screen even with zero dirty text rows", async () => {
  await withRenderer({ rows: 4, scrollback: 1_000_000 }, ({ vt, screen, renderer }) => {
    renderer.setNativeScroll(true);
    vt.write("FIRST-LINE\r\nSECOND-LINE");
    renderer.drawNative(() => null, true, false, { baseY: 0, fromBottom: 0, subRow: 0, hadOutput: true, syncScrollTop: true });
    const textLayer = screen.children[0]!.children[1]!;
    expect(textLayer.children.filter((c) => c.className === "ghostty-row").map((c) => c.innerHTML).join("")).toContain("FIRST-LINE");

    // Enable DEC mouse mode 1000 without writing any text, then switch renderer back to legacy mode.
    vt.write("\x1b[?1000h");
    renderer.setNativeScroll(false);
    renderer.draw(() => null, true, false);
    const legacyHtml = textLayer.children.map((c) => c.innerHTML).join("");
    expect(legacyHtml).toContain("FIRST-LINE");
    expect(legacyHtml).toContain("SECOND-LINE");

    // Disable mouse mode without text output and switch back to native mode.
    vt.write("\x1b[?1000l");
    renderer.setNativeScroll(true);
    renderer.drawNative(() => null, true, false, { baseY: 0, fromBottom: 0, subRow: 0, hadOutput: false, syncScrollTop: true });
    const nativeHtml = textLayer.children.filter((c) => c.className === "ghostty-row").map((c) => c.innerHTML).join("");
    expect(nativeHtml).toContain("FIRST-LINE");
    expect(nativeHtml).toContain("SECOND-LINE");
  });
});

test("the native scroller fits Korean to its cells again once the font for it is here", async () => {
  const { promise: loaded, resolve: arrive } = Promise.withResolvers<void>(), frames: (() => void)[] = [], restore = stubGlobals({ requestAnimationFrame: (frame: () => void) => frames.push(frame) });
  let advance = 13;
  const page = {
    fonts: [{ family: "monospace", unicodeRange: "U+AC00-D7A3", status: "loading", loaded }],
    createElement: (tag: string) => Object.assign(makeElement(tag), { getContext: () => ({ font: "", measureText: () => ({ width: advance }) }) }),
  };
  try {
    await withRenderer({ rows: 2, scrollback: 1_000_000, page }, async ({ vt, screen, renderer }) => {
      renderer.setNativeScroll(true);
      vt.write("\uac00");
      renderer.setPatch({ rows: new Map([[0, [{ x: 2, text: "\ub098", wide: true, held: true }]]]), cursor: { x: 4, y: 0 } }, false);
      renderer.drawNative(() => null, true, false, { baseY: 0, fromBottom: 0, subRow: 0, hadOutput: true, syncScrollTop: true });
      const rows = (): string => screen.children[0]!.children[1]!.children.map((row) => row.innerHTML).join("");
      const size = (): string | undefined => /font-size:([\d.]+)px/.exec(rows())?.[1];
      expect(Number(size())).toBeCloseTo(13.76);
      advance = 12;
      arrive();
      await loaded;
      for (const frame of frames.splice(0)) frame();
      expect(Number(size())).toBeCloseTo(14.907);
      // and what was typed and has not come back yet stays there
      expect(rows()).toContain("\ub098");
    });
  } finally { restore(); }
});

test("the native scroller drops a guess from its rows once the view leaves the bottom, with no output to draw", async () => {
  await withRenderer({ rows: 4, scrollback: 1_000_000 }, ({ vt, screen, renderer }) => {
    renderer.setNativeScroll(true);
    vt.write("1\r\n2\r\n3\r\n4\r\n5\r\n6\r\n$ l");
    const textLayer = screen.children[0]!.children[1]!;
    const mounted = () => textLayer.children.map((row) => row.innerHTML).join("");
    renderer.setPatch({ rows: new Map([[3, [{ x: 3, text: "Q" }]]]), cursor: { x: 4, y: 3 } }, true);
    renderer.drawNative(() => null, true, false, { baseY: vt.history().scrollback, fromBottom: 0, subRow: 0, hadOutput: true, syncScrollTop: true });
    expect(mounted()).toContain("ghostty-predicted");

    vt.scrollFromBottom(1);
    renderer.syncNativeScroll(false, 0, true);
    expect(mounted()).not.toContain("ghostty-predicted");
    expect(mounted().replace(/<[^>]*>/g, "")).not.toContain("lQ");

    // output that grew the history came before the scroll, with no draw between: the line painted is cleaned, not its new index
    vt.scrollFromBottom(0);
    renderer.setPatch({ rows: new Map([[3, [{ x: 3, text: "Q" }]]]), cursor: { x: 4, y: 3 } }, true);
    renderer.drawNative(() => null, true, false, { baseY: vt.history().scrollback, fromBottom: 0, subRow: 0, hadOutput: true, syncScrollTop: true });
    expect(mounted()).toContain("ghostty-predicted");
    vt.write("\r\nmore");
    vt.scrollFromBottom(1);
    renderer.syncNativeScroll(false, 0, true);
    expect(mounted()).not.toContain("ghostty-predicted");
  });
});

test("a guess painted by the full repaint after native scrolling turns off is erased when it goes", async () => {
  await withRenderer({ rows: 4, scrollback: 1_000_000 }, ({ vt, screen, renderer }) => {
    renderer.setNativeScroll(true);
    vt.write("$ l");
    renderer.drawNative(() => null, true, false, { baseY: 0, fromBottom: 0, subRow: 0, hadOutput: true, syncScrollTop: true });
    const textLayer = screen.children[0]!.children[1]!;
    const first = () => (textLayer.children.find((row) => row.className === "ghostty-row")?.innerHTML ?? "").replace(/<[^>]*>/g, "").trimEnd();
    // a program turns mouse reporting on: the rows are painted again in full, the guess with them
    renderer.setPatch({ rows: new Map([[0, [{ x: 3, text: "s" }]]]), cursor: { x: 4, y: 0 } }, true);
    renderer.setNativeScroll(false);
    renderer.draw(() => null, true, false);
    expect(first()).toBe("$ ls");
    renderer.setPatch({ rows: new Map(), cursor: null }, true);
    renderer.draw(() => null, true, false);
    expect(first()).toBe("$ l");
  });
});

test("a row the full repaint restores after native scrolling turns off is drawn again when only the selection changes", async () => {
  await withRenderer({ rows: 4, scrollback: 1_000_000 }, ({ vt, screen, renderer }) => {
    renderer.setNativeScroll(true);
    vt.write("\x1b[41mRED\x1b[0m");
    renderer.drawNative(() => null, true, false, { baseY: 0, fromBottom: 0, subRow: 0, hadOutput: true, syncScrollTop: true });
    const textLayer = screen.children[0]!.children[1]!;
    const first = () => textLayer.children.find((row) => row.className === "ghostty-row")?.innerHTML ?? "";
    // mouse reporting turns on with no cell changed: the rows come back through the full repaint alone
    renderer.setNativeScroll(false);
    renderer.draw(() => null, true, false);
    expect(first()).toContain("background");
    // a selection over the row, no output: its cells give up their background so the selection shows
    renderer.draw((y) => (y === 0 ? [0, 3] : null), true, false);
    expect(first()).not.toContain("background");
  });
});

test("a view scrolled part of a row off the bottom drops a guess at once and draws none", async () => {
  await withRenderer({ rows: 4, scrollback: 1_000_000 }, ({ vt, screen, renderer }) => {
    renderer.setNativeScroll(true);
    vt.write("1\r\n2\r\n3\r\n4\r\n5\r\n6\r\n$ l");
    const textLayer = screen.children[0]!.children[1]!;
    const mounted = () => textLayer.children.map((row) => row.innerHTML).join("");
    const patch = { rows: new Map([[3, [{ x: 3, text: "Q" }]]]), cursor: { x: 4, y: 3 } };
    renderer.setPatch(patch, true);
    renderer.drawNative(() => null, true, false, { baseY: vt.history().scrollback, fromBottom: 0, subRow: 0, hadOutput: true, syncScrollTop: true });
    expect(mounted()).toContain("ghostty-predicted");
    renderer.syncNativeScroll(true, 8, false);
    expect(mounted()).not.toContain("ghostty-predicted");
    renderer.setPatch(patch, true);
    renderer.drawNative(() => null, true, false, { baseY: vt.history().scrollback, fromBottom: 0, subRow: 8, hadOutput: false, syncScrollTop: false });
    expect(mounted()).not.toContain("ghostty-predicted");
  });
});

test("resetNative clears previous pane text in native mode when no subsequent output arrives", async () => {
  await withRenderer({ rows: 4, scrollback: 1_000_000 }, ({ vt, screen, renderer }) => {
    renderer.setNativeScroll(true);
    vt.write("OLD-PANE-LINE-1\r\nOLD-PANE-LINE-2");
    renderer.drawNative(() => null, true, false, { baseY: 0, fromBottom: 0, subRow: 0, hadOutput: true, syncScrollTop: true });

    vt.reset();
    renderer.resetNative();
    renderer.drawNative(() => null, true, false, { baseY: 0, fromBottom: 0, subRow: 0, hadOutput: false, syncScrollTop: true });
    const textLayer = screen.children[0]!.children[1]!;
    const shown = textLayer.children.filter((c) => c.className === "ghostty-row").map((c) => c.innerHTML).join("");
    expect(shown).not.toContain("OLD-PANE-LINE");
  });
});

test("draws Claude's record and pause symbols with U+FE0E while keeping selection and search plain", async () => {
  await withRenderer({ rows: 3 }, ({ vt, screen, renderer }) => {
    vt.write("⏺ Answered\r\n  ⏸ manual mode\r\n● ok ⏵ go");
    renderer.draw(() => null, true, false);
    const rows = screen.children[0]!.children[1]!.children.filter((c) => c.className === "ghostty-row").map((c) => c.innerHTML);
    expect(rows[0]).toContain("\u23fa\ufe0e");
    expect(rows[1]).toContain("\u23f8\ufe0e");
    // symbols that already draw as text stay untouched
    expect(rows[2]).not.toContain("\ufe0e");
    // libghostty buffer, selection, and search never get the extra selector
    expect(selectionText(activeBuffer(vt).active, [0, 0], [30, 1], false, "\n")).toBe("⏺ Answered\n  ⏸ manual mode");
    expect(vt.search("⏺ Answered")).toHaveLength(1);
    expect(vt.search("⏸ manual")).toHaveLength(1);
  });
});

test("syncNativeScroll refreshes Kitty image placements when scrolling out of view and back with zero PTY output", async () => {
  const origWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const origImageData = Object.getOwnPropertyDescriptor(globalThis, "ImageData");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { devicePixelRatio: 1 } });
  Object.defineProperty(globalThis, "ImageData", {
    configurable: true,
    value: class FakeImageData {
      constructor(public data: Uint8ClampedArray, public width: number, public height: number) {}
    },
  });
  try {
    await withRenderer({ rows: 4, scrollback: 1_000_000 }, ({ vt, screen, renderer }) => {
      renderer.setNativeScroll(true);

      // Place a 1x1 Kitty image on row 0, then push it 6 lines into scrollback.
      vt.write("\x1b_Ga=T,f=32,s=1,v=1,i=1;/wAA/w==\x1b\\\r\n1\r\n2\r\n3\r\n4\r\n5\r\n6\r\n");
      const h = vt.history();
      renderer.drawNative(() => null, true, false, { baseY: h.scrollback, fromBottom: 0, subRow: 0, hadOutput: true, syncScrollTop: true });
      const layer = screen.children[0]!;
      const above = layer.children[2]!;
      expect(above.children.length).toBe(0);

      // Scroll up into history to bring the image back into view (no PTY output).
      vt.scrollFromBottom(5);
      renderer.syncNativeScroll(false, 6, true);
      expect(above.children.length).toBe(1);
      expect(above.style["transform"]).toBe("translateY(6px)");

      // Scroll back down to bottom (still no PTY output): image canvas is removed.
      vt.scrollFromBottom(0);
      renderer.syncNativeScroll(true, 0, true);
      expect(above.children.length).toBe(0);
      expect(above.style["transform"]).toBe("");
    });
  } finally {
    if (origWindow) Object.defineProperty(globalThis, "window", origWindow);
    else delete (globalThis as { window?: unknown }).window;
    if (origImageData) Object.defineProperty(globalThis, "ImageData", origImageData);
    else delete (globalThis as { ImageData?: unknown }).ImageData;
  }
});

test("the cursor stays on its row while a legacy view scrolled back still shows that row", async () => {
  await withRenderer({ rows: 4, scrollback: 1_000_000 }, ({ vt, screen, renderer }) => {
    // Six lines on a four-row screen, then the cursor two rows up: it stands on the screen's second row.
    vt.write("1\r\n2\r\n3\r\n4\r\n5\r\n6\x1b[2A");
    renderer.draw(() => null, true, false);
    const cursor = screen.children[0]!.children[3]!;
    expect(cursor.style["display"]).toBe("block");
    expect(cursor.style["top"]).toBe("16px");

    // One row back in the history, the cursor's row is the view's third.
    vt.scrollFromBottom(1);
    renderer.draw(() => null, false, false);
    expect(cursor.style["display"]).toBe("block");
    expect(cursor.style["top"]).toBe("32px");
  });
});

test("a predicted patch paints its cells in the row's own style with the marker, the cursor where it puts it, and tells a screen reader only the row's own text", async () => {
  await withRenderer({ rows: 3 }, ({ vt, screen, renderer }) => {
    renderer.draw(() => null, true, true);
    const [row] = screen.children[0]!.children[1]!.children;
    const cursor = screen.children[0]!.children[3]!;
    const announcer = screen.children[0]!.children[4]!;
    const predicted = () => [...row!.innerHTML.matchAll(/<span class="ghostty-predicted" style="([^"]*)">([^<]*)<\/span>/g)].map((m) => ({ style: m[1]!, text: m[2]! }));
    const shown = () => row!.innerHTML.replace(/<[^>]*>/g, "").trimEnd();

    // a highlighted field: the predicted cell takes the background of the cell it covers
    vt.write("$ \x1b[48;2;17;34;51ml   \x1b[m\x1b[3D");
    renderer.setPatch({ rows: new Map([[0, [{ x: 3, text: "s" }]]]), cursor: { x: 4, y: 0 } }, true);
    expect(renderer.draw(() => null, true, true)).toBe(true);
    expect(shown()).toBe("$ ls");
    expect(predicted()).toEqual([{ style: expect.stringContaining("background:#112233"), text: "s" }]);
    expect(predicted()[0]!.style).toContain("left:calc(var(--ghostty-cw)*3)");
    expect(cursor.style["left"]).toBe("32px");
    expect(announcer.textContent).toBe("$ l");

    // the patch alone changed: the row is drawn again although libghostty reports nothing new
    renderer.setPatch({ rows: new Map(), cursor: null }, true);
    expect(renderer.draw(() => null, true, true)).toBe(true);
    expect([shown(), predicted()]).toEqual(["$ l", []]);
    expect(cursor.style["left"]).toBe("24px");
    expect(renderer.draw(() => null, true, true)).toBe(false);

    // with the marker off, a predicted cell is drawn as the row's own text
    renderer.setPatch({ rows: new Map([[0, [{ x: 3, text: "s" }]]]), cursor: { x: 4, y: 0 } }, false);
    renderer.draw(() => null, true, true);
    expect([shown(), predicted()]).toEqual(["$ ls", []]);

    // a wide glyph's trailing column takes no guess
    renderer.setPatch({ rows: new Map(), cursor: null }, true);
    vt.write("\r\x1b[K$ \u3042");
    renderer.draw(() => null, true, true);
    renderer.setPatch({ rows: new Map([[0, [{ x: 3, text: "q" }]]]), cursor: null }, true);
    renderer.draw(() => null, true, true);
    expect([shown(), predicted()]).toEqual(["$ \u3042", []]);
  });
});

test("a held syllable matches its echo over an inverse cursor or a dim placeholder", async () => {
  await withRenderer({ rows: 3 }, ({ vt, screen, renderer }) => {
    const [row] = screen.children[0]!.children[1]!.children;
    const cursor = screen.children[0]!.children[3]!;

    // the echo of 한
    vt.write("> \ud55c");
    renderer.draw(() => null, true, true);
    const echoed = row!.innerHTML;
    expect(echoed).toContain("\ud55c");

    // the screen before that echo, 한 held where it was typed: over the TUI's cursor and the cell after it
    vt.write("\r\x1b[K> \x1b[7m \x1b[m.\x1b[2D");
    renderer.setPatch({ rows: new Map([[0, [{ x: 2, text: "\ud55c", wide: true, held: true }]]]), cursor: { x: 4, y: 0 } }, true);
    renderer.draw(() => null, true, true);
    expect(row!.innerHTML).toBe(echoed);
    expect(row!.innerHTML).not.toContain("ghostty-predicted");
    expect(cursor.style["left"]).toBe("32px");

    vt.write("\r\x1b[K> \x1b[2mAsk\x1b[m\x1b[3D");
    renderer.draw(() => null, true, true);
    const held = row!.innerHTML;
    renderer.setPatch({ rows: new Map(), cursor: null }, true);
    vt.write("\r\x1b[K> \ud55c\x1b[2mk\x1b[m");
    renderer.draw(() => null, true, true);
    expect(held).toBe(row!.innerHTML);
  });
});

test("held syllables over a wide glyph take their columns whole: no held syllable and no half glyph is left out or left over", async () => {
  await withRenderer({ rows: 3 }, ({ vt, screen, renderer }) => {
    const [row] = screen.children[0]!.children[1]!.children;
    const shown = () => row!.innerHTML.replace(/<[^>]*>/g, "").trimEnd();
    // 안녕 typed before a가X: 안 covers a and the left half of 가, 녕 its right half and X
    vt.write("> a\uac00X\x1b[3G");
    renderer.setPatch({ rows: new Map([[0, [{ x: 2, text: "\uc548", wide: true, held: true }, { x: 4, text: "\ub155", wide: true, held: true }]]]), cursor: { x: 6, y: 0 } }, true);
    renderer.draw(() => null, true, true);
    expect(shown()).toBe("&gt; \uc548\ub155");
  });
});

test("a picture is placed and sized in CSS pixels from the engine's placement in the pixels of the cell it was given", () => {
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: (tag: string) => makeElement(tag) } });
  const hadWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { devicePixelRatio: 2 } });
  try {
    const screen = makeElement("div");
    // a CSS cell of 7.5x16 whose engine cell is 16x32 (a HiDPI screen, rounded): a picture two columns wide and one row
    // tall, 4x8 engine pixels into its cell, is 32x32 there
    const image = { id: 1, generation: 1, layer: 1, z: 0, col: 1, row: 1, offsetX: 4, offsetY: 8, width: 32, height: 32, source: { x: 0, y: 0, width: 0, height: 0 } };
    const vt = {
      setColors() {},
      frame() { return false; },
      cursor() { return { visible: false, x: 0, y: 0, style: 1 }; },
      placedImages() { return [image]; },
      imagePixels() { return { width: 2, height: 2, rgba: new Uint8ClampedArray(16) }; },
    } as unknown as GhosttyVt;
    const renderer = createRowsRenderer(screen as unknown as HTMLElement, vt, () => ({ fontFamily: "monospace", fontSize: 13, minimumContrastRatio: 4.5 }));
    renderer.fit(10, 4, 7.5, 16, { width: 16, height: 32 });
    renderer.draw(() => null, true, false);
    const below = screen.children[0]!.children[0]!;
    expect(below.children).toHaveLength(1);
    const canvas = below.children[0]! as unknown as FakeElement & { width: number; height: number };
    expect({ left: canvas.style["left"], top: canvas.style["top"], width: canvas.style["width"], height: canvas.style["height"] })
      .toEqual({ left: "9.375px", top: "20px", width: "15px", height: "16px" });
    expect({ width: canvas.width, height: canvas.height }).toEqual({ width: 32, height: 32 });
    renderer.dispose();
  } finally {
    if (hadWindow) Object.defineProperty(globalThis, "window", hadWindow);
    else delete (globalThis as { window?: unknown }).window;
  }
});

test("cursor exposes --ghostty-cursor-color, data-style (including hollow), and data-blink without inline background", () => {
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: (tag: string) => makeElement(tag) } });
  const screen = makeElement("div");
  let cursorState = { visible: true, blinking: true, x: 2, y: 1, style: 1 };
  let cursorBlink: boolean | undefined = undefined;
  let cursorColor = "#abcdef";
  const vt = {
    setColors() {},
    frame(draw: (y: number, runs: GhosttyRun[]) => void) { draw(0, []); return true; },
    cursor() { return cursorState; },
    placedImages() { return null; },
  } as unknown as GhosttyVt;

  const renderer = createRowsRenderer(screen as unknown as HTMLElement, vt, () => ({
    fontFamily: "monospace",
    fontSize: 13,
    cursorBlink,
    theme: { cursor: cursorColor },
    minimumContrastRatio: 4.5,
  }));
  renderer.fit(20, 4, 8, 16);
  const cursor = screen.children[0]!.children[3]!;

  expect(cursor.style["--ghostty-cursor-color"]).toBe("#abcdef");
  expect(cursor.style["background"]).toBeUndefined();
  expect(cursor.attributes["data-blink"]).toBe("false");

  renderer.draw(() => null, true, false);
  cursorBlink = true;
  renderer.restyle();
  expect(cursor.attributes["data-blink"]).toBe("true");

  cursorState.blinking = false;
  renderer.draw(() => null, true, false);
  renderer.restyle();
  expect(cursor.attributes["data-blink"]).toBe("false");
  cursorState.blinking = true;
  renderer.draw(() => null, true, false);
  expect(cursor.attributes["data-blink"]).toBe("true");

  expect([0, 1, 2, 3].map(cursorStyleName)).toEqual(["bar", "block", "underline", "hollow"]);

  cursorState = { visible: true, blinking: true, x: 2, y: 1, style: 0 };
  renderer.draw(() => null, true, false);
  expect(cursor.attributes["data-style"]).toBe("bar");
  expect({ left: cursor.style["left"], top: cursor.style["top"], width: cursor.style["width"], height: cursor.style["height"] })
    .toEqual({ left: "16px", top: "16px", width: "2px", height: "16px" });

  cursorState = { visible: true, blinking: true, x: 3, y: 1, style: 2 };
  renderer.draw(() => null, true, false);
  expect(cursor.attributes["data-style"]).toBe("underline");
  expect({ left: cursor.style["left"], top: cursor.style["top"], width: cursor.style["width"], height: cursor.style["height"] })
    .toEqual({ left: "24px", top: "30px", width: "8px", height: "2px" });

  cursorState = { visible: true, blinking: true, x: 4, y: 2, style: 3 };
  renderer.draw(() => null, true, false);
  expect(cursor.attributes["data-style"]).toBe("hollow");
  expect({ left: cursor.style["left"], top: cursor.style["top"], width: cursor.style["width"], height: cursor.style["height"] })
    .toEqual({ left: "32px", top: "32px", width: "8px", height: "16px" });

  cursorBlink = false;
  cursorColor = "#123456";
  renderer.restyle();
  expect(cursor.style["--ghostty-cursor-color"]).toBe("#123456");
  expect(cursor.style["background"]).toBeUndefined();
  expect(cursor.attributes["data-blink"]).toBe("false");
  renderer.dispose();
});

test("wires fontWeight and fontWeightBold through the DOM layer and bold spans", () => {
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: (tag: string) => makeElement(tag) } });
  const screen = makeElement("div");
  let fontWeight: string | number | undefined = 500;
  let fontWeightBold: string | number | undefined = 800;
  const vt = {
    setColors() {},
    frame(draw: (y: number, runs: GhosttyRun[]) => void) {
      draw(0, [{ x: 0, fg: null, bg: null, flags: STYLE_BOLD, cells: [{ text: "B", wide: false }] }]);
      return true;
    },
    cursor() { return { visible: false, x: 0, y: 0, style: 1 }; },
    placedImages() { return null; },
  } as unknown as GhosttyVt;

  const renderer = createRowsRenderer(screen as unknown as HTMLElement, vt, () => ({
    fontFamily: "monospace",
    fontSize: 13,
    fontWeight,
    fontWeightBold,
    minimumContrastRatio: 4.5,
  }));
  renderer.fit(20, 1, 8, 16);
  renderer.draw(() => null, true, false);
  const layer = screen.children[0]!;
  const row = layer.children[1]!.children[0]!;
  expect(layer.style["fontWeight"]).toBe("500");
  expect(row.innerHTML).toContain("font-weight:800");

  fontWeight = undefined;
  fontWeightBold = undefined;
  renderer.restyle();
  expect(layer.style["fontWeight"]).toBe("");
  expect(row.innerHTML).toContain("font-weight:bold");
  renderer.dispose();
});

test("scales vertical box-drawing and block glyphs in DOM when cellH exceeds the font line box", () => {
  const makeMeasured = (tag: string): FakeElement => {
    const el = makeElement(tag);
    el.getContext = () => ({
      font: "",
      measureText(value: string) {
        return { width: value.length * 8, fontBoundingBoxAscent: 13, fontBoundingBoxDescent: 4 };
      },
      putImageData() {},
      drawImage() {},
    });
    return el;
  };
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: makeMeasured } });
  const screen = makeMeasured("div");
  const vt = {
    setColors() {},
    frame(draw: (y: number, runs: GhosttyRun[]) => void) {
      draw(0, [{ x: 0, fg: null, bg: null, flags: 0, cells: [{ text: "│", wide: false }, { text: "─", wide: false }, { text: "█", wide: false }] }]);
      return true;
    },
    cursor() { return { visible: false, x: 0, y: 0, style: 1 }; },
    placedImages() { return null; },
  } as unknown as GhosttyVt;

  const renderer = createRowsRenderer(screen as unknown as HTMLElement, vt, () => ({
    fontFamily: "monospace",
    fontSize: 13,
    minimumContrastRatio: 4.5,
  }));
  // Font line box is 17px (13+4); at cellH=20 (lineHeight > 1), │ and █ fill vertically while ─ stays unscaled.
  renderer.fit(10, 1, 8, 20);
  renderer.draw(() => null, true, false);
  const html = screen.children[0]!.children[1]!.children[0]!.innerHTML;
  expect(html).toContain('style="transform:scaleY(1.1765)">│</span>');
  expect(html).toContain('style="transform:scaleY(1.1765)">█</span>');
  expect(html).not.toContain(">─</span>");
  renderer.dispose();
});

test("paintUnderline tags link bars with ghostty-link-line without raw inline background", () => {
  const makeLinkEl = (tag: string): FakeElement & { replaceChildren(...nodes: FakeElement[]): void } => {
    const el = makeElement(tag);
    return Object.assign(el, {
      replaceChildren(...nodes: FakeElement[]) {
        el.children = nodes;
      },
    });
  };
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: makeLinkEl } });
  const container = makeLinkEl("div");
  paintUnderline(container as unknown as HTMLElement, { width: 8, height: 18 }, 20, { start: [2, 1], end: [6, 1] });
  expect(container.style["display"]).toBe("block");
  expect(container.children).toHaveLength(1);
  const bar = container.children[0]!;
  expect(bar.className).toBe("ghostty-link-line");
  expect(bar.style["background"]).toBeUndefined();
  expect({ left: bar.style["left"], top: bar.style["top"], width: bar.style["width"], height: bar.style["height"] })
    .toEqual({ left: "16px", top: "35px", width: "32px", height: "1px" });
});

test("measureLetterSpacing caches across repeated fits and invalidates on restyle and font loadingdone", () => {
  let probes = 0;
  let charWidth = 8;
  const listeners = new Set<() => void>();
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      createElement: (tag: string) => {
        const el = makeElement(tag);
        if (tag === "span") {
          el.getBoundingClientRect = () => {
            probes++;
            return { width: el.textContent.length * charWidth, height: 16 };
          };
        }
        return el;
      },
      fonts: {
        addEventListener(_type: string, fn: () => void) { listeners.add(fn); },
        removeEventListener(_type: string, fn: () => void) { listeners.delete(fn); },
      },
    },
  });
  const vt = {
    setColors() {},
    frame() { return false; },
    cursor() { return { visible: false, x: 0, y: 0, style: 1 }; },
    placedImages() { return null; },
  } as unknown as GhosttyVt;
  const screen1 = makeElement("div");
  const screen2 = makeElement("div");
  const r1 = createRowsRenderer(screen1 as unknown as HTMLElement, vt, () => ({ fontFamily: "monospace", fontSize: 13, minimumContrastRatio: 4.5 }));
  const r2 = createRowsRenderer(screen2 as unknown as HTMLElement, vt, () => ({ fontFamily: "monospace", fontSize: 13, minimumContrastRatio: 4.5 }));
  r1.fit(80, 24, 8.5, 16);
  r2.fit(100, 30, 8.5, 16);
  r1.fit(90, 25, 8.5, 16);
  expect(probes).toBe(1);
  expect(screen1.children[0]!.style["letterSpacing"]).toBe("0.5px");
  expect(screen2.children[0]!.style["letterSpacing"]).toBe("0.5px");
  charWidth = 8.25;
  r1.restyle();
  expect(probes).toBe(2);
  expect(screen1.children[0]!.style["letterSpacing"]).toBe("0.25px");
  charWidth = 8.5;
  for (const fn of listeners) fn();
  r2.fit(100, 30, 8.5, 16);
  expect(probes).toBe(3);
  expect(screen2.children[0]!.style["letterSpacing"]).toBe("0px");
  r1.dispose();
  r2.dispose();
});
