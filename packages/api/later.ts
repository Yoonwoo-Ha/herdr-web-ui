import * as z from "zod/mini";
import type { Later as Wish, Receipt } from "../wire/v1.ts";
import type { Chats } from "./chats.ts";
import { Document } from "./private.ts";
import type { Receipts, Result } from "./receipts.ts";
import type { Talk } from "./talk.ts";
import type { Turns } from "./turns.ts";

/** So long after a limit is over an agent is told: Codex knows the time to the minute only, and a Claude Code that goes on by itself does so after 90 s. */
const AFTER_MS = 120_000;
/** So often the clock is looked at: a timer stands still while the PC sleeps. */
const LOOK_MS = 15_000;
/** For so many looks, ten minutes, it waits for a runtime that does not answer, as after a start or a sleep of the PC, before it lets that be. */
const LOOKS = 40;

/** `owner`: whose device asked for it. */
const Kept = z.object({ conversation: z.string(), entry: z.string(), text: z.string(), at: z.number(), owner: z.nullable(z.string()) });
type Kept = z.infer<typeof Kept>;
/** By pane. */
const All = z.record(z.string(), Kept);

/**
 * What an agent is told once the limit that ended its turn is over, because somebody pressed for it: once, and only
 * where nobody has said anything there since. `file` keeps it, as days may lie between. It is taken out of there before it
 * is typed: if Ovis ends in that moment the agent is told nothing, and not twice.
 */
export class Later {
  readonly #file: Document<typeof All>;
  #kept: ReadonlyMap<string, Kept>;
  /** Those that are being said. Until that is done the chats go on telling of them: else somebody might say the same meanwhile. */
  #saying = new Map<string, Kept>();
  /** How many looks it was due at. */
  #looks = new WeakMap<Kept, number>();
  #timer: Timer | undefined;
  #stopped = false;

  /** `may`: whether that owner may type now, and `ends` says when that is over, until what it answers is called. One that came in with this PC's token or a login has no name here (null), and cannot be told from this PC itself. */
  constructor(private readonly chats: Pick<Chats, "limit" | "later">, private readonly talk: Pick<Talk, "goOn" | "staysPut">, private readonly receipts: Receipts, private readonly turns: Turns, file: string | null = null, private readonly may: (owner: string | null) => boolean = () => true, private readonly ends: (owner: string | null, end: () => void) => () => void = () => () => {}) {
    this.#file = new Document(file, All, "An agent that was to go on once its limit is over is told nothing.");
    this.#kept = new Map(Object.entries(this.#file.read() ?? {}));
    this.#tell();
  }

  /** Keeps that wish, or takes it back and keeps the program from going on by itself. */
  wish(pane: string, wish: Wish, owner: string | null, access?: AbortSignal): Promise<Receipt> {
    return this.receipts.once(wish.request, () => this.turns.take(pane, async () => {
      try {
        access?.throwIfAborted();
        if (!("off" in wish)) return await this.#keep(pane, wish, owner, access);
        const kept = this.#kept.has(pane);
        if (kept) this.#put(pane, null);
        // it may have met the limit again since, and be about to go on by itself now
        const limit = kept ? await this.chats.limit(pane).catch(() => undefined) : undefined;
        return await this.talk.staysPut(pane, limit !== undefined && !limit?.itself, access);
      } catch { return { result: "refused", why: "failed" }; }
    }));
  }

  async #keep(pane: string, { conversation, entry, text }: Exclude<Wish, { off: true }>, owner: string | null, access?: AbortSignal): Promise<Result> {
    const limit = await this.chats.limit(pane);
    access?.throwIfAborted();
    if (limit?.conversation !== conversation || limit.entry !== entry) return { result: "refused", why: "conversation" };
    // it goes on by itself, or nobody knows when it could
    if (limit.itself || limit.opens === null) return { result: "refused", why: limit.itself ? "working" : "failed" };
    this.#put(pane, { conversation, entry, text, at: limit.opens + AFTER_MS, owner });
    return { result: "delivered" };
  }

  /** Lets that be, as somebody has said something there: the record may tell it a moment later. For who has the pane's turn. */
  drop(pane: string): void { if (this.#kept.has(pane)) try { this.#put(pane, null); } catch { /* the record tells it */ } }

  /** What cannot be written down stays as it was, and throws. */
  #put(pane: string, kept: Kept | null): void {
    const all = new Map(this.#kept);
    if (kept) all.set(pane, kept); else all.delete(pane);
    this.#file.write(Object.fromEntries(all));
    this.#kept = all;
    this.#tell();
  }

  /** The chats say of which it is so, and the clock is looked at while there is one. */
  #tell(): void {
    this.chats.later = new Map([...this.#saying, ...this.#kept]);
    clearInterval(this.#timer);
    if (this.#kept.size > 0 && !this.#stopped) this.#timer = setInterval(() => void this.look(), LOOK_MS);
  }

  /** Tells those whose time has come. */
  async look(now = Date.now()): Promise<void> {
    // a message that goes in just now comes first, and is something that somebody said
    await Promise.all([...this.#kept].filter(([, { at }]) => at <= now).map(([pane, kept]) => this.turns.take(pane, () => this.#say(pane, kept)).catch(() => { /* where it could not be written down, the next look */ })));
  }

  async #say(pane: string, kept: Kept): Promise<void> {
    if (this.#kept.get(pane) !== kept) return;
    const { conversation, entry, text, at, owner } = kept, limit = await this.chats.limit(pane, entry).catch(() => undefined), looks = (this.#looks.get(kept) ?? 0) + 1;
    this.#looks.set(kept, looks);
    // the next Ovis says it
    if (this.#stopped || (limit === undefined && looks <= LOOKS)) return;
    this.#saying.set(pane, kept);
    const access = new AbortController(), over = this.ends(owner, () => access.abort());
    try {
      this.#put(pane, null);
      // one that it met since then may last longer. A question, or words in its line, keep this from being typed as they do with every message
      if (limit?.conversation !== conversation || limit.itself || (limit.opens ?? Infinity) >= at || !this.may(owner)) return;
      const done = await this.talk.goOn(pane, { request: crypto.randomUUID(), conversation, text, files: [] }, access.signal);
      // nothing was typed, as the runtime gave no answer
      if (!access.signal.aborted && done.result === "refused" && done.why === "failed" && looks <= LOOKS) this.#put(pane, kept);
    } finally { over(); this.#saying.delete(pane); this.#tell(); }
  }

  stop(): void { this.#stopped = true; clearInterval(this.#timer); }
}
