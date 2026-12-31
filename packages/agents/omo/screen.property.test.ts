import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fc } from "../../protocol/property.test-helpers.ts";
import type { Asked, Choice } from "../agent.ts";
import { wrapped } from "../shown.fixture.ts";
import { asides, input, press, question } from "./screen.ts";

interface Ask { header: string; question: string; many: boolean; options: { label: string; description: string }[] }
interface Given { options: number[]; text: string | null }
const OWN = "Type your own answer...", FOOT = ["~/shop • master • 30/128K (0.0%) (auto)  stub-small:medium", "(😺 OmO Native by Q Kim) waiting_human · question"];
const rows = (text: string, columns: number): string[] => wrapped(text, columns - 2).map((line) => ` ${line}`);

/** The form in which OmO 5.1.188 asks: what it draws, and what each key does there. */
class Form {
  at = 0; row = 0; line: string | null = null; sent = false;
  readonly given: Given[];
  constructor(readonly asks: readonly Ask[], readonly columns: number, before: readonly Given[]) { this.given = asks.map((_, i) => before[i] ?? { options: [], text: null }); }
  has(i: number): boolean { return this.given[i]!.options.length > 0 || this.given[i]!.text !== null; }
  private next(): void { [this.at, this.row, this.line] = [this.at + 1, 0, null]; }
  key(key: string): void {
    const ask = this.asks[this.at], { at, row, line } = this;
    if (!ask) { if (key === "enter") this.sent = true; return; }
    const given = this.given[at]!, n = ask.options.length, pick = (i: number): void => {
      if (!ask.many) { this.given[at] = { options: [i], text: null }; return this.next(); }
      this.given[at] = { ...given, options: given.options.includes(i) ? given.options.filter((one) => one !== i) : [...given.options, i] };
    };
    if (line !== null) {
      if (key === "ctrl+u") this.line = "";
      else if (key === "enter") { this.given[at] = { options: ask.many ? given.options : [], text: line.trim() || null }; this.next(); }
      else if (key === "up" || key === "down") this.line = null;
    } else if (/^[1-9]$/.test(key)) { if (Number(key) <= n) pick(Number(key) - 1); }
    else if (key === "up" || key === "down") this.row = Math.max(0, Math.min(n, row + (key === "down" ? 1 : -1)));
    else if (key === "enter") { if (row === n) this.line = given.text ?? ""; else pick(row); }
    else if (key === "backspace") this.given[at] = { options: [], text: null };
    else if (key === "tab") this.next();
  }
  type(text: string): void { if (this.line !== null) this.line += text; }

  get screen(): string {
    const { asks, columns, at, line } = this, ask = asks[at], rule = "─".repeat(columns), said = (text: string): string[] => rows(text, columns);
    const tabs = [...asks.map(({ header }, i) => ` ${i === at ? "→" : " "} ${header}${this.has(i) ? " ✓" : ""}`), ` ${ask ? " " : "→"} Submit`].join(" ");
    const submit = ` Submit (${asks.filter((_, i) => this.has(i)).length}/${asks.length} answered)`, head = [" The parcels are counted.", "", rule, "", " Ask user · 30m", tabs];
    if (!ask) return [...head, " Review your answers", ...asks.flatMap(({ header, options }, i) => said(`  ${header}: ${[...this.given[i]!.options.map((one) => options[one]!.label), this.given[i]!.text ?? []].flat().join(", ") || "unanswered"}`)), "", ...said("Comment (optional; unanswered questions are reported)"), ">", submit, ...said("enter submit  ↑ review answers  shift+tab back  tab next question  esc back"), "", rule, ...FOOT].join("\n");
    const { options, text } = this.given[at]!, point = (i: number): string => i === this.row && line === null ? "→" : " ";
    return [
      ...head, ...said(ask.question), ...ask.options.flatMap(({ label, description }, i) => [...said(`${point(i)} ${i + 1}. ${label}${options.includes(i) ? " ✓" : ""}`), ...description ? said(`     ${description}`) : []]),
      ...said(`${point(ask.options.length)} ${OWN}${text === null ? "" : `: ${text}`}`), ...line === null ? [] : [...said("Your answer (enter to save, ↑↓ back to options, esc to discard)"), `> ${line.slice(-(columns - 3))}`],
      `${submit} - Enter ${ask.many ? "toggles; Tab to Submit" : "advances"}`,
      ...said(line !== null ? "enter save and next  ↑↓ back to options  tab next question  esc discard" : ask.many ? "↑↓ move  1-9 select  space toggle  enter toggle  tab next / Submit  c comment  esc cancel" : "↑↓ move  1-9 select  space select  enter next  tab next question  c comment  esc cancel"), "", rule, ...FOOT,
    ].join("\n");
  }
}
const recorded = (name: string): string => Bun.stripANSI(readFileSync(new URL(`recordings/5.1.188-${name}.ansi`, import.meta.url), "utf8"));
const ROUTE: Ask = { header: "Route", question: "Which route should carry the parcels of the shop when the bridge is closed for the winter and nobody can cross?", many: false, options: [
  { label: "Over the mountain pass that is open in the summer only and by day", description: "It takes three days longer than by the bridge, but nothing has to be loaded twice on the way" }, { label: "Boat", description: "Slow" },
] };

