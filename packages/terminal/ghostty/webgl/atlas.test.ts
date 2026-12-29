import { describe, expect, it } from "bun:test";
import { withGlobals } from "../../../../apps/web/bridge/lib/test-helpers.ts";
import { followLateFaces } from "../../terminalGlyphs.ts";
import { ATLAS_SIZE, atlasFontCss, chooseAtlasSize, drawBoxGlyph, GlyphAtlas, isProceduralBoxGlyph, MAX_ATLAS_SIZE } from "./atlas.ts";

describe("chooseAtlasSize", () => {
  it("selects 4096px when the GPU supports textures at or above MAX_ATLAS_SIZE", () => {
    expect(chooseAtlasSize(16384)).toBe(MAX_ATLAS_SIZE);
    expect(chooseAtlasSize(4096)).toBe(MAX_ATLAS_SIZE);
  });

  it("falls back to 2048px when MAX_TEXTURE_SIZE is between 2048 and 4095", () => {
    expect(chooseAtlasSize(2048)).toBe(ATLAS_SIZE);
    expect(chooseAtlasSize(4095)).toBe(ATLAS_SIZE);
  });

  it("returns 0 when the GPU cannot allocate the minimum atlas size", () => {
    expect(chooseAtlasSize(1024)).toBe(0);
    expect(chooseAtlasSize(0)).toBe(0);
    expect(chooseAtlasSize(Number.NaN)).toBe(0);
  });
});

describe("atlasFontCss", () => {
  it("uses normal/bold defaults when weight options are omitted", () => {
    const font = { family: '"JetBrains Mono Web", monospace', size: 13 };
    expect(atlasFontCss(font, false, false)).toBe('13px "JetBrains Mono Web", monospace');
    expect(atlasFontCss(font, true, false)).toBe('bold 13px "JetBrains Mono Web", monospace');
    expect(atlasFontCss(font, false, true)).toBe('italic 13px "JetBrains Mono Web", monospace');
    expect(atlasFontCss(font, true, true)).toBe('italic bold 13px "JetBrains Mono Web", monospace');
  });

  it("respects custom fontWeight and fontWeightBold values", () => {
    const font = { family: "monospace", size: 26, weight: 500, weightBold: 800 };
    expect(atlasFontCss(font, false, false)).toBe("500 26px monospace");
    expect(atlasFontCss(font, true, false)).toBe("800 26px monospace");
    expect(atlasFontCss(font, true, true)).toBe("italic 800 26px monospace");
    expect(atlasFontCss({ family: "monospace", size: 13, weight: "normal", weightBold: "600" }, false, false)).toBe("13px monospace");
    expect(atlasFontCss({ family: "monospace", size: 13, weight: "normal", weightBold: "600" }, true, false)).toBe("600 13px monospace");
  });
});

it("has its glyphs drawn again once their font is here, also where the page got it only after they were drawn", async () => {
  // as in WebKit: failed from the moment it begins to load (`font-display: swap`), and nothing but its own promise tells that it is here
  const { promise: loaded, resolve: arrive } = Promise.withResolvers<void>(), korean = { family: "Ovis Korean", unicodeRange: "U+AC00-D7A3", status: "error", loaded };
  const fonts = new Set([{ family: "Ovis Mono", unicodeRange: "U+0-10FFFF", status: "loaded", loaded: Promise.resolve() }]);
  const frames: (() => void)[] = [];
  let arrivals = 0;
  await withGlobals({
    document: { fonts },
    OffscreenCanvas: class { getContext() { return { measureText: () => ({ width: 11, fontBoundingBoxAscent: 13, fontBoundingBoxDescent: 4 }) }; } },
  }, async () => {
    const atlas = new GlyphAtlas({} as WebGL2RenderingContext, {} as WebGLTexture, followLateFaces(fonts, (frame) => { frames.push(frame); }, () => { arrivals++; }));
    const draw = (): void => { atlas.use({ family: '"Ovis Mono", "Ovis Korean", monospace', size: 13, darkInk: false }); atlas.natural("같", false, false); };
    draw();
    fonts.add(korean);
    draw();
    arrive();
    await loaded;
    for (const frame of frames) frame();
  });
  expect(arrivals).toBe(1);
});

describe("procedural box-drawing and block glyphs", () => {
  it("identifies straight/rounded box-drawing and block elements while excluding diagonals and ordinary text", () => {
    for (const glyph of ["│", "─", "├", "┤", "╭", "╮", "╰", "╯", "╔", "╬", "█", "▀", "▄", "░", "▒", "▓", "▖", "\ue0b0", "\ue0b2"]) {
      expect(isProceduralBoxGlyph(glyph)).toBe(true);
    }
    for (const glyph of ["A", "한", "╱", "╲", "╳", "┄", "││", "", "\ue0b1", "\ue0b3"]) {
      expect(isProceduralBoxGlyph(glyph)).toBe(false);
    }
  });

  it("draws gap-free full-cell blocks and full-height vertical box lines at taller line heights", () => {
    const record = () => {
      const rects: [number, number, number, number][] = [];
      let strokes = 0;
      const ctx = {
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 0,
        lineCap: "butt" as CanvasLineCap,
        fillRect(x: number, y: number, w: number, h: number) { rects.push([x, y, w, h]); },
        beginPath() {},
        fill() {},
        moveTo() {},
        arcTo() {},
        lineTo() {},
        stroke() { strokes++; },
      };
      return { ctx, rects, get strokes() { return strokes; } };
    };

    // Halves and quadrants meet at the same pixel even on odd-sized cells.
    for (const [glyph, rect] of [
      ["▀", [0, 0, 9, 9]], ["▄", [0, 9, 9, 10]], ["▌", [0, 0, 4, 19]], ["▐", [4, 0, 5, 19]],
      ["▘", [0, 0, 4, 9]], ["▝", [4, 0, 5, 9]], ["▖", [0, 9, 4, 10]], ["▗", [4, 9, 5, 10]],
    ] as const) {
      const block = record();
      expect(drawBoxGlyph(block.ctx, glyph, 9, 19, 1)).toBe(true);
      expect(block.rects).toEqual([[...rect]]);
    }

    // Full block covers the entire 8x20 cell with zero seams.
    const full = record();
    expect(drawBoxGlyph(full.ctx, "█", 8, 20, 1)).toBe(true);
    expect(full.rects).toEqual([[0, 0, 8, 20]]);

    // Vertical box line spans top (y=0) to bottom (y=20) even at taller line heights.
    const vert = record();
    expect(drawBoxGlyph(vert.ctx, "│", 8, 20, 1)).toBe(true);
    const minY = Math.min(...vert.rects.map((r) => r[1]));
    const maxY = Math.max(...vert.rects.map((r) => r[1] + r[3]));
    expect(minY).toBe(0);
    expect(maxY).toBe(20);
    expect(vert.rects.every((r) => r[2] === 1)).toBe(true);

    // Rounded corner strokes cleanly.
    const corner = record();
    expect(drawBoxGlyph(corner.ctx, "╭", 8, 20, 1)).toBe(true);
    expect(corner.strokes).toBe(1);
    expect(corner.ctx.lineWidth).toBe(1);
  });
});
