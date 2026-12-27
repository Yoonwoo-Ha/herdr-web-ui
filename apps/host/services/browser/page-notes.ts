/** What a page has done that no picture shows, for one line to say: the last of it, until somebody has read that. */
export interface PageNote {
  /** another one for each thing */
  readonly id: string;
  /** It is `saving` a file, has `saved` it or has not (`unsaved`), as that is too `large` or its files were too `many` at once; or it opened too many `windows`. */
  readonly kind: "saving" | "saved" | "unsaved" | "large" | "many" | "windows";
  readonly name?: string;
  /** where that is by now, as somebody at the PC writes it */
  readonly folder?: string;
  /** what it was too much for: so many bytes, files or windows */
  readonly most?: number;
}

/** So long a note stands at least, unless somebody says that they have read it. */
const READ_MS = 10_000;

export class Notes {
  private note: PageNote | undefined;
  private told = 0;
  private toldAt = 0;
  /** What was refused or has failed is still told when another file goes well, until somebody has read it or does something there. */
  private stands = false;

  constructor(private readonly changed: () => void) {}

  last(): PageNote | undefined { return this.note; }

  tells(note: Omit<PageNote, "id">): void {
    const well = note.kind === "saving" || note.kind === "saved";
    if (well && this.stands) return;
    this.stands = !well;
    this.note = { id: `${++this.told}`, ...note };
    this.toldAt = Date.now();
    this.changed();
  }

  /** Somebody does something there. */
  acts(): void { this.stands = false; }

  /** Somebody has read that one. Without its name: a person goes on there, who has read what has stood for a while. */
  reads(id?: string): void {
    if (!this.note || (id === undefined ? this.note.kind === "saving" || Date.now() - this.toldAt < READ_MS : id !== this.note.id)) return;
    this.note = undefined;
    this.stands = false;
    this.changed();
  }
}
