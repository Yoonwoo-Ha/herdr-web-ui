import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { parseOmpSuggestion } from "./omp-input.ts";

test("a dim Claude-style gutter never turns an empty input's right-aligned hint into a prediction (#3714)", () => {
  fc.assert(fc.property(fc.integer({ min: 40, max: 125 }), (spaces) => {
    const reset = "\x1b[0m";
    const dim = "\x1b[38;5;244m";
    const rule = `\x1b[38;2;61;66;74m${"─".repeat(spaces + 20)}${reset}`;
    const status = ` \x1b[38;2;107;114;128mπ${reset} > ◒ GPT-6.1 Sol > ─2%${"─".repeat(40)}`;
    const screen = ["The tests passed.", "", rule, `${dim}❯ ${reset}${" ".repeat(spaces)}${dim}Shift+Tab effort${reset}`, rule, status, ""].join("\r\n");
    expect(parseOmpSuggestion(screen)).toBeNull();
  }));
});
