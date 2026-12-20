import { isMacPlatform } from "../../shortcutBindings.ts";
import { ShelfPacker, type Slot } from "./packer.ts";

export const ATLAS_SIZE = 2048;
export const MAX_ATLAS_SIZE = 4096;
/** Initial atlas height (e.g. 4096×256 = 4 MiB instead of 64 MiB upfront), doubling up to `size` on demand. */
export const ATLAS_MIN_HEIGHT = 256;
/** Initial scratch canvas size; grows monotonically as a high-water mark so glyph misses never reallocate it. */
const SCRATCH_INITIAL = 128;

/** Pick the largest supported square atlas page up to 4096px (4x capacity for CJK/emoji on desktop GPUs), or 0 if below 2048px. */
export function chooseAtlasSize(maxTextureSize: number): number {
  if (!Number.isFinite(maxTextureSize) || maxTextureSize < ATLAS_SIZE) return 0;
  return maxTextureSize >= MAX_ATLAS_SIZE ? MAX_ATLAS_SIZE : ATLAS_SIZE;
}

/** what the atlas's glyphs are drawn with, the same for every pane of a page; a change of any part starts it over */
export interface AtlasFont {
  readonly family: string;
  /** device pixels */
  readonly size: number;
  /** The browser smooths dark text on a light theme differently from light text on a dark theme. */
  readonly darkInk: boolean;
}

/** emoji drawn in their own colours, told by what the character is, never by its pixels (no read-back) */
const COLOUR_GLYPH = /\p{Emoji_Presentation}|\ufe0f|\p{Regional_Indicator}|\u20e3/u;

/**
 * a glyph's place in the atlas, drawn at the size its cells show it (its own size, or scaled by the fit glyphBox gives
 * it) and at its own width where that is wider than its cells; `baseline` is the baseline's distance from the slot's top,
 * in device pixels. A row draws a slot texel for pixel: a fitted glyph is drawn at its fitted size, never stretched.
 * `inkLeft` is how far the slot starts left of the glyph's origin: 0, but for a glyph kept with its overhang (an italic
 * letter's ink leaning out of its advance), whose slot is as wide as its ink.
 */
export interface GlyphSlot extends Slot { readonly baseline: number; readonly inkLeft: number; readonly coloured: boolean }

/** where the page's antialiased font smoothing applies, and the atlas's canvas has to be told of it (setFont) */
const MAC = isMacPlatform();

/** a fit's scale as a slot is kept and drawn by: near scales (a pane's rounding) share one slot */
const SCALE_STEP = 1024;
const quantize = (scale: number): number => Math.round(scale * SCALE_STEP) / SCALE_STEP;

/**
 * One page of glyphs for the page's one context, shared by every pane. A glyph is drawn as a mask (a colour
 * glyph in its own colours) by a high-water-mark 2D scratch canvas and uploaded as a `(w, h)` sub-rect with no pixel
 * read-back, so a browser that guards against fingerprinting by noising read-back pixels draws the same text. The
 * texture starts at `size × ATLAS_MIN_HEIGHT` (4 MiB at 4096px wide) and doubles height on demand via GPU-to-GPU
 * `copyTexSubImage2D` up to `size × size` without moving existing slots or bumping `epoch`. When the full page fills,
 * it starts over and `epoch` goes up: a frame that saw the epoch move encodes again, so no frame samples two generations.
 */
export class GlyphAtlas {
  epoch = 0;
  readonly size: number;
  texture: WebGLTexture;
  private _height: number;
  private readonly initialHeight: number;
  private readonly packer: ShelfPacker;
  /** by bold, italic, cells and whether the slot keeps the glyph's overhang */
  private readonly slotsByStyle = Array.from({ length: 16 }, () => new Map<string, GlyphSlot>());
  /** each glyph's own advance by bold and italic (`natural`), measured without drawing it */
  private readonly naturalByStyle = Array.from({ length: 4 }, () => new Map<string, number>());
  // An opaque surface lets the browser keep the page's LCD text smoothing, with coverage in R, G and B.
  // On macOS keep white on transparent (premultiplied RGB all equal the alpha).
  private readonly ctx = new OffscreenCanvas(SCRATCH_INITIAL, SCRATCH_INITIAL).getContext("2d", { alpha: MAC })!;
  private emoji: OffscreenCanvasRenderingContext2D | null = null;
  private scratchFont = "";
  private font: AtlasFont | null = null;
  private fontKey = "";
  private advance = 0;
  private lineBox = 0;
  private ascent = 0;

  /** a glyph this atlas never finds room for, as if it could not fit even an empty page (browser scripts) */
  private refused: string | null = null;

  /** `onFace` is told when a face this atlas asked for has arrived: glyphs drawn before it are drawn again (host.ts) */
  constructor(private readonly gl: WebGL2RenderingContext, texture: WebGLTexture, private readonly onFace: () => void, size = ATLAS_SIZE, initialHeight = Math.min(size, ATLAS_MIN_HEIGHT)) {
    this.size = size;
    this.texture = texture;
    this.initialHeight = initialHeight;
    this._height = initialHeight;
    this.packer = new ShelfPacker(size, 1, 1, initialHeight);
  }

