import { expect, it } from "bun:test";
import { movesTo } from "./moves.ts";

/** What herdr does with one move. */
function moved(order: string, moves: readonly { id: string; at: number }[]): string {
  const now = order.split(" ");
  for (const { id, at } of moves) { const was = now.indexOf(id); now.splice(at, 0, id); now.splice(was < at ? was : was + 1, 1); }
  return now.join(" ");
}

it("moves no more workspaces than it has to", () => {
  const each = (order: string, wanted: string, ...ids: string[]): void => { const moves = movesTo(order.split(" "), wanted.split(" ")); expect([moved(order, moves), moves.map(({ id }) => id)]).toEqual([wanted, ids]); };
  each("a b c d", "a b c d");
  each("a b c d", "b c d a", "a");
  each("a b c d", "d a b c", "d");
  each("a b c d e", "a d b c e", "d");
  each("a b c d", "b a d c", "a", "c");
  each("a b c d", "d c b a", "c", "b", "a");
});

it("leaves out what is gone, and puts what is not named behind", () => {
  const moves = movesTo(["a", "b", "c"], ["c", "gone", "c"]);
  expect([moves, moved("a b c", moves)]).toEqual([[{ id: "c", at: 0 }], "c a b"]);
});
