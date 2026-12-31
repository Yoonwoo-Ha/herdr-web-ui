import { expect, test } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import type { Pane, Workspace } from "../../../packages/wire/v1.ts";
import type { PcView } from "./pc.ts";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })) });
const { familiesIn } = await import("./agent-order.ts");

interface Place { pc: PcView; workspace: Workspace; pane: Pane }
/** Panes of two PCs, which count them alike. `parent`: the place of the one that started it, which may be a terminal, itself, one that it started, or gone. */
const one = fc.record({ pc: fc.constantFrom("", "/pc/mini"), agent: fc.boolean(), parent: fc.option(fc.nat(7)), pinned: fc.boolean() });
interface One { pc: string; agent: boolean; parent: number | null; pinned: boolean }
const placesOf = (all: readonly One[]): Place[] => all.map(({ pc, agent, parent }, at) => ({
  pc: { address: pc } as PcView, workspace: { kind: "workspace", id: "w", name: "shop", panes: [], tabs: [] },
  pane: { kind: "pane", id: `p${at}`, title: `${at}`, folder: "/", status: agent ? "working" : "unknown", agent: agent ? { id: "pi", name: "Pi" } : null, ...parent === null ? {} : { parent: `p${parent}` } },
}));

test("Terminals that somebody finds beside the agents change nothing of those: each agent stands by itself or under the agent that started it, and each terminal by itself (#5483, #8891)", () => {
  fc.assert(fc.property(fc.array(one, { maxLength: 8 }), (all) => {
    const places = placesOf(all), pinned = new Set(places.filter((_, at) => all[at]!.pinned)), isPinned = (place: Place): boolean => pinned.has(place);
    const families = familiesIn(places, isPinned), isAgent = ({ pane }: Place): boolean => pane.agent !== null;
    expect(families.filter(([first]) => isAgent(first!))).toEqual(familiesIn(places.filter(isAgent), isPinned));
    expect(families.filter(([first]) => !isAgent(first!))).toEqual(places.filter((place) => !isAgent(place)).map((place) => [place]));
  }), { examples: [
    // a shell, and the agent that somebody started in it
    [[{ pc: "", agent: false, parent: null, pinned: false }, { pc: "", agent: true, parent: 0, pinned: false }]],
  ] });
});
