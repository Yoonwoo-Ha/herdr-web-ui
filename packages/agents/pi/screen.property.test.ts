import { expect, it } from "bun:test";
import { fc } from "../../protocol/property.test-helpers.ts";
import { UNREADABLE } from "../screen.ts";
import { input, question, written } from "./screen.ts";

const width = (text: string): number => Bun.stringWidth(text), cut = (text: string, columns: number): string => width(text) <= columns ? text : `${text.slice(0, Math.max(0, columns - 3))}...`;
/** What a model may call something, in letters that are as wide as they look. */
const words = fc.string({ unit: fc.constantFrom(...Array.from("abcXYZ 09-─│☐☒☰←→❯한글")), minLength: 1, maxLength: 30 }).map((text) => text.trim()).filter(Boolean);
/**
 * A form as pi-ask 1.2.0 draws it (its ui/render-frame.ts) with pi's own lines under it: the title, the names of its questions
 * and of the look at all answers, as many of them as have room beside the one that is shown, and what stands there.
 */
function formDrawn({ title, names, at, rows, keys }: { title: string | null; names: readonly { name: string; given: boolean }[]; at: number; rows: readonly string[]; keys: string | null }, columns: number): string {
  const tabs = [...names.map(({ name, given }) => ` ${given ? "☒" : "☐"} ${name} `), " ☰ Review "], shown = Math.min(at, names.length), room = Math.max(1, columns - 5);
  let from = shown, to = shown;
  for (let used = width(tabs[shown]!), right = shown <= tabs.length - shown - 1; ; right = !right) {
    const next = (right ? [to + 1, from - 1] : [from - 1, to + 1]).find((i) => tabs[i] !== undefined && used + 1 + width(tabs[i]!) <= room);
    if (next === undefined) break;
    used += 1 + width(tabs[next]!);
    if (next > to) to = next; else from = next;
  }
  const line = "─".repeat(columns);
  return [
    " Plan the release with me.", "", line, ...title === null ? [] : [cut(` ${title}`, columns), ""], cut(` ← ${tabs.slice(from, to + 1).join(" ")} →`, columns), "",
    ...rows.map((row) => cut(row, columns)), ...keys === null ? [] : ["", cut(keys, columns)], line, "~/shop", "0.0%/0 (auto)",
  ].join("\n");
}

it("takes no form of pi-ask's for words that somebody wrote in pi's line, whatever it asks and however little room it has (#8957)", () => {
  fc.assert(fc.property(fc.record({
    title: fc.option(words), names: fc.array(fc.record({ name: words, given: fc.boolean() }), { minLength: 1, maxLength: 6 }), at: fc.nat(6),
    // the question, its answers and what is under them, a note that is being written, or the answers to look at once more
    rows: fc.array(fc.tuple(fc.constantFrom(" ", "❯ 1. ", "  2. ", "     ", "     (recommended) | ", "   → "), words).map((parts) => parts.join("")), { minLength: 1, maxLength: 8 }),
    // which keys do what somebody may have chosen, or not to have them named
    keys: fc.option(fc.constantFrom(" t question type · Enter confirm · N/Shift+N note · Esc dismiss · ? settings", " Enter submit · Esc close · ? settings", " 1/2/3 hotkeys · y confirm · q cancel · F1 settings")),
  }), fc.integer({ min: 20, max: 160 }), (form, columns) => {
    const screen = formDrawn(form, columns);
    expect([input(screen), written(screen), question(screen)]).toEqual([null, null, UNREADABLE]);
  }), { examples: [[{ title: "Release plan", names: ["Scope", "Checks", "Tone"].map((name) => ({ name, given: false })), at: 0, rows: [" Which part should ship first?", "", "❯ 1. Server", "     (recommended) | Bridge and prompt route", "  2. Client", "     Card polish only", "  3. Type your own"], keys: " t question type · Enter confirm · N/Shift+N note · Esc dismiss · ? settings" }, 120]] });
});