  get width(): number { return this.size; }
  get height(): number { return this._height; }
  get darkInk(): boolean { return !MAC && this.font?.darkInk === true; }

  refuseForTest(text: string): void { this.refused = text; }

  /** the font the glyphs are drawn in; a different one empties the atlas */
  use(font: AtlasFont): void {
    const key = `${font.family}|${font.size}|${font.darkInk}`;
    if (key === this.fontKey) return;
    this.fontKey = key;
    this.font = font;
    this.setFont(`${font.size}px ${font.family}`);
    const metrics = this.ctx.measureText("W");
    this.advance = metrics.width;
    this.ascent = Math.ceil(metrics.fontBoundingBoxAscent);
    this.lineBox = Math.ceil(metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent);
    this.clear();
  }

  /** the font's own line box in device pixels, which an unscaled glyph's slot is as tall as */
  get glyphHeight(): number { return this.lineBox; }

  /** the baseline's distance from the top of an unscaled glyph's slot, in device pixels */
  get baselinePx(): number { return this.ascent; }

  /** a face loaded late: the font is measured again at its next use, and every glyph drawn again */
  fontsChanged(): void {
    this.fontKey = "";
    this.clear();
  }

  /** empties the atlas (full, a late font face, a new font); shrinks back to initialHeight and bumps epoch */
  clear(): void {
    if (this._height > this.initialHeight) {
      const gl = this.gl;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.size, this.initialHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      this._height = this.initialHeight;
    }
    this.packer.clear(this._height);
    for (const slots of this.slotsByStyle) slots.clear();
    // measured again with the glyphs: a late face changes an advance, and a long session's every grapheme is not kept
    for (const naturals of this.naturalByStyle) naturals.clear();
    this.epoch++;
  }

