/** What a page has done that no picture shows, or its browser, for one line to say: the last of it, until somebody has read that. */
export interface PageNote {
  /** another one for each thing */
  readonly id: string;
  /**
   * It is `saving` a file, has `saved` it or has not (`unsaved`), as that is too `large` or its files were too `many` at once; or it
   * opened too many `windows`. `anew`: the browser has a new profile, in which nobody is signed in to any site.
   * `reopened`: this server has begun since, and opened the page again where it was. In the person's own
   * Chrome one of its windows was closed: that led to an Ovis (`near`), or Chrome `warned` of its site.
   */
  readonly kind: "saving" | "saved" | "unsaved" | "large" | "many" | "windows" | "anew" | "reopened" | "near" | "warned";
  readonly name?: string;
  /** where that is by now, as somebody at the PC writes it */
  readonly folder?: string;
  /** what it was too much for: so many bytes, files or windows */
  readonly most?: number;
}

/** What a browser has to tell on each of its pages, until somebody has read it on one of them. */
export interface News { news?: { readonly note: PageNote; read(): void } | undefined }

/** So long a note stands at least, unless somebody says that they have read it. */
const READ_MS = 10_000;

export class Notes {
  private note: PageNote | undefined;
  private told = 0;
  private toldAt = Date.now();
  /** What was refused or has failed is still told when another file goes well, until somebody has read it or does something there. */
  private stands = false;

  /** What the page has done stands over the news of its `browser`, which are there again once that is read. */
  constructor(private readonly changed: () => void, private readonly browser: News = {}) {}

  last(): PageNote | undefined { return this.note ?? this.browser.news?.note; }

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
    const last = this.last();
    if (!last || (id === undefined ? last.kind === "saving" || Date.now() - this.toldAt < READ_MS : id !== last.id)) return;
    if (last !== this.note) return this.browser.news?.read();
    this.note = undefined;
    this.toldAt = Date.now();
    this.stands = false;
    this.changed();
  }
}
