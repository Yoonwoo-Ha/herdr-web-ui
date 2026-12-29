import { expect, it } from "bun:test";
import { COME_BACK_MS, PcPlace } from "./pcPlace.ts";

it("lets a window on screen come back once, and again only after COME_BACK_MS or a press", () => {
  const place = new PcPlace();
  expect([place.lost(false, 0), place.waitsFor]).toEqual([true, undefined]);
  expect([place.lost(false, COME_BACK_MS - 1), place.waitsFor]).toEqual([false, "press"]);
  place.asked();
  expect([place.waitsFor, place.lost(false, COME_BACK_MS), place.lost(false, 2 * COME_BACK_MS)]).toEqual([undefined, true, true]);
});

it("keeps a window in the background waiting until it is shown, one that waited for a press too", () => {
  const place = new PcPlace();
  expect([place.lost(true, 0), place.waitsFor]).toEqual([false, "shown"]);
  place.asked();
  place.lost(false, 0);
  place.lost(false, 1);
  expect(place.waitsFor).toBe("press");
  expect([place.hid(), place.waitsFor]).toEqual([true, "shown"]);
});

it("stops a window on its way back to a place when it goes to the background, but not one whose session is up", () => {
  const place = new PcPlace();
  expect([place.hid(), place.waitsFor]).toEqual([false, undefined]);
  place.lost(false, 0);
  expect([place.hid(), place.waitsFor]).toEqual([true, "shown"]);
  place.asked();
  expect([place.hid(), place.waitsFor]).toEqual([true, "shown"]);
  place.asked();
  place.up();
  expect([place.hid(), place.waitsFor]).toEqual([false, undefined]);
});
