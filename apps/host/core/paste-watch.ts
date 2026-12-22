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
 * limit covers those, and not for the Ctrl+Enter that steers a working Claude on herdr-core: hc takes that key at once, but
 * presses it only after nobody has typed for 3 s, our own paste included.
 */
export class PasteWatch {
  private readonly handOffs: () => number;
  private readonly now: () => number;
  private before = NaN;
  private since = NaN;
  private relied = false;

  constructor(handOffs: () => number, now: () => number = () => Date.now()) {
    this.handOffs = handOffs;
    this.now = now;
  }

  /** Right before the last look at the empty box, which may be taken again until the paste goes. */
  start(): void {
    this.before = this.handOffs();
    this.since = this.now();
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
    return this.handOffs() === this.before + 1 && this.now() - this.since <= PASTE_VOUCHED_MS;
  }
}
