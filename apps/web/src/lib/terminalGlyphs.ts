/**
 * The renderer sizes every cell from the Latin font and gives each glyph the
 * difference to its cells as letter-spacing, which lands after the glyph: a narrower glyph
 * sits at the left edge of its cells. With a 1em CJK fallback beside a 0.54em Latin cell
 * (Linux) that leftover is a pixel. Apple's Menlo cell is 0.6em, though, and no font on
 * iPhone draws Hangul wider than 0.87em, so every syllable trailed a 4px gap and Korean read
 * as falling apart (kana and Han too, at 0.87em to 1em).
 *
 * So each span the renderer draws with extra spacing is adjusted after the fact:
 * - a glyph in two cells that fills less than FILL of them grows uniformly up to its scale limit
 *   so the syllable keeps its shape and adjacent lines stay apart.
 * - the glyph is centered in its cells: padding moves the text right by half the spacing
 *   left over, a negative margin takes it back after the span so the next span keeps its
 *   column, and a clip trims the trailing half so an underline stays on its own cells.
 *   All of that goes on a span inside the run's own, which keeps the cells' background and block
 *   cursor: a stretched or clipped box ends inside a device pixel, and a background painted
 *   there left a line of the pane between it and the next cell's (a light seam after every
 *   Korean word in a dark block).
 * A glyph wider than its cells is left to run over, as in a native terminal.
 *
 * The renderer also hands the browser each cell's text as written, and two kinds of text
 * draw wrong on iPhone:
 * - iOS Safari draws only the first of two stacked marks on a decomposed letter (`e` +
 *   U+0302 + U+0301, as in a Vietnamese file name from a Mac), so such text is shown composed
 *   (NFC), and decomposed Hangul with it, which then measures as the syllable it is;
 * - iOS draws a symbol that is text by default, such as ⏺ (the bullet before every Claude
 *   Code message), as a color emoji two cells wide in its one cell, so a symbol that
 *   overflows its cell is asked for its text form (U+FE0E).
 * Copy reads libghostty's rows, not the DOM, and still returns what the pane wrote.
 */

/** Spacing up to this is rounding between the font and the cell grid, not a misfit glyph. */
const MIN_SPACING_PX = 1;
/**
 * A glyph filling this much of its cells is left as drawn (a 1em CJK glyph on Linux fills
 * 93%); a narrower one is centered, and a two-cell one uniformly enlarged
 * to fill this much without horizontal distortion.
 */
const FILL = 0.86;
const MAX_SCALE = 1.08;
// Pretendard advances 0.864em inside two 0.6em JetBrains Mono cells. At 116% the
// syllable fills about 84% of the pair. Match the bundled face's syllables and jamo.
const HANGUL_ONLY = /^[\u3131-\u318e\uac00-\ud7a3]+$/u;
const MAX_HANGUL_SCALE = 1.16;
/**
 * Uniform scaling only (1.0): horizontal scaleX stretching flattens round Hangul bowls (`ㅇ`)
 * and places vertical stems on fractional pixels in DOM and WebGL2.
 */
const MAX_STRETCH = 1.0;
const VIEW_FIT_CACHE_MAX = 4096;

export interface GlyphFit {
  scale: number;
  stretch: number;
  spacing: number;
}

export function glyphFit(text: string, glyphWidth: number, cellWidth: number, cells: 1 | 2): GlyphFit | null {
  const slot = cells * cellWidth;
  if (!(slot - glyphWidth > MIN_SPACING_PX) || !(glyphWidth > 0) || glyphWidth >= FILL * slot) return null;
  const maxScale = HANGUL_ONLY.test(text) ? MAX_HANGUL_SCALE : MAX_SCALE;
  const widen = cells === 2 ? Math.min(maxScale, (FILL * slot) / glyphWidth) : 1;
  const stretch = Math.min(widen, MAX_STRETCH);
  return { scale: widen / stretch, stretch, spacing: slot - glyphWidth * widen };
}

