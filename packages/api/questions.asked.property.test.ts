import { expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentOf } from "../agents/index.ts";
import { type Ask, askDrawn } from "../agents/omp/drawn.fixture.ts";
import { Rpiv } from "../agents/pi/drawn.fixture.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Question } from "../wire/v1.ts";
import { Chats } from "./chats.ts";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import type { Runtime } from "./runtime.ts";
import { Talk } from "./talk.ts";
import { Turns } from "./turns.ts";

const none = (): never => { throw new Error("Only looks and types"); };

/** Words in Markdown: as an agent writes them, and as omp draws them, in a question with the address behind the words of a link and under an answer without it. */
const written = (most: number): fc.Arbitrary<{ raw: string; asked: string; under: string }> => {
  const word = fc.string({ unit: fc.constantFrom("a", "e", "r", "7", "한", "é", "…"), minLength: 1, maxLength: 9 }).map((word) => `x${word}`), path = fc.string({ unit: fc.constantFrom("a", "7", "-"), minLength: 1, maxLength: 40 });
  return fc.array(fc.tuple(word, fc.constantFrom("", "", "", "**", "*", "`"), fc.option(path, { freq: 9 })), { minLength: 1, maxLength: most }).map((all) => ({
    raw: all.map(([one, sign, to]) => to === null ? sign + one + sign : `[${one}](https://example.com/${to})`).join(" "),
    asked: all.map(([one, , to]) => to === null ? one : `${one} (https://example.com/${to})`).join(" "), under: all.map(([one]) => one).join(" "),
  }));
};
const asks: fc.Arbitrary<Ask> = (() => {
  const line = fc.oneof({ weight: 8, arbitrary: fc.string({ unit: fc.constantFrom("a", "e", "7", " "), minLength: 1, maxLength: 24 }).map((text) => `x${text.trimEnd()}`) }, { weight: 1, arbitrary: fc.constantFrom("○ xa", "❯ ○ xa", "Other (type your own)") });
  const block = fc.oneof(
    { weight: 3, arbitrary: written(16).map(({ raw, asked }) => ({ raw, lines: [{ sign: "", text: asked }] })) },
    { weight: 2, arbitrary: fc.array(written(6), { minLength: 1, maxLength: 5 }).map((points) => ({ raw: points.map(({ raw }) => `- ${raw}`).join("\n"), lines: points.map(({ asked }) => ({ sign: "- ", text: asked })) })) },
    { weight: 1, arbitrary: fc.tuple(fc.constantFrom("", "sh", "mermaid"), fc.array(line, { minLength: 1, maxLength: 3 })).map(([language, code]) => ({ raw: ["```" + language, ...code, "```"].join("\n"), lines: code.map((text) => ({ sign: "", text })) })) },
  );
  // what stands under an answer may read like the next one
  const like = fc.constantFrom("○ xa", "❯ ○ xa", "◉ xa", "☐ xa", "Other (type your own)", "○ Other (type your own)").map((text) => ({ raw: text, asked: text, under: text }));
  const option = fc.record({ name: written(9), description: fc.option(fc.oneof({ weight: 7, arbitrary: written(36) }, { weight: 1, arbitrary: like }), { nil: undefined, freq: 2 }), preview: fc.option(line, { nil: undefined, freq: 9 }) })
    .map(({ name, description, preview }) => ({ raw: name.raw, label: name.under, description: description && { raw: description.raw, text: description.under }, preview }));
  return fc.record({ header: fc.constantFrom("Route", "Targets", "Where to"), blocks: fc.array(block, { minLength: 1, maxLength: 4 }), many: fc.boolean(), options: fc.uniqueArray(option, { selector: ({ label }) => label, minLength: 1, maxLength: 4 }) })
    .map(({ header, blocks, many, options }) => ({ header, many, options, raw: blocks.map(({ raw }) => raw).join("\n\n"), lines: blocks.flatMap(({ lines }, i) => [...i > 0 ? [{ sign: "", text: "" }] : [], ...lines]) }));
})();

