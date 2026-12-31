/** A terminal's size, in cells. */
export interface Grid { columns: number; rows: number }

export const same = (one: Grid | null, other: Grid | null): boolean => one?.columns === other?.columns && one?.rows === other?.rows;

/** The colours of a screen, `#rrggbb`, and how many pixels a cell of it has across and down. */
export interface Looks { text: string; back: string; cursor: string; cell: [number, number] }

/** One who looks at a terminal, and puts on a screen what it is given, in this order. */
export interface Reader {
  /** A whole new screen begins, of this size. What was shown until now may stand until `shown`. `theirs`: another program gives it that size, and nobody here can. `kept`: only its size is new, and the lines above it stay with the reader. */
  screen(grid: Grid, theirs?: boolean, kept?: boolean): void;
  print(bytes: Uint8Array): void;
  shown(): void;
  /**
   * Nothing more comes: the program is over, or somebody else has opened the terminal, where the runtime gives it to one
   * only. Without a reason nobody knows here: the pane is gone, or the runtime was lost and may be back. `said`: what is
   * known of it where nothing was shown at all.
   */
  end(why?: "exited" | "taken", said?: string): void;
}

/** What a reader says to the terminal it looks at. */
export interface Look {
  /** It has put so many bytes on its screen. Without that it is sent no more than what `AHEAD` says, once more when a new screen begins, and what one update more takes. */
  read(bytes: number): void;
  leave(): void;
}
/** herdr-core's own measure, and the one for herdr 1. */
export const AHEAD = 256 * 1024;

/** Whether that is a screen's word that it has the focus now (true) or has it no more, which nobody typed; null for all else. */
export const focusOf = (bytes: Uint8Array): boolean | null => bytes.length === 3 && bytes[0] === 0x1b && bytes[1] === 0x5b && (bytes[2] === 0x49 || bytes[2] === 0x4f) ? bytes[2] === 0x49 : null;

/** A pane's terminal, held open for all who look at it. */
export interface Terminal {
  /** A whole screen first, and then all that changes. With up to so many lines of what is above it, where the runtime does not move those itself for all who look. */
  look(reader: Reader, history: number): Look;
  /** Types it as it is. Resolved once the runtime has it; when it fails, nobody knows whether it arrived. */
  type(bytes: Uint8Array): Promise<void>;
  /**
   * The size somebody wants it to have. null: the one it has where nobody here wants another. `taken`: it is wanted only as
   * long as nobody at the PC gives it another one, where the runtime lets everybody (herdr-core); then it keeps that.
   */
  size(wanted: Grid | null, taken?: () => void): void;
  /** What a program that asks is told of the screen of who types. */
  looks?(looks: Looks): void;
  /** Lets another program have it, where the runtime gives it to one only, and looks on from then on. Settles once that one can take it; false where nothing was let go of. */
  giveWay?(): Promise<boolean>;
  /** Lets go of it, once all that was typed is through. Until this settles it may be open still. */
  leave(): Promise<void>;
}
