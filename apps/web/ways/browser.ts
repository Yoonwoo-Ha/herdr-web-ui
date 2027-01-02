import { BrowserInput, BrowserQuery, type BrowserWord, type PageAct, type PageEnded, type PageTab } from "../../../packages/wire/v1.ts";

type Page = NonNullable<Extract<BrowserWord, { type: "page" }>["page"]>;
/** What somebody does there, and does not only say of themselves. */
type Deed = Exclude<BrowserInput, { type: "size" | "seen" | "there" }>;

/** A connection of somebody who looks at the page beside a scripted pane. */
export interface Browsing { browser: ScriptedBrowser; query: URLSearchParams }
interface Wire { data: Browsing; send(message: string | Uint8Array<ArrayBuffer>): unknown; terminate(): void }

const NEW: Page = { url: "", title: "", loading: false, back: false, forward: false, shared: true, taken: false, driven: false, front: "page" };
/** What makes a page theirs who do it (apps/host/services/browser/next-pages.ts). */
const begins = (word: Deed): boolean => word.type === "pointer" ? word.do === "down" : word.type === "key" ? word.do === "down" && !/^(?:Shift|Control|Alt|Meta)$/.test(word.key)
  : /^(?:use|wheel|text|composing|copy|back|forward|reload|answer|pick|files|close_window)$/.test(word.type);

/** The web page that stands beside one pane in the browser of a scripted PC: a test says which one is open and what it looks like, and reads what was done there. */
export class ScriptedBrowser {
  page: Page | null = null;
  /** All that are open beside the pane; undefined as an older PC tells none. */
  tabs: PageTab[] | undefined;
  /** Why the last one is over that was in the person's own Chrome. */
  ended: PageEnded | undefined;
  /** All that was done there, in its order. */
  readonly did: Deed[] = [];
  /** The rooms that somebody had for it, as `<width>x<height>@<sharpness>`. */
  readonly rooms: string[] = [];
  /** Who looked, each time they came. */
  readonly viewers: string[] = [];
  /** How many pictures went out on their connection, and how many of these they say to have shown. */
  sent = 0;
  seen = 0;
  /** What is marked in it. */
  marked: string | null = "";
  /** What its agent has done there. */
  acts: PageAct[] = [];
  /** Whoever looks may use it, and not only hear of it. */
  uses = true;
  /** Whether who looks says that nobody sees it by now. */
  hidden = false;
  /** What is done there is done, and changes nothing. */
  stands = false;
  readonly #wires = new Set<Wire>();
  #picture: Uint8Array<ArrayBuffer> | null = null;

  /** Another page, or something else about the one that is there. */
  put(page: Partial<Page> | null): void {
    this.page = page && { ...NEW, ...this.page, ...page };
    this.ended = undefined;
    for (const wire of this.#wires) this.#tell(wire);
  }

  /** The page is over in the person's own Chrome, for that reason. */
  ends(why: PageEnded): void {
    this.page = null;
    this.ended = why;
    for (const wire of this.#wires) this.#tell(wire);
  }

  /** What it looks like from now on, as a JPEG; null while there is no picture of that yet. */
  draw(picture: Uint8Array | null): void {
    this.#picture = picture && Uint8Array.from(picture);
    if (!this.#picture || !this.uses || !this.#wires.size) return;
    this.sent += 1;
    for (const wire of this.#wires) wire.send(this.#picture);
  }

  say(word: BrowserWord): void { for (const wire of this.#wires) wire.send(JSON.stringify(word)); }

  /** Its agent does that there, or is known to have done more of it. */
  act(act: PageAct): void {
    this.acts = [...this.acts.filter(({ n }) => n !== act.n), act].sort((a, b) => a.n - b.n);
    if (this.uses) this.say({ type: "act", act });
  }

  /** Every connection to it is lost. */
  cut(): void { for (const wire of [...this.#wires]) wire.terminate(); }

  #tell(wire: Wire): void { wire.send(JSON.stringify({ type: "page", uses: this.uses, page: this.page, tabs: this.tabs, ended: this.ended } satisfies BrowserWord)); }

  open(wire: Wire): void {
    const { viewer, hidden, width, height, sharpness } = BrowserQuery.parse(Object.fromEntries(wire.data.query));
    this.viewers.push(viewer);
    if (width) this.rooms.push(`${width}x${height}@${sharpness}`);
    this.sent = this.seen = 0;
    this.hidden = hidden !== undefined;
    this.#wires.add(wire);
    this.#tell(wire);
    if (this.uses && this.acts.length) wire.send(JSON.stringify({ type: "acts", acts: this.acts } satisfies BrowserWord));
    if (!this.page || !this.#picture || !this.uses) return;
    this.sent = 1;
    wire.send(this.#picture);
  }

  message(wire: Wire, message: string | Uint8Array): void {
    const word = BrowserInput.parse(JSON.parse(String(message)));
    if (word.type === "there") return this.#tell(wire);
    if (word.type === "size") { this.rooms.push(`${word.width}x${word.height}@${word.sharpness}`); return; }
    if (word.type === "seen") { this.seen = word.frames; return; }
    if (word.type === "visibility") { this.hidden = word.hidden; return; }
    this.did.push(word);
    if (word.type === "copy") wire.send(JSON.stringify({ type: "copied", n: word.n, text: this.marked } satisfies BrowserWord));
    if (this.stands) return;
    // not on a PC with an older Ovis
    if (this.page?.shared && !this.page.taken && begins(word)) this.put({ taken: true });
    if (word.type === "take" || word.type === "give") this.put({ taken: word.type === "take", waits: undefined, reason: word.type === "take" ? this.page?.reason : undefined });
    if (word.type === "show" || word.type === "close_tab") {
      const left = word.type === "show" ? this.tabs ?? [] : (this.tabs ?? []).filter(({ id }) => id !== word.tab), on = word.type === "show" ? left.find(({ id }) => id === word.tab) : left.find((tab) => tab.on) ?? left.at(-1);
      this.tabs = left.map((tab) => ({ ...tab, on: tab === on || undefined }));
      return this.put(on ? { url: on.url, title: on.title, taken: !on.agent, driven: on.agent === true, front: on.id, chrome: undefined } : null);
    }
    if (word.type === "open" && word.tab) {
      const id = `tab${this.did.length}`;
      this.tabs = [...(this.tabs ?? []).map((tab) => ({ ...tab, on: undefined })), { id, url: word.url, title: "", on: true }];
      return this.put({ url: word.url, title: "", taken: true, driven: false, front: id });
    }
    if (word.type === "open") this.put({ url: word.url, title: "", ...!this.page?.driven && { taken: true } });
    if (word.type === "close") this.put(null);
    if (word.type === "answer" && word.dialog === this.page?.dialog?.id) this.put({ dialog: undefined });
    if (word.type === "files" && word.file === this.page?.file?.id) this.put({ file: undefined });
    if (word.type === "read" && word.note === this.page?.note?.id) this.put({ note: undefined });
    if (word.type === "pick" && word.pick === this.page?.pick?.id && (word.value === undefined || this.page.pick.options)) this.put({ pick: undefined });
  }

  close(wire: Wire): void { this.#wires.delete(wire); }
}
