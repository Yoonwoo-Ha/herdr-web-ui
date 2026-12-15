import { ShelfPacker, type Slot } from "./packer.ts";

export const ATLAS_SIZE = 2048;

/** what the atlas's glyphs are drawn with, the same for every pane of a page; a change of any part starts it over */
export interface AtlasFont {
  readonly family: string;
  /** device pixels */
  readonly size: number;
}

/** emoji drawn in their own colours, told by what the character is, never by its pixels (no read-back) */
const COLOUR_GLYPH = /\p{Emoji_Presentation}|\ufe0f|\p{Regional_Indicator}|\u20e3/u;

/** a glyph's place in the atlas, drawn at its own width (`natural`, device pixels) where that is wider than its cells */
export interface GlyphSlot extends Slot { readonly natural: number; readonly coloured: boolean }

/**
 * One page of glyphs for the page's one context, shared by every pane. A glyph is drawn white on transparent (a colour
 * glyph in its own colours) by a small 2D canvas and uploaded as it is: no pixel is ever read back, so a browser that
 * guards against fingerprinting by noising read-back pixels draws the same text. Slots are sized from the font's own
 * advance and line box, not a pane's rounded cell, so panes of different widths share them. When the page is full it
 * starts over and `epoch` goes up: a frame that saw the epoch move encodes again, so no frame samples two generations.
 */
export class GlyphAtlas {
  epoch = 0;
  private readonly packer = new ShelfPacker(ATLAS_SIZE, 1);
  private readonly slotsByStyle = Array.from({ length: 8 }, () => new Map<string, GlyphSlot>());
  private readonly scratch = new OffscreenCanvas(1, 1);
  private readonly ctx = this.scratch.getContext("2d", { willReadFrequently: false })!;
  private font: AtlasFont | null = null;
  private fontKey = "";
  private advance = 0;
  private lineBox = 0;
  private ascent = 0;

  /** a glyph this atlas never finds room for, as if it could not fit even an empty page (browser scripts) */
  private refused: string | null = null;

  /** `onFace` is told when a face this atlas asked for has arrived: glyphs drawn before it are drawn again (host.ts) */
  constructor(private readonly gl: WebGL2RenderingContext, readonly texture: WebGLTexture, private readonly onFace: () => void) {}

  refuseForTest(text: string): void { this.refused = text; }

  /** the font the glyphs are drawn in; a different one empties the atlas */
  use(font: AtlasFont): void {
    const key = `${font.family}|${font.size}`;
    if (key === this.fontKey) return;
    this.fontKey = key;
    this.font = font;
    this.ctx.font = `${font.size}px ${font.family}`;
    const metrics = this.ctx.measureText("W");
    this.advance = metrics.width;
    this.ascent = Math.ceil(metrics.fontBoundingBoxAscent);
    this.lineBox = Math.ceil(metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent);
    this.clear();
  }

  /** the font's own line box in device pixels, which a glyph's slot is as tall as */
  get glyphHeight(): number { return this.lineBox; }

  /** the baseline's distance from the top of a slot, in device pixels */
  get baselinePx(): number { return this.ascent; }

  /** a face loaded late: the font is measured again at its next use, and every glyph drawn again */
  fontsChanged(): void {
    this.fontKey = "";
    this.clear();
  }

  /** empties the atlas (full, a late font face, a new font); every pane encodes its rows again */
  clear(): void {
    this.packer.clear();
    for (const slots of this.slotsByStyle) slots.clear();
    this.epoch++;
  }

  /**
   * the slot of `text` drawn over `cells` columns, drawing it now if it is new; null when it draws nothing. When no room
   * is left the atlas starts over (the epoch moves) and this answers null: the caller encodes its frame again.
   */
  glyph(text: string, bold: boolean, italic: boolean, cells: 1 | 2): GlyphSlot | null {
    const style = (bold ? 4 : 0) | (italic ? 2 : 0) | (cells - 1);
    const slots = this.slotsByStyle[style]!;
    // a refused glyph is refused even when a slot was found for it before (browser scripts)
    if (text === this.refused) {
      this.clear();
      return null;
    }
    const known = slots.get(text);
    if (known !== undefined) return known;
    const font = this.font;
    if (!font) return null;
    const ctx = this.ctx;
    const css = `${italic ? "italic " : ""}${bold ? "bold " : ""}${font.size}px ${font.family}`;
    // a canvas draws only faces already loaded, and starts no load: a face kept for a range (the Nerd symbols, Hangul)
    // is asked for here, and its arrival (loadingdone, host.ts) draws every glyph again
    const fonts = typeof document === "undefined" ? undefined : document.fonts;
    if (fonts && !fonts.check(css, text)) {
      fonts.load(css, text).then((faces) => { if (faces.length > 0) this.onFace(); }, (error: unknown) => console.warn(`WebGL2 text layer: a font for ${JSON.stringify(text)} did not load; the browser's fallback draws it`, error));
    }
    ctx.font = css;
    // the glyph is kept whole, wider than its cells where it is (a Nerd icon is 1em): the rows narrow it as DOM does
    const natural = ctx.measureText(text).width;
    const w = Math.max(1, Math.ceil(Math.max(this.advance * cells, natural))), h = Math.max(1, this.lineBox);
    const placed = this.packer.place(w, h);
    if (!placed) {
      this.clear();
      return null;
    }
    const slot: GlyphSlot = { ...placed, natural, coloured: COLOUR_GLYPH.test(text) };
    this.scratch.width = w;
    this.scratch.height = h;
    ctx.clearRect(0, 0, w, h);
    ctx.font = css;
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#ffffff";
    ctx.fillText(text, 0, this.ascent);
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, slot.x, slot.y, gl.RGBA, gl.UNSIGNED_BYTE, this.scratch);
    slots.set(text, slot);
    return slot;
  }
}