  /**
   * Doubles atlas height up to `this.size`, preserving all placed glyphs in place via a GPU-to-GPU
   * `copyTexSubImage2D` from `READ_FRAMEBUFFER` (unaffected by `SCISSOR_TEST`, zero CPU read-back).
   * Existing VBO pixel coordinates stay valid because `GLYPH_VERTEX` divides by `uniform vec2 atlasSize`.
   */
  private grow(): boolean {
    if (this._height >= this.size) return false;
    const gl = this.gl;
    const nextHeight = Math.min(this.size, this._height * 2);
    const next = gl.createTexture();
    if (!next) return false;
    const hasGetError = typeof gl.getError === "function";
    if (hasGetError) {
      for (let i = 0; i < 8 && gl.getError() !== gl.NO_ERROR; i++) { /* drain prior GL errors */ }
    }
    const glOk = (): boolean => !hasGetError || gl.getError() === gl.NO_ERROR;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, next);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.size, nextHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    if (!glOk()) {
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.deleteTexture(next);
      return false;
    }
    for (const param of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, param, gl.NEAREST);
    for (const param of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, param, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer();
    let copied = false;
    if (fbo) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.texture, 0);
      if (gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) {
        gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, this.size, this._height);
        copied = glOk();
      }
      gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      gl.deleteFramebuffer(fbo);
    }
    if (!copied) {
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.deleteTexture(next);
      return false;
    }
    gl.deleteTexture(this.texture);
    this.texture = next;
    this._height = nextHeight;
    this.packer.grow(nextHeight);
    return true;
  }

  /**
   * the advance of `text` in device pixels at the font's own size, measured once and without drawing it: what a row fits
   * the glyph by before it asks for the slot drawn at that fit. 0 before a font is in use.
   */
  natural(text: string, bold: boolean, italic: boolean): number {
    const naturals = this.naturalByStyle[(bold ? 2 : 0) | (italic ? 1 : 0)]!;
    const known = naturals.get(text);
    if (known !== undefined) return known;
    const font = this.font;
    if (!font) return 0;
    const css = this.css(font, bold, italic);
    // a canvas draws only faces already loaded, and starts no load: a face kept for a range (the Nerd symbols, Hangul)
    // is asked for here, and its arrival (loadingdone, host.ts) measures and draws every glyph again
    const fonts = typeof document === "undefined" ? undefined : document.fonts;
    if (fonts && !fonts.check(css, text)) {
      fonts.load(css, text).then((faces) => { if (faces.length > 0) this.onFace(); }, (error: unknown) => console.warn(`WebGL2 text layer: a font for ${JSON.stringify(text)} did not load; the browser's fallback draws it`, error));
    }
    this.setFont(css);
    const natural = this.ctx.measureText(text).width;
    naturals.set(text, natural);
    return natural;
  }

  /**
   * the slot of `text` drawn over `cells` columns, `scaleX` and `scaleY` times its own size (a glyph fitted to its cells,
   * glyphBox), drawing it now if it is new; null when it draws nothing. With `overhang` the slot is as wide as the
   * glyph's ink, which an italic letter leans out of its advance (GlyphSlot.inkLeft). When no room is left the atlas
   * grows up to `size × size`, and once full starts over (the epoch moves) and answers null so the caller encodes again.
   */
  glyph(text: string, bold: boolean, italic: boolean, cells: 1 | 2, scaleX = 1, scaleY = 1, overhang = false): GlyphSlot | null {
    const style = (overhang ? 8 : 0) | (bold ? 4 : 0) | (italic ? 2 : 0) | (cells - 1);
    const slots = this.slotsByStyle[style]!;
    // a refused glyph is refused even when a slot was found for it before (browser scripts)
    if (text === this.refused) {
      this.clear();
      return null;
    }
    const sx = quantize(scaleX), sy = quantize(scaleY);
    const key = sx === 1 && sy === 1 ? text : `${text}\u0000${sx}\u0000${sy}`;
    const known = slots.get(key);
    if (known !== undefined) return known;
    const font = this.font;
    if (!font || !(sx > 0) || !(sy > 0)) return null;
    const natural = this.natural(text, bold, italic);
    const coloured = COLOUR_GLYPH.test(text);
    // Colour glyphs need their own alpha, including the transparent pixels around the emoji.
    const ctx = coloured && !MAC
      ? (this.emoji ??= new OffscreenCanvas(SCRATCH_INITIAL, SCRATCH_INITIAL).getContext("2d")!)
      : this.ctx;
    // the ink's reach each side of the glyph's origin, past its advance where the letter leans out of it
    let inkLeft = 0, inkRight = 0;
    if (overhang) {
      this.setFont(this.css(font, bold, italic), ctx);
      const ink = ctx.measureText(text);
      inkLeft = Math.max(0, Math.ceil(ink.actualBoundingBoxLeft * sx));
      inkRight = ink.actualBoundingBoxRight;
    }
    // the glyph is kept whole, wider than its cells where it is (a Nerd icon is 1em): the rows narrow it as DOM does.
    // The cells' own width is not scaled: a glyph grown to fill them needs no more room than they have
    const w = inkLeft + Math.max(1, Math.ceil(Math.max(this.advance * cells, natural * sx, inkRight * sx))), h = Math.max(1, Math.ceil(this.lineBox * sy));
    // the baseline on a whole pixel of the slot, as the row puts it on a whole pixel of the canvas
    const baseline = Math.round(this.ascent * sy);
    let placed = this.packer.place(w, h);
    while (!placed && this._height < this.size) {
      if (!this.grow()) break;
      placed = this.packer.place(w, h);
    }
    if (!placed) {
      this.clear();
      return null;
    }
    const slot: GlyphSlot = { ...placed, baseline, inkLeft, coloured };
    const scratch = ctx.canvas;
    if (w > scratch.width || h > scratch.height) {
      scratch.width = Math.max(scratch.width, w);
      scratch.height = Math.max(scratch.height, h);
      // resizing resets the 2D context state
      if (ctx === this.ctx) this.scratchFont = "";
    }
    ctx.fillStyle = "#ffffff";
    if (!coloured && this.darkInk) {
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#000000";
    } else {
      // clearRect clears opaque canvases to black and transparent ones to zero alpha.
      ctx.clearRect(0, 0, w, h);
    }
    this.setFont(this.css(font, bold, italic), ctx);
    ctx.textBaseline = "alphabetic";
    // drawn at its fitted size by the canvas, from the outline: a scaled bitmap would be blocky or blurred
    ctx.setTransform(sx, 0, 0, sy, 0, 0);
    ctx.fillText(text, inkLeft / sx, baseline / sy);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, slot.x, slot.y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, scratch);
    slots.set(key, slot);
    return slot;
  }

  private css(font: AtlasFont, bold: boolean, italic: boolean): string {
    return `${italic ? "italic " : ""}${bold ? "bold " : ""}${font.size}px ${font.family}`;
  }

  /**
   * the canvas's font, drawn as the DOM rows draw it. On macOS the page's text is `-webkit-font-smoothing: antialiased`
   * (the body rule in styles.css), which a canvas of no element cannot inherit: Chrome draws its text as the default
   * smoothing does, the stems thickened by an amount that depends on the ink's colour (dark ink on a light background
   * heaviest). Text drawn with geometric precision gets exactly the antialiased coverage there, the same for every colour
   * (xtermjs/xterm.js#3993 is the same difference). Only on macOS: the smoothing rule does nothing elsewhere, and
   * geometric precision would switch hinting off on Linux, where the DOM rows keep it
   */
  private setFont(css: string, ctx = this.ctx): void {
    if (ctx === this.ctx && css === this.scratchFont) return;
    ctx.font = css;
    if (MAC) ctx.textRendering = "geometricPrecision";
    if (ctx === this.ctx) this.scratchFont = css;
  }
}
