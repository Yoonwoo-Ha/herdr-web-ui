import type { Shape } from "../protocol/v1.ts";
import { panesIn } from "../protocol/shape.ts";
import { Refusal } from "./ask.ts";
import type { Herdr, Places } from "./herdr-put.ts";

interface Tab { id: string; shape: Shape; zoomed: boolean; focused: string }
interface Going { pane_id: string; destination: { type: string; workspace_id?: string; tab_id?: string; target_pane_id?: string; split?: "right" | "down"; ratio?: number } }
interface Space { id: string; tabs: Tab[]; front: number }
/** What may become of a call. never: it did not arrive. lost: it was done, and the answer did not come. late: it is done before the next one that is answered. */
export type Fault = "never" | "lost" | "late" | null;

const each = (shape: Shape, to: (pane: string) => Shape): Shape => "pane" in shape ? to(shape.pane) : { ...shape, first: each(shape.first, to), second: each(shape.second, to) };
export function without(shape: Shape, pane: string): Shape | null {
  if ("pane" in shape) return shape.pane === pane ? null : shape;
  const first = without(shape.first, pane), second = without(shape.second, pane);
  return first && second ? { ...shape, first, second } : first ?? second;
}

/** For tests: herdr 0.9.5 in memory, as far as src/app/api/panes.rs, src/app/actions.rs and src/layout.rs say what it refuses, what it closes and whom it focuses. A pane keeps its id here, as PaneIds has it do. */
export class Model implements Herdr {
  spaces: Space[] = [];
  active = 0;
  calls: string[] = [];
  /** By how many calls were there before, and by what it is. */
  fault: (call: number, method: string) => Fault = () => null;
  /** Called before each. */
  meanwhile: (call: number, method: string) => void = () => {};
  mayFirst = true;
  #late: (() => void)[] = [];
  #tabs = 0;
  /** Another one once herdr was started anew. */
  run = 1;

