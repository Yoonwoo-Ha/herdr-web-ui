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
  readonly weight?: string | number | undefined;
  readonly weightBold?: string | number | undefined;
}

/** Builds the Canvas 2D font declaration for `font` at the requested bold/italic state. */
export function atlasFontCss(font: Omit<AtlasFont, "darkInk">, bold: boolean, italic: boolean): string {
  const raw = bold ? font.weightBold : font.weight;
  const weight = raw !== undefined ? String(raw) : bold ? "bold" : "normal";
  const weightPart = weight === "normal" ? "" : `${weight} `;
  return `${italic ? "italic " : ""}${weightPart}${font.size}px ${font.family}`;
}

// Straight box-drawing arms packed as (up << 6) | (right << 4) | (down << 2) | left where 0=none, 1=light, 2=heavy, 3=double.
const packArms = (u: number, r: number, d: number, l: number): number => (u << 6) | (r << 4) | (d << 2) | l;
const BOX_ARMS = new Map<number, number>([
  [0x2500, packArms(0, 1, 0, 1)], [0x2501, packArms(0, 2, 0, 2)], [0x2502, packArms(1, 0, 1, 0)], [0x2503, packArms(2, 0, 2, 0)],
  [0x250c, packArms(0, 1, 1, 0)], [0x250d, packArms(0, 2, 1, 0)], [0x250e, packArms(0, 1, 2, 0)], [0x250f, packArms(0, 2, 2, 0)],
  [0x2510, packArms(0, 0, 1, 1)], [0x2511, packArms(0, 0, 1, 2)], [0x2512, packArms(0, 0, 2, 1)], [0x2513, packArms(0, 0, 2, 2)],
  [0x2514, packArms(1, 1, 0, 0)], [0x2515, packArms(1, 2, 0, 0)], [0x2516, packArms(2, 1, 0, 0)], [0x2517, packArms(2, 2, 0, 0)],
  [0x2518, packArms(1, 0, 0, 1)], [0x2519, packArms(1, 0, 0, 2)], [0x251a, packArms(2, 0, 0, 1)], [0x251b, packArms(2, 0, 0, 2)],
  [0x251c, packArms(1, 1, 1, 0)], [0x251d, packArms(1, 2, 1, 0)], [0x251e, packArms(2, 1, 1, 0)], [0x251f, packArms(1, 1, 2, 0)],
  [0x2520, packArms(2, 1, 2, 0)], [0x2521, packArms(2, 2, 1, 0)], [0x2522, packArms(1, 2, 2, 0)], [0x2523, packArms(2, 2, 2, 0)],
  [0x2524, packArms(1, 0, 1, 1)], [0x2525, packArms(1, 0, 1, 2)], [0x2526, packArms(2, 0, 1, 1)], [0x2527, packArms(1, 0, 2, 1)],
  [0x2528, packArms(2, 0, 2, 1)], [0x2529, packArms(2, 0, 1, 2)], [0x252a, packArms(1, 0, 2, 2)], [0x252b, packArms(2, 0, 2, 2)],
  [0x252c, packArms(0, 1, 1, 1)], [0x252d, packArms(0, 1, 1, 2)], [0x252e, packArms(0, 2, 1, 1)], [0x252f, packArms(0, 2, 1, 2)],
  [0x2530, packArms(0, 1, 2, 1)], [0x2531, packArms(0, 1, 2, 2)], [0x2532, packArms(0, 2, 2, 1)], [0x2533, packArms(0, 2, 2, 2)],
  [0x2534, packArms(1, 1, 0, 1)], [0x2535, packArms(1, 1, 0, 2)], [0x2536, packArms(1, 2, 0, 1)], [0x2537, packArms(1, 2, 0, 2)],
  [0x2538, packArms(2, 1, 0, 1)], [0x2539, packArms(2, 1, 0, 2)], [0x253a, packArms(2, 2, 0, 1)], [0x253b, packArms(2, 2, 0, 2)],
  [0x253c, packArms(1, 1, 1, 1)], [0x253d, packArms(1, 1, 1, 2)], [0x253e, packArms(1, 2, 1, 1)], [0x253f, packArms(1, 2, 1, 2)],
  [0x2540, packArms(2, 1, 1, 1)], [0x2541, packArms(1, 1, 2, 1)], [0x2542, packArms(2, 1, 2, 1)], [0x2543, packArms(2, 1, 1, 2)],
  [0x2544, packArms(2, 2, 1, 1)], [0x2545, packArms(1, 1, 2, 2)], [0x2546, packArms(1, 2, 2, 1)], [0x2547, packArms(2, 2, 1, 2)],
  [0x2548, packArms(1, 2, 2, 2)], [0x2549, packArms(2, 1, 2, 2)], [0x254a, packArms(2, 2, 2, 1)], [0x254b, packArms(2, 2, 2, 2)],
  [0x2550, packArms(0, 3, 0, 3)], [0x2551, packArms(3, 0, 3, 0)], [0x2552, packArms(0, 3, 1, 0)], [0x2553, packArms(0, 1, 3, 0)],
  [0x2554, packArms(0, 3, 3, 0)], [0x2555, packArms(0, 0, 1, 3)], [0x2556, packArms(0, 0, 3, 1)], [0x2557, packArms(0, 0, 3, 3)],
  [0x2558, packArms(1, 3, 0, 0)], [0x2559, packArms(3, 1, 0, 0)], [0x255a, packArms(3, 3, 0, 0)], [0x255b, packArms(1, 0, 0, 3)],
  [0x255c, packArms(3, 0, 0, 1)], [0x255d, packArms(3, 0, 0, 3)], [0x255e, packArms(1, 3, 1, 0)], [0x255f, packArms(3, 1, 3, 0)],
  [0x2560, packArms(3, 3, 3, 0)], [0x2561, packArms(1, 0, 1, 3)], [0x2562, packArms(3, 0, 3, 1)], [0x2563, packArms(3, 0, 3, 3)],
  [0x2564, packArms(0, 3, 1, 3)], [0x2565, packArms(0, 1, 3, 1)], [0x2566, packArms(0, 3, 3, 3)], [0x2567, packArms(1, 3, 0, 3)],
  [0x2568, packArms(3, 1, 0, 1)], [0x2569, packArms(3, 3, 0, 3)], [0x256a, packArms(1, 3, 1, 3)], [0x256b, packArms(3, 1, 3, 1)],
  [0x256c, packArms(3, 3, 3, 3)],
  [0x2574, packArms(0, 0, 0, 1)], [0x2575, packArms(1, 0, 0, 0)], [0x2576, packArms(0, 1, 0, 0)], [0x2577, packArms(0, 0, 1, 0)],
  [0x2578, packArms(0, 0, 0, 2)], [0x2579, packArms(2, 0, 0, 0)], [0x257a, packArms(0, 2, 0, 0)], [0x257b, packArms(0, 0, 2, 0)],
  [0x257c, packArms(0, 2, 0, 1)], [0x257d, packArms(1, 0, 2, 0)], [0x257e, packArms(0, 1, 0, 2)], [0x257f, packArms(2, 0, 1, 0)],
]);
// Quadrant bitmask for U+2596..U+259F: bit0=UL, bit1=UR, bit2=LL, bit3=LR.
const QUADRANTS = [4, 8, 1, 13, 9, 7, 11, 2, 6, 14] as const;

