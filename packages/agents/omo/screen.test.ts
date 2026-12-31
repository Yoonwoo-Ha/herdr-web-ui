import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import type { Choice } from "../agent.ts";
import { sameQuestion } from "../index.ts";
import { omo } from "./agent.ts";
import { input, press, question, unfolds, written } from "./screen.ts";

const recorded = (name: string, version = "5.1.188"): string => readFileSync(new URL(`recordings/${version}-${name}.ansi`, import.meta.url), "utf8");
const pending = (name: string): string => recorded(`pending-${name}`, "5.1.200");
const option = (...ids: string[]): Choice => ({ options: ids, text: null });
const own = (text: string): Choice => ({ options: [], text });

it("answers a question with its number, and hands several in together", () => {
  expect(press(recorded("one-56"), option("2"))).toMatchObject({ key: "2", last: true });
  expect(press(recorded("several"), option("1", "3"))).toMatchObject({ key: "1" });
  expect(press(recorded("several-ticked"), option("1", "3"))).toMatchObject({ key: "tab", last: true });
  expect(press(recorded("several-ticked"), option("1"))).toMatchObject({ key: "3" });
  expect(press(recorded("review-56"), option("1"))).toMatchObject({ key: "enter", last: true });
});

it("says which one of several questions it is, also where the open one's tab begins a row", () => {
  const several = recorded("several-ticked"), row = several.split(/\r?\n/).find((line) => /→ .* Submit/.test(Bun.stripANSI(line)))!;
  expect([several, several.replace(row, " Checks ✓\n → Route    Submit"), recorded("one-56"), recorded("review-56")].map((screen) => question(screen)?.place)).toEqual(["1/2", "2/2", undefined, undefined]);
});

it("writes own words in their line only, and hands in what stands there", () => {
  expect(press(recorded("one-56"), own("by sea"))).toMatchObject({ key: "down" });
  expect(press(recorded("own-56"), own("by sea"))).toMatchObject({ text: "by sea" });
  // a number would be one of the words
  expect(press(recorded("own-56"), option("1"))).toBeNull();
  const long = recorded("own-long-56");
  expect(press(long, own("by sea, then on foot over the hill and through the long tunnel"))).toMatchObject({ key: "enter", last: true });
  expect(press(long, own("by sea"))).toBeNull();
});

it("takes own words beside the answers of a question that takes several, and hands both in", () => {
  const both = (text: string | null, ...options: string[]): Choice => ({ options, text, many: true }), ticked = recorded("several-ticked"), row = "   Type your own answer...";
  const at = (screen: string): string => screen.replace(/ → 1\. /, "   1. ").replace(row, " → Type your own answer...");
  const [plain, several] = [ticked, recorded("several")].map((screen) => Bun.stripANSI(screen)) as [string, string];
  expect(question(plain)).toMatchObject({ many: true, write: true });
  // the ticks first: its line takes numbers for words
  expect([press(several, both("문서도", "1", "3")), press(plain, both("문서도", "1", "3")), press(at(plain), both("문서도", "1", "3"))]).toMatchObject([{ key: "1" }, { key: "down" }, { key: "enter" }]);
  expect(press(plain, both("문서도"))).toMatchObject({ key: "1" });
  const line = (words: string, before = ""): string => plain.replace(/ → 1\. /, "   1. ").replace(row, `${row}${before && `: ${before}`}\n Your answer (enter to save, ↑↓ back to options, esc to discard)\n> ${words}`).replace(/ ↑↓ move .*/, " enter save and next  ↑↓ back to options  tab next question  esc discard");
  expect([press(line(""), both("문서도", "1", "3")), press(line("문서도"), both("문서도", "1", "3"))]).toMatchObject([{ text: "문서도" }, { key: "enter", last: true }]);
  // other ticks, or words that somebody is writing there, are not handed in; those from before give way
  expect([press(line(""), both("문서도", "2")), press(line("not"), both("문서도", "1", "3"))]).toEqual([null, null]);
  expect(press(line("before", "before"), both("문서도", "1", "3"))).toMatchObject({ key: "ctrl+u" });
  const suffix = "a".repeat(60);
  expect(press(line(suffix, "hidden " + suffix), both("new", "1", "3"))).toBeNull();
  // and none of them go along with ticks alone
  const left = plain.replace(row, `${row}: before`);
  expect([question(left), press(left, both(null, "1", "3"))]).toMatchObject([{ many: true, write: true }, { key: "backspace" }]);
  // with its line open it does not say that it takes several, and is the question it was
  expect([question(line("")), sameQuestion(question(plain)!, question(line(""))!), sameQuestion(question(line(""))!, question(plain)!)]).toMatchObject([{ many: false, writing: true }, true, false]);
});

