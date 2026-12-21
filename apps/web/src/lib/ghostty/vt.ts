/**
 * The browser's loader for the libghostty-vt wrapper core (packages/ghostty-wasm/engine.ts): it fetches and compiles
 * packages/ghostty-wasm/ghostty-vt.wasm once (MIT; built by scripts/ghostty-vt/build.sh with the Kitty graphics
 * protocol turned on), seats terminals on instances of it through the engine pool (at most 8 on one, so a trap stops no
 * more), and adds the browser's choices: graphemes laid out in xterm's cells, Kitty images kept, the theme's 256-colour
 * palette and pictures as ImageData.
 */
import type { ParserHooks } from "./hooks.ts";
import { EnginePool, type EngineLease } from "../../../../../packages/ghostty-wasm/pool.ts";
import { GhosttyEngine } from "../../../../../packages/ghostty-wasm/engine.ts";
import { GhosttyModule } from "../../../../../packages/ghostty-wasm/module.ts";
import type {
  EngineCell,
  EngineEvents,
  EngineHistory,
  EngineModes,
  EngineRowText,
  GhosttyCursor,
  GhosttyImage,
  GhosttyRun,
  GhosttyRunCell,
  Rgb,
  ScreenPoint,
  ScreenRange,
  WrittenColor,
} from "../../../../../packages/ghostty-wasm/types.ts";

export {
  STYLE_BOLD,
  STYLE_FAINT,
  STYLE_INVERSE,
  STYLE_INVISIBLE,
  STYLE_ITALIC,
  STYLE_OVERLINE,
  STYLE_STRIKE,
  STYLE_UNDERLINE_MASK,
  type EngineCell,
  type EngineRowText,
  type GhosttyCursor,
  type GhosttyImage,
  type GhosttyRun,
} from "../../../../../packages/ghostty-wasm/types.ts";

export interface GhosttyColors { foreground: string; background: string; cursor: string; ansi: readonly string[] }

/** DEC private mode 2027 as ghostty_mode_new(2027, false) encodes it */
const MODE_GRAPHEME_CLUSTER = 2027;
/** DEC private mode 40, which lets a program switch the grid to 132 columns (DECCOLM, mode 3) */
const MODE_ALLOW_DECCOLM = 40;
const CSI_GROUND = 0, CSI_ESC = 1, CSI_BRACKET = 2, CSI_PRIVATE = 3, CSI_OTHER = 4, CSI_STRING = 5;
/**
 * Whether a code point joins the emoji before it into one cell: ZWJ, the emoji- and text-presentation
 * selectors, skin tones, the keycap mark, tags (subdivision flags) and regional indicators (country flags).
 */
const joinsEmoji = (codepoint: number): boolean =>
  codepoint === 0x200d || codepoint === 0xfe0f || codepoint === 0xfe0e || codepoint === 0x20e3
  || (codepoint >= 0x1f3fb && codepoint <= 0x1f3ff) || (codepoint >= 0xe0020 && codepoint <= 0xe007f)
  || (codepoint >= 0x1f1e6 && codepoint <= 0x1f1ff);
const PICTOGRAPHIC = /\p{Extended_Pictographic}/u;
/** decoded pictures one terminal keeps; every terminal on the page shares the module's one memory */
const IMAGE_STORAGE_BYTES = 64n * 1024n * 1024n;

let compiled: Promise<WebAssembly.Module> | null = null;
/** the hidden engine textCells measures with, on an instance of its own so it never keeps a trapped one alive */
let widthProbe: GhosttyVt | null = null;
let probing: Promise<void> | null = null;

const UTF8_LOG = new TextDecoder();

/** Only an exact bare `application/wasm` MIME type is valid for `WebAssembly.compileStreaming`. */
export function canStreamWasmResponse(response: Pick<Response, "headers">): boolean {
  return (response.headers.get("content-type") ?? "").trim().toLowerCase() === "application/wasm";
}

