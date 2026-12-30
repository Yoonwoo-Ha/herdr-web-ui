import * as z from "zod/mini";
import type { Status } from "../wire/v1.ts";
import { Document } from "./private.ts";

/** An agent as herdr tells of it: `change` counts on with each change of its status, and `completed` says that its rest ended work, which one after a moment as `unknown` did not. */
interface Told { pane: string; terminal: string; change: number; status: Status; completed: boolean }
/** `worked`: it was at work, and nothing has said yet that this is over. `done`: herdr said so. `end`: the change that was its finish, until somebody looked at it at herdr's window. */
const Known = z.object({ terminal: z.string(), change: z.number(), worked: z.boolean(), done: z.boolean(), end: z.nullable(z.number()) });
type Known = z.infer<typeof Known>;
/** Each by its pane. */
const Kept = z.array(z.tuple([z.string(), Known]));

/** Between two readings further apart than this, what an agent did is not known. */
const NEAR_MS = 10_000;

/**
 * Who has finished though herdr calls it idle. herdr says `done` until somebody looked, and takes the pane in front of its
 * own window for looked at. That pane stays in front when they leave the PC, also once they closed the window, and when they
 * go on in a browser or on a phone: so the very agent they left at work never finished. An agent that herdr took for
 * another one while it worked ends as `idle` as well, wherever it is. In `file` this outlives the server.
 */
export class Ends {
  #known: Map<string, Known>;
  readonly #file: Document<typeof Kept>;
  #at = 0;
  #written = "";

  constructor(file: string | null) {
    this.#file = new Document(file, Kept, "An agent that finished while its pane was in front of herdr's window may be told as idle.");
    this.#known = new Map(this.#file.read());
  }

  /** Of all `agents` those that have finished, by their panes, each with the change that was its finish. `front`: the pane herdr has in front. */
  of(agents: readonly Told[], front: string | null | undefined): ReadonlyMap<string, number> {
    const before = this.#known, now = Date.now(), near = now - this.#at < NEAR_MS;
    this.#at = now;
    this.#known = new Map(agents.map(({ pane, terminal, change, status, completed }) => {
      const last = before.get(pane), was = last?.terminal === terminal ? last : undefined;
      const endOf = (): number | null => {
        if (status === "working" || status === "blocked") return null;
        if (status === "done") return change;
        // from herdr's own `done` it goes only by a look at its window
        if (was?.change === change) return was.done ? null : was.end;
        // of one that ended while nobody read, and is not in front, herdr knew: it said `done` until that look
        if (completed) return near || pane === front ? change : null;
        if (!near || !was) return null;
        // herdr says for a moment of one at rest that it does not know what that does
        return status === "idle" && was.worked ? change : was.end;
      };
      const worked = status === "working" || (near && was?.worked === true && (status === "blocked" || status === "unknown"));
      return [pane, { terminal, change, worked, done: status === "done", end: endOf() }];
    }));
    const all = [...this.#known], text = JSON.stringify(all);
    // what cannot be written is tried again only with the next change
    if (text !== this.#written) this.#file.keep(all);
    this.#written = text;
    return new Map([...this.#known].flatMap(([pane, { end }]) => end === null ? [] : [[pane, end]]));
  }
}
