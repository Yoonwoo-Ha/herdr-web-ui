import { MOST_LOOKS, Writing } from "../../../packages/wire/v1-first.ts";
import { within } from "./outbox.ts";
import { fetch, isReached } from "./way.ts";

/** What the agent of a pane writes now, and after which entry of its conversation; or that it makes that shorter. */
export type Words = Pick<Writing, "conversation" | "after" | "text" | "compacts">;
/** Nobody tells what it writes. */
const UNTOLD: Words = { conversation: null, after: null, text: "" };

/** The chats on the screen, by the address of their PC and their pane. */
const looks = new Map<string, { address: string; pane: string; hear: (words: Words) => void }>();
/** Those whose stream is open. */
const open = new Set<Writings>();

/** Tells `hear` what the agent of a pane writes, for a chat that is on the screen, until the function it answers is called. */
export function look(address: string, pane: string, hear: (words: Words) => void): () => void {
  const key = `${address}|${pane}`, one = { address, pane, hear };
  looks.set(key, one);
  say();
  return () => {
    if (looks.get(key) !== one) return;
    looks.delete(key);
    hear(UNTOLD);
    say();
  };
}

/** Tells the PCs which chats somebody sees, once more whenever the page is hidden or seen again. */
export function say(): void { for (const one of open) one.say(); }

/** A stream that is open or asked for. `told` is what its PC heard last of the chats on the screen, `texts` what it has told of each, which it goes on from. `forgets`: one before, which the PC may not know yet to be over. */
interface Told { name: string; open: boolean; forgets: string; told: string; said: Promise<unknown>; hears: Map<string, (words: Words) => void>; texts: Map<string, string> }

/** What the agents of the PC at an address write, and those of the PCs behind it, as its stream of events tells it. */
export class Writings {
  #stream: Told | null = null;
  /** The name of the last one that was open. */
  #before = "";
  /** The one that was asked for beside the one that is read. */
  #beside: Told | null = null;
  #due = false;

  constructor(private readonly at: string) {}

  /** Another stream is asked for with what this answers: nothing that was said to the last one counts for it. */
  begins(beside: boolean): string {
    const name = Math.random().toString(36).slice(2), stream: Told = { name, open: false, forgets: beside ? this.#before : "", told: body(name, []), said: Promise.resolve(), hears: new Map(), texts: new Map() };
    if (beside) this.#beside = stream;
    else this.#stream = stream;
    // the PC forgets that one
    return `reader=${name}${beside ? "" : `&before=${this.#before}`}`;
  }
  /** The one beside it is read from now on. */
  turned(): void { this.#stream = this.#beside; }
  /** It has spoken, so its PC knows the name. */
  opened(): void {
    if (!this.#stream || this.#stream.open) return;
    this.#stream.open = true;
    this.#before = this.#stream.name;
    open.add(this);
    this.say();
  }
  ended(): void {
    this.#stream = null;
    open.delete(this);
    this.say();
  }

  /** Tells the PC of the chats, once for all that changes at a time, and each time it is something else: a chat that comes back is told anew. A PC with an older Ovis knows nothing of that. */
  say(): void {
    if (this.#due) return;
    this.#due = true;
    queueMicrotask(() => {
      this.#due = false;
      const stream = this.#stream, behind = this.#behind(""), here = [...looks].flatMap(([key, { address, pane, hear }]) =>
        address === this.at ? { key, hear, chat: { pane } } : address.startsWith(behind) && !isReached(address) ? { key, hear, chat: { pc: decodeURIComponent(address.slice(behind.length)), pane } } : []);
      const seen = here.slice(-MOST_LOOKS).filter(() => stream?.open && !document.hidden);
      for (const one of here) if (!seen.includes(one)) one.hear(UNTOLD);
      if (!stream) return;
      stream.hears = new Map(seen.map(({ key, hear }) => [key, hear]));
      const now = body(stream.name, seen.map(({ chat }) => chat));
      stream.said = stream.said.then(async () => {
        if (this.#stream !== stream) return;
        if (now !== stream.told) {
          // without an answer nobody knows whether it was heard
          stream.told = "";
          await this.#tell(now);
          stream.told = now;
        }
        if (stream.forgets) await this.#tell(body(stream.forgets, []));
        stream.forgets = "";
      }).catch(() => { setTimeout(() => this.say(), 3_000); });
    });
  }

  async #tell(look: string): Promise<void> {
    const { status } = await fetch(`${this.at}/v1/look`, { method: "POST", body: look, signal: within(10_000) });
    if (status >= 500) throw new Error(`The look was answered ${status}`);
  }

  /** An event that is none of the list. */
  hear(event: unknown): void {
    const { data } = Writing.safeParse(event), stream = this.#stream;
    if (!data || !stream) return;
    const key = `${data.pc === undefined ? this.at : this.#behind(data.pc)}|${data.pane}`, text = (stream.texts.get(key) ?? "").slice(0, data.keep) + data.text;
    stream.texts.set(key, text);
    stream.hears.get(key)?.({ conversation: data.conversation, after: data.after, compacts: data.compacts, text });
  }

  #behind(pc: string): string { return `${this.at}/pc/${encodeURIComponent(pc)}`; }
}

const body = (reader: string, panes: readonly { pc?: string; pane: string }[]): string => JSON.stringify({ reader, panes });
