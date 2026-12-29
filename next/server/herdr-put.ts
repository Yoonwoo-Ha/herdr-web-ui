import { fair, isBeside, panesIn } from "../protocol/shape.ts";
import type { Change, Edge, Shape } from "../protocol/v1.ts";
import { Refusal } from "./ask.ts";

export interface Places {
  panes: readonly { pane_id: string; terminal_id: string; tab_id: string; workspace_id: string }[];
  tabs: readonly { tab_id: string; workspace_id: string }[];
  layouts: readonly { tab_id: string; zoomed: boolean; focused_pane_id: string; shape: Shape }[];
  focused_pane_id?: string | null | undefined;
}
interface Moved { created_tab?: { tab_id: string } | null | undefined; source_layout?: { focused_pane_id: string } | null | undefined }
export interface Herdr {
  /** One call that changes something. `first`: nothing has been changed yet, so that it may still be refused to a device that lost its right. Half way is no place to stop. */
  ask(method: string, params: object, first: boolean): Promise<unknown>;
  move(params: object, first: boolean): Promise<Moved>;
  look(): Promise<Places>;
}
interface One { pane: string; beside: string; side: Edge; share: number; /** It stands there only with that share. */ exact?: boolean; from: string; in: string }

export const MOVED = "Somebody moved it meanwhile", ANEW = "The terminals began anew", GONE = "There is no such pane any more";
export const BACK = "It is back in its tab, but not where it was let go of", WAITS = "It goes on in a tab of its own", PART = "Only a part of the tab went there. The rest is where it was";
const SILENT = "The terminals did not answer";
/** So often it is looked again once something has begun: what became of a call that was not answered is only known by that. */
const LOOKS = 3;
const isLost = (error: unknown): boolean => error instanceof Refusal && error.kind === "unsure";
/** A call was not answered, but a look since then was: herdr does one thing after the other, so that look has what became of it. */
class Heard extends Error {}

/** Moves panes on herdr 1, which puts one of ANOTHER tab right of or under a pane, and does no more: within a tab one goes out to a tab of its own first, and to the left or above it changes places afterwards. */
class Mover {
  #now!: Places;
  #begun = false;
  /** Where herdr's own focus is to be in the end, and where a call of ours may have left it since the last look, null for anywhere. Found elsewhere somebody chose that, and it counts. */
  #back: string | null = null;
  #ours: ReadonlySet<string | null> | null = new Set();
  /** The panes that stood alone in front of their tab: herdr moves nothing out of such a tab nor into it. */
  readonly #alone = new Map<string, string>();
  /** Which program each pane had when this began. herdr gives its ids again once it has been started anew. */
  #terminals: ReadonlyMap<string, string> | undefined;

  constructor(private readonly herdr: Herdr) {}

  #at(id: string): Places["panes"][number] | undefined { return this.#now.panes.find(({ pane_id }) => pane_id === id); }
  tabOf(id: string): string | undefined { return this.#at(id)?.tab_id; }
  #shape(tab: string): Shape | undefined { return this.#now.layouts.find(({ tab_id }) => tab_id === tab)?.shape; }

  async look(): Promise<Places> {
    for (let left = LOOKS; ; left--) try { this.#now = await this.herdr.look(); break; } catch (error) {
      if (!isLost(error)) throw error;
      if (!this.#begun) throw new Error(`${SILENT}, and it is where it was`, { cause: error });
      if (left === 1) throw new Refusal(`${SILENT}, and it may have been done`, "unsure");
    }
    const { panes, focused_pane_id: front = null } = this.#now;
    this.#terminals ??= new Map(panes.map(({ pane_id, terminal_id }) => [pane_id, terminal_id]));
    if (panes.length > 0 && !panes.some(({ pane_id, terminal_id }) => this.#terminals!.get(pane_id) === terminal_id)) throw new Error(ANEW);
    if (this.#ours && !this.#ours.has(front)) this.#back = front;
    this.#ours = new Set([front]);
    return this.#now;
  }

  /** `focus`: where the call may leave herdr's focus, null for anywhere. */
  async #act<Answer>(call: (first: boolean) => Promise<Answer>, focus: readonly string[] | null): Promise<Answer> {
    const first = !this.#begun, had = this.#ours;
    this.#begun = true;
    this.#ours = focus && this.#ours && new Set([...this.#ours, ...focus]);
    try { return await call(first); } catch (error) {
      if (!isLost(error)) {
        // it was refused, and nothing is changed yet: the next one may be refused to the device just as well
        if (first) this.#begun = false;
        this.#ours = had;
        throw error;
      }
      await this.look();
      throw new Heard(SILENT);
    }
  }

  async #zoom(pane_id: string, mode: "on" | "off"): Promise<void> {
    await this.#act((first) => this.herdr.ask("pane.zoom", { pane_id, mode }, first), [pane_id]);
    this.#ours = new Set([pane_id]);
  }
  async #unzoom(...tabs: readonly (string | undefined)[]): Promise<void> {
    for (const { tab_id, zoomed, focused_pane_id: pane } of this.#now.layouts) if (zoomed && tabs.includes(tab_id)) {
      this.#alone.set(pane, tab_id);
      await this.#zoom(pane, "off").catch(async (error: unknown) => {
        if (error instanceof Heard) return;
        if (!(error instanceof Refusal && error.kind === "pane_not_found")) throw error;
        await this.look();
      });
    }
  }

