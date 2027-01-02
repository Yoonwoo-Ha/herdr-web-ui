import { expect, it } from "bun:test";
import { fc } from "../../protocol/property.test-helpers.ts";
import { wrapped } from "../shown.fixture.ts";
import { codex } from "./agent.ts";
import { banner, card, lowest, talk } from "./drawn.fixture.ts";
import { input, press, question } from "./screen.ts";

it("offers the worktree choices after /new, with or without a second column (#9031)", () => {
  const title = "Where should the new conversation run?";
  const labels = ["Use current Git worktree", "Create new Git worktree"];
  const details = ["Keep using the current working directory", "Create a separate checkout of this repository in another directory"];
  fc.assert(fc.property(fc.integer({ min: 20, max: 200 }), fc.boolean(), (width, second) => {
    const wrap = (text: string, room: number) => `  ${wrapped(text, room).join("\n  ")}`;
    const rows = labels.map((label, i) => {
      const prefix = `${i === Number(second) ? "›" : " "} ${i + 1}. `;
      if (width < 73) return prefix + wrapped(label, width - prefix.length).join("\n     ");
      return (prefix + label).padEnd(31) + wrapped(details[i] ?? "", width - 31).join(`\n${" ".repeat(31)}`);
    });
    const heading = wrap(title, width - 4), keys = wrap("enter select · esc back", width - 2);
    const screen = [heading, "", ...rows, "", keys].join("\n");
    expect(question(screen)).toMatchObject({ text: title, write: false, options: labels.map((label, i) => ({ label, detail: width < 73 ? null : details[i] })) });
    expect(input(screen)).toBeNull();
    expect(press(screen, { options: [second ? "2" : "1"], text: null })).toMatchObject({ key: "enter", last: true });
    expect(press(screen, { options: [second ? "1" : "2"], text: null })).toMatchObject({ key: second ? "up" : "down" });
    expect(press(screen, { options: [], text: "elsewhere" })).toBeNull();
    expect(question(screen.replace(heading, wrap("Where should the new file go?", width - 4)))).toBeNull();
    expect(question(`  Where should the files go?\n\n${screen}`)).toEqual(question(screen));
    expect(question(screen.replace(keys, "  enter select · esc cancel"))).toBeNull();
    expect(question(screen.replace("Create new", "Remove old"))).toBeNull();
    expect(question(screen.replace("›", " "))).toBeNull();
    expect(question(screen.split("\n").map(line => `> ${line}`).join("\n"))).toBeNull();
    expect(question(`${screen}\n› Ask Codex to do anything`)).toBeNull();
  }), { examples: Array.from({ length: 181 }, (_, i) => i + 20).flatMap(width => [false, true].map((second): [number, boolean] => [width, second])), numRuns: 362 });
});

const limit = fc.constantFrom("5h", "daily", "weekly", "monthly", "annual", "usage", "secondary usage"), left = fc.oneof(fc.constant("<1"), fc.integer({ min: 1, max: 99 }).map(String));
/** What it says of the allowance as it starts, under its name, and at the end of the row over its line for messages: that one is shorter where there is less room. */
const headsUp = fc.tuple(left, limit).map(([much, of]) => `Heads up, you have less than ${much}% of your ${of} limit left. Run /status for a breakdown.`);
const notice = fc.tuple(left, limit).map(([much, of]) => [`⚠ ${of} limit: only ${much}% left · resets at 10:10 AM on 22 Dec · /status`, `⚠ ${of} limit: ${much}% left · resets at 10:10`, `⚠ ${of} limit: ${much}% left`, `⚠ ${of} ${much}% left`]);
const EARLIER = "The earlier one ended with these words, which nobody has said in the one that came after it.";

it("a Codex is a new one exactly where nobody has said anything in it, at every width, under its words about the allowance and the cards of /status (#6932)", () => {
  fc.assert(fc.property(fc.record({
    cols: fc.integer({ min: 30, max: 200 }), ruled: fc.boolean(), above: fc.boolean(), warns: fc.array(headsUp, { maxLength: 2 }), notice: fc.option(notice, { nil: undefined }),
    before: fc.nat(1), said: fc.boolean(), after: fc.nat(2), draft: fc.constantFrom(undefined, "Go on", "/status"), rows: fc.integer({ min: 12, max: 60 }),
  }), ({ cols, ruled, above, warns, notice, before, said, after, draft, rows }) => {
    const cards = (many: number): string[] => Array<string[]>(many).fill(card).flat(), shown = notice?.find((text) => text.length < cols);
    const screen = [
      ...above ? [...banner, ...talk([{ user: "What did the earlier one say?" }, { answer: EARLIER }, { over: true }], cols), "$ codex"] : [],
      ...banner, ...talk(warns.map((text) => ({ warns: text })), cols), ...cards(before), ...said ? talk([{ user: "Fix it" }, { answer: "It is mended." }, { over: true }], cols) : [], ...cards(after),
      ...shown ? [shown.padStart(cols - 1)] : [], ...lowest({ cols, ruled, status: ["gpt-6 high", "/srv/shop"], draft }),
    ];
    const text = screen.join("\n"), unsaid = codex.unsaid!(text), since = codex.since!(text)!;
    expect(unsaid !== null).toBe(!said);
    for (const own of [since, ...unsaid === null ? [] : [unsaid]]) expect([own.includes("The earlier one"), own.includes("It is mended.")]).toEqual([false, said]);
    // in a low window the beginning is out of sight, and a card is none
    if (said) expect(codex.unsaid!(screen.slice(-rows).join("\n"))).toBeNull();
  }), { examples: [
    [{ cols: 40, ruled: false, above: false, warns: ["Heads up, you have less than 25% of your weekly limit left. Run /status for a breakdown."], notice: undefined, before: 0, said: false, after: 0, draft: undefined, rows: 36 }],
    [{ cols: 80, ruled: true, above: false, warns: [], notice: undefined, before: 0, said: true, after: 1, draft: undefined, rows: 36 }],
    [{ cols: 80, ruled: true, above: false, warns: [], notice: undefined, before: 0, said: true, after: 1, draft: undefined, rows: 20 }],
  ] });
});
