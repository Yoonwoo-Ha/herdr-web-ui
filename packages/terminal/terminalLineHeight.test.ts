import { describe, expect, it } from "bun:test";

import { stubGlobals } from "../../apps/web/bridge/lib/test-helpers.ts";
import { cellDimensions } from "./ghostty/cellMetrics.ts";
import type { GhosttyTerminal } from "./ghostty/terminal.ts";
import { fitLineHeight, terminalLineHeight } from "./terminalLineHeight.ts";

const row = (charHeight: number, lineHeight: number, ratio: number): number =>
  Math.floor(Math.ceil(charHeight * ratio) * lineHeight) / ratio;

// Hangul's ink (0.913em) and the gap kept below it (0.35em)
const WANTED_EM = 1.263;

describe("terminalLineHeight", () => {
  it("makes Menlo's 15px line at 13px a 16.5px row on a 2x screen, 16px on a 1x one", () => {
    expect(row(15, terminalLineHeight(15, 13, 2), 2)).toBe(16.5);
    expect(row(15, terminalLineHeight(15, 13, 1), 1)).toBe(16);
  });

  it("keeps a line already tall enough for Hangul and its gap (JetBrains Mono, Noto Sans Mono)", () => {
    expect(terminalLineHeight(17, 13, 1)).toBe(1);
    expect(terminalLineHeight(17.6, 13, 2)).toBe(1);
    expect(terminalLineHeight(22, 16, 3)).toBe(1);
  });

  it("gives the row nearest Hangul and its gap, never shorter than the font's line, at every size and pixel ratio", () => {
    for (const ratio of [1, 1.25, 1.5, 2, 2.625, 3]) {
      for (let fontSize = 8; fontSize <= 32; fontSize += 1) {
        for (const lineEm of [1.164, 1.171]) {
          const charHeight = Math.round(lineEm * fontSize);
          const drawn = row(charHeight, terminalLineHeight(charHeight, fontSize, ratio), ratio);
          const line = Math.ceil(charHeight * ratio) / ratio;
          expect(drawn).toBe(Math.max(line, Math.round(WANTED_EM * fontSize * ratio) / ratio));
        }
      }
    }
  });

  it("keeps the font's line when nothing was measured", () => {
    expect(terminalLineHeight(0, 13, 2)).toBe(1);
    expect(terminalLineHeight(Number.NaN, 13, 2)).toBe(1);
    expect(terminalLineHeight(15, 13, 0)).toBe(1);
  });

  it("matches 3-arg calls when scale is 1 or invalid, and falls back to scale when nothing was measured", () => {
    expect(terminalLineHeight(15, 13, 2, 1)).toBe(terminalLineHeight(15, 13, 2));
    expect(terminalLineHeight(17, 13, 1, 1)).toBe(1);
    expect(terminalLineHeight(17, 13, 1, 0.8)).toBe(1);
    expect(terminalLineHeight(17, 13, 1, Number.NaN)).toBe(1);
    expect(terminalLineHeight(17, 13, 1, Number.POSITIVE_INFINITY)).toBe(1);
    expect(terminalLineHeight(0, 13, 1, 1.1)).toBe(1.1);
    expect(terminalLineHeight(Number.NaN, 13, 2, 1.25)).toBe(1.25);
  });

  it("snaps scaled rows to whole CSS pixels across 1x/2x/3x DPR without cellDimensions drift", () => {
    // A 14px JetBrains Mono line measured at 18px gives 20px rows at the default 1.1×.
    for (const ratio of [1, 2, 3]) {
      expect(row(18, terminalLineHeight(18, 14, ratio, 1.1), ratio)).toBe(20);
      const lh14 = terminalLineHeight(19, 14, ratio, 1.2);
      expect(row(19, lh14, ratio)).toBe(23);
      const dims14 = cellDimensions({ width: 8.4, height: 19 }, 80, 41, { lineHeight: lh14, letterSpacing: 0, dpr: ratio });
      expect(dims14.cell.height).toBe(23);
      expect(dims14.device.height).toBe(23 * ratio);
    }
    // 13px JetBrains Mono (17px charHeight): 1.1x yields exact 19px CSS rows at 1x (19 dev), 2x (38 dev), and 3x (57 dev)
    expect(row(17, terminalLineHeight(17, 13, 1, 1.1), 1)).toBe(19);
    expect(row(17, terminalLineHeight(17, 13, 2, 1.1), 2)).toBe(19);
    expect(row(17, terminalLineHeight(17, 13, 3, 1.1), 3)).toBe(19);
    expect(row(17, terminalLineHeight(17, 13, 1, 1.6), 1)).toBe(27);
    expect(row(17, terminalLineHeight(17, 13, 2, 1.6), 2)).toBe(27);
    // Menlo (15px charHeight at 13px) scales from its Hangul-safe baseline to whole CSS pixels across 1x/2x/3x
    expect(row(15, terminalLineHeight(15, 13, 1, 1.1), 1)).toBe(18);
    expect(row(15, terminalLineHeight(15, 13, 2, 1.1), 2)).toBe(18);
    expect(row(15, terminalLineHeight(15, 13, 3, 1.1), 3)).toBe(18);
    for (const [fontSize, charHeight, charWidth] of [[13, 17, 7.8], [14, 19, 8.4]] as const) {
      for (const ratio of [1, 1.5, 2, 3]) {
        let prev = 0;
        for (const scale of [1.0, 1.05, 1.1, 1.15, 1.2, 1.3, 1.4, 1.5, 1.6]) {
          const lh = terminalLineHeight(charHeight, fontSize, ratio, scale);
          const drawn = row(charHeight, lh, ratio);
          expect(drawn).toBeGreaterThanOrEqual(prev);
          expect(Math.round(drawn * ratio)).toBeCloseTo(drawn * ratio, 9);
          if (Number.isInteger(ratio) && scale > 1) {
            expect(Number.isInteger(drawn)).toBe(true);
            // Even for odd row counts (e.g. 41 rows on a 2x phone), cellDimensions must stay exact integer CSS px
            const dims = cellDimensions({ width: charWidth, height: charHeight }, 80, 41, { lineHeight: lh, letterSpacing: 0, dpr: ratio });
            expect(dims.cell.height).toBe(drawn);
            expect(dims.device.height).toBe(drawn * ratio);
          }
          prev = drawn;
        }
      }
    }
  });
});