it("reads a question for own words alone, in its form and folded over its line", () => {
  const form = Bun.stripANSI(recorded("one-56")).replace(/\n → 1\. [^]*?\n {3}Type your own/, "\n → Type your own"), folded = Bun.stripANSI(pending("61")).replace(/\n\[ Over [^]*?\[ own answer… \]/, "\n[ own answer… ]");
  for (const screen of [form, folded]) expect(question(screen)).toMatchObject({ text: route.question, many: false, write: true, options: [] });
  expect([press(form, own("배로")), press(form, option("1")), press(folded, own("배로")), press(folded, option("1"))]).toMatchObject([{ key: "enter" }, null, { key: "alt+up" }, null]);
  const { options: _, ...alone } = route;
  expect(unfolds({ questions: [{ ...alone, multiSelect: true }] }, question(folded)!)).toMatchObject({ text: route.question, many: false, write: true, options: [] });
  expect(unfolds({ questions: [route] }, question(folded)!)).toBeNull();
});

it("begins with an empty chat, also where it warns of something as it starts, and shows what went wrong", () => {
  const start = (words: string): string => `${words}\n${"─".repeat(60)}\n❯ \n${"─".repeat(60)}\n~/shop • 0/128K (0.0%) (auto)  stub-small\n`;
  expect(["", " Warning: No network. Models are from the last time.", " Error: No key for stub"].map((words) => omo.unsaid!(start(words)) !== null)).toEqual([true, true, false]);
});

it("finds its input line while it works", () => {
  expect(["working-56", "queued", "pending-56", "draft-56", "one-56"].map((name) => input(recorded(name)))).toEqual(["empty", "empty", "empty", "draft", null]);
  expect(["queued", "working-56"].map((name) => omo.queued!(recorded(name)))).toEqual([1, 0]);
  // an answer may begin a line with the same word
  expect(omo.queued!(recorded("working-56").replace(/^/, " Follow-up: write the tests\n\n"))).toBe(0);
  expect(omo.queued!(recorded("queued").replace(/^/, " Follow-up: write the tests\n\n"))).toBe(1);
});

const route = { header: "Route", question: "Which route should carry the parcels of the shop when the bridge is closed for the winter and nobody can cross?", options: [{ label: "Over the mountain pass that is open in the summer only and takes two days more", description: "Two days more" }, { label: "Boat" }] };

it("reads a question that it goes on without where that stands folded over its line, and by its call what that leaves out", () => {
  const folded = question(pending("61"))!;
  expect(folded).toMatchObject({ text: route.question, many: false, write: true, options: [{ id: "1", label: "Over the mountain pass that is open in the summer only and…", detail: null }, { id: "2", label: "Boat" }] });
  // its line is free, and a command that waits for words there asks nothing
  expect([input(pending("61")), written(pending("61")), question(recorded("working-56")), question(recorded("draft-56"))]).toEqual(["empty", null, null, null]);
  const whole = (given: Record<string, unknown>, screen = pending("61")) => unfolds(given, question(screen)!);
  expect(whole({ questions: [{ ...route, question: "Another one?" }, { ...route, multiSelect: true }] })).toMatchObject({ place: "2/2", many: true, write: true, options: [{ label: route.options[0]!.label, detail: "Two days more" }, { label: "Boat", detail: null }] });
  expect(whole({ questions: [{ ...route, question: "Another one?" }] })).toBeNull();
  // the same words with other answers are another question: a number would go to one that nobody saw
  expect([whole({ questions: [{ ...route, options: [route.options[0], { label: "Train" }] }] }), whole({ questions: [{ ...route, options: route.options.toReversed() }] })]).toEqual([null, null]);
  // a name may have the sign in it that parts it from the question, and a word of Korean is parted anywhere
  const dash = { header: "A - B", question: "Now - or later? 이 질문은 줄이 바뀌는 자리와 줄표가 섞여 있을 때 화면에서 어떻게 나뉘는지 보려고 길게 적은 시험용 문장이며 다른 뜻은 없습니다.", options: ["Yes [now]", "No", "나중에", "모름"].map((label) => ({ label })) };
  expect(whole({ questions: [dash] }, pending("dash-61"))).toMatchObject({ text: dash.question, options: dash.options });
});

it("tells by its call the first question of one that is not drawn", () => {
  expect(unfolds({ questions: [route, { ...route, question: "Another one?" }] }, null)).toMatchObject({ text: route.question, place: "1/2" });
  expect([unfolds({}, null), unfolds({ questions: [] }, null)]).toEqual([null, null]);
});

it("takes no question for another one that ends alike, or that differs by a blank", () => {
  const asks = (text: string, more: object = {}) => ({ text, about: null, many: false, write: true, prose: true as const, options: [], ...more }), folded = asks("Which of the two files should go?", { folded: "Files - Which of the two files should go?" });
  expect(["Which of the two files should go?", "files should go?", "Which of the two files should stay?"].map((text) => sameQuestion(folded, asks(text)))).toEqual([true, false, false]);
  expect([sameQuestion(asks("Delete /tmp/a b?"), asks("Delete /tmp/ab?")), sameQuestion(asks("Delete /tmp/a\nb?"), asks("Delete /tmp/a b?"))]).toEqual([false, true]);
  // a terminal parts words of Korean, Chinese and Japanese anywhere
  expect([["나중에 하 자", "나중에 하자"], ["本当に 削除しますか", "本当に削除しますか"], ["지금 run 할까요", "지금run할까요"]].map(([one, other]) => sameQuestion(asks(one!), asks(other!)))).toEqual([true, true, true]);
});

it("opens the form of a folded question before anything is chosen, and knows it again there", () => {
  const folded = recorded("pending-56"), one = question(folded)!, form = question(recorded("one-56"))!, high = "\n".repeat(40);
  expect(sameQuestion(one, form)).toBe(true);
  // who chose one has not seen that it takes several; who has seen that may find it folded again
  expect([sameQuestion(one, { ...form, many: true }), sameQuestion({ ...form, many: true }, one), sameQuestion(one, question(pending("two-61"))!)]).toEqual([false, true, false]);
  for (const answer of [option("2"), own("by sea")]) expect(press(high + folded, answer)).toEqual({ at: "folded", key: "alt+up" });
  expect([press(high + folded, option("3")), press(folded, own(" "))]).toEqual([null, null]);
  // where the pane has no room for the form a number answers it, but none of several, and none that would go into words
  const low = pending("61"), typed = low.replace("❯", "❯ hold");
  expect(input(typed)).toBe("draft");
  expect(press(low, option("2"))).toEqual({ at: "folded", key: "2", last: true });
  for (const [screen, answer] of [[low, { ...option("2"), many: true }], [typed, option("2")], [low, own("by sea")]] as const) expect(press(screen, answer)).toEqual({ at: "folded", key: "alt+up" });
});
