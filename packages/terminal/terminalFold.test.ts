import { describe, expect, test } from "bun:test";
import { lab, rgb } from "./colorMath.ts";
import type { ScreenCell, ScreenLine } from "./terminalScreen.ts";
import { DEFAULT_DARK_ANSI } from "./ghostty/ansiPalette.ts";
import { cellStyle, columnAt, contrastRatio, dimmedColor, paletteColor, readableColor, rowHtml, webLinkAt } from "./terminalFold.ts";

interface Cell { chars: string; width?: number; fg?: number; bg?: number; bgRgb?: number; bold?: boolean; dim?: boolean; inverse?: boolean }

function line(cells: Cell[], cols: number): ScreenLine {
  const at = (x: number): Cell => cells[x] ?? { chars: "" };
  const cell = (x: number): ScreenCell => {
    const c = at(x);
    return {
      getChars: () => c.chars,
      getWidth: () => c.width ?? 1,
      isBold: () => (c.bold ? 1 : 0),
      isItalic: () => 0, isDim: () => (c.dim ? 1 : 0), isUnderline: () => 0, isInverse: () => (c.inverse ? 1 : 0),
      isInvisible: () => 0, isStrikethrough: () => 0, isOverline: () => 0,
      isFgDefault: () => c.fg === undefined, isBgDefault: () => c.bg === undefined && c.bgRgb === undefined,
      isFgRGB: () => false, isBgRGB: () => c.bgRgb !== undefined,
      getFgColor: () => c.fg ?? 0, getBgColor: () => c.bgRgb ?? c.bg ?? 0,
    };
  };
  return { length: cols, isWrapped: false, getCell: (x: number) => (x < cols ? cell(x) : undefined), translateToString: () => "" };
}
const scratch = line([], 1).getCell(0)!;
const plain = (text: string): Cell[] => [...text].map((chars) => ({ chars }));

