import { letters } from "../letters.ts";

/** The letters of Korean, and the syllables they make. */
const KOREAN = [[0x3131, 0x318e], [0xac00, 0xd7a3]] as const;

let added: Promise<void> | undefined;
/**
 * Gives the terminals the Korean of the font that the chat is written in, and nothing else of it: its other letters are not as
 * wide as a cell. A device fetches the parts of it that something printed is in, old lines too, and has many from the chat.
 */
export const addKorean = (): Promise<void> => added ??= letters().then(() => {
  // WebKit until 26.4 tells of what the page added in both, and Firefox until 100 has only the first
  for (const sheet of new Set([...document.styleSheets, ...document.adoptedStyleSheets ?? []])) for (const rule of rulesOf(sheet)) {
    if (!(rule instanceof CSSFontFaceRule) || !rule.style.getPropertyValue("font-family").includes("Ovis Sans")) continue;
    const ranges = rule.style.getPropertyValue("unicode-range").split(",").flatMap((range) => {
      const [from = 0, to = from] = range.trim().slice("U+".length).split("-").map((digits) => parseInt(digits, 16));
      return KOREAN.flatMap(([least, most]) => from > most || to < least ? [] : [`U+${Math.max(from, least).toString(16)}-${Math.min(to, most).toString(16)}`]);
    });
    if (ranges.length === 0) continue;
    const files = rule.style.getPropertyValue("src").replace(/url\("?([^")]+)"?\)/g, (_, path: string) => `url("${new URL(path, sheet.href ?? location.href)}")`);
    // the device's own letters stand there until a part has come
    document.fonts.add(new FontFace("Ovis Korean", files, { unicodeRange: ranges.join(), weight: rule.style.getPropertyValue("font-weight"), display: "swap" }));
  }
}).catch((error: unknown) => {
  console.warn("Korean in this terminal stays in the device's own letters", error);
  added = undefined;
});

/** A stylesheet of another origin, as an extension brings one, does not tell its rules. */
const rulesOf = (sheet: CSSStyleSheet): Iterable<CSSRule> => { try { return sheet.cssRules; } catch { return []; } };
