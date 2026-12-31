import { entitiesIn, type Event, type Pane } from "../wire/v1.ts";
import type { Later } from "./later.ts";
import type { List } from "./list.ts";

/** Its record may not have the limit yet, or nobody knows for a moment which record is its own: after the first look, the next ones. */
const AGAIN_MS = [5_000, 30_000];

/**
 * Has each agent of this PC go on once the limit that ended its turn is over, where somebody chose that for all of them. What
 * is said, when, and where it is not after all, is later.ts', as if somebody had pressed for it in that chat.
 *
 * That it is chosen once for all, and also for those that stand at a limit as somebody chooses it, is adapted from GOAT 2
 * (`goat-si/goat`, MIT), `UsageLimitResumes` in crates/goat2-host-ports/src/thread_actions/timers_state.rs.
 */
export class GoesOn {
  /** By pane, the end of work that was looked at. */
  #looked = new Map<string, number | undefined>();
  #leave: (() => void) | undefined;
  #stopped = false;

  /** `word`: what an agent is told, or null where nobody chose that. */
  constructor(private readonly list: Pick<List, "listen">, private readonly later: Pick<Later, "byItself" | "unchosen">, private readonly word: () => string | null, private readonly again: readonly number[] = AGAIN_MS) {}

  /** The list is listened to while that is chosen, and never for it otherwise. To be called when it may have changed. */
  follow(): void {
    if (this.#stopped) return;
    if (this.word() === null) { this.#end(); this.later.unchosen(); return; }
    if (this.#leave) return;
    let gone = false;
    this.#leave = () => { gone = true; };
    this.list.listen((event) => { if (!gone) this.#hear(event); }).then((leave) => { if (gone) leave(); else this.#leave = leave; }, (error: unknown) => { console.warn("goes on:", error); if (!gone) this.#leave = undefined; });
  }

  stop(): void { this.#stopped = true; this.#end(); }

  #end(): void {
    this.#leave?.();
    this.#leave = undefined;
    this.#looked.clear();
  }

  #hear(event: Event): void {
    if (event.type === "away") return;
    if (event.type === "change") for (const key of event.gone) this.#looked.delete(key.replace(/^pane:/, ""));
    for (const entity of entitiesIn(event.type === "all" ? event.entities : event.put)) if (entity.kind === "pane") this.#see(entity);
  }

  #see({ id, agent, status, failed, since }: Pane): void {
    if (!agent || !failed || (status !== "idle" && status !== "done")) { this.#looked.delete(id); return; }
    if (this.#looked.has(id) && this.#looked.get(id) === since) return;
    this.#looked.set(id, since);
    void this.#look(id, since);
  }

  async #look(pane: string, since: number | undefined): Promise<void> {
    for (const wait of [0, ...this.again]) {
      if (wait > 0) await Bun.sleep(wait);
      const word = this.word();
      // it went on meanwhile, or that is chosen no more
      if (this.#stopped || word === null || !this.#looked.has(pane) || this.#looked.get(pane) !== since) return;
      if (await this.later.byItself(pane, word).catch((error: unknown) => { console.warn("goes on:", error); return false; })) return;
    }
  }
}