describe("fitLineHeight", () => {
  it("uses the rounded character height at both 1× and 1.05× on a fractional DPR screen", () => {
    const dpr = 2.625;
    const ctx = { measureText: () => ({ fontBoundingBoxAscent: 12.16, fontBoundingBoxDescent: 4 }) };
    const restore = stubGlobals({ document: { createElement: () => ({ getContext: () => ctx }) }, window: { devicePixelRatio: dpr } });
    try {
      const term = { options: { fontFamily: "monospace", fontSize: 14, lineHeight: 1 } } as unknown as GhosttyTerminal;
      const heights = [1, 1.05].map((scale) => {
        fitLineHeight(term, scale);
        return cellDimensions({ width: 8.4, height: 17 }, 80, 41, { lineHeight: term.options.lineHeight, letterSpacing: 0, dpr }).device.height;
      });
      expect(heights).toEqual([46, 47]);
    } finally { restore(); }
  });

  it("remembers the last scale per terminal for subsequent 1-arg calls and reports changes", () => {
    const savedDoc = Object.getOwnPropertyDescriptor(globalThis, "document");
    const savedWin = Object.getOwnPropertyDescriptor(globalThis, "window");
    const fakeCtx = {
      font: "",
      measureText: () => {
        const size = Number.parseFloat(fakeCtx.font);
        return size >= 15
          ? { fontBoundingBoxAscent: 15, fontBoundingBoxDescent: 5 }
          : { fontBoundingBoxAscent: 13, fontBoundingBoxDescent: 4 };
      },
    };
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: { createElement: () => ({ getContext: () => fakeCtx }) },
    });
    Object.defineProperty(globalThis, "window", { configurable: true, value: { devicePixelRatio: 1 } });
    try {
      const term = { options: { fontFamily: "JetBrains Mono Web", fontSize: 13, lineHeight: 1 } } as unknown as GhosttyTerminal;
      expect(fitLineHeight(term, 1.1)).toBe(true);
      expect(row(17, term.options.lineHeight, 1)).toBe(19);
      // Re-calling with the same scale reports no change
      expect(fitLineHeight(term, 1.1)).toBe(false);
      // 1-arg call (e.g. after pinch zoom or geometry update) retains the terminal's remembered scale
      term.options.fontSize = 15;
      expect(fitLineHeight(term)).toBe(true);
      expect(row(20, term.options.lineHeight, 1)).toBe(22);
      expect(fitLineHeight(term)).toBe(false);
      // Changing back to 1.0 restores exact 1.0 lineHeight
      expect(fitLineHeight(term, 1.0)).toBe(true);
      expect(term.options.lineHeight).toBe(1);
    } finally {
      if (savedDoc) Object.defineProperty(globalThis, "document", savedDoc);
      else Reflect.deleteProperty(globalThis, "document");
      if (savedWin) Object.defineProperty(globalThis, "window", savedWin);
      else Reflect.deleteProperty(globalThis, "window");
    }
  });

  it("aligns fractional font metrics with cellDimensions at 2x DPR when scale > 1", () => {
    const savedDoc = Object.getOwnPropertyDescriptor(globalThis, "document");
    const savedWin = Object.getOwnPropertyDescriptor(globalThis, "window");
    const fakeCtx = {
      font: "",
      measureText: () => ({ fontBoundingBoxAscent: 13.16, fontBoundingBoxDescent: 4 }),
    };
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: { createElement: () => ({ getContext: () => fakeCtx }) },
    });
    Object.defineProperty(globalThis, "window", { configurable: true, value: { devicePixelRatio: 2 } });
    try {
      const term = { options: { fontFamily: "JetBrains Mono Web", fontSize: 13, lineHeight: 1 } } as unknown as GhosttyTerminal;
      expect(fitLineHeight(term, 1.1)).toBe(true);
      const dims = cellDimensions({ width: 7.8, height: Math.ceil(17.16) }, 80, 41, { lineHeight: term.options.lineHeight, letterSpacing: 0, dpr: 2 });
      expect(dims.cell.height).toBe(20);
      expect(dims.device.height).toBe(40);
    } finally {
      if (savedDoc) Object.defineProperty(globalThis, "document", savedDoc);
      else Reflect.deleteProperty(globalThis, "document");
      if (savedWin) Object.defineProperty(globalThis, "window", savedWin);
      else Reflect.deleteProperty(globalThis, "window");
    }
  });
});
