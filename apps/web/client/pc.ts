import { COLLIE, isCollie, entitiesIn, type Entity, Event, keyOf, type OtherPc, type Pc } from "../../../packages/wire/v1-first.ts";
import { Stream } from "../../../packages/wire/stream.ts";
import { without } from "./closed.ts";
import { overSocket } from "./over-socket.ts";
import { fetch, openSocket, type Reached } from "./way.ts";
import { Writings } from "./writing.ts";

/** What the client knows of a PC, and what the list of the PC the page came from says of it. A lost connection leaves `entities` as they were, and `seen` says of when they are. */
export interface PcView extends Pick<OtherPc, "server" | "way" | "update" | "brings" | "cut"> {
  /** null for the PC the page belongs to. */
  id: string | null;
  /** Where the PC answers; the empty one is where the page came from. */
  address: string;
  /** This device reaches it by itself as well, and the list shows it so. */
  twin?: true;
  /** Before it is known, nothing. */
  name: string;
  /** `lost`: this device does not reach it. The last three are mostly of another PC: the one the page came from does not reach it, cannot show it as its Ovis is too old, or is not let in there any more. One this device reaches by itself can be too old as well. */
  connection: "connecting" | "live" | "lost" | "signed_out" | "off" | "update" | "refused";
  /** Of one that this device reaches by itself, as `Reached` has it. */
  cause?: Reached["cause"];
  again?: Reached["again"];
  renew?: Reached["renew"];
  /** Of one over SSH that is not reached: why, and what ends that in a terminal of the PC the page came from (`OtherPc`). */
  why?: string | undefined;
  command?: string | undefined;
  /** Lost only just now, which mostly is over before anybody could read of it: nothing is said yet. */
  brief: boolean;
  entities: ReadonlyMap<string, Entity>;
  /** When it last said something; null for a PC never seen. */
  seen: number | null;
  /** This device may only look: the PC takes no answer and no message from it. */
  watch: boolean;
  /** Since when it speaks over the line that there is now: one that fell silent is replaced without a cut. */
  line?: number | undefined;
}

/** What is kept of a PC between two visits. */
export interface PcKept { entities: readonly unknown[]; seen: number; watch?: boolean }

/** Said by the PC the page came from, and so until it says something else, also while it is not reached itself. */
export const isSaid = ({ connection, brief }: Pick<PcView, "connection" | "brief">): boolean => !brief && (connection === "off" || connection === "update" || connection === "refused");

/** The PC the page came from, whose address is none. */
const HERE: Reached = { address: "", id: null, name: "" };

/** So long what was closed here is not shown while its PC still tells of it: then it seems not to be closed after all. */
const CLOSED_MS = 10_000;
/** So long a connection may be gone before a person is told. */
const BRIEF_MS = 4_000;

/**
 * The PC the page came from and the others behind it, kept current over one event stream until it is closed: a browser
 * opens only six connections to one address, and a PC that is off takes nothing from the others.
 */
export class PcConnection {
  /** By address, also one that is not named yet. */
  #known = new Map<string, PcView>();
  #views: readonly PcView[] = [];
  /** All that a PC told, by its address, and what of it was closed here. */
  #told = new Map<string, ReadonlyMap<string, Entity>>();
  #closed = new Map<string, Set<string>>();
  #brief = new Map<string, ReturnType<typeof setTimeout>>();
  #changed = new Set<() => void>();
  readonly #stream: Stream;
  readonly #writings: Writings;

