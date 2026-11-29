import { describe, expect, it } from "bun:test";
import { translate, type Vars } from "../lib/i18n.ts";
import { pcRemovalFailure } from "./usePcRemoval.tsx";

const t = (key: string, vars?: Vars): string => translate("en", key, vars);

describe("what a removal that failed says", () => {
  it("says the surface's own words for a failure it has no words of its own for", () => {
    expect(pcRemovalFailure(new Error("502"), t, "Desk could not be removed. Try again.")).toBe("Desk could not be removed. Try again.");
  });
});
