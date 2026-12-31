import { expect, it } from "bun:test";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { highOf, ticksIn, tickOf } from "./ticks.ts";

it("gives each message a tick on the map of a chat, at least 4 px from the next one, or as many that follow each other share one where that has no room, and none where fewer than four would stand there (#2757, #1289)", () => {
  fc.assert(fc.property(fc.nat({ max: 3_000 }), fc.oneof(fc.integer({ min: -200, max: 60 }), fc.nat({ max: 2_000 })), (count, room) => {
    const ticks = ticksIn(count, room);
    if (count < 4 || room < 12) return expect(ticks).toEqual([]);
    expect(highOf(count, room)).toBeLessThanOrEqual(room);
    expect(highOf(count, room) / (ticks.length - 1)).toBeGreaterThanOrEqual(4);
    if ((count - 1) * 4 <= room) expect(ticks).toHaveLength(count);
    const shared = ticks.map(() => [] as number[]);
    for (let one = 0; one < count; one++) shared[tickOf(one, count, ticks.length)]!.push(one);
    expect(shared.flat()).toEqual(Array.from({ length: count }, (_, one) => one));
    expect(Math.max(...shared.map(({ length }) => length)) - Math.min(...shared.map(({ length }) => length))).toBeLessThanOrEqual(1);
    // each leads to the first of its own, and the last one to where the chat ends
    expect(ticks).toEqual(shared.map((all, tick) => all.at(tick === ticks.length - 1 ? -1 : 0)!));
  }), { examples: [[4, 10], [4, 4], [600, 520]] });
});