/** The call and what omp draws of it, as `omp/recordings/18.13.2-ask-cut*.txt` were recorded. */
const RECORDED: Ask[] = [
  { header: "Route", many: false, raw: "Which **route** should carry the `fixture` session?", lines: [{ sign: "", text: "Which route should carry the fixture session?" }], options: [{ label: "Remote relay", raw: "Remote relay" }] },
  {
    header: "Targets", many: true, raw: "Pick the **targets**:\n\n- Desktop *first*\n- Phone `390px`\n\n```sh\nbun run qa\n```", options: [{ label: "Desktop", raw: "Desktop", description: { raw: "~~Old~~ wide layout.", text: "Old wide layout." } }, { label: "Phone", raw: "`Phone`", description: { raw: "Narrow **layout**.", text: "Narrow layout." } }],
    lines: [{ sign: "", text: "Pick the targets:" }, { sign: "", text: "" }, { sign: "- ", text: "Desktop first" }, { sign: "- ", text: "Phone 390px" }, { sign: "", text: "" }, { sign: "", text: "bun run qa" }],
  },
  { header: "Preview", many: false, raw: "Which config reads better?", lines: [{ sign: "", text: "Which config reads better?" }], options: [{ label: "JSON", raw: "JSON" }] },
];

type How = "begins" | "ends" | "name" | "under" | "one more" | "one fewer";
/** Another question that is nearly the same, and other where one sees it: what ends with dots may go on. */
function near(one: Ask, how: How, at: number): Ask {
  const word = { sign: "", text: "yy" }, gap = { sign: "", text: "" };
  const options = one.options.map((option, i): Ask["options"][number] => {
    const { raw, label, description = { raw: "", text: "" } } = option;
    if (i !== at % one.options.length) return option;
    if (how === "under") return { ...option, description: { raw: `yy ${description.raw}`, text: `yy ${description.text}` } };
    return how !== "name" ? option : label.endsWith("…") ? { ...option, raw: `yy ${raw}`, label: `yy ${label}` } : { ...option, raw: `${raw} yy`, label: `${label} yy` };
  });
  return how === "begins" ? { ...one, raw: `yy\n\n${one.raw}`, lines: [word, gap, ...one.lines] } : how === "ends" ? { ...one, raw: `${one.raw}\n\nyy`, lines: [...one.lines, gap, word] }
    : { ...one, options: how === "one more" ? [...options, { raw: "yy", label: "yy" }] : how === "one fewer" ? options.slice(0, -1) : options };
}

