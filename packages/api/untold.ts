import type { Agent } from "../agents/agent.ts";
import type { Status } from "../wire/v1.ts";

/** `turn`: how often it was seen to end its work. `changed`: how often it did something else than before. */
interface Known { agent: string; program: string; says: Status; turn: number; changed: number; since: number }
/** As the runtime would tell it of another agent. */
export interface Untold { status: Status; mark: string; since: number }

/**
 * What an agent does whose program tells no runtime of itself: its terminal's title says that it works, asks or rests, and
 * nobody but who saw it work knows that it has finished. That is known here only for as long as this runs.
 */
export class Untolds {
  #known = new Map<string, Known>();

  /** Of the agent in `pane`, whose `program` is another one each time it is started. */
  of(pane: string, agent: Agent, program: string, title: string | null): Untold {
    const says = agent.unreported?.says(title ?? "") ?? "unknown", last = this.#known.get(pane);
    const was = last?.agent === agent.id && last.program === program ? last : undefined;
    if (was?.says === says) return told(was);
    // its title is gone for a moment while it draws anew: what it did counts until it says something else
    if (was && says === "unknown") return told(was);
    const ended = says === "idle" && (was?.says === "working" || was?.says === "blocked");
    const known: Known = { agent: agent.id, program, says, turn: (was?.turn ?? 0) + Number(ended), changed: (was?.changed ?? 0) + 1, since: Date.now() };
    this.#known.set(pane, known);
    return told(known);
  }

  /** Forgets all panes but these. */
  keep(panes: ReadonlySet<string>): void {
    for (const pane of this.#known.keys()) if (!panes.has(pane)) this.#known.delete(pane);
  }
}

const told = ({ program, says, turn, changed, since }: Known): Untold => ({ status: says === "idle" && turn > 0 ? "done" : says, mark: `${program}.${changed}`, since });
