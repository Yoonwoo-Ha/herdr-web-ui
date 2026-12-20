/**
 * What a GhosttyEngine hands over and takes: runs and cells of a frame, the cursor, modes, keys, mouse events,
 * screen points and the options an engine is made with.
 */

/**
 * A colour as the program wrote it: a palette index (0-255) or an rgb triple. A null colour is the
 * terminal's default, so the host's own palette and default colours show.
 */
export type WrittenColor = number | Rgb;

/** how frame() and frameAll() hand colours over: resolved to "#rrggbb" through the terminal's palette, or as written */
export type ColorForm = "hex" | "written";
export type RunColor<F extends ColorForm> = F extends "written" ? WrittenColor : string;

/** One immutable cell inside a GhosttyRun. */
export interface GhosttyRunCell {
  readonly text: string;
  readonly wide: boolean;
}

/** One run of cells in a row that share a style. */
export interface GhosttyRun<Color = string> {
  x: number;
  /** each cell's grapheme, and whether it fills two columns (Hangul, CJK, most emoji) */
  cells: readonly GhosttyRunCell[];
  fg: Color | null;
  bg: Color | null;
  flags: number;
}

export interface GhosttyCursor { visible: boolean; blinking: boolean; x: number; y: number; style: number }

/**
 * One cell of a kept row as a reader walks it. `width` 0 is the second column of a wide cell, and `text` is "" where
 * nothing was printed (a blank cell, or one an erase left only a background on). Colours are as the program wrote them.
 */
export interface EngineCell {
  readonly text: string;
  readonly width: 0 | 1 | 2;
  readonly flags: number;
  readonly fg: WrittenColor | null;
  readonly bg: WrittenColor | null;
}

/** A kept row's text cell by cell (GhosttyEngine.rowText). */
export interface EngineRowText { continues: boolean; codes: Uint32Array; widths: Uint8Array; graphemes: Map<number, string>; hyperlinks: Map<number, string> }

/** A Kitty image on screen, in viewport cells and CSS pixels, as the render state places it. */
export interface GhosttyImage {
  id: number;
  /** changes whenever the image's pixels do: part of a decoded image's cache key */
  generation: number;
  /** 0 below the cell backgrounds, 1 below the text, 2 above it */
  layer: number;
  z: number;
  col: number;
  row: number;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  source: { x: number; y: number; width: number; height: number };
}

/** A stored Kitty image's pixels as RGBA, copied out of the module. */
export interface GhosttyPixels { width: number; height: number; rgba: Uint8ClampedArray<ArrayBuffer> }

/** The cursor as a screen draws it: the shape the program chose, whether it blinks, and whether it sits on a wide character's second column. */
export interface EngineCursor {
  visible: boolean;
  x: number;
  y: number;
  style: "bar" | "block" | "underline" | "hollow";
  blinking: boolean;
  wideTail: boolean;
}

/** The modes the program set that change what its input must look like or how it is drawn. */
export interface EngineModes {
  altScreen: boolean;
  mouse: "none" | "x10" | "normal" | "button" | "any";
  mouseFormat: "x10" | "utf8" | "sgr" | "urxvt" | "sgrPixels";
  bracketedPaste: boolean;
  /** the Kitty keyboard flags in force on the active screen (0: legacy keys) */
  kittyFlags: number;
  focusReports: boolean;
  syncOutput: boolean;
  appCursor: boolean;
  appKeypad: boolean;
  altScroll: boolean;
  /** win32-input-mode (DEC 9001): the module does not keep it, so a screen's engine watches the written bytes for it; false on the browser's */
  win32Input: boolean;
  /**
   * Native screen switches and full resets, including a 1049 re-entry that clears the current alternate.
   * Compare for equality to bind a selection to its screen. The browser counts only its own reset() calls.
   */
  screens: number;
}

export interface EngineMods { shift?: boolean; ctrl?: boolean; alt?: boolean; super?: boolean }

