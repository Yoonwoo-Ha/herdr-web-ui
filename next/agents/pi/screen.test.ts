import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import type { Choice } from "../agent.ts";
import { input, press, question } from "./screen.ts";

const recorded = (name: string): string => readFileSync(new URL(`recordings/${name}`, import.meta.url), "utf8");
const option = (...ids: string[]): Choice => ({ options: ids, text: null });
const own = (text: string): Choice => ({ options: [], text });

it("goes to the chosen answer and takes it there", () => {
  const screen = recorded("1.4.0-permission.txt");
  expect(press(screen, option("1"))).toMatchObject({ key: "enter", last: true });
  expect(press(screen, option("2"))).toMatchObject({ key: "down" });
  expect(press(screen, option("3"))).toBeNull();
  expect(press(screen, own("only once"))).toBeNull();
});

it("asks the same while its seconds count down", () => {
  const screen = recorded("1.4.0-timed.ansi");
  expect(screen).toContain("(58s)");
  expect(question(screen.replace("(58s)", "(7s)"))).toEqual(question(screen)!);
});

it("reads its first question on herdr-core as well, whose last line is a sign longer than the screen", () => {
  const trust = Bun.stripANSI(recorded("1.4.0-trust.ansi")).split("\n"), end = trust.findLastIndex((line) => /^─+$/.test(line)), alone = trust.slice(0, end + 1);
  expect(question([...alone.slice(0, -1), `${alone.at(-1)}─`].join("\n"))).toEqual(question(recorded("1.4.0-trust.ansi"))!);
  // a rule in what it asks about is as short as it was
  expect(question([...alone.slice(0, -1), `${alone.at(-1)}──`].join("\n"))).toBeNull();
});

it("writes on an empty line only, and hands in what stands there", () => {
  const empty = recorded("1.4.0-input.ansi"), typed = Bun.stripANSI(empty).replace(/^>.*$/m, "> feat/cart of the shop");
  expect(press(empty, own("feat/cart"))).toMatchObject({ text: "feat/cart" });
  expect(press(typed, own("feat/cart of the shop"))).toMatchObject({ key: "enter", last: true });
  expect(press(typed, own("the branch feat/cart of the shop"))).toBeNull();
  // a line that is too long for the pane shows its end
  const end = "and on".repeat(20).slice(-116);
  expect(press(typed.replace("feat/cart of the shop", end), own(`the branch ${end}`))).toMatchObject({ key: "enter", last: true });
  expect(press(typed, own("feat/cart"))).toBeNull();
});

it("answers the question extension: one, several, or own words", () => {
  const one = recorded("ask-2.13.9-single.txt"), many = recorded("ask-2.13.9-multi-checked.txt"), writing = recorded("ask-2.13.9-custom-empty.ansi");
  expect(press(one, option("2"))).toMatchObject({ key: "down" });
  expect(press(one, own("both"))).toMatchObject({ key: "down" });
  expect(press(writing, own("both"))).toMatchObject({ text: "both" });
  expect(press(writing.replace(/(❯ 3\. ).*/, "$1both"), own("both"))).toMatchObject({ key: "enter", last: true });
  expect(press(writing.replace(/(❯ 3\. ).*/, "$1other"), own("both"))).toBeNull();
  expect(press(many, option("2"))).toMatchObject({ key: "space" });
  expect(press(many, option("1"))).toMatchObject({ key: "down" });
  expect(press(many.replace("❯ 1.", "  1.").replace("  Submit", "❯ Submit"), option("1"))).toMatchObject({ key: "enter", last: true });
});

it("types no message where a note or a list has the keys", () => {
  for (const name of ["ask-2.13.9-notes.txt", "1.4.0-settings.ansi", "1.4.0-trust.ansi"]) expect(input(recorded(name))).toBeNull();
});

it("reads the questions of pi's own example extension, and answers them: one, own words, and several before they go", () => {
  const at = (name: string): string => recorded(`questionnaire-${name}.ansi`);
  expect(question(at("single"))).toEqual({
    text: "Which implementation scope should we use for this change?", about: null, many: false, write: true, prose: true,
    options: [{ id: "1", label: "Small compatibility fix", detail: "Reuse the existing prompt card and guarded answer route." }, { id: "2", label: "Larger follow-up", detail: "Keep this as a separate future project." }],
  });
  expect(question(at("single-narrow"))).toEqual(question(at("single")));
  expect(question(at("multi-first"))).toMatchObject({ topic: "Scope", place: "1/2" });
  expect(question(at("multi-second"))).toMatchObject({ topic: "Verification", place: "2/2", back: "left", write: false });
  expect(question(at("review"))).toMatchObject({ sends: true, about: "Scope: Small compatibility fix\nVerification: Focused tests" });
  expect(question(at("long-tabs-first"))).toMatchObject({ options: [{ label: "连续不断的中文答案需要在很窄的终端中自动换行并且保持正确的选项编号", detail: "Reuse the existing prompt card and guarded answer route." }, { label: "Larger follow-up" }] });
  // pi's own two lines may stand under it, and nothing else: then it is an old one
  expect(question(`${at("single")}\n~/shop\n0.0%/200k (auto)`)).toEqual(question(at("single")));
  for (const under of ["Done.", "$ ls", "~/shop\n> next"]) expect(question(`${at("single")}\n${under}`)).toBeNull();
  // an option of the same name, which its Enter would take
  expect(question(at("single").replace("3. Type something.\x1b[0m\n", "3. Type something.\x1b[0m\n     A line of your own.\n"))).toMatchObject({ write: false, options: [{}, {}, { label: "Type something.", detail: "A line of your own." }] });
  // nothing would come of its Enter
  expect(question(at("review-missing"))).toBeNull();
  expect(press(at("single"), option("1"))).toMatchObject({ key: "enter", last: true });
  expect(press(at("single"), option("2"))).toMatchObject({ key: "down" });
  expect(press(at("single"), option("3"))).toBeNull();
  expect(press(at("multi-second"), own("both"))).toBeNull();
  expect(press(at("review"), option("1"))).toMatchObject({ key: "enter", last: true });
  expect(press(at("single"), own("both"))).toMatchObject({ key: "down" });
  const opens = press(at("other"), own("both"));
  expect(opens).toMatchObject({ key: "enter" });
  expect(opens).not.toHaveProperty("last");
  expect(press(at("input-empty"), own("both"))).toMatchObject({ text: "both" });
  expect(press(at("input-text"), own("custom response"))).toMatchObject({ key: "enter", last: true });
  expect(press(at("input-text"), own("both"))).toBeNull();
  for (const name of ["single", "input-empty", "review"]) expect(input(at(name))).toBeNull();
});
