import { expect, test } from "bun:test";
import { HIGHLIGHT_LIMIT, HIGHLIGHTS_PER_GROUP } from "../packages/protocol/update.ts";
import { releaseNotes, STORE_NOTES_LIMIT, storeNotes } from "./release-notes.ts";

const summaries = (en: object, ko: object = en): string => JSON.stringify({ "1.2.3": { en, ko, ja: en, zh: en } });

test("the stores say what is new first, then what is better, in each of their languages", () => {
  const told = storeNotes("1.2.3", summaries({ fixed: ["Third."], new: ["First."], improved: ["Second."] }, { new: ["하나."] }));
  expect(told).toEqual({ en: "• First.\n• Second.\n• Third.", ko: "• 하나." });
});

test("they get as many whole lines as Google Play takes, and none that names the phones of one store", () => {
  const long = Array.from({ length: 8 }, (_, i) => `${i} `.padEnd(118, "x"));
  const { en } = storeNotes("1.2.3", summaries({ new: ["On Android it is faster.", ...long, "Ovis for iOS."] }));
  expect(en).toBe(long.slice(0, 4).map((line) => `• ${line}`).join("\n"));
  expect(en.length).toBeLessThanOrEqual(STORE_NOTES_LIMIT);
  expect(storeNotes("1.2.3", summaries({ new: ["Android 앱"], fixed: ["iPhone.", "The bios clock."] }, { fixed: ["아이폰에서.", "고침."] }))).toEqual({ en: "• The bios clock.", ko: "• 고침." });
});

test("a release that has nothing to tell them stops before anything is published", () => {
  expect(() => storeNotes("1.2.4", summaries({ new: ["First."] }))).toThrow("has no line of 1.2.4 in en");
  expect(() => storeNotes("1.2.3", summaries({ new: ["First."] }, { new: ["아이폰에서."] }))).toThrow("has no line of 1.2.3 in ko");
});

test("a summary with more or longer lines than the app shows is no release's", () => {
  const notes = (...fixed: string[]): string => releaseNotes("1.2.3", "1.2.3", 'version = "1.2.3"', "## [1.2.3]\n\n### Fixed\n- It.\n", summaries({ fixed }));
  const most = Array.from({ length: HIGHLIGHTS_PER_GROUP }, () => "x".repeat(HIGHLIGHT_LIMIT));
  expect(notes(...most)).toContain(`- ${most[0]!}\n`);
  for (const lines of [[...most, "One more."], [`${most[0]!}x`], ["First.", " ", "Second."]]) expect(() => notes(...lines)).toThrow("release-summaries.json would be cut in en.fixed, ko.fixed, ja.fixed, zh.fixed");
});