/** fetches and compiles the engine once a page: a terminal restarting after a trap fetches nothing */
export function preloadGhostty(): Promise<WebAssembly.Module> {
  compiled ??= (async () => {
    const wasmUrl = new URL("../../../../../packages/ghostty-wasm/ghostty-vt.wasm", import.meta.url);
    const response = await fetch(wasmUrl);
    if (!response.ok) throw new Error(`ghostty-vt: ${wasmUrl.href} answered ${response.status}`);
    // Stream-compile when served with bare application/wasm (overlaps download & compilation and avoids an extra 1.1 MB copy);
    // fall back to arrayBuffer when a proxy or relay worker omits or parameterizes the wasm MIME type.
    if (typeof WebAssembly.compileStreaming === "function" && canStreamWasmResponse(response)) return WebAssembly.compileStreaming(response);
    return WebAssembly.compile(await response.arrayBuffer());
  })();
  compiled.catch(() => { compiled = null; });
  return compiled;
}

async function instantiate(): Promise<GhosttyModule> {
  let memory: WebAssembly.Memory | null = null;
  const env = {
    log: (ptr: number, len: number) => {
      if (memory) console.debug("[ghostty-vt]", UTF8_LOG.decode(new Uint8Array(memory.buffer, ptr, len)));
    },
  };
  const module = new GhosttyModule(await WebAssembly.instantiate(await preloadGhostty(), { env }));
  memory = module.exports.memory;
  return module;
}

const pool = new EnginePool<GhosttyModule>({ instantiate, bytes: (module) => module.exports.memory.buffer.byteLength });

/** the pool's instances, for the bench and the tests: seats taken, alone, bytes, lost */
export const enginePoolStats = (): ReturnType<typeof pool.stats> => pool.stats();



const HEX_BYTE = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
const rgbHex = (c: Rgb): string => `#${HEX_BYTE[c[0]]!}${HEX_BYTE[c[1]]!}${HEX_BYTE[c[2]]!}`;

