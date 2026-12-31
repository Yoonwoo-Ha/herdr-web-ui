import { expect, test } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import type { Entity } from "../../../packages/wire/v1.ts";
import type { PcView } from "./pc.ts";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), localStorage: globalThis.localStorage ?? { getItem: () => null, setItem: () => {}, removeItem: () => {} }, location: globalThis.location ?? new URL("http://localhost/next/") });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { stripPcs } = await import("./strip-groups.ts");

/** A pane as omo-herdr-dag calls the one that it opens beside an OmO, `DAG · ` and the first signs of a conversation, and others that only sound like it. */
const graph = fc.stringMatching(/^[0-9a-f]{8}$/).map((id) => ({ title: `DAG · ${id}`, agent: null })), title = fc.constantFrom("DAG · notes", "DAG · research", "DAG · 01a10998 of the shop", "See DAG · 01a10998", "OmO DAG", "shop", "");
const pane = fc.oneof(graph, title.map((title) => ({ title, agent: null })), fc.oneof(title, graph.map(({ title }) => title)).map((title) => ({ title, agent: { id: "omo", name: "OmO" } })));
const isGraph = ({ title, agent }: { title: string; agent: object | null }): boolean => agent === null && /^DAG · [0-9a-f]{8}$/.test(title);

test("the folded strip has each pane, but for one behind another in which OmO's graph is drawn, as long as nobody is in that, and leaves out no workspace (#447)", () => {
  fc.assert(fc.property(fc.array(fc.array(pane, { minLength: 1, maxLength: 4 }), { minLength: 1, maxLength: 3 }), fc.nat(3), fc.nat(5), (workspaces, w, p) => {
    const chosen = `|w${w}p${p}`, name = (w: number, p: number): string => `w${w}p${p}`;
    const entities: Entity[] = [{ kind: "pc", workspaces: workspaces.map((_, w) => `w${w}`) } as unknown as Entity, ...workspaces.flatMap((panes, w): Entity[] => [
      { kind: "workspace", id: `w${w}`, name: `shop ${w}`, panes: panes.map((_, p) => name(w, p)), tabs: [`t${w}`] }, ...panes.map((one, p): Entity => ({ kind: "pane", id: name(w, p), status: "idle", folder: "/shop", ...one })),
    ])];
    const pc: PcView = { id: null, address: "", name: "", connection: "live", brief: false, seen: 1, watch: false, entities: new Map(entities.map((one) => [one.kind === "pc" ? "pc" : `${one.kind}:${one.id}`, one])) };
    expect(stripPcs([pc], chosen).flatMap(({ projects }) => projects.flatMap(({ items }) => items.map(({ key }) => key)))).toEqual(workspaces.flatMap((panes, w) => panes.flatMap((one, p) => isGraph(one) && p > 0 && `|${name(w, p)}` !== chosen ? [] : [`|${name(w, p)}`])));
  }), { examples: [
    [[[{ title: "Order", agent: { id: "omo", name: "OmO" } }, { title: "DAG · 01a10998", agent: null }]], 0, 0],
    // somebody calls a terminal of theirs nearly the same
    [[[{ title: "shop", agent: null }, { title: "DAG · notes", agent: null }]], 0, 0],
    // each OmO is closed by now
    [[[{ title: "DAG · 01a10998", agent: null }, { title: "DAG · 5b0c77de", agent: null }], [{ title: "shop", agent: null }]], 1, 0],
  ] });
});