  space(...shapes: Shape[]): Space {
    const space: Space = { id: `w${this.spaces.length + 1}`, tabs: [], front: 0 };
    this.spaces.push(space);
    for (const shape of shapes) this.tab(space, shape);
    return space;
  }
  tab(space: Space, shape: Shape): Tab { const tab: Tab = { id: `${space.id}:t${++this.#tabs}`, shape, zoomed: false, focused: panesIn(shape)[0]! }; space.tabs.push(tab); return tab; }
  tabs(): Tab[] { return this.spaces.flatMap(({ tabs }) => tabs); }
  all(): string[] { return this.tabs().flatMap(({ shape }) => panesIn(shape)); }
  at(pane: string): [Space, Tab] | undefined { for (const space of this.spaces) for (const tab of space.tabs) if (panesIn(tab.shape).includes(pane)) return [space, tab]; return undefined; }
  front(): string { const space = this.spaces[this.active]!; return space.tabs[space.front]!.focused; }
  choose(pane: string): void { const [space, tab] = this.at(pane)!; [this.active, space.front, tab.focused] = [this.spaces.indexOf(space), space.tabs.indexOf(tab), pane]; }
  /** What was given up is done all the same, in its order. */
  settle(): void { for (const one of this.#late.splice(0)) one(); }

  async ask(method: string, params: object, first: boolean): Promise<unknown> {
    if (first && !this.mayFirst) throw new Error("revoked");
    return this.#call(method, () => this.#do(method, params as Record<string, string>));
  }
  async move(params: object, first: boolean): Promise<Awaited<ReturnType<Herdr["move"]>>> {
    if (first && !this.mayFirst) throw new Error("revoked");
    return this.#call("pane.move", () => this.#move(params as Going));
  }
  look(): Promise<Places> {
    return this.#call("session.snapshot", () => ({
      panes: this.spaces.flatMap(({ id, tabs }) => tabs.flatMap((tab) => panesIn(tab.shape).map((pane) => ({ pane_id: pane, terminal_id: `${pane}.${this.run}`, tab_id: tab.id, workspace_id: id })))),
      tabs: this.spaces.flatMap(({ id, tabs }) => tabs.map((tab) => ({ tab_id: tab.id, workspace_id: id }))),
      layouts: this.tabs().map((tab) => ({ tab_id: tab.id, zoomed: tab.zoomed, focused_pane_id: tab.focused, shape: tab.shape })),
      focused_pane_id: this.front(),
    }));
  }

  async #call<Answer>(method: string, act: () => Answer): Promise<Answer> {
    const call = this.calls.push(method) - 1, silent = (): never => { throw new Refusal(`${method}: no answer`, "unsure"); };
    this.meanwhile(call, method);
    const fault = this.fault(call, method);
    if (fault === "never") return silent();
    if (fault === "late") { this.#late.push(() => { try { act(); } catch { /* nobody hears of it */ } }); return silent(); }
    this.settle();
    const answer = structuredClone(act());
    return fault === "lost" ? silent() : answer;
  }
  #do(method: string, params: Record<string, string>): unknown {
    const pane = params["pane_id"] ?? params["source_pane_id"] ?? "", at = this.at(pane);
    if (method === "tab.move") {
      const space = this.spaces.find(({ tabs }) => tabs.some(({ id }) => id === params["tab_id"]))!, front = space.tabs[space.front], from = space.tabs.findIndex(({ id }) => id === params["tab_id"]), to = Number(params["insert_index"]);
      const [tab] = space.tabs.splice(from, 1);
      space.tabs.splice(to > from ? to - 1 : to, 0, tab!);
      space.front = space.tabs.indexOf(front!);
      return {};
    }
    if (!at) throw new Refusal(`pane ${pane} not found`, "pane_not_found");
    const [, tab] = at;
    if (method === "pane.focus") this.choose(pane);
    // to show one alone, or to end that, takes its focus there
    else if (method === "pane.zoom") { this.choose(pane); tab.zoomed = params["mode"] === "on" && "split" in tab.shape; }
    else if (method === "pane.swap") {
      const other = params["target_pane_id"]!;
      if (this.at(other)?.[1] !== tab || other === pane) throw new Error("cross_tab");
      tab.shape = each(tab.shape, (id) => ({ pane: id === pane ? other : id === other ? pane : id }));
      this.choose(pane);
    } else throw new Error(method);
    return {};
  }
  #move({ pane_id: pane, destination: to }: Going): Awaited<ReturnType<Herdr["move"]>> {
    const at = this.at(pane);
    if (!at) throw new Refusal(`pane ${pane} not found`, "pane_not_found");
    const [space, tab] = at, into = to.type === "tab" ? this.tabs().find(({ id }) => id === to.tab_id) : undefined, home = this.spaces.find(({ id }) => id === to.workspace_id);
    if (to.type === "tab" ? !into || !panesIn(into.shape).includes(to.target_pane_id!) : !home) throw new Refusal("target not found", "target_not_found");
    if (into === tab) throw new Error("herdr left it where it was: same_tab");
    if (tab.zoomed || into?.zoomed) throw new Error("herdr left it where it was: zoomed_tab");
    const front = this.spaces[this.active], left = without(tab.shape, pane);
    if (left) { tab.shape = left; if (tab.focused === pane) tab.focused = panesIn(left)[0]!; } else {
      const gone = space.tabs.indexOf(tab);
      space.tabs.splice(gone, 1);
      space.front = Math.max(0, gone <= space.front ? space.front - 1 : space.front);
    }
    let made: Tab | null = null;
    if (into) into.shape = each(into.shape, (id) => id === to.target_pane_id ? { split: to.split!, share: to.ratio!, first: { pane: id }, second: { pane } } : { pane: id }); else made = this.tab(home!, { pane });
    if (space.tabs.length === 0) this.spaces.splice(this.spaces.indexOf(space), 1);
    this.active = Math.max(0, this.spaces.includes(front!) ? this.spaces.indexOf(front!) : Math.min(this.active, this.spaces.length - 1));
    return { created_tab: made && { tab_id: made.id }, source_layout: left && { focused_pane_id: tab.focused } };
  }
}