/** A key as the host reported it. */
export interface EngineKey {
  /** the physical key by its GhosttyKey name in ghostty_type_json(): "A", "DIGIT_1", "ENTER", "ARROW_UP", "F1" */
  key: string;
  mods?: EngineMods;
  /** the text the key wrote, shift applied ("A" for shift+a); absent for a key that writes none */
  text?: string;
  /** the key's character without shift ("a" for shift+a) */
  unshifted?: string;
  action?: "press" | "repeat" | "release";
}

/** A mouse event in the pane's own cells (0-based). */
export interface EngineMouse {
  action: "press" | "release" | "motion";
  /** the button pressed or released, or held during a motion; the wheel is buttons 4 to 7 */
  button?: "left" | "middle" | "right" | "wheelUp" | "wheelDown" | "wheelLeft" | "wheelRight";
  mods?: EngineMods;
  col: number;
  row: number;
}

/** What the program asked of its host besides replies: a bell, or a clipboard write (OSC 52 and its kin). */
export type EngineEffect =
  | { type: "bell" }
  | { type: "clipboardWrite"; location: "standard" | "selection" | "primary"; contents: { mime: string; data: Uint8Array }[] };

export interface EngineEvents {
  /** bytes the emulator itself answers the program with (a cursor or size report, a mode report): never input */
  onReply?(bytes: Uint8Array): void;
  /** a synchronized-output hold began (true) or ended (false); frame() shows the frame it began with meanwhile */
  onHold?(held: boolean): void;
  onEffect?(effect: EngineEffect): void;
}

/** A cell in the whole kept screen: y 0 is the oldest row history still holds. Pruning moves it, so read again after a write. */
export interface ScreenPoint { x: number; y: number }
/** From start to end, both cells included. */
export interface ScreenRange { start: ScreenPoint; end: ScreenPoint }

export interface EngineHistory {
  /** rows kept above the screen */
  scrollback: number;
  /** every row kept, the screen's included */
  total: number;
  /** the screen row of the viewport's first row; scrollback when it shows the newest rows */
  viewportTop: number;
}

/** The identity and viewport captured with a render state, including a synchronized-output snapshot. */
export interface EngineScreen {
  readonly altScreen: boolean;
  readonly screens: number;
  readonly history: EngineHistory;
  /** A text read is safe only while no content-changing call has intervened since this capture. */
  readonly contentVersion: number;
}

export type Rgb = readonly [number, number, number];

/** The terminal's colours; a null one is left as it is. */
export interface EngineColors { foreground: Rgb | null; background: Rgb | null; cursor: Rgb | null; palette: readonly Rgb[] }

export interface EngineOptions {
  /**
   * "core" lays graphemes out as herdr-core does: grapheme clustering (mode 2027) on, also after a reset.
   * "xterm" keeps the module's default (2027 off), for a loader that lays graphemes out as xterm does itself.
   */
  widths: "xterm" | "core";
  /** bytes of decoded Kitty pictures the terminal keeps; false keeps none, and a graphics query then gets no answer */
  images: bigint | false;
  /**
   * bytes of history above the screen, as libghostty's pages take them (Ghostty's `scrollback-limit`): see
   * GhosttyEngine.setScrollbackBytes; absent leaves the module's own limits
   */
  scrollbackBytes?: number;
  /**
   * a terminal screen's: the module calls back with replies, holds and effects, and the engine follows 9001
   * and records traps; without it none of that happens
   */
  events?: EngineEvents | undefined;
}

export const STYLE_BOLD = 1 << 0;
export const STYLE_ITALIC = 1 << 1;
export const STYLE_FAINT = 1 << 2;
export const STYLE_INVERSE = 1 << 4;
export const STYLE_INVISIBLE = 1 << 5;
export const STYLE_STRIKE = 1 << 6;
export const STYLE_OVERLINE = 1 << 7;
export const STYLE_UNDERLINE_MASK = 0x7 << 8;
