import { expect, it, spyOn } from "bun:test";
import { OnTheirWay } from "./on-their-way.ts";

/** A page that gives one of `size` bytes each 22 ms for so long, over a line of `there` ms there and back that takes `wide` bytes a ms, to a window that needs 12 ms for each. */
function line(there: number, wide: number, size = 125_000, until = 8_000) {
  let now = 0;
  using _clock = spyOn(performance, "now").mockImplementation(() => now);
  const way = new OnTheirWay(), answers: number[] = [], ages: number[] = [];
  let free = 0, most = 0, bytes = 0, shown = 0;
  for (let made = 0; now < until; now++) {
    while (answers.length && answers[0]! <= now) { answers.shift(); way.seen(1); shown++; }
    // the newest one waits for its turn
    if (now % 22 === 0) made = now;
    if (made < 0 || !way.takes(size)) continue;
    way.goes(size);
    free = Math.max(free, now) + size / wide;
    const seen = free + there / 2 + 12;
    answers.push(seen + there / 2);
    if (now > until / 2) ages.push(seen - made);
    made = -1;
    most = Math.max(most, way.count);
    bytes = Math.max(bytes, way.count * size);
  }
  ages.sort((a, b) => a - b);
  return { most, bytes, aSecond: Math.round(shown / until * 1_000), age: ages[ages.length >> 1]!, late: ages[Math.floor(ages.length * 0.95)]! };
}

it("sends a far viewer more pictures at a time where the line is wide, and no near one", () => {
  // two in 180 ms would be 11 a second
  const far = line(150, 6_250);
  expect(far.aSecond).toBeGreaterThan(30);
  expect(far.age).toBeLessThan(130);
  // there two are nearly all that come
  expect(line(20, 6_250).most).toBeLessThanOrEqual(3);
  expect(line(0, 1e6).most).toBeLessThanOrEqual(2);
});

it("lets no more of them stand in a queue on a narrow line than two would", () => {
  // two at a time over 10 Mbit: one is 100 ms on its way there, and the answer 75 back
  const { most, age, late } = line(150, 1_250);
  // one more is tried once, which tells
  expect(most).toBeLessThanOrEqual(3);
  expect(age).toBeLessThan(75 + 12 + 100 + 30);
  // and of twenty no more than one is older than it would be with two
  expect(late).toBeLessThan(75 + 12 + 2 * 100 + 22);
});

it("sends a window one at a time once a picture stood there behind another one, and tries two again a while later", () => {
  let now = 0;
  using _clock = spyOn(performance, "now").mockImplementation(() => now);
  const way = new OnTheirWay(), fills = (): number => { while (way.takes(100_000)) way.goes(100_000); return way.count; };
  expect(fills()).toBe(2);
  now += 60;
  way.seen(2, true);
  expect(fills()).toBe(1);
  for (let n = 0; n < 60; n++) { now += 60; way.seen(1); expect(fills()).toBe(1); }
  for (let n = 0; n < 20; n++) { now += 60; way.seen(1); if (fills() === 2) return; }
  throw new Error("not tried again");
});

it("never has so much on its way that the host would close the connection", () => {
  expect(line(150, 100_000, 300_000).bytes).toBeLessThanOrEqual(768 * 1024);
  expect(line(150, 100_000, 900_000).most).toBe(1);
});

it("is back at two once a line gets narrow, and goes up again as it is wide", () => {
  let now = 0;
  using _clock = spyOn(performance, "now").mockImplementation(() => now);
  const way = new OnTheirWay(), fills = (): number => { while (way.takes(90_000)) way.goes(90_000); return way.count; };
  const answers = (ms: number, times: number): void => { for (let n = 0; n < times; n++) { fills(); now += ms; way.seen(way.count); } };
  answers(200, 10);
  expect(fills()).toBe(8);
  now += 600;
  way.seen(way.count);
  answers(600, 12);
  expect(fills()).toBe(2);
  now += 200;
  way.seen(way.count);
  answers(200, 100);
  expect(fills()).toBe(8);
});

it("forgets how soon a large picture came once, also for the smaller ones", () => {
  let now = 0;
  using _clock = spyOn(performance, "now").mockImplementation(() => now);
  const way = new OnTheirWay(), fills = (): number => { while (way.takes(60_000)) way.goes(60_000); return way.count; };
  way.goes(200_000);
  now += 60;
  way.seen(1);
  now += 70_000;
  for (let n = 0; n < 20; n++) { fills(); now += 200; way.seen(way.count); }
  expect(fills()).toBe(8);
});

it("hears that a picture stood in the window also of one that was sent before there were more", () => {
  let now = 0;
  using _clock = spyOn(performance, "now").mockImplementation(() => now);
  const way = new OnTheirWay(), fills = (): number => { while (way.takes(60_000)) way.goes(60_000); return way.count; };
  expect(fills()).toBe(2);
  now += 200;
  way.seen(1);
  // three by now, and the second of the first two stood behind the first
  now += 1;
  way.seen(1, true);
  expect(fills()).toBe(2);
});

it("waits for sustained pressure and a longer recovery before changing quality", () => {
  let now = 0;
  using _clock = spyOn(performance, "now").mockImplementation(() => now);
  const way = new OnTheirWay();
  const sample = (stood: boolean) => {
    way.goes(80_000);
    now += 40;
    way.seen(1, stood);
    return way.congested;
  };
  expect([sample(true), sample(true), sample(false)]).toEqual([false, false, false]);
  expect([sample(true), sample(true), sample(true)]).toEqual([false, false, true]);
  for (let n = 0; n < 11; n++) expect(sample(false)).toBe(true);
  expect(sample(false)).toBe(false);
});

it("recognizes a full, narrow connection even when the viewer decodes quickly", () => {
  let now = 0;
  using _clock = spyOn(performance, "now").mockImplementation(() => now);
  const way = new OnTheirWay();
  way.goes(100_000);
  for (let n = 0; n < 8; n++) {
    if (way.takes(100_000)) way.goes(100_000);
    way.takes(100_000);
    now += 100;
    way.seen(1);
  }
  expect(way.congested).toBe(true);
});
