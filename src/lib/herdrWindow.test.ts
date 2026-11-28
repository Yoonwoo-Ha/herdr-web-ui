import { describe, expect, it } from "bun:test";
import { HERDR_WINDOW_CHOICES } from "./herdrWindow.ts";

describe("herdr window choices", () => {
  for (const [choice, releasePaneAway, followHerdrFocus] of [
    ["separate", false, false],
    ["alongside", true, false],
    ["follow", true, true],
  ] as const) {
    it(`${choice} pairs its saved flags`, () => {
      expect(HERDR_WINDOW_CHOICES[choice].releasePaneAway).toBe(releasePaneAway);
      expect(HERDR_WINDOW_CHOICES[choice].followHerdrFocus).toBe(followHerdrFocus);
    });
  }
});