it("plays the form as it was recorded", () => {
  const drawn = (screen: string): string[] => { const lines = screen.split(/\r?\n/).map((line) => line.trimEnd()), at = lines.findIndex((line) => line.startsWith(" Ask user")); return lines.slice(at, lines.findIndex((line, i) => i > at && /^─+$/.test(line))); };
  const form = new Form([ROUTE], 56, []);
  expect(drawn(form.screen)).toEqual(drawn(recorded("one-56")));
  for (const key of ["down", "down", "enter"]) form.key(key);
  expect(drawn(form.screen)).toEqual(drawn(recorded("own-56")));
  form.type("by sea, then on foot over the hill and through the long tunnel");
  expect(drawn(form.screen)).toEqual(drawn(recorded("own-long-56")));
});

const words = (most: number): fc.Arbitrary<string> => fc.array(fc.string({ unit: fc.constantFrom("a", "e", "r", "7", "한"), minLength: 1, maxLength: 8 }).map((word) => `x${word}`), { minLength: 1, maxLength: most }).map((all) => all.join(" "));
const ask: fc.Arbitrary<Ask> = fc.record({ header: words(1), question: words(14).map((text) => `${text}?`), many: fc.boolean(), options: fc.uniqueArray(fc.record({ label: words(9), description: fc.oneof(fc.constant(""), words(12)) }), { selector: ({ label }) => label, maxLength: 5 }) });
const given: fc.Arbitrary<Given> = fc.record({ options: fc.uniqueArray(fc.nat({ max: 4 }), { maxLength: 3 }).map((all) => all.sort((a, b) => a - b)), text: fc.option(words(3), { nil: null }) });
/** What of it this question takes: one answer or own words, or several and own words. Without anything to choose only the words are left. */
const fits = ({ many, options: all }: Ask, { options, text }: Given): Given => { const kept = options.filter((one) => one < all.length); return many && all.length > 0 ? { options: kept, text } : kept.length > 0 ? { options: kept.slice(0, 1), text: null } : { options: [], text }; };

it("brings each question of OmO's onto a card with all that there is to choose, also where that is nothing, and brings back what was chosen and what was written (#488)", () => {
  fc.assert(fc.property(fc.array(fc.tuple(ask, given, given), { minLength: 1, maxLength: 3 }), fc.integer({ min: 56, max: 130 }), (all, columns) => {
    // somebody may have answered some of them at the PC and come back to the first one
    const asks = all.map(([one]) => one), form = new Form(asks, columns, all.map(([one, before]) => fits(one, before)));
    const wanted = all.map(([one, , answer]) => { const kept = fits(one, answer); return kept.options.length > 0 || kept.text !== null ? kept : { options: [], text: "xa" }; });
    for (const [i, one] of [...asks, null].entries()) {
      const card = question(form.screen) as Asked | null, { options, text } = one ? wanted[i]! : { options: [0], text: null };
      if (one) expect(card && { ...card, text: card.text.replace(/\s+/g, " ") }).toEqual({ text: one.question, about: null, ...asks.length > 1 && { place: `${i + 1}/${asks.length}` }, many: one.many && one.options.length > 0, write: true, prose: true, options: one.options.map(({ label, description }, at) => ({ id: String(at + 1), label, detail: description || null })) });
      else expect(card).toMatchObject({ sends: true });
      const choice: Choice = { options: options.map((at) => String(at + 1)), text, many: card!.many };
      let isOver = false;
      for (let presses = 0; presses < 30 && !isOver; presses++) {
        const next = press(form.screen, choice);
        expect(next).not.toBeNull();
        if ("text" in next!) form.type(next.text); else { form.key(next!.key); isOver = next!.last === true; }
      }
      expect(form.at).toBe(Math.min(i + 1, asks.length));
    }
    expect([form.sent, form.given.map(({ options, text }) => ({ options: options.toSorted((a, b) => a - b), text }))]).toEqual([true, wanted]);
  }), { examples: [[[[{ ...ROUTE, options: [] }, { options: [], text: null }, { options: [], text: "by sea" }]], 56], [[[ROUTE, { options: [], text: null }, { options: [1], text: null }]], 56]] });
});

it("counts the questions that OmO goes on without for as long as they stand over its line, and takes none for it that somebody wrote of (#488)", () => {
  /** As 5.1.48 and 5.1.188 draw them, in a pane of any width. */
  const pending = (n: number, calls: boolean, asked: string, columns: number): string[] => n === 0 ? [] : [
    calls ? `? ${n} questions pending · 30m` : `? Question pending (${n} unanswered) · 30m`, ...wrapped(`  ${asked}`, columns), "[ Yes ]  [ own answer… ]", ...n > 1 ? [`+${n - 1} more question${n > 2 ? "s" : ""}`] : [],
    ...wrapped("click an option · shift+drag to select text", columns), ...wrapped("enter or alt+up to answer · /answer · or just type your reply", columns),
  ];
  const count = fc.nat({ max: 12 });
  // some of its answers quote such a one, and what another extension shows may stand under it
  fc.assert(fc.property(count, fc.boolean(), words(14), count, fc.array(words(5).map((text) => ` ▶ ${text}`), { maxLength: 3 }), fc.integer({ min: 30, max: 130 }), (n, calls, asked, quoted, tail, columns) => {
    const rule = "─".repeat(columns), screen = [" Your answers will come back as a message.", "", ...pending(quoted, calls, asked, columns - 1).map((line) => ` ${line}`), "", ...pending(n, calls && n > 1, asked, columns), ...tail, rule, "❯", rule, ...FOOT].join("\n");
    expect([asides(screen), input(screen), question(screen)]).toEqual([n, "empty", null]);
  }), { examples: [[1, false, "Route - Which route should carry the parcels of the shop?", 0, [], 56], [0, false, "Route - Which route?", 1, [], 56]] });
  expect(["pending-56", "working-56", "one-56"].map((name) => asides(recorded(name)))).toEqual([1, 0, null]);
});