/** Whether `text` is drawn procedurally at exact cell device pixels so box lines and blocks stay crisp and gap-free at any lineHeight. */
export function isProceduralBoxGlyph(text: string): boolean {
  if (text.length !== 1) return false;
  const cp = text.charCodeAt(0);
  if ((cp >= 0x2580 && cp <= 0x259f) || cp === 0xe0b0 || cp === 0xe0b2) return true;
  return (cp >= 0x256d && cp <= 0x2570) || BOX_ARMS.has(cp);
}

/** Rasterizes a procedural box-drawing or block element with the current mask ink filling `(0, 0, w, h)` in device pixels. */
export function drawBoxGlyph(
  ctx: Pick<OffscreenCanvasRenderingContext2D, "fillStyle" | "strokeStyle" | "lineWidth" | "lineCap" | "fillRect" | "beginPath" | "moveTo" | "arcTo" | "lineTo" | "stroke" | "fill">,
  text: string,
  w: number,
  h: number,
  dpr: number,
): boolean {
  if (text.length !== 1 || w < 1 || h < 1) return false;
  const cp = text.charCodeAt(0);
  // Solid Powerline dividers span the full cell, including any extra line spacing.
  if (cp === 0xe0b0 || cp === 0xe0b2) {
    const base = cp === 0xe0b0 ? 0 : w;
    ctx.beginPath();
    ctx.moveTo(base, 0);
    ctx.lineTo(w - base, h / 2);
    ctx.lineTo(base, h);
    ctx.fill();
    return true;
  }
  if (cp >= 0x2580 && cp <= 0x259f) {
    const mx = Math.floor(w / 2), my = Math.floor(h / 2);
    if (cp === 0x2588) { ctx.fillRect(0, 0, w, h); return true; }
    if (cp === 0x2580) { ctx.fillRect(0, 0, w, my); return true; }
    if (cp >= 0x2581 && cp <= 0x2587) {
      const bh = cp === 0x2584 ? h - my : Math.max(1, Math.round((h * (cp - 0x2580)) / 8));
      ctx.fillRect(0, h - bh, w, bh);
      return true;
    }
    if (cp >= 0x2589 && cp <= 0x258f) {
      const bw = cp === 0x258c ? mx : Math.max(1, Math.round((w * (8 - (cp - 0x2588))) / 8));
      ctx.fillRect(0, 0, bw, h);
      return true;
    }
    if (cp === 0x2590) {
      ctx.fillRect(mx, 0, w - mx, h);
      return true;
    }
    if (cp === 0x2594) { ctx.fillRect(0, 0, w, Math.max(1, Math.round(h / 8))); return true; }
    if (cp === 0x2595) {
      const bw = Math.max(1, Math.round(w / 8));
      ctx.fillRect(w - bw, 0, bw, h);
      return true;
    }
    if (cp >= 0x2591 && cp <= 0x2593) {
      const step = Math.max(1, Math.round(dpr));
      for (let py = 0, iy = 0; py < h; py += step, iy++) {
        for (let px = 0, ix = 0; px < w; px += step, ix++) {
          const on = cp === 0x2591 ? (ix & 1) === 0 && (iy & 1) === 0
            : cp === 0x2592 ? ((ix + iy) & 1) === 0
            : !((ix & 1) === 1 && (iy & 1) === 1);
          if (on) ctx.fillRect(px, py, Math.min(step, w - px), Math.min(step, h - py));
        }
      }
      return true;
    }
    const mask = QUADRANTS[cp - 0x2596]!;
    if (mask & 1) ctx.fillRect(0, 0, mx, my);
    if (mask & 2) ctx.fillRect(mx, 0, w - mx, my);
    if (mask & 4) ctx.fillRect(0, my, mx, h - my);
    if (mask & 8) ctx.fillRect(mx, my, w - mx, h - my);
    return true;
  }

  const t = Math.max(1, Math.round(dpr));
  const cx = Math.floor((w - t) / 2);
  const cy = Math.floor((h - t) / 2);
  if (cp >= 0x256d && cp <= 0x2570) {
    const midX = cx + t / 2, midY = cy + t / 2;
    const r = Math.min(cx, cy, Math.max(2 * t, Math.round(Math.min(w, h) * 0.45)));
    ctx.strokeStyle = ctx.fillStyle;
    ctx.lineWidth = t;
    ctx.lineCap = "butt";
    ctx.beginPath();
    if (cp === 0x256d) { ctx.moveTo(midX, h); ctx.arcTo(midX, midY, w, midY, r); ctx.lineTo(w, midY); }
    else if (cp === 0x256e) { ctx.moveTo(midX, h); ctx.arcTo(midX, midY, 0, midY, r); ctx.lineTo(0, midY); }
    else if (cp === 0x256f) { ctx.moveTo(midX, 0); ctx.arcTo(midX, midY, 0, midY, r); ctx.lineTo(0, midY); }
    else { ctx.moveTo(midX, 0); ctx.arcTo(midX, midY, w, midY, r); ctx.lineTo(w, midY); }
    ctx.stroke();
    return true;
  }

  const arms = BOX_ARMS.get(cp);
  if (arms === undefined) return false;
  const up = (arms >> 6) & 3, right = (arms >> 4) & 3, down = (arms >> 2) & 3, left = arms & 3;
  const ht = t * 2;
  const hcx = Math.max(0, Math.floor((w - ht) / 2));
  const hcy = Math.max(0, Math.floor((h - ht) / 2));
  const vx0 = Math.max(0, cx - t), vx1 = Math.min(w - t, cx + t);
  const hy0 = Math.max(0, cy - t), hy1 = Math.min(h - t, cy + t);
  const vMin = up === 3 || down === 3 ? vx0 : up === 2 || down === 2 ? hcx : cx;
  const vMax = up === 3 || down === 3 ? vx1 + t : up === 2 || down === 2 ? hcx + ht : cx + t;
  const hMin = left === 3 || right === 3 ? hy0 : left === 2 || right === 2 ? hcy : cy;
  const hMax = left === 3 || right === 3 ? hy1 + t : left === 2 || right === 2 ? hcy + ht : cy + t;

  if (up === 1 || up === 2) ctx.fillRect(up === 2 ? hcx : cx, 0, up === 2 ? ht : t, hMax);
  if (down === 1 || down === 2) ctx.fillRect(down === 2 ? hcx : cx, hMin, down === 2 ? ht : t, h - hMin);
  if (left === 1 || left === 2) ctx.fillRect(0, left === 2 ? hcy : cy, vMax, left === 2 ? ht : t);
  if (right === 1 || right === 2) ctx.fillRect(vMin, right === 2 ? hcy : cy, w - vMin, right === 2 ? ht : t);

  if (up === 3) {
    const endL = left === 3 ? hy0 + t : down === 3 ? h : right === 3 ? hy1 + t : cy + t;
    const endR = right === 3 ? hy0 + t : down === 3 ? h : left === 3 ? hy1 + t : cy + t;
    ctx.fillRect(vx0, 0, t, endL);
    ctx.fillRect(vx1, 0, t, endR);
  }
  if (down === 3) {
    const startL = left === 3 ? hy1 : up === 3 ? 0 : right === 3 ? hy0 : cy;
    const startR = right === 3 ? hy1 : up === 3 ? 0 : left === 3 ? hy0 : cy;
    ctx.fillRect(vx0, startL, t, h - startL);
    ctx.fillRect(vx1, startR, t, h - startR);
  }
  if (left === 3) {
    const endT = up === 3 ? vx0 + t : right === 3 ? w : down === 3 ? vx1 + t : cx + t;
    const endB = down === 3 ? vx0 + t : right === 3 ? w : up === 3 ? vx1 + t : cx + t;
    ctx.fillRect(0, hy0, endT, t);
    ctx.fillRect(0, hy1, endB, t);
  }
  if (right === 3) {
    const startT = up === 3 ? vx1 : left === 3 ? 0 : down === 3 ? vx0 : cx;
    const startB = down === 3 ? vx1 : left === 3 ? 0 : up === 3 ? vx0 : cx;
    ctx.fillRect(startT, hy0, w - startT, t);
    ctx.fillRect(startB, hy1, w - startB, t);
  }
  return true;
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
  /** procedural full-cell box-drawing and block-element slots, keyed by glyph, device width, height and stroke */
  private readonly boxSlots = new Map<string, GlyphSlot>();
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
    const weight = font.weight !== undefined ? String(font.weight) : "normal";
    const weightBold = font.weightBold !== undefined ? String(font.weightBold) : "bold";
    const key = `${font.family}|${font.size}|${weight}|${weightBold}|${font.darkInk}`;
    if (key === this.fontKey) return;
    this.fontKey = key;
    this.font = { ...font, weight, weightBold };
    this.setFont(atlasFontCss(this.font, false, false));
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
    this.boxSlots.clear();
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
    const placed = this.prepareSlot(w, h, ctx);
    if (!placed) return null;
    const slot: GlyphSlot = { ...placed, baseline, inkLeft, coloured };
    this.setFont(this.css(font, bold, italic), ctx);
    ctx.textBaseline = "alphabetic";
    // drawn at its fitted size by the canvas, from the outline: a scaled bitmap would be blocky or blurred
    ctx.setTransform(sx, 0, 0, sy, 0, 0);
    ctx.fillText(text, inkLeft / sx, baseline / sy);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.upload(slot, ctx);
    slots.set(key, slot);
    return slot;
  }

  /**
   * Procedural full-cell slot for box-drawing and block elements (`isProceduralBoxGlyph`): drawn directly at exact
   * cell device pixels (`w` x `h`) so vertical lines and block elements never leave row or column gaps at any lineHeight.
   */
  boxGlyph(text: string, w: number, h: number, dpr: number): GlyphSlot | null {
    if (text === this.refused) {
      this.clear();
      return null;
    }
    if (w < 1 || h < 1 || !isProceduralBoxGlyph(text)) return null;
    const stroke = Math.max(1, Math.round(dpr));
    const key = `${text}\u0000${w}\u0000${h}\u0000${stroke}`;
    const known = this.boxSlots.get(key);
    if (known !== undefined) return known;
    const placed = this.prepareSlot(w, h);
    if (!placed) return null;
    drawBoxGlyph(this.ctx, text, w, h, dpr);
    this.upload(placed);
    const slot: GlyphSlot = { ...placed, baseline: 0, inkLeft: 0, coloured: false };
    this.boxSlots.set(key, slot);
    return slot;
  }

  // Box art and text share the growing atlas and scratch canvas. Resizing the canvas
  // for each block would also reset the font before measuring the next text glyph.
  private prepareSlot(w: number, h: number, ctx = this.ctx): Slot | null {
    let placed = this.packer.place(w, h);
    while (!placed && this._height < this.size) {
      if (!this.grow()) break;
      placed = this.packer.place(w, h);
    }
    if (!placed) {
      this.clear();
      return null;
    }
    const scratch = ctx.canvas;
    if (w > scratch.width || h > scratch.height) {
      scratch.width = Math.max(scratch.width, w);
      scratch.height = Math.max(scratch.height, h);
      // resizing resets the 2D context state
      if (ctx === this.ctx) this.scratchFont = "";
    }
    ctx.fillStyle = "#ffffff";
    if (ctx === this.ctx && this.darkInk) {
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#000000";
    } else {
      // clearRect clears opaque canvases to black and transparent ones to zero alpha.
      ctx.clearRect(0, 0, w, h);
    }
    return placed;
  }

  private upload(slot: Slot, ctx = this.ctx): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, slot.x, slot.y, slot.w, slot.h, gl.RGBA, gl.UNSIGNED_BYTE, ctx.canvas);
  }

  private css(font: AtlasFont, bold: boolean, italic: boolean): string {
    return atlasFontCss(font, bold, italic);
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
