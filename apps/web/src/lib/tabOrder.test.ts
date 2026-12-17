import { describe, expect, it } from "bun:test";
import { groupTabBoundary, herdrTabBoundary, movedTabOrder } from "./tabOrder.ts";

const drawnOf = (order: readonly string[], pinned: ReadonlySet<string>): string[] => [...order.filter((id) => pinned.has(id)), ...order.filter((id) => !pinned.has(id))];

function permutations(ids: readonly string[]): string[][] {
  if (ids.length < 2) return [[...ids]];
  return ids.flatMap((id, at) => permutations([...ids.slice(0, at), ...ids.slice(at + 1)]).map((rest) => [id, ...rest]));
}

function subsets(ids: readonly string[]): Set<string>[] {
  return Array.from({ length: 2 ** ids.length }, (_, mask) => new Set(ids.filter((_, at) => (mask >> at) & 1)));
}

describe("a move asked for in the drawn row, told to herdr in its own order", () => {
  it("is the same boundary while no tab is pinned", () => {
    const order = ["a", "b", "c", "d"];
    expect(herdrTabBoundary(order, order, 0, "d", 1)).toBe(1);
    expect(herdrTabBoundary(order, order, 0, "a", 4)).toBe(4);
    expect(herdrTabBoundary(order, order, 0, "b", 1)).toBeNull();
  });

  it("puts the tab beside the same neighbour of its group in herdr's order", () => {
    const order = ["a", "b", "c", "d"];
    expect(herdrTabBoundary(order, ["c", "a", "b", "d"], 1, "b", 1)).toBe(0);
    expect(herdrTabBoundary(order, ["b", "d", "a", "c"], 2, "d", 0)).toBe(1);
    expect(herdrTabBoundary(order, ["b", "d", "a", "c"], 2, "a", 4)).toBe(3);
  });

  it("moves no tab out of its group", () => {
    const order = ["a", "b", "c", "d"];
    expect(herdrTabBoundary(order, ["c", "a", "b", "d"], 1, "a", 0)).toBeNull();
    expect(herdrTabBoundary(order, ["c", "a", "b", "d"], 1, "c", 2)).toBeNull();
  });

  it("draws every allowed move as asked, for every order, pin set and boundary of four tabs", () => {
    const ids = ["a", "b", "c", "d"];
    let moves = 0;
    for (const order of permutations(ids)) for (const pinned of subsets(ids)) {
      const drawn = drawnOf(order, pinned);
      for (const tabId of ids) for (let boundary = 0; boundary <= ids.length; boundary++) {
        const asked = movedTabOrder(drawn, tabId, boundary);
        const told = herdrTabBoundary(order, drawn, pinned.size, tabId, boundary);
        const stays = asked !== null && pinned.has(tabId) === (asked.indexOf(tabId) < pinned.size);
        if (!stays) { expect(told).toBeNull(); continue; }
        expect(told).not.toBeNull();
        expect(drawnOf(movedTabOrder(order, tabId, told!)!, pinned)).toEqual(asked);
        moves += 1;
      }
    }
    expect(moves).toBeGreaterThan(0);
  });
});

describe("a boundary held inside the tab's own group", () => {
  const drawn = ["p1", "p2", "a", "b", "c"];

  it("keeps a pinned tab among the pinned and the others after them", () => {
    expect(groupTabBoundary(drawn, 2, "p1", 4)).toBe(2);
    expect(groupTabBoundary(drawn, 2, "p2", 0)).toBe(0);
    expect(groupTabBoundary(drawn, 2, "b", 0)).toBe(2);
    expect(groupTabBoundary(drawn, 2, "a", 5)).toBe(5);
  });

  it("leaves every boundary as it is where no tab is pinned", () => {
    for (let boundary = 0; boundary <= drawn.length; boundary++) expect(groupTabBoundary(drawn, 0, "b", boundary)).toBe(boundary);
  });
});
