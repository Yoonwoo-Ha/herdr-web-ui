/**
 * What the agent of a page did there last, for whoever is shown that page (packages/wire/v1.ts PageAct). It is kept in memory
 * for as long as the page is open, and no log has it. What was typed is in none of it, and of a secret field nothing but where
 * that is: `told` sees to it, which each act goes through, whatever way it came by.
 */
import type { PageAct } from "../../../../packages/wire/v1.ts";

/** So many of them are kept: whoever is shown one needs those that came right before and after it. */
const MOST_ACTS = 10;
/** A tool of the agent's own turns the wheel in steps: those within so long of the first are one act. */
const SAME_MS = 1_000;

/** What an action could not do (`browser_action_failed`), in this server's words: the page's are not repeated. */
export class ActionFailed extends Error {
  /** `why`, for whoever is shown the page, where it is one of these */
  constructor(message: string, readonly why?: PageAct["why"]) { super(message); }
}

export type ActKind = NonNullable<PageAct["kind"]>;
export type ActFacts = Omit<PageAct, "n" | "at" | "kind" | "ends" | "why">;

/** What is done to a field. Until it is known which one that is, it counts as a secret one. */
const WRITES: ReadonlySet<ActKind> = new Set(["type", "press"]);

/** An act as anybody may be told of it. What it names here is all that is told of a secret field: whatever else an act comes to have is not. */
function told(act: PageAct): PageAct {
  if (!act.secret) return act;
  const { n, at, kind, ends, why, box, moved, front, document } = act;
  return { n, at, kind, ends, why, box, moved, front, document, secret: true };
}

/** One that goes on. Nobody is told of it before something is known of it, or it is over. */
export interface GoingAct {
  /** Whether nothing may be told of it but that and when it was, as far as is known by now. */
  readonly secret: boolean;
  readonly at: number;
  knows(facts: ActFacts): void;
  /** Once: one that a person has cut short is not done or failed later. */
  ends(as: NonNullable<PageAct["ends"]>, why?: PageAct["why"]): void;
}

export class PageActs {
  #all: readonly PageAct[] = [];

  /** `next`: the number of a new one, which no page's had before: by it whoever is told of them knows those of an earlier page. */
  constructor(private readonly now: () => number, private readonly changed: () => void, private readonly next: () => number) {}

  /** The oldest first. Each is another object once more is known of it, and so is the list. */
  get all(): readonly PageAct[] { return this.#all; }

  /** Another agent goes on in the page, and has done none of them. */
  empties(): void {
    if (!this.#all.length) return;
    this.#all = [];
    this.changed();
  }

  /** `letter`: one that is pressed by itself. */
  begins(kind: ActKind, letter = false): GoingAct {
    const began = this.now();
    let act: PageAct | undefined, joined = false, /** It was over before it was known where it went. */ over: "done" | undefined;
    const is = (more: Partial<PageAct>): void => {
      const before = act, next = told({ ...before ?? { n: 0, kind, at: began }, ...more, ...before?.secret && { secret: true } });
      if (!before) {
        act = this.#goesOnWith(next, letter);
        if (act) { joined = true; if (next.ends && next.ends !== "done") this.#breaksOff(act.n, next.ends, next.why); return; }
        next.n = this.next();
      }
      act = next;
      this.#all = before ? this.#all.map((one) => one === before ? next : one) : [...this.#all.slice(1 - MOST_ACTS), next];
      this.changed();
    };
    return {
      get secret() { return act ? act.secret === true : WRITES.has(kind); },
      get at() { return act?.at ?? began; },
      knows: (facts) => { if (!joined && act?.ends !== "stopped") is({ ...facts, ...over && { ends: over } }); },
      ends: (ends, why) => {
        if (joined) { if (ends !== "done") this.#breaksOff(act!.n, ends, why); return; }
        if (act?.ends) return;
        if (act || !WRITES.has(kind)) is({ ends, ...why && { why } });
        else if (ends === "done") over = ends;
        else is({ secret: true, ends: over ?? ends, ...why && { why } });
      },
    };
  }

  /** The act that others went on with came to nothing with the last of them. */
  #breaksOff(n: number, ends: "failed" | "stopped", why: PageAct["why"]): void {
    this.#all = this.#all.map((one) => one.n === n ? told({ ...one, ends, ...why && { why } }) : one);
    this.changed();
  }

  /** What a tool of the agent's own has done, which is told of by then. */
  did(kind: ActKind, facts: ActFacts): Pick<GoingAct, "secret" | "at"> {
    const last = this.#all.at(-1);
    if (kind === "scroll" && last?.kind === kind && last.front === facts.front && this.now() - last.at < SAME_MS) return { secret: false, at: last.at };
    const act = this.begins(kind);
    act.knows(facts);
    act.ends("done");
    return act;
  }

  /** The last one, where this goes on with it: keys that come one by one are one act, and nobody hears how many there are. In a secret field that is all that is written there, also where it stands elsewhere by then: a field that grows with each letter would tell of them. */
  #goesOnWith(next: PageAct, letter: boolean): PageAct | undefined {
    const last = this.#all.at(-1);
    if (!last?.kind || !WRITES.has(last.kind) || !WRITES.has(next.kind!) || last.ends !== "done" || last.front !== next.front || last.document !== next.document) return undefined;
    if (!next.secret && next.box && JSON.stringify(next.box) !== JSON.stringify(last.box)) return undefined;
    return (next.secret ? last.secret : letter && !last.secret && last.kind === "type" && last.chars === undefined) ? last : undefined;
  }
}

/** Where an address leads, as far as anybody is told: the rest of it may hold a key. */
export function siteOf(url: string): ActFacts {
  const host = URL.parse(url)?.host;
  return host ? { name: host } : {};
}