export function rgb(color: string): [number, number, number] | null {
  const hex = /^#([0-9a-f]{6})/i.exec(color.trim())?.[1];
  if (!hex) return null;
  const value = Number.parseInt(hex, 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

export class GhosttyVt {
  cols: number;
  rows: number;
  /** the rows of history shown: none while the terminal keeps no history (herdr's TUI keeps it), else every row kept */
  scrollback = 0;
  private readonly engine: GhosttyEngine;
  private readonly encoder = new TextEncoder();
  private csi = CSI_GROUND;
  private param = 0;
  private sawGraphemeMode = false;
  private sawDeccolmAllow = false;
  private afterZwj = false;
  private broken = true;
  private readonly lease: EngineLease<GhosttyModule> | null;

  private constructor(module: GhosttyModule, cols: number, rows: number, events?: EngineEvents, lease: EngineLease<GhosttyModule> | null = null) {
    this.cols = cols;
    this.rows = rows;
    this.lease = lease;
    // no history until the terminal says how much it keeps (setScrollback)
    this.engine = new GhosttyEngine(module, cols, rows, { widths: "xterm", images: IMAGE_STORAGE_BYTES, scrollbackBytes: 0, ...(events ? { events } : {}) });
  }

  /**
   * `events`: a terminal libghostty alone parses (terminal.ts) hears its replies to the program and its holds.
   * `alone`: the terminal whose own output trapped an instance starts again on an instance no other terminal joins.
   */
  static async create(cols: number, rows: number, events?: EngineEvents, { alone = false }: { alone?: boolean } = {}): Promise<GhosttyVt> {
    for (let attempt = 0; ; attempt++) {
      const lease = await pool.acquire({ alone });
      // another terminal trapped the instance between the seat and this engine: this one is not to blame, so once more
      if (lease.module.trap && attempt === 0) {
        lease.release();
        continue;
      }
      try {
        const vt = new GhosttyVt(lease.module, cols, rows, events, lease);
        GhosttyVt.seatProbe();
        return vt;
      } catch (error) {
        // a trap in this engine's own making is this terminal's: it goes up, and the terminal starts again alone. One in the
        // constructor's own rollback is not recorded by the engine, so it is marked here before the seat goes back
        if (error instanceof WebAssembly.RuntimeError) lease.module.trapped(error);
        lease.release();
        throw error;
      }
    }
  }

  /** Measure printable text with the same layout as a pane, without starting a WASM load. */
  static textCells(text: string): number | null {
    const probe = widthProbe;
    if (!probe) {
      if (compiled) GhosttyVt.seatProbe();
      return null;
    }
    try {
      const printable = text.replace(/[\x00-\x1f\x7f-\x9f]/g, "");
      // Leave the cursor a spare column even if every code unit takes two cells.
      const cols = Math.min(0xffff, Math.max(2000, printable.length * 2 + 1));
      probe.reset();
      if (probe.cols !== cols) probe.resize(cols, 1, 8, 16);
      probe.write(printable);
      return probe.screenCursor().x;
    } catch {
      // the probe's engine has no trap bookkeeping: a failed measure gives its seat back and a fresh probe is seated
      GhosttyVt.dropProbe(probe);
      GhosttyVt.seatProbe();
      return null;
    }
  }

  /** resolves once the width probe is seated (or failed to be): textCells answers null until then */
  static widthsReady(): Promise<void> {
    return probing ?? Promise.resolve();
  }

  /** takes the width probe's alone seat once a terminal has loaded the engine, and again after its instance was lost */
  private static seatProbe(): void {
    if (widthProbe || probing) return;
    probing = pool.acquire({ alone: true }).then((lease) => {
      try {
        const probe = new GhosttyVt(lease.module, 2000, 1, undefined, lease);
        widthProbe = probe;
        lease.onLost(() => {
          GhosttyVt.dropProbe(probe);
          GhosttyVt.seatProbe();
        });
      } catch {
        lease.release();
      }
    }, () => {}).finally(() => { probing = null; });
  }

  private static dropProbe(probe: GhosttyVt): void {
    if (widthProbe !== probe) return;
    widthProbe = null;
    try { probe.dispose(); } catch { /* a probe on a trapped instance has nothing left to free */ }
  }

  /** told once when another engine on this one's instance trapped it: this engine draws no more and must be replaced */
  onLost(listener: (trap: unknown) => void): void {
    this.lease?.onLost(listener);
  }

  /** the trap that broke this engine's instance, by this engine's call or another's, or null */
  get trap(): WebAssembly.RuntimeError | null {
    return this.lease?.module.trap ?? null;
  }

  /** whether the trap that broke this engine's instance was this engine's own call, wherever it was made from */
  get trappedHere(): boolean {
    return this.lease !== null && this.lease.module.trappedBy === this.engine;
  }

  modes(): EngineModes {
    return this.engine.modes();
  }

  syncOutput(): boolean {
    return this.engine.syncOutput();
  }

  /** the program has bracketed paste on (DEC 2004) now */
  bracketedPaste(): boolean {
    return this.engine.bracketedPaste();
  }

  /** the program shows the cursor (DECTCEM) now; cursor() tells what the last frame drew */
  cursorShown(): boolean {
    return this.engine.cursorShown();
  }

  mouseMode(): EngineModes["mouse"] {
    return this.engine.mouseMode();
  }

  /** ends a synchronized update the program left open: the next frame shows what it wrote since */
  releaseHold(): void {
    this.engine.releaseHold();
  }

  /** Complete, unhooked ASCII runs need neither UTF-8 conversion nor the emoji and private-mode scanner. */
  tryWriteAscii(bytes: Uint8Array, hooks: ParserHooks): boolean {
    if (this.csi !== CSI_GROUND) return false;
    const words = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    let at = 0;
    for (; at + 4 <= bytes.length; at += 4) {
      if (words.getUint32(at) & 0x80808080) return false;
    }
    for (; at < bytes.length; at++) if (bytes[at]! >= 0x80) return false;

    let lastCsiEnd = 0;
    for (let esc = bytes.indexOf(0x1b); esc >= 0; esc = bytes.indexOf(0x1b, lastCsiEnd)) {
      if (bytes[esc + 1] !== 0x5b) return false;
      let p = esc + 2;
      while (p < bytes.length && bytes[p]! >= 0x30 && bytes[p]! <= 0x3b) p++;
      if (p === bytes.length || bytes[p]! < 0x40 || bytes[p]! > 0x7e || hooks.hasPlainCsiFinal(bytes[p]!)) return false;
      lastCsiEnd = p + 1;
    }
    if (lastCsiEnd > 0) this.broken = true;
    for (let i = bytes.length - 1; i >= lastCsiEnd; i--) {
      if (bytes[i]! < 0x20) continue;
      this.afterZwj = false;
      this.broken = false;
      break;
    }
    this.engine.write(bytes);
    return true;
  }

  write(data: string | Uint8Array): void {
    const bytes = typeof data === "string" ? this.encoder.encode(data) : data;
    if (bytes.length === 0) return;
    // herdr and herdr-core give an emoji sequence (ZWJ family, skin tone, flag, keycap,
    // an emoji-presentation selector) one two-column cell, an emoji with a text form and the
    // text-presentation selector (\u26bd\ufe0e) one one-column cell, and otherwise lay out as libghostty
    // does with grapheme clustering (mode 2027) off: clustering also joins spacing marks and Indic
    // conjuncts that they keep apart. So mode 2027 stays off, and each code point that joins an emoji
    // (joinsEmoji, or a pictograph right after a ZWJ) is printed with it on. A program's own 2027 on
    // (CSI ? ... 2027 ... h, or r restoring it), which xterm ignores, is turned off again right after;
    // the sequence may span writes.
    let start = 0;
    const flush = (end: number): void => {
      if (end > start) this.engine.write(bytes.subarray(start, end));
      start = end;
    };
    for (let at = 0; at < bytes.length; at++) {
      const byte = bytes[at]!;
      if (byte === 0x1b) { this.csi = CSI_ESC; this.broken = true; continue; }
      if (this.csi === CSI_GROUND) {
        if (byte < 0x20) continue;
        if (byte < 0x80) {
          this.afterZwj = false;
          this.broken = false;
          // Fast-skip contiguous printable ASCII bytes without re-entering state dispatch.
          while (at + 1 < bytes.length) {
            const next = bytes[at + 1]!;
            if (next < 0x20 || next >= 0x80) break;
            at++;
          }
          continue;
        }
        if (byte < 0xc0) continue;
        if (byte < 0xe0 || byte >= 0xf8) { this.afterZwj = false; this.broken = false; continue; }
        const length = byte >= 0xf0 ? 4 : 3;
        if (at + length > bytes.length) continue;
        const codepoint = length === 3
          ? ((byte & 0x0f) << 12) | ((bytes[at + 1]! & 0x3f) << 6) | (bytes[at + 2]! & 0x3f)
          : ((byte & 0x07) << 18) | ((bytes[at + 1]! & 0x3f) << 12) | ((bytes[at + 2]! & 0x3f) << 6) | (bytes[at + 3]! & 0x3f);
        // xterm starts a new cell after an escape sequence, so nothing joins across one
        const joins = !this.broken && (joinsEmoji(codepoint) || (this.afterZwj && codepoint <= 0x10ffff && PICTOGRAPHIC.test(String.fromCodePoint(codepoint))));
        if (joins) {
          flush(at);
          this.setGraphemeClusters(true);
          flush(at + length);
          this.setGraphemeClusters(false);
        }
        this.afterZwj = codepoint === 0x200d && !this.broken;
        this.broken = false;
        at += length - 1;
        continue;
      }
      // an OSC, DCS or APC (a title, a Kitty picture) prints nothing up to its BEL or ST (ESC \)
      if (this.csi === CSI_STRING) {
        if (byte === 0x07 || byte === 0x18 || byte === 0x1a) this.csi = CSI_GROUND;
        continue;
      }
      // a C0 control or DEL inside an escape sequence runs without ending it; CAN and SUB cancel it
      if ((byte < 0x20 && byte !== 0x18 && byte !== 0x1a) || byte === 0x7f) continue;
      switch (this.csi) {
        case CSI_ESC:
          this.csi = byte === 0x5b ? CSI_BRACKET : byte === 0x5d || byte === 0x50 || byte === 0x5f || byte === 0x5e || byte === 0x58 ? CSI_STRING : CSI_GROUND;
          continue;
        case CSI_BRACKET:
          // another CSI (a style, a cursor move) is skipped to its final byte: its parameters print nothing
          this.csi = byte === 0x3f ? CSI_PRIVATE : byte >= 0x40 && byte <= 0x7e ? CSI_GROUND : CSI_OTHER;
          this.param = 0;
          this.sawGraphemeMode = false;
          this.sawDeccolmAllow = false;
          continue;
        case CSI_OTHER:
          if (byte >= 0x40 && byte <= 0x7e) this.csi = CSI_GROUND;
          continue;
      }
      if (byte >= 0x30 && byte <= 0x39) this.param = Math.min(this.param * 10 + byte - 0x30, 1e6);
      else if (byte === 0x3b || byte === 0x3a) {
        if (this.param === MODE_GRAPHEME_CLUSTER) this.sawGraphemeMode = true;
        if (this.param === MODE_ALLOW_DECCOLM) this.sawDeccolmAllow = true;
        this.param = 0;
      } else {
        if ((byte === 0x68 || byte === 0x72) && (this.sawGraphemeMode || this.param === MODE_GRAPHEME_CLUSTER)) {
          flush(at + 1);
          this.setGraphemeClusters(false);
        }
        // xterm keeps the pane's columns whatever a program asks (DECCOLM), and the pane is drawn on xterm's grid:
        // mode 40 is turned off again as soon as a program turns it on, so libghostty keeps them too
        if ((byte === 0x68 || byte === 0x72) && (this.sawDeccolmAllow || this.param === MODE_ALLOW_DECCOLM)) {
          flush(at + 1);
          this.engine.setMode(MODE_ALLOW_DECCOLM, false);
        }
        this.csi = CSI_GROUND;
      }
    }
    flush(bytes.length);
  }

  private setGraphemeClusters(on: boolean): void {
    this.engine.setMode(MODE_GRAPHEME_CLUSTER, on);
  }

  reset(): void {
    // libghostty keeps a sequence it is in the middle of across a reset, and so does the scanner
    this.engine.reset();
    this.afterZwj = false;
    this.broken = true;
  }

  resize(cols: number, rows: number, cellW: number, cellH: number): void {
    this.engine.resize(cols, rows, cellW, cellH);
    this.cols = cols;
    this.rows = rows;
  }

  /** bytes of history above the screen (Ghostty's `scrollback-limit`), however many rows they hold; 0 shows none */
  setScrollback(bytes: number): void {
    this.engine.setScrollbackBytes(bytes);
    this.scrollback = bytes === 0 ? 0 : Number.POSITIVE_INFINITY;
  }

  /** Matches in kept rows, newest first. Leave the viewport and the user's selection alone. */
  search(query: string): ScreenRange[] {
    const matches = this.engine.search(query);
    this.engine.search("");
    // Ghostty folds ASCII letters. As on herdr, a capital in the query asks for exact case.
    return /[A-Z]/.test(query) ? matches.filter(range => this.engine.textOf(range) === query.trimEnd()) : matches;
  }

  scrollFromBottom(rowsAboveBottom: number): void {
    this.engine.scrollFromBottom(rowsAboveBottom);
  }

  /**
   * the row just above a view `rowsAboveBottom` rows up, which a view scrolled part of a row shows a strip of; the view
   * is left where it was, and the next frame() draws every row again
   */
  rowAbove(rowsAboveBottom: number): GhosttyRun[] | null {
    this.engine.scrollFromBottom(rowsAboveBottom + 1);
    const above = this.engine.frameFirstRow();
    this.engine.scrollFromBottom(rowsAboveBottom);
    return above;
  }

  setColors(colors: GhosttyColors): void {
    // the 256-colour palette: the 16 named ones from the theme, the cube and greys as xterm computes them
    const palette: Rgb[] = [];
    for (let index = 0; index < 256; index++) {
      let value: [number, number, number];
      if (index < 16) value = rgb(colors.ansi[index] ?? "") ?? [0, 0, 0];
      else if (index < 232) {
        const n = index - 16;
        const level = (v: number): number => (v === 0 ? 0 : 55 + v * 40);
        value = [level(Math.floor(n / 36)), level(Math.floor(n / 6) % 6), level(n % 6)];
      } else {
        const grey = 8 + (index - 232) * 10;
        value = [grey, grey, grey];
      }
      palette.push(value);
    }
    this.engine.setColors({ foreground: rgb(colors.foreground), background: rgb(colors.background), cursor: rgb(colors.cursor), palette });
  }

  frame(draw: (y: number, runs: GhosttyRun[]) => void): boolean {
    return this.engine.frame(draw);
  }

  cursor(): GhosttyCursor {
    return this.engine.cursor();
  }

  /** the kept rows: the history above the screen and where the view sits in it (screen coordinates, row 0 the oldest) */
  history(): EngineHistory {
    return this.engine.history();
  }

  alternate(): boolean {
    return this.engine.alternate();
  }

  screenCursor(): ScreenPoint {
    return this.engine.screenCursor();
  }

  rowCells(y: number): EngineCell[] | null {
    return this.engine.rowCells(y);
  }

  /**
   * Decodes one kept row (in screen coordinates, row 0 the oldest) into styled runs using the
   * engine's active 256-colour palette (including runtime OSC 4/104 changes), without scrolling
   * the viewport or dirtying the render state.
   */
  rowRuns(screenY: number): GhosttyRun[] | null {
    const cells = this.engine.rowCells(screenY);
    if (!cells) return null;
    const palette = this.engine.palette();
    const resolveColor = (c: WrittenColor | null): string | null => {
      if (c === null) return null;
      if (typeof c === "number") return palette[c] ?? null;
      return rgbHex(c);
    };
    const runs: GhosttyRun[] = [];
    let run: GhosttyRun | null = null;
    let runCells: GhosttyRunCell[] | null = null;
    let nextCol = 0;
    for (let col = 0; col < cells.length; col++) {
      const cell = cells[col]!;
      if (cell.width === 0) continue;
      const fg = resolveColor(cell.fg);
      const bg = resolveColor(cell.bg);
      const flags = cell.flags;
      if (!run || col !== nextCol || run.fg !== fg || run.bg !== bg || run.flags !== flags) {
        runCells = [];
        run = { x: col, cells: runCells, fg, bg, flags };
        runs.push(run);
      }
      runCells!.push({ text: cell.text || " ", wide: cell.width === 2 });
      nextCol = col + cell.width;
    }
    return runs;
  }

  rowText(y: number): EngineRowText | null {
    return this.engine.rowText(y);
  }

  placedImages(): GhosttyImage[] | null {
    return this.engine.placedImages();
  }

  refreshPlacedImages(): GhosttyImage[] | null {
    return this.engine.refreshPlacedImages();
  }

  imagePixels(id: number): ImageData | null {
    const pixels = this.engine.imagePixels(id);
    return pixels ? new ImageData(pixels.rgba, pixels.width, pixels.height) : null;
  }

  dispose(): void {
    try {
      this.engine.dispose();
    } catch (error) {
      // freeing runs outside the engine's trap bookkeeping: a trap there still marks the instance before the seat goes
      if (error instanceof WebAssembly.RuntimeError) this.lease?.module.trapped(error, this.engine);
      throw error;
    } finally {
      this.lease?.release();
    }
  }
}

export const textCells = GhosttyVt.textCells;