describe("the folded view of a mirrored grid", () => {
  test("a palette index draws as the theme's colour, xterm's own where the theme names none, then the cube and the grey ramp", () => {
    expect(paletteColor(1, { red: "#ff5555" })).toBe("#ff5555");
    expect(paletteColor(1, {})).toBe(DEFAULT_DARK_ANSI[1]);
    expect(paletteColor(16, {})).toBe("#000000");
    expect(paletteColor(196, {})).toBe("#ff0000");
    expect(paletteColor(231, {})).toBe("#ffffff");
    expect(paletteColor(232, {})).toBe("#080808");
    expect(paletteColor(255, {})).toBe("#eeeeee");
  });

  test("a colour too faint on its background is lifted until it reads, as the grid's minimum contrast draws it", () => {
    const lifted = readableColor("#3465a4", "#000000", 4.5);
    expect(lifted).not.toBe("#3465a4");
    expect(readableColor(lifted, "#000000", 4.5)).toBe(lifted);
    const darkened = readableColor("#fce94f", "#ffffff", 4.5);
    expect(darkened).not.toBe("#fce94f");
    expect(readableColor(darkened, "#ffffff", 4.5)).toBe(darkened);
    expect(readableColor("#eeeeec", "#000000", 4.5)).toBe("#eeeeec");
    expect(readableColor("#3465a4", "#000000", 1)).toBe("#3465a4");
    expect(readableColor("rgb(1, 2, 3)", "#000000", 4.5)).toBe("rgb(1, 2, 3)");
  });

  test("a row is its runs of cells drawn alike, without the blank cells herdr pads it with", () => {
    const cells: Cell[] = [{ chars: "a", fg: 1 }, { chars: "b", fg: 1 }, { chars: " " }, { chars: "가", width: 2 }, { chars: "", width: 0 }, ...plain("<&>   ")];
    expect(rowHtml(line(cells, 12), 12, { red: "#ff5555" }, scratch)).toBe('<span style="color:#ff5555;">ab</span> 가&lt;&amp;&gt;');
  });

  test("a row that draws only a background keeps it, and an empty row is empty", () => {
    expect(rowHtml(line([{ chars: " ", bg: 2 }], 4), 4, { green: "#50fa7b" }, scratch)).toBe('<span style="background:#50fa7b;"> </span>');
    expect(rowHtml(line([], 4), 4, {}, scratch)).toBe("");
  });

  test("dim text fades its colour, not its background, and meets >= 4.5:1 contrast on light and dark terminal backgrounds", () => {
    expect(rowHtml(line([{ chars: "d", fg: 2, bg: 0, dim: true }], 1), 1, {}, scratch))
      .toBe(`<span style="color:color-mix(in srgb, ${DEFAULT_DARK_ANSI[2]} 50%, transparent);background:${DEFAULT_DARK_ANSI[0]};">d</span>`);
    const dimCell = line([{ chars: "d", dim: true }], 1).getCell(0, scratch)!;
    const darkStyle = cellStyle(dimCell, { foreground: "#d8d0c3", background: "#181613" }, 4.5);
    const darkHex = /color:(#[0-9a-f]{6});/i.exec(darkStyle)?.[1];
    expect(darkHex).toBeDefined();
    expect(contrastRatio(darkHex!, "#181613")!).toBeGreaterThanOrEqual(4.5);
    const lightStyle = cellStyle(dimCell, { foreground: "#2a251f", background: "#faf8f3" }, 4.5);
    const lightHex = /color:(#[0-9a-f]{6});/i.exec(lightStyle)?.[1];
    expect(lightHex).toBeDefined();
    expect(contrastRatio(lightHex!, "#faf8f3")!).toBeGreaterThanOrEqual(4.5);
  });

  test("faint text on a cell background the browser hands back as rgb() is lifted as on its hex", () => {
    // a span's style.backgroundColor reads back serialized: "#2e3436" comes back as "rgb(46, 52, 54)"
    const onHex = dimmedColor("#4e9a06", "#2e3436", 4.5);
    expect(onHex).toMatch(/^#[0-9a-f]{6}$/i);
    expect(dimmedColor("#4e9a06", "rgb(46, 52, 54)", 4.5)).toBe(onHex);
    expect(contrastRatio(dimmedColor("#d8d0c3", "rgb(24, 22, 19)", 4.5), "#181613")!).toBeGreaterThanOrEqual(4.5);
  });

  test("a tap on a folded row finds the http(s) address it is on, without the punctuation after it", () => {
    const text = " see https://example.com/a?b=1). or http://x.y";
    expect(webLinkAt(text, text.indexOf("example"))).toEqual({ url: "https://example.com/a?b=1", start: 5, end: 30 });
    expect(webLinkAt(text, 30)).toBeNull();
    expect(webLinkAt(text, 1)).toBeNull();
    expect(webLinkAt(text, text.length - 1)?.url).toBe("http://x.y");
    const wiki = "(see https://en.wikipedia.org/wiki/Function_(mathematics)).";
    expect(webLinkAt(wiki, 10)?.url).toBe("https://en.wikipedia.org/wiki/Function_(mathematics)");
    const korean = "see http://localhost:3000에서 and https://a.kr/pull/7907에서";
    expect(webLinkAt(korean, korean.indexOf("localhost"))).toEqual({ url: "http://localhost:3000", start: 4, end: 25 });
    expect(webLinkAt(korean, korean.indexOf("에서"))).toBeNull();
    expect(webLinkAt(korean, korean.indexOf("7907"))?.url).toBe("https://a.kr/pull/7907");
    const cjk = "https://a.jp/guide。次はhttps://b.jp/x";
    expect(webLinkAt(cjk, cjk.indexOf("b.jp"))?.url).toBe("https://b.jp/x");
  });

  test("a folded row's character is found in its grid column, past wide glyphs and the cells they cover", () => {
    const row = line([{ chars: "가", width: 2 }, { chars: "", width: 0 }, { chars: "" }, ...plain("ab")], 6);
    expect([0, 1, 2, 3].map((offset) => columnAt(row, 6, offset, scratch))).toEqual([0, 2, 3, 4]);
    expect(columnAt(row, 6, 9, scratch)).toBe(-1);
  });

  test("a folded row's character after a Kitty graphics placeholder is found in its grid column", () => {
    const row = line([{ chars: "\u{10eeee}\u0305\u0305" }, ...plain("ab")], 4);
    expect([0, 1, 2].map((offset) => columnAt(row, 4, offset, scratch))).toEqual([0, 1, 2]);
  });

  test("draws record and pause symbols with U+FE0E in folded rows and maps columns past them", () => {
    const row = line([...plain("⏺ a ⏸ b")], 8);
    expect(rowHtml(row, 8, {}, scratch)).toBe("\u23fa\ufe0e a \u23f8\ufe0e b");
    // offsets account for the 2-code-unit drawn sequence of each symbol
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8].map((offset) => columnAt(row, 8, offset, scratch))).toEqual([0, 0, 1, 2, 3, 4, 4, 5, 6]);
  });

  test("a folded Kitty graphics placeholder under reverse video paints its neighbour's background", () => {
    const row = line([{ chars: "\u{10eeee}\u0305\u0305", fg: 1, bg: 4, inverse: true }, { chars: "x", fg: 1, bg: 4, inverse: true }], 2);
    const html = rowHtml(row, 2, { foreground: "#d4d4d4", background: "#1e1e1e" }, scratch);
    const backgrounds = [...html.matchAll(/background:([^;]*)/g)].map((m) => m[1]);
    expect(new Set(backgrounds).size).toBe(1);
    expect(html).not.toContain("\u{10eeee}");
  });

  test("a colour that cannot reach the contrast one way reaches it the other", () => {
    const grey = readableColor("#aaaaaa", "#aaaaaa", 4.5);
    expect(contrastRatio(grey, "#aaaaaa")!).toBeGreaterThanOrEqual(4.5);
  });

  test("a default foreground on a background of the program's own colour still reads", () => {
    const html = rowHtml(line([{ chars: "x", bgRgb: 0xd8d0c3 }], 1), 1, { foreground: "#d8d0c3", background: "#1b1b1b" }, scratch, 4.5);
    const color = /color:(#[0-9a-f]{6});/.exec(html)?.[1];
    expect(color).toBeDefined();
    expect(contrastRatio(color!, "#d8d0c3")!).toBeGreaterThanOrEqual(4.5);
  });

  test("inverse swaps the colours before bold brightens the foreground, as xterm draws them", () => {
    expect(rowHtml(line([{ chars: "x", fg: 1, bg: 4, bold: true, inverse: true }], 1), 1, {}, scratch))
      .toBe(`<span style="color:${DEFAULT_DARK_ANSI[12]};background:${DEFAULT_DARK_ANSI[1]};font-weight:bold;">x</span>`);
    expect(rowHtml(line([{ chars: "x", inverse: true }], 1), 1, { foreground: "#eeeeee", background: "#111111" }, scratch))
      .toBe('<span style="color:#111111;background:#eeeeee;">x</span>');
  });

  test("bold text of the first eight colours draws in their bright forms", () => {
    expect(rowHtml(line([{ chars: "x", fg: 1, bold: true }], 1), 1, {}, scratch)).toBe(`<span style="color:${DEFAULT_DARK_ANSI[9]};font-weight:bold;">x</span>`);
  });

  test("the cursor's cell is drawn on its own in the cursor's shape, the blank cells up to it included", () => {
    const theme = { foreground: "#eeeeee", background: "#111111", cursor: "#ff0000", cursorAccent: "#000000" };
    expect(rowHtml(line(plain("abc"), 6), 6, theme, scratch, 1, { x: 1, shape: "block" }))
      .toBe('a<span class="terminal-fold-cursor" style="background:#ff0000;color:#000000;">b</span>c');
    expect(rowHtml(line(plain("ab"), 6), 6, theme, scratch, 1, { x: 3, shape: "outline" }))
      .toBe('ab <span class="terminal-fold-cursor" style="box-shadow:inset 0 0 0 1px #ff0000;"> </span>');
    expect(rowHtml(line([{ chars: "한", width: 2 }, { chars: "", width: 0 }, { chars: "x" }], 3), 3, theme, scratch, 1, { x: 1, shape: "none" }))
      .toBe('<span class="terminal-fold-cursor">한</span>x');
    // a write that filled the row: the cursor waits past the last column, and stands on the last cell
    expect(rowHtml(line(plain("abcde"), 5), 5, theme, scratch, 1, { x: 5, shape: "block" }))
      .toBe('abcd<span class="terminal-fold-cursor" style="background:#ff0000;color:#000000;">e</span>');
  });

  test("readableColor and dimmedColor caches do not collide across background strings containing NUL", () => {
    const fresh7 = readableColor("#333333", "#000000", 7);
    expect(readableColor("#333333", "#000000\u00007", 4.5)).toBe("#333333");
    expect(readableColor("#333333", "#000000", 7)).toBe(fresh7);
    expect(contrastRatio(fresh7, "#000000")!).toBeGreaterThanOrEqual(7);

    const freshDim7 = dimmedColor("#333333", "#000000", 7);
    expect(dimmedColor("#333333", "#000000\u00007", 4.5)).toBe("color-mix(in srgb, #333333 50%, transparent)");
    expect(dimmedColor("#333333", "#000000", 7)).toBe(freshDim7);
    expect(contrastRatio(freshDim7, "#000000")!).toBeGreaterThanOrEqual(7);
  });

  test("perceptual Lab lifting keeps ANSI hues vivid and close to the target contrast floor without chalky washout", () => {
    const hueDiff = (a: string, b: string): number => {
      const [, aa, ab] = lab(rgb(a));
      const [, ba, bb] = lab(rgb(b));
      return Math.abs(Math.atan2(Math.sin(Math.atan2(ab, aa) - Math.atan2(bb, ba)), Math.cos(Math.atan2(ab, aa) - Math.atan2(bb, ba))));
    };
    const chroma = (color: string): number => {
      const [, a, b] = lab(rgb(color));
      return Math.hypot(a, b);
    };

    // Dark theme (#181818): red, blue, magenta stay vivid instead of desaturating toward white
    for (const [input, minChroma] of [["#cc0000", 0.2], ["#3465a4", 0.1], ["#75507b", 0.07]] as const) {
      const lifted = readableColor(input, "#181818", 4.5);
      const ratio = contrastRatio(lifted, "#181818")!;
      expect(ratio).toBeGreaterThanOrEqual(4.5);
      expect(ratio).toBeLessThan(4.7);
      expect(chroma(lifted)).toBeGreaterThan(minChroma);
      expect(hueDiff(input, lifted)).toBeLessThan(0.05);
    }

    // Light theme (#ffffff): bright yellow, green, cyan stay clean and saturated when darkened
    for (const [input, minChroma] of [["#fce94f", 0.1], ["#8ae234", 0.14], ["#34e2e2", 0.08]] as const) {
      const darkened = readableColor(input, "#ffffff", 4.5);
      const ratio = contrastRatio(darkened, "#ffffff")!;
      expect(ratio).toBeGreaterThanOrEqual(4.5);
      expect(ratio).toBeLessThan(4.7);
      expect(chroma(darkened)).toBeGreaterThan(minChroma);
      expect(hueDiff(input, darkened)).toBeLessThan(0.05);
    }

    // Dimmed chromatic ANSI colors stay readable and keep their hue
    for (const [fg, bg] of [["#cc0000", "#181818"], ["#3465a4", "#181818"], ["#4e9a06", "#ffffff"]] as const) {
      const dim = dimmedColor(fg, bg, 4.5);
      expect(contrastRatio(dim, bg)!).toBeGreaterThanOrEqual(4.5);
      expect(chroma(dim)).toBeGreaterThan(0.06);
      expect(hueDiff(fg, dim)).toBeLessThan(0.08);
    }
  });
});
