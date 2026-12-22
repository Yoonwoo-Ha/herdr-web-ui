/**
 * How long the hidden rows of a paste are vouched for. A send takes about 0.15 s from the paste to its Enter, so a slow PC
 * has room, while a person at another client has hardly the time to see the paste, change a hidden row and come back to its end.
 */
export const PASTE_VOUCHED_MS = 2_000;

/**
 * Whether a paste into a box read as empty can be taken for unchanged where only its end is on screen (#6966): nothing else
 * went into the pane through this host since that read, and the read is at most PASTE_VOUCHED_MS old.
 *
 * `handOffs` counts what this host handed to the pane (InputLedger.inputMark): every write of Ovis, whoever asked for it,
 * and not a terminal's own replies. Keys typed in another client of the pane (herdr's own window, `hc attach`, a second
 * Ovis) are not in it: neither runtime tells of them, and a row changed out of sight leaves the same screen. Only the time
 * limit covers those.
 */
export class PasteWatch {
  private readonly handOffs: () => number;
  private readonly now: () => number;
  private readonly size: () => string | undefined;
  private before = NaN;
  private since = NaN;
  private sized: { as: string | undefined } | null = null;
  private relied = false;

  /** `size`: the pane's, as this host set it; undefined where it set none. */
  constructor(handOffs: () => number, size: () => string | undefined = () => undefined, now: () => number = () => Date.now()) {
    this.handOffs = handOffs;
    this.size = size;
    this.now = now;
  }

  /** Right before the last look at the empty box, which may be taken again until the paste goes. */
  start(): void {
    this.before = this.handOffs();
    this.since = this.now();
  }

  /** Right before a read of the rows above the screen: a pane that gets another size after it is drawn anew, and they with it. */
  rowsRead(): void {
    this.sized = { as: this.size() };
  }

  /** At the look before the Enter, when hidden rows rest on it. */
  vouches(): boolean {
    this.relied = true;
    return this.untouched();
  }

  /** In the Enter's own guard, as a key can come after that look. */
  stillVouches(): boolean {
    return !this.relied || this.untouched();
  }

  private untouched(): boolean {
    return this.handOffs() === this.before + 1 && this.now() - this.since <= PASTE_VOUCHED_MS
      && (this.sized === null || this.sized.as === this.size());
  }
}

/** What PasteWatch compares of a pane's terminal, from the size this host gave it. */
export const paneSize = (terminal: { readonly cols: number; readonly rows: number } | undefined): string | undefined => terminal && `${terminal.cols}x${terminal.rows}`;
