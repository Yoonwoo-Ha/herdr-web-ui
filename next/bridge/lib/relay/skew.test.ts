import { expect, it } from "bun:test";
import { olderEnd, takesAccountOpen } from "./skew.ts";

it.each([
  ["0.5.17", "0.5.18", "pc"],
  ["0.5.19", "0.5.18", "app"],
  ["0.10.0", "0.9.9", "app"],
  ["0.5.18", "0.5.18", null],
  // a pre-release of the same version is not told to update to it, nor is this app
  ["0.5.18-beta.2", "0.5.18", null],
  ["", "0.5.18", null],
  [undefined, "0.5.18", null],
  ["0.5.18", "dev", null],
] as const)("olderEnd: a PC on %s and an app on %s name %s", (pc, app, older) => {
  expect(olderEnd(pc, app)).toBe(older);
});

it("takesAccountOpen: every PC from 0.5.9 on, none before, and no word on one that named no version", () => {
  expect(["0.5.6", "0.5.8", "0.5.9", "0.5.18", "1.0.0", "", "main", undefined].map(takesAccountOpen)).toEqual([false, false, true, true, true, null, null, null]);
});
