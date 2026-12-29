import { agentOf } from "../agents/index.ts";
import type { Pane } from "../wire/v1.ts";
import type { Chats } from "./chats.ts";

/** So long a name is, of a message that may have many lines. */
const LONG = 80;
/** At most so many times after each change of its status one is asked for, each time so much later, until it is another conversation: a record gets its first line some seconds after the agent got the message. */
const AGAIN_MS = 3_000, LOOKS = 4;
/** So many are asked for together: a first list may have a hundred. */
const TOGETHER = 4;

interface Known { terminal: string; mark: string; /** The conversation that is called so. */ record: string | null; title: string | null; looks: number; at: number; asking: boolean; /** Another conversation was found since that change, and what it is called. */ found: boolean }

/**
 * What agents are called that no person has given a name to, and that give their terminal none either: as the record of their
 * conversation calls it, or by the first words said there. Else all in one folder have the same name.
 */
export class Called {
  #known = new Map<string, Known>();
  #asking = 0;

  constructor(private readonly chats: Pick<Chats, "called">) {}

  /** `panes`, those of them named that `bare` has, by the terminal each is in. It waits for nothing: what is found is there at the next reading. */
  of(panes: readonly Pane[], bare: ReadonlyMap<string, string>, marks: ReadonlyMap<string, string>): Pane[] {
    for (const id of this.#known.keys()) if (!bare.has(id)) this.#known.delete(id);
    const due: [string, Known][] = [], given = panes.map((pane) => {
      const { id, agent, status } = pane, at = bare.get(id);
      if (at === undefined || !agent || !agentOf(agent.id)?.records) return pane;
      const terminal = `${agent.id} ${at}`, mark = marks.get(id) ?? status, before = this.#known.get(id), same = before?.terminal === terminal;
      // the next conversation in it may begin with any change of its status. Until that is read it is called as before
      const known: Known = same && before.mark === mark ? before : { terminal, mark, record: same ? before.record : null, title: same ? before.title : null, looks: 0, at: 0, asking: false, found: false };
      this.#known.set(id, known);
      if (!known.found && !known.asking && known.looks < LOOKS && Date.now() - known.at >= AGAIN_MS * known.looks) due.push([id, known]);
      return known.title === null ? pane : { ...pane, title: known.title };
    });
    // who has no name yet comes first, and who was asked for least
    due.sort(([, a], [, b]) => Number(a.title !== null) - Number(b.title !== null) || a.looks - b.looks);
    for (const [id, known] of due.slice(0, Math.max(0, TOGETHER - this.#asking))) void this.#ask(id, known);
    return given;
  }

  async #ask(id: string, known: Known): Promise<void> {
    known.looks += 1;
    known.at = Date.now();
    known.asking = true;
    this.#asking += 1;
    let now: Awaited<ReturnType<Chats["called"]>> = null;
    try { now = await this.chats.called(id); } catch { /* of a pane that ends just now nothing can be read */ } finally { this.#asking -= 1; known.asking = false; }
    if (!now) return;
    const { record, title } = now, other = known.record !== null && known.record !== record;
    known.record = record;
    // what the one before was called says nothing of this one
    if (other) known.title = null;
    if (!title) return;
    const signs = Array.from(title), short = signs.length > LONG ? `${signs.slice(0, LONG).join("").replace(/\s+\S*$/, "")}…` : title;
    // the first one that is seen may be the one before too, whose next has no record yet
    known.found ||= other;
    known.title = short;
  }
}
