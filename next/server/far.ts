import { Event, type Entity, keyOf } from "../protocol/v1.ts";
import { Stream } from "../protocol/stream.ts";

type Away = Extract<Event, { type: "away" }>;

/** The list of another PC as it tells it, for all who listen here at once: that PC tells it one time, and only while somebody listens. */
export class Far {
  /** Those who are told, and whether each waits for the PC, so that one that is off is tried again soon. */
  #listeners = new Map<(event: Event) => void, boolean>();
  #stream: Stream | undefined;
  /** What it said last, or why it says nothing now. */
  #known: Map<string, Entity> | Away["why"] | undefined;
  /** It lets this PC only look. */
  #watch: { watch?: true } = {};

  /** `quiet`: here nobody wants to hear of this pane, which it is asked by the id today's Ovis has for it. What somebody wants there is for who asks there. */
  constructor(readonly id: string, private readonly ask: (signal: AbortSignal, waits: boolean) => Promise<Response>, private readonly quiet: (pane: string) => boolean) {}

  /** Tells `listener` all that is known, then each change, until the function it answers is called. */
  listen(listener: (event: Event) => void, waits = false): () => void {
    this.#listeners.set(listener, waits);
    this.#stream ??= new Stream((signal) => this.ask(signal, [...this.#listeners.values()].includes(true)), { word: this.heed, event: this.#hear, end: (answer) => void this.#end(answer) });
    const now = this.all();
    if (now) listener(now);
    return () => {
      if (!this.#listeners.delete(listener) || this.#listeners.size > 0) return;
      this.#stream?.close();
      this.#stream = this.#known = undefined;
    };
  }

  /** null while it has not said anything yet. */
  all = (): Event | null => typeof this.#known === "string" ? { type: "away", pc: this.id, why: this.#known }
    : this.#known ? { type: "all", pc: this.id, entities: [...this.#known.values()], ...this.#watch } : null;

  /** It can be reached again: it is asked at once, and not at its next turn. */
  wake = (): void => this.#stream?.wake();

  #tell(event: Event): void { for (const listener of [...this.#listeners.keys()]) listener(event); }

  /** Looks again which panes are muted: that one does not say when somebody does so here. */
  heed = (): void => {
    if (!(this.#known instanceof Map)) return;
    const put = [...this.#known.values()].filter((entity) => (entity.kind === "pane" ? [entity] : entity.kind === "pc" ? entity.ended ?? [] : []).some((pane) => (pane.quiet ?? false) !== this.quiet(pane.own ?? pane.id))).map(this.#ours);
    if (put.length > 0) this.#take({ type: "change", put, gone: [] });
  };

  #ours = (entity: Entity): Entity => {
    const heard = <Of extends { id: string; own?: string | undefined }>(pane: Of): Of & { quiet: boolean | undefined } => ({ ...pane, quiet: this.quiet(pane.own ?? pane.id) || undefined });
    return entity.kind === "pane" ? heard(entity) : entity.kind === "pc" && entity.ended ? { ...entity, ended: entity.ended.map(heard) } : entity;
  };

  #hear = (said: unknown): void => {
    const event = Event.safeParse(said).data as Event | undefined;
    // of the PCs behind it nobody asked, and an event of another kind is a newer PC's
    if (!event || event.pc !== undefined || event.type === "away") return;
    // a kind of thing this PC does not know is passed on all the same: the client may be newer
    this.#take(event.type === "all" ? { ...event, entities: event.entities.map(this.#ours) } : { ...event, put: event.put.map(this.#ours) });
  };

  #take(event: Exclude<Event, Away>): void {
    if (event.type === "all") { this.#watch = event.watch ? { watch: true } : {}; this.#known = new Map(event.entities.map((entity) => [keyOf(entity), entity])); }
    else if (this.#known instanceof Map) {
      for (const entity of event.put) this.#known.set(keyOf(entity), entity);
      for (const key of event.gone) this.#known.delete(key);
    } else return;
    this.#tell({ ...event, pc: this.id });
  }

  async #end(answer: Response | null): Promise<void> {
    const stream = this.#stream, { code } = (await answer?.json().catch(() => null) as { error?: { code?: string } } | null)?.error ?? {};
    if (this.#stream !== stream || !stream) return;
    const why = code === "pc_update_required" ? "update" : code === "machine_refused" ? "refused" : "off";
    if (this.#known === why) return;
    this.#known = why;
    this.#tell({ type: "away", pc: this.id, why });
  }
}