test("the card of a question that omp cuts has all that its agent wrote, with each of its answers and nothing of another one, or says that there is more where nobody can tell which it is, and the keys for an answer end on the row of that one (#2220)", async () => {
  const folder = mkdtempSync(join(tmpdir(), "asks-")), letters = (text: string): string => text.normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, ""), wordsOf = ({ lines }: Ask): string => letters(lines.map(({ text }) => text).join("")), namesOf = ({ options }: Ask): string => String(options.map(({ label }) => letters(label)));
  const boxOf = (screen: string): string => /[^]*(╭─ Ask [^]*?╯)/.exec(Bun.stripANSI(screen))![1]!;
  for (const [name, pane] of [["", 120], ["-60", 60]] as const) expect(boxOf(askDrawn(RECORDED, 1, pane, "unicode").screen)).toBe(boxOf(readFileSync(join(import.meta.dir, `../agents/omp/recordings/18.13.2-ask-cut${name}.txt`), "utf8")));
  let record = "", files = 0;
  using _of = spyOn(agentOf("omp")!.records!, "of").mockImplementation(async () => [record]);
  const said = "Please ask me about the shop.";
  /** The card of this screen while a call that asks `all` waits, beside one that waits for something else and one that was answered. */
  const cardOf = async (screen: string, all: readonly Ask[]): Promise<Question> => {
    const input = { questions: all.map(({ header, raw, many, options }) => ({ header, question: raw, multi: many, options: options.map(({ raw, description, preview }) => ({ label: raw, ...description && { description: description.raw }, ...preview && { preview } })) })) };
    const line = (id: string, parentId: string, message: object): string => JSON.stringify({ type: "message", id, parentId, timestamp: "2026-12-01T00:00:00.000Z", message }), ask = (id: string): object => ({ type: "toolCall", id, name: "ask", arguments: input });
    writeFileSync(record = join(folder, `${files++}.jsonl`), `${[
      JSON.stringify({ type: "session", version: 3, id: "s", cwd: folder }), line("1", "", { role: "user", content: [{ type: "text", text: said }] }),
      line("2", "1", { role: "assistant", content: [ask("before")] }), line("3", "2", { role: "toolResult", toolCallId: "before", toolName: "ask", content: [{ type: "text", text: "User selected: a" }], isError: false }),
      line("4", "3", { role: "assistant", content: [...all.length > 0 ? [ask("now")] : [], { type: "toolCall", id: "other", name: "bash", arguments: { command: "ls -la" } }] }),
    ].join("\n")}\n`);
    const runtime: Runtime = {
      kind: "herdr", read: none, open: none, change: none, watched: none, seen: none, type: none, state: async () => ({ agent: "omp", status: "blocked", mark: "a.1", since: 1 }), screen: async () => screen, history: async () => `${said}\n${screen}`,
      running: async () => ({ folder, processes: [{ pid: 2 ** 30, argv: ["omp"] }], session: record, held: () => record }),
    };
    const { screen: keyed, ...card } = (await new Questions(runtime, new Chats(runtime)).look("a"))!.question!;
    return { ...card, ...keyed && { screen: { id: "", text: keyed.text } } };
  };
  const some = fc.uniqueArray(asks, { selector: namesOf, minLength: 1, maxLength: 3 }), /** One that goes on where the first of them ends, with the same answers. */ longer = fc.option(written(9), { nil: undefined, freq: 3 });
  const other = fc.option(fc.tuple(fc.constantFrom<How>("begins", "ends", "name", "under", "one more", "one fewer"), fc.nat()), { nil: undefined, freq: 2 });
  try {
    await fc.assert(fc.asyncProperty(some, longer, other, fc.nat(), fc.nat(), fc.integer({ min: 36, max: 130 }), /* with letters for signs the rest of a name begins in the column of what stands under it */ fc.constantFrom("unicode", "nerd"), async (some, more, other, which, pointer, pane, signs) => {
      const [first] = some as [Ask], all = more && !other ? [...some, { ...first, raw: `${first.raw}\n\n${more.raw}`, lines: [...first.lines, { sign: "", text: "" }, { sign: "", text: more.asked }] }] : some, at = which % all.length, asked = all[at]!;
      const { screen, shown } = askDrawn(all, at, pane, signs, pointer % (asked.options.length + 1));
      if (other) {
        if (other[0] !== "ends" || !shown.endsWith("…")) expect(await cardOf(screen, all.with(at, near(asked, ...other)))).toEqual(await cardOf(screen, []));
        return;
      }
      if (!asked.many) for (const chosen of [...asked.options.keys(), asked.options.length]) {
        let on = pointer % (asked.options.length + 1), took: number | null = null;
        for (let presses = 0; presses < 9 && took === null; presses++) {
          const press = agentOf("omp")!.press!(askDrawn(all, at, pane, signs, on).screen, { options: [String(chosen + 1)], text: null });
          if (press && "key" in press) { if (press.key === "enter") took = on; else on += press.key === "down" ? 1 : -1; }
        }
        expect(took).toBe(chosen);
      }
      const card = await cardOf(screen, all), isCut = letters(shown) !== wordsOf(asked);
      // dots may be the agent's own
      if (shown.endsWith("…") && all.some((one) => one !== asked && namesOf(one) === namesOf(asked) && wordsOf(one).startsWith(letters(shown)))) {
        // one whose name is cut is for the terminal, and by the screen alone that may be so where a name ends with dots
        const isKeyed = asked.options.some(({ label }) => label.endsWith("…"));
        return expect([card.text.slice(-1), card.options.length > 0, card.screen !== undefined]).toEqual(isKeyed ? ["", false, true] : ["…", true, false]);
      }
      const [own, ...answers] = card.options.toReversed(), either = (told: string | null, ...ways: string[]): boolean | string | null => ways.some((way) => letters(way) === letters(told ?? "")) || told;
      expect([own?.label, ...answers.reverse().map(({ label }, i) => either(label, asked.options[i]?.raw ?? "", asked.options[i]?.label ?? ""))]).toEqual(["Other (type your own)", ...asked.options.map(() => true)]);
      expect([asked.raw, ...isCut ? [] : [wordsOf(asked)]]).toContain(card.text === asked.raw ? card.text : letters(card.text));
      expect(answers.map(({ detail }, i) => { const { description: { raw, text } = { raw: "", text: "" }, preview = "" } = asked.options[i]!; return either(detail, raw + preview, text + preview); })).toEqual(asked.options.map(() => true));
    }), { examples: [[RECORDED, undefined, undefined, 1, 0, 120, "unicode"], [RECORDED, undefined, undefined, 1, 0, 60, "unicode"]] });
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test("a question of rpiv's has all of its words on the card where the record has them, or says that some are missing, and is answered from there in a low pane too while its answers stay in sight (#8957)", async () => {
  const folder = mkdtempSync(join(tmpdir(), "rpiv-")), said = "Please ask me about the shop.", flat = (text: string): string => text.replace(/\s+/g, " ").trim();
  let now = Date.UTC(2026, 11, 1), record = "", files = 0;
  using _slept = spyOn(Bun, "sleep").mockImplementation(async (ms) => { setSystemTime(now += 4 * Number(ms)); });
  using _of = spyOn(agentOf("pi")!.records!, "of").mockImplementation(async () => [record]);
  const words = (least: number, most: number): fc.Arbitrary<string> => fc.array(fc.string({ unit: fc.constantFrom("a", "e", "7", "한"), minLength: 1, maxLength: 8 }).map((word) => `x${word}`), { minLength: least, maxLength: most }).map((all) => all.join(" "));
  const ask = fc.record({ header: words(1, 2), question: words(1, 90).map((text) => `${text}?`), many: fc.constant(false), options: fc.uniqueArray(fc.record({ label: words(1, 3), description: fc.oneof(fc.constant(""), words(1, 9)) }), { selector: ({ label }) => label, minLength: 2, maxLength: 4 }) });
  try {
    await fc.assert(fc.asyncProperty(ask, fc.integer({ min: 44, max: 120 }), fc.integer({ min: 14, max: 40 }), fc.boolean(), fc.boolean(), fc.nat(), fc.nat(), async (ask, columns, high, has, isTwice, moved, chosen) => {
      // the agent may ask nearly the same once more, with an answer less
      const app = new Rpiv([ask], columns, "dark"), pick = chosen % ask.options.length, call = (id: string, one: typeof ask): object => ({ type: "toolCall", id, name: "ask_user_question", arguments: { questions: [{ ...one, multiSelect: false }] } });
      const calls = [call("c", ask), ...isTwice ? [call("d", { ...ask, question: `xb ${ask.question}`, options: ask.options.slice(0, -1) })] : []];
      app.high = high;
      setSystemTime(now += 5_000);
      for (let i = 0; i < moved % ask.options.length; i++) app.key("down");
      const line = (id: string, parentId: string | null, message: object): string => JSON.stringify({ type: "message", id, parentId, timestamp: "2026-12-01T00:00:00.000Z", message });
      writeFileSync(record = join(folder, `${files++}.jsonl`), `${[JSON.stringify({ type: "session", version: 3, id: "s", cwd: folder }), line("1", null, { role: "user", content: [{ type: "text", text: said }] }), line("2", "1", { role: "assistant", content: has ? calls : [{ type: "text", text: "I ask you." }] })].join("\n")}\n`);
      const runtime: Runtime = {
        kind: "herdr", read: none, open: none, change: none, watched: none, seen: none, state: async () => ({ agent: "pi", status: app.sent ? "working" : "blocked", mark: app.sent ? "a.2" : "a.1", since: 1 }), screen: async () => app.sent ? "● Done" : app.screen, history: async () => `${said}\n${app.screen}`,
        running: async () => ({ folder, processes: [{ pid: 2 ** 30, argv: ["pi"] }], session: record, held: () => record }), type: async (_, input) => { if ("key" in input) app.key(input.key); },
      };
      const chats = new Chats(runtime), questions = new Questions(runtime, chats), talk = new Talk(runtime, questions, chats, new Receipts(null), new Turns()), card = (await questions.look("a"))!.question!, isCut = app.isCut;
      // where even its answers have no room there the terminal's screen stands there instead
      if (card.options.length === 0) return expect([isCut, card.screen !== undefined]).toEqual([true, true]);
      expect(card.options.map(({ label }) => label)).toEqual(ask.options.map(({ label }) => label));
      const told = flat(card.text), isWhole = told === ask.question;
      if (has || !isCut) expect(told).toBe(ask.question); else if (!isWhole) expect([told.slice(0, 1), ask.question.endsWith(told.slice(1).trim())]).toEqual(["…", true]);
      setSystemTime(now += 1_000);
      const { result } = await talk.answer("a", { request: crypto.randomUUID(), question: card.id, options: [String(pick + 1)], text: null });
      if (app.sent) return expect([result, app.sent.get(0)]).toEqual(["delivered", { options: [pick], text: null }]);
      // on the way to that row its answers went out of sight, or another part of the question came there, of which only the record tells that it is the same one
      expect([result, isCut, (await questions.look("a"))!.question!.options.length > 0 && has]).toEqual(["unclear", true, false]);
    }), { numRuns: 80, examples: [[{ header: "Orders", question: `This deletes all orders before 2026 for good. ${Array.from({ length: 75 }, (_, i) => `w${i}`).join(" ")} Go on?`, many: false, options: [{ label: "Yes", description: "" }, { label: "No", description: "" }] }, 80, 24, true, true, 0, 1]] });
  } finally { setSystemTime(); rmSync(folder, { recursive: true, force: true }); }
});