  /** `before` is what was kept of each PC, by its address. */
  constructor(private of: Reached = HERE, retryMs?: number, private readonly before = new Map<string, PcKept>(), /** The accounts are shown on this device. */ usage = false, private readonly collie = "Collie") {
    this.#place();
    this.#writings = new Writings(of.address);
    // of the PCs this device reaches by itself only the first is asked for others: the same ones may stand behind each
    const asked = `${of.id === null ? "others&" : ""}${usage ? "usage&" : ""}`;
    this.#stream = new Stream(async (signal, beside) => {
      const url = `${of.address}/v1/events?${asked}${this.#writings.begins(beside)}`;
      // a WebSocket has a connection of its own, where nothing else is in the way
      return beside && await overSocket(() => openSocket(url), async () => {}, signal)
        // without `no-store` Firefox lets one that asks for the same wait until the first has ended, which this never does
        || fetch(url, { signal, cache: "no-store" });
    }, {
      turned: () => this.#writings.turned(),
      word: () => { for (const view of this.#known.values()) if (view.connection === "live") view.seen = Date.now(); },
      event: (said) => { this.#writings.opened(); this.#hear(said); },
      end: (answer) => {
        this.#writings.ended();
        // an Ovis from before this client answers with its page: somebody went back to one
        if (answer?.ok) return this.#lose(of.address, "update");
        const out = answer?.status === 401 || answer?.status === 403;
        for (const view of [...this.#known.values()]) {
          if (view.address === of.address && answer?.status === 409) this.#lose(view.address, "update");
          else if (view.address === of.address || !isSaid(view)) this.#lose(view.address, out ? "signed_out" : "lost");
        }
      },
    }, retryMs);
  }

  /** The PC the page came from leads, and names the others. */
  readonly views = (): readonly PcView[] => this.#views;
  readonly subscribe = (changed: () => void): (() => void) => {
    this.#changed.add(changed);
    return () => { this.#changed.delete(changed); };
  };

  /** This device knows it by another name now. */
  name(of: Reached): void { this.of = of; this.#place(); }

  /** What stands under these keys was closed here; of a PC that is none of these nothing happens. */
  drop(address: string, keys: readonly string[]): void {
    const view = this.#known.get(address);
    if (!view) return;
    const told = this.#told.get(address) ?? view.entities, closed = this.#closed.get(address) ?? new Set(), now = keys.filter((key) => told.has(key));
    this.#told.set(address, told);
    this.#closed.set(address, closed);
    const show = (): void => this.#show(address, { entities: without(this.#told.get(address)!, closed) });
    for (const key of now) closed.add(key);
    if (now.length > 0) show();
    const back = (): void => void setTimeout(() => {
      // of a PC that is away nobody knows yet what it says now
      if (this.#at(address).connection !== "live" && this.#known.has(address)) return back();
      const late = now.filter((key) => closed.delete(key));
      if (late.length > 0) show();
    }, CLOSED_MS);
    back();
  }

  /** For a page that is looked at again. */
  wake(anew = false): void { this.#stream.wake(anew); }

  close(): void {
    this.#stream.close();
    this.#writings.ended();
    for (const timer of this.#brief.values()) clearTimeout(timer);
  }

  /** Collie has its name from here: the PC does not know in which language somebody reads. */
  #byKey(entities: readonly unknown[]): Map<string, Entity> {
    return new Map(entitiesIn(entities).map((entity) => [keyOf(entity), entity.kind === "pane" && isCollie(entity.id) ? { ...entity, title: entity.collie?.name ?? this.collie, agent: { id: entity.collie?.face ? `${COLLIE}-${entity.collie.face}` : COLLIE, name: entity.collie?.name ?? this.collie } } : entity]));
  }

  #at(address: string): PcView {
    const known = this.#known.get(address);
    if (known) return known;
    const { entities = [], seen = null, watch = false } = this.before.get(address) ?? {}, view: PcView = { address, id: null, name: "", connection: "connecting", brief: false, entities: this.#byKey(entities), seen, watch };
    this.#known.set(address, view);
    return view;
  }

  #place(): void {
    const { id, name, server, cause, again, update, renew } = this.of, pc = this.#at(this.of.address).entities.get("pc") as Pc | undefined;
    this.#views = [{ id, name: name || pc?.name || "", server: server ?? pc?.server, cause, again, update, renew }, ...id === null && pc?.others || []].map(({ id, name, server, way, update, brings, cut, cause, again, renew, why, command }: Omit<OtherPc, "id"> & Pick<PcView, "id" | "cause" | "again" | "renew">) => {
      const address = id === this.of.id ? this.of.address : this.#behind(id!), known = this.#at(address);
      const brief = cut ? false : known.brief;
      if (cut && known.brief) { clearTimeout(this.#brief.get(address)); this.#brief.delete(address); }
      if (known.id === id && known.name === name && known.server === server && known.way === way && known.update === update && known.brings === brings && known.cut === cut && known.brief === brief && known.cause === cause && known.again === again && known.renew === renew && known.why === why && known.command === command) return known;
      const now = { ...known, id, name, server, way, update, brings, cut, brief, cause, again, renew, why, command };
      this.#known.set(address, now);
      return now;
    });
  }
  #behind = (id: string): string => `${this.of.address}/pc/${encodeURIComponent(id)}`;

  #show(address: string, view: Partial<PcView>): void {
    this.#known.set(address, { ...this.#at(address), ...view });
    this.#place();
    for (const changed of this.#changed) changed();
  }

  #lose(address: string, connection: PcView["connection"]): void {
    const before = this.#at(address);
    if (before.connection === connection) return;
    // a PC that somebody disconnected is not a momentary cut
    const brief = !before.cut && (connection === "lost" || connection === "off") && (before.connection === "live" || before.brief);
    this.#show(address, { connection, brief });
    if (brief && !this.#brief.has(address)) this.#brief.set(address, setTimeout(() => { this.#brief.delete(address); this.#show(address, { brief: false }); }, BRIEF_MS));
  }

  #hear(said: unknown): void {
    const event = Event.safeParse(said);
    if (!event.success) return this.#writings.hear(said);
    const { data } = event, address = data.pc === undefined ? this.of.address : this.#behind(data.pc);
    if (data.type === "away") return this.#lose(address, data.why);
    const before = this.#told.get(address) ?? this.#at(address).entities, closed = this.#closed.get(address), told = this.#byKey(data.type === "all" ? data.entities : data.put), pc = told.get("pc") as Pc | undefined;
    // a runtime that has not answered since its Ovis was started does not say that nothing is open: once it has, all that is there is told
    const unread = pc?.version === null, was = before.get("pc") as Pc | undefined;
    if (unread && was) told.set("pc", { ...pc, workspaces: was.workspaces });
    const entities = data.type === "all" && !unread ? told : new Map([...before, ...told]);
    if (data.type === "change") for (const key of data.gone) entities.delete(key);
    // from now on what goes by that name is another one
    for (const key of closed ?? []) if (!entities.has(key)) closed!.delete(key);
    this.#told.set(address, entities);
    clearTimeout(this.#brief.get(address));
    this.#brief.delete(address);
    this.#show(address, { connection: "live", brief: false, entities: without(entities, closed ?? NONE), seen: Date.now(), ...data.type === "all" && { watch: data.watch ?? false, line: Date.now() } });
  }
}

const NONE: ReadonlySet<string> = new Set();
