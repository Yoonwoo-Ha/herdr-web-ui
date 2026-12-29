import { readFileSync } from "node:fs";
import { writePrivate } from "./private.ts";

interface Named { pane_id: string; terminal_id: string }
/** A pane is told by `id`, while herdr itself has it by `own`. */
interface Known { id: string; own: string; terminal: string }

/**
 * The ids the panes of herdr are told by. herdr gives a pane another one as it goes to another workspace, whoever takes
 * it there. Here it keeps the one it had, so that what was written for it, is on its way to it or is open at it stays
 * with it on every device. Its terminal tells which it is, for that goes along. A herdr that was started again has
 * another terminal for each, and the ids of its own as they were. In `file` this outlives the server.
 */
export class PaneIds {
  #panes: Known[] = [];
  #written = "";
  #failed = "";

  constructor(private readonly file: string | null) {
    if (file) try { const kept: unknown = JSON.parse(readFileSync(file, "utf8")); if (Array.isArray(kept)) this.#panes = kept as Known[]; } catch { /* none yet */ }
  }

  /** The id herdr has for it. */
  own(pane: string): string { return this.#panes.find(({ id }) => id === pane)?.own ?? pane; }
  /** The id it is told by. One that was not read yet among all panes has its own, and none where another one is told by that. */
  told({ pane_id, terminal_id }: Named): string | undefined {
    const known = this.#panes.find(({ terminal }) => terminal === terminal_id) ?? this.#panes.find(({ own }) => own === pane_id);
    return known ? known.id : this.own(pane_id) === pane_id ? pane_id : undefined;
  }

  /** What herdr says of all its panes, with the ids they are told by: never two by one. */
  of<Snapshot extends { panes: Named[] }>(snapshot: Snapshot): Snapshot {
    const { panes } = snapshot, before = this.#panes, terminals = new Set(panes.map(({ terminal_id }) => terminal_id));
    const known = panes.map(({ pane_id: own, terminal_id: terminal }) => ({ own, terminal, id: (before.find((one) => one.terminal === terminal) ?? before.find((one) => one.own === own && !terminals.has(one.terminal)))?.id }));
    for (const pane of known) {
      // a herdr that was started again may give an id once more by which another pane is told: this one has one then that herdr never gives
      for (let id = pane.own, more = 2; pane.id === undefined; id = `${pane.own}.${more++}`) if (!known.some((other) => other.id === id)) pane.id = id;
    }
    this.#panes = known as Known[];
    const text = JSON.stringify(known);
    if (this.file && text !== this.#written) try {
      writePrivate(this.file, text);
      [this.#written, this.#failed] = [text, ""];
    } catch (error) {
      // it is tried again at the next reading, and said once
      if (this.#failed !== text) console.warn(error);
      this.#failed = text;
    }
    const moved = new Map(this.#panes.flatMap(({ id, own }) => id === own ? [] : [[own, id]]));
    return moved.size === 0 ? snapshot : JSON.parse(JSON.stringify(snapshot), (key, value: unknown) => isId(key) ? moved.get(value as string) ?? value : value) as Snapshot;
  }

  /** What herdr is asked for, with its own ids. */
  asked(params: object): object {
    const own = (pane: string): string => {
      // herdr would take it for the pane that has this id now
      if (this.#panes.some((one) => one.own === pane) && !this.#panes.some(({ id }) => id === pane)) throw new Error("There is no such pane any more");
      return this.own(pane);
    };
    return Object.fromEntries(Object.entries(params).map(([key, value]: [string, unknown]) => [key, isId(key) ? own(value as string) : key === "destination" ? this.asked(value as object) : value]));
  }
}

/** `pane_id`, `focused_pane_id`, `target_pane_id`… */
const isId = (key: string): boolean => key.endsWith("pane_id");