  async #move(pane: string, destination: object): Promise<Moved> {
    // the focus that it has goes to one that stays in its tab, and with the last one of that to another tab
    const stay = this.#now.panes.filter(({ pane_id, tab_id }) => pane_id !== pane && tab_id === this.tabOf(pane)).map(({ pane_id }) => pane_id), leads = !this.#ours || this.#ours.has(pane);
    const done = await this.#act((first) => this.herdr.move({ pane_id: pane, destination, focus: false }, first), !leads ? [] : stay.length > 0 ? stay : null);
    if (leads) this.#ours = done.source_layout ? new Set([done.source_layout.focused_pane_id]) : null;
    return done;
  }

  /** Why it did not come right of or under `target` in the tab `wanted`, or null where it did. `stands`: the tab it comes from. */
  async #into(pane: string, wanted: string, target: string, split: "right" | "down", ratio: number, stands: string | undefined, share?: number): Promise<string | null> {
    try {
      await this.#unzoom(stands, wanted);
      await this.#move(pane, { type: "tab", tab_id: wanted, target_pane_id: target, split, ratio });
      return null;
    } catch (error) {
      if (!(error instanceof Heard)) await this.look();
      if (!this.#at(pane)) return GONE;
      if (this.tabOf(pane) === stands) return error instanceof Error ? error.message : String(error);
      return this.tabOf(pane) === wanted && isBeside(this.#shape(wanted)!, [pane], target, split, share) ? null : MOVED;
    }
  }

  /** Out to a tab of its own, which it answers. */
  async out(pane: string, workspace_id: string, label: string | null): Promise<string> {
    const from = this.tabOf(pane);
    for (let left = 2; ; left--) {
      let made: string | undefined, cause: unknown;
      try {
        await this.#unzoom(from);
        made = (await this.#move(pane, { type: "new_tab", workspace_id, label })).created_tab?.tab_id;
        await this.look();
      } catch (error) {
        cause = error;
        if (!(error instanceof Heard)) await this.look();
      }
      const now = this.#at(pane);
      if (!now) throw new Error(GONE, { cause });
      // the tab that was made, or one of its own in that workspace, is what was asked for; anywhere else somebody has put it
      if (now.tab_id !== from && now.workspace_id === workspace_id && (now.tab_id === made || "pane" in this.#shape(now.tab_id)!)) return now.tab_id;
      if (now.tab_id !== from || cause === undefined) throw new Error(MOVED, { cause });
      if (left === 1) throw cause;
    }
  }

  /** One pane beside another one. */
  async one({ pane, beside, side, share, exact, from, in: wanted }: One): Promise<void> {
    await this.look();
    const at = this.#at(pane), wants = exact ? share : undefined, before = side === "left" || side === "up", split = side === "left" || side === "right" ? "right" : "down", ratio = before ? share : 1 - share, same = from === wanted;
    if (!at || !this.#at(beside) || pane === beside) throw new Error(GONE);
    if (at.tab_id === wanted && this.tabOf(beside) === wanted && isBeside(this.#shape(wanted)!, [pane], beside, side, wants)) return;
    if (at.tab_id !== from || this.tabOf(beside) !== wanted) throw new Error(MOVED);
    // herdr moves none within a tab
    const stands = same ? await this.out(pane, at.workspace_id, null) : from;
    let why = await this.#into(pane, wanted, beside, split, ratio, stands, before ? undefined : wants);
    // once more, unless somebody took one of the two away
    if (why !== null && this.tabOf(pane) === stands && this.tabOf(beside) === wanted) why = await this.#into(pane, wanted, beside, split, ratio, stands, before ? undefined : wants);
    if (why !== null && same && this.tabOf(pane) === stands) {
      for (const { pane_id } of this.#now.panes.filter(({ tab_id }) => tab_id === wanted)) if (await this.#into(pane, wanted, pane_id, "right", .5, stands) === null) throw new Error(BACK);
      throw new Error(WAITS);
    }
    if (why !== null) throw new Error(this.#at(pane) && this.tabOf(beside) !== wanted ? this.#at(beside) ? MOVED : GONE : why);
    this.#alone.clear();
    if (before) await this.#before(pane, beside, side, wanted, wants);
  }

  /** It has come right of or under that one, and is to stand before it. */
  async #before(pane: string, beside: string, side: Edge, tab: string, share: number | undefined, tries = 2): Promise<void> {
    // it may have another id by now, and somebody may have chosen another pane
    const { focused_pane_id: front } = await this.look(), now = this.#shape(tab) ?? { pane: "" }, after = side === "left" ? "right" : "down";
    // somebody has brought it there, or elsewhere
    if (isBeside(now, [pane], beside, side, share)) return;
    if (!isBeside(now, [pane], beside, after)) throw new Error(this.#at(pane) ? MOVED : GONE);
    // herdr's focus goes to the one that is named first: to the one that has it, so that what is typed in its own window goes nowhere else
    const [one, other] = front === beside ? [beside, pane] : [pane, beside];
    try { await this.#act((first) => this.herdr.ask("pane.swap", { source_pane_id: one, target_pane_id: other }, first), [one]); this.#ours = new Set([one]); } catch (error) {
      if (!(error instanceof Heard)) await this.look();
      if (tries > 1) return await this.#before(pane, beside, side, tab, share, tries - 1);
      const shape = this.#shape(tab) ?? { pane: "" };
      if (isBeside(shape, [pane], beside, side, share)) return;
      if (!isBeside(shape, [pane], beside, after)) throw new Error(MOVED, { cause: error });
      throw new Error(`It went ${side === "left" ? "right of" : "under"} it, not ${side === "left" ? "left of" : "above"}`, { cause: error });
    }
  }

  /** All panes of a tab after the first of them, and whether each that still runs is there in the end. */
  async all(shape: Shape, from: string, to: string): Promise<void> {
    await this.rest(shape, from, to).catch((error: unknown) => { throw isLost(error) ? error : new Error(PART, { cause: error }); });
    const { panes } = await this.look(), all = panesIn(shape), tabs = panes.filter(({ pane_id }) => all.includes(pane_id)).map(({ tab_id }) => tab_id);
    if (tabs.some((tab) => tab !== to)) throw new Error(tabs.includes(to) ? PART : MOVED);
  }
  /** All other panes of a tab after the first of them, which stands where the tab is to go: each beside ONE that is there, with its share. */
  async rest(shape: Shape, from: string, to: string): Promise<void> {
    if ("pane" in shape) return;
    await this.one({ pane: panesIn(shape.second)[0]!, beside: panesIn(shape.first)[0]!, side: shape.split, share: 1 - shape.share, from, in: to });
    await this.rest(shape.first, from, to);
    await this.rest(shape.second, from, to);
  }

  /** Before that tab of its workspace, or behind them all. */
  async place(tab: string, before: string | null): Promise<void> {
    const { tabs } = await this.look(), own = tabs.find(({ tab_id }) => tab_id === tab)?.workspace_id, order = tabs.filter(({ workspace_id }) => workspace_id === own).map(({ tab_id }) => tab_id);
    const at = before === null ? order.length : order.indexOf(before);
    // one that is gone since leaves it at the end
    if (at < 0 || order[at - 1] === tab || order[at] === tab) return;
    await this.#act((first) => this.herdr.ask("tab.move", { tab_id: tab, insert_index: at }, first), []);
  }

  /** What stood alone in a tab stands so again where that was left as it was, and herdr's own window is where somebody had it. `first`: a pane that was moved, and the tab it stood in. */
  async over(first: string, from: string): Promise<void> {
    if (!this.#begun) return;
    try {
      // it may just have come back there
      if (this.#alone.size > 0) await this.look();
      if (this.tabOf(first) === from) for (const [pane, tab] of this.#alone) if (this.tabOf(pane) === tab) await this.#zoom(pane, "on").catch(() => {});
      // once more where that call never came there
      for (let left = 2; left > 0; left--) {
        await this.look();
        // that window stays at the tab it had in front, also where that very pane has left it
        const to = this.#back === first && this.tabOf(first) !== from ? this.#now.layouts.find(({ tab_id }) => tab_id === from)?.focused_pane_id : this.#back;
        if (!to || to === this.#now.focused_pane_id || !this.#at(to)) return;
        this.#ours = this.#ours && new Set([...this.#ours, to]);
        try { await this.herdr.ask("pane.focus", { pane_id: to }, false); return; } catch (error) { if (!isLost(error)) throw error; }
      }
    } catch (error) {
      // what was moved then may be another one's by now: nobody is told that it was done
      if (error instanceof Error && error.message === ANEW) throw error;
      /* else only that window shows another one */
    }
  }
}

/** The shape of the tab `from`, where the pane is still in it. */
async function standsIn(mover: Mover, pane: string, from: string): Promise<{ shape: Shape; at: Places["panes"][number] }> {
  const { panes, layouts } = await mover.look(), at = panes.find(({ pane_id }) => pane_id === pane), shape = layouts.find(({ tab_id }) => tab_id === at?.tab_id)?.shape;
  if (!at || !shape) throw new Error(GONE);
  if (at.tab_id !== from) throw new Error(MOVED);
  return { shape, at };
}

type Asked<What extends Change["do"]> = Extract<Change, { do: What }>;
/** A pane, or `all` of its tab as it stands, beside another one. */
export async function put(herdr: Herdr, { pane, all, beside, side, share: given, from, in: wanted }: Asked<"put">): Promise<void> {
  const mover = new Mover(herdr), share = given === undefined ? .5 : fair(given);
  let first = pane;
  try {
    if (!all) return await mover.one({ pane, beside, side, share, exact: given !== undefined, from, in: wanted });
    if (from === wanted) throw new Error("It is in that tab already");
    const { shape } = await standsIn(mover, pane, from);
    first = panesIn(shape)[0]!;
    await mover.one({ pane: first, beside, side, share, from, in: wanted });
    await mover.all(shape, from, wanted);
  } finally { await mover.over(first, from); }
}

/** A pane, or `all` of its tab, as a tab of its own in a workspace. `nameOf`: what somebody called a tab, which goes along with all of it. */
export async function ownTab(herdr: Herdr, { pane, all, workspace, before, from }: Asked<"own_tab">, nameOf: (tab: string) => string | null): Promise<void> {
  const mover = new Mover(herdr);
  let first = pane;
  try {
    const { shape, at } = await standsIn(mover, pane, from), whole = all === true || "pane" in shape;
    if (whole && at.workspace_id === workspace) return await mover.place(from, before);
    if (whole) first = panesIn(shape)[0]!;
    const made = await mover.out(first, workspace, whole ? nameOf(from) : null);
    if (whole) await mover.all(shape, from, made);
    await mover.place(made, before);
  } finally { await mover.over(first, from); }
}