const PRIVATE_USE = /^[\ue000-\uf8ff\u{f0000}-\u{ffffd}\u{100000}-\u{10fffd}]/u;

const QUOTES = /["']/g;
/** A family name as CSS matches it: unquoted, and without regard to case ("pretendard variable" typed in Settings draws with "Pretendard Variable"). */
const familyKey = (name: string): string => name.replace(QUOTES, "").trim().toLowerCase();
// a unicode-range as code point pairs, by the text FontFace.unicodeRange gives back
const parsedRanges = new Map<string, [number, number][]>();

function rangesOf(unicodeRange: string): [number, number][] {
  let ranges = parsedRanges.get(unicodeRange);
  if (!ranges) {
    ranges = unicodeRange.split(",").map((range): [number, number] => {
      const [low = "", high = low] = range.trim().replace(/^u\+/i, "").split("-");
      return [Number.parseInt(low.replace(/\?/g, "0"), 16), Number.parseInt(high.replace(/\?/g, "f"), 16)];
    });
    parsedRanges.set(unicodeRange, ranges);
  }
  return ranges;
}

export function coversAny(unicodeRange: string, text: string): boolean {
  const ranges = rangesOf(unicodeRange);
  for (const char of text) {
    const point = char.codePointAt(0) ?? 0;
    if (ranges.some(([low, high]) => point >= low && point <= high)) return true;
  }
  return false;
}

export interface LateFace {
  readonly family: string;
  readonly unicodeRange: string;
  readonly status: string;
  readonly loaded: Promise<unknown>;
}

type FaceCollection<Face> = Iterable<Face> & { readonly size?: number; readonly length?: number };

function sameFaces(a: readonly LateFace[], b: readonly LateFace[]): boolean {
  return a.length === b.length && a.every((face, i) => face === b[i]);
}

/** Read the browser's serialized unicode ranges once per font collection. Index small ranges by their
 * 256-code-point pages. A full Unicode face stays in one shared list instead of 4,352 pages. */
function indexFaces<Face extends LateFace>(fonts: Iterable<Face>, families: string) {
  const names = new Set(families.split(",").map(familyKey));
  const pages = new Map<number, Map<Face, string>>();
  const broad = new Map<Face, string>();
  for (const face of fonts) {
    if (!names.has(familyKey(face.family))) continue;
    const range = face.unicodeRange;
    const ranges = rangesOf(range);
    if (ranges.some(([low, high]) => (high >>> 8) - (low >>> 8) > 1)) {
      broad.set(face, range);
      continue;
    }
    for (const [low, high] of ranges) {
      for (let page = low >>> 8; page <= (high >>> 8); page++) {
        let entries = pages.get(page);
        if (!entries) pages.set(page, entries = new Map());
        entries.set(face, range);
      }
    }
  }
  return (text: string): Set<Face> => {
    const matches = new Set<Face>();
    for (const [face, range] of broad) if (coversAny(range, text)) matches.add(face);
    for (const char of text) {
      const entries = pages.get(char.codePointAt(0)! >>> 8);
      if (entries) for (const [face, range] of entries) if (coversAny(range, char)) matches.add(face);
    }
    return matches;
  };
}

export interface LateFaces {
  ask(families: string, text: string, painted?: boolean): boolean;
  stop(): void;
}

interface Relay {
  fire: (() => void) | null;
  arrivedQuietly: ((face: LateFace) => void) | null;
}

/**
 * A face that never loads holds on to the relay and its own entry alone, never a closure of the
 * terminal's (it would keep the terminal), and a stopped terminal's relay holds nothing.
 */
function whenLoaded(face: LateFace, relay: Relay, entry: { quiet: boolean }): void {
  face.loaded.then(() => entry.quiet ? relay.arrivedQuietly?.(face) : relay.fire?.(), () => undefined);
}

/**
 * Each face is followed by its own `loaded` promise and starts no load: the page loads the faces its
 * text reaches (a face behind a font that draws the character never loads), one face that fails or
 * stalls holds back none of the others, and a face that failed is not followed. A face followed only for
 * characters drawn as boxes measures nothing again when it arrives, since nothing drawn used it, but
 * xterm measured those characters with the stand-in too: the first time one is drawn from the font
 * (under the cursor), the terminal measures again then.
 */
export function followLateFaces<Face extends LateFace>(fonts: FaceCollection<Face> | undefined, frame: (callback: () => void) => void, arrived: () => void): LateFaces {
  const followed = new WeakMap<Face, { quiet: boolean }>();
  const arrivedQuietly = new Set<LateFace>();
  let index: { families: string; faces: Face[]; lookup: (text: string) => Set<Face> } | undefined;
  let checked = false;
  let waiting = false;
  let stopped = false;
  const relay: Relay = {
    fire: () => {
      if (waiting) return;
      waiting = true;
      frame(() => {
        waiting = false;
        if (stopped) return;
        arrivedQuietly.clear();
        arrived();
      });
    },
    arrivedQuietly: (face) => arrivedQuietly.add(face),
  };
  return {
    ask(families, text, painted = false) {
      if (!fonts || stopped) return false;
      let stale = false;
      const count = fonts.size ?? fonts.length;
      if (!checked || !index || index.families !== families || (count !== undefined && count !== index.faces.length)) {
        // Stylesheets can replace faces without changing the count. Check identities once per
        // synchronous draw, keeping the index across individual keystrokes and streaming writes.
        if (!checked) {
          checked = true;
          queueMicrotask(() => { checked = false; });
        }
        const faces = Array.from(fonts);
        if (!index || index.families !== families || !sameFaces(index.faces, faces)) {
          index = { families, faces, lookup: indexFaces(faces, families) };
        }
      }
      for (const face of index.lookup(text)) {
        const following = followed.get(face);
        if (following) {
          if (painted) continue;
          following.quiet = false;
          if (arrivedQuietly.delete(face)) {
            stale = true;
            relay.fire?.();
          }
          continue;
        }
        if (face.status !== "unloaded" && face.status !== "loading") continue;
        const entry = { quiet: painted };
        followed.set(face, entry);
        whenLoaded(face, relay, entry);
      }
      return stale;
    },
    stop() {
      stopped = true;
      index = undefined;
      relay.fire = null;
      relay.arrivedQuietly = null;
      arrivedQuietly.clear();
    },
  };
}

/**
 * Symbols Nerd Font Mono advances 1em, two of the app's 0.5-0.6em cells, so each icon covered the
 * cell after it (`ls` with icons, a prompt's branch symbol). Only the private use areas: an emoji wider
 * than its one cell is left to run over, as xterm's Unicode 6 widths give most emoji one cell and they
 * came out tiny.
 */
export function oversizedIcon(char: string, width: number, cellWidth: number): boolean {
  return PRIVATE_USE.test(char) && width > cellWidth + MIN_SPACING_PX;
}

export function iconScale(widths: readonly number[], cellWidth: number): number {
  return Math.min(1, ...widths.map((width) => cellWidth / width));
}

/**
 * The composition view's transform with a glyph stretch added. xterm moves a long text at the right
 * edge left by `translateX(min(0px, calc(<room>px - 100%)))`, 100% being the box's width, and a
 * browser gives that back in its own form (Chromium: `min(0px, -100% + <room>px)`): the move is
 * written again from its room with the stretched width, the stretch applying first, so the text
 * still ends at the edge.
 */
export function stretchedView(base: string, stretch: string): string {
  if (stretch === "") return base;
  if (base === "") return stretch;
  // the last length is the room, signed (Chromium writes a negative one as `-100% - 3.5px`)
  const room = base.includes("100%") ? base.match(/(?:-\s*)?[\d.]+px(?![\s\S]*px)/)?.[0].replace(/\s/g, "") : undefined;
  if (room === undefined) return `${base} ${stretch}`;
  const factor = Number(stretch.match(/^scaleX\(([\d.]+)\)$/)?.[1] ?? 1);
  return `translateX(min(0px, calc(${room} - ${+(100 * factor).toFixed(4)}%))) ${stretch}`;
}

export interface ViewFont { readonly family: string; readonly size: number; readonly weight?: string | number | undefined }

/**
 * An IME's pending text is not a row: it is drawn in a box of its own over the cursor (the composition view), in the plain
 * font size. A Hangul syllable the rows enlarge (renderer.ts fits a wide glyph to its two cells) stayed the font's narrow
 * glyph there, so the syllable being typed looked smaller than every syllable before it until it was committed. The box
 * gets the fit its row will give it: its first glyph takes two cells when it is wider than one, as libghostty lays it out.
 * Returns the undo.
 */
export function fitCompositionView(view: HTMLElement, cellWidth: () => number, font: () => ViewFont): () => void {
  const measure = document.createElement("canvas").getContext("2d");
  if (!measure) return () => {};
  const fits = new Map<string, GlyphFit | null>();
  const faces = followLateFaces(document.fonts as FontFaceSet | undefined, (callback) => { requestAnimationFrame(callback); }, () => {
    fits.clear();
    if (view.classList.contains("active")) fit();
  });
  const probe = document.createElement("span").style;
  // the input layer's own transform of the box (a long text at the right edge is moved left to show its end), which
  // the stretch is added to, and the transform written here last
  let base = "";
  let written = "";
  const fit = (): void => {
    const { family, size: fontSize, weight = "normal" } = font();
    const cell = cellWidth();
    let size = `${fontSize}px`;
    let spacing = "";
    let padding = "";
    let stretch = "";
    if (view.classList.contains("active") && cell > 0) {
      const text = view.textContent ?? "";
      const first = String.fromCodePoint(text.codePointAt(0) ?? 0x20);
      // One font size covers the entire preedit. A Latin suffix changes the scale
      // limit even when the first syllable and its measured width stay the same.
      const key = `${first}\u0000${HANGUL_ONLY.test(text)}\u0000${weight}\u0000${fontSize}\u0000${family}\u0000${cell}\u0000${globalThis.devicePixelRatio ?? 1}`;
      let found = fits.get(key);
      if (found === undefined) {
        faces.ask(family, first);
        measure.font = `${weight} ${fontSize}px ${family}`;
        const glyphWidth = measure.measureText(first).width;
        const cells = glyphWidth > cell + MIN_SPACING_PX ? 2 : 1;
        found = glyphFit(text, glyphWidth, cell, cells);
        if (fits.size >= VIEW_FIT_CACHE_MAX) fits.clear();
        fits.set(key, found);
      }
      if (found) {
        size = `${fontSize * found.scale}px`;
        spacing = `${found.spacing / found.stretch}px`;
        padding = `${found.spacing / found.stretch / 2}px`;
        if (found.stretch !== 1) stretch = `scaleX(${found.stretch})`;
      }
    }
    // each write is a mutation the observer sees again: only what differs is written, compared as the browser stores it
    if (view.style.transform !== written) base = view.style.transform;
    probe.transform = stretchedView(base, stretch);
    if (stretch !== "" && probe.transform === "") {
      probe.transform = base;
      stretch = "";
      spacing = padding = "";
    }
    probe.fontSize = size;
    probe.letterSpacing = spacing;
    probe.paddingLeft = padding;
    if (view.style.fontSize !== probe.fontSize) view.style.fontSize = probe.fontSize;
    if (view.style.transform !== probe.transform) view.style.transform = probe.transform;
    written = view.style.transform;
    const origin = stretch === "" ? "" : "0 0";
    if (view.style.transformOrigin !== origin) view.style.transformOrigin = origin;
    if (view.style.letterSpacing !== probe.letterSpacing) view.style.letterSpacing = probe.letterSpacing;
    if (view.style.paddingLeft !== probe.paddingLeft) view.style.paddingLeft = probe.paddingLeft;
  };
  const observer = new MutationObserver(fit);
  observer.observe(view, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["style", "class"] });
  return () => {
    observer.disconnect();
    faces.stop();
  };
}
