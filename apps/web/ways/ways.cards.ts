import { deepEqual } from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import type { Question } from "../../../packages/wire/v1.ts";
import type { Way } from "./run.ts";
import { ANDROID, box, gone, see, until, type Ways } from "./ways.ts";

const card = (page: Page): Locator => page.locator("section.card");
/** What the agent of "pay" asks in words of its own. */
const asks = (id: string, text: string, ...labels: string[]): Question => ({ kind: "question", id, pane: "pay", asked: Date.now() - 60_000, text, about: null, many: false, write: true, prose: true, options: labels.map((label, i) => ({ id: String(i + 1), label, detail: null })) });

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 9"><title>The relay</title><text y="8">Relay</text></svg>`;
/** What a chat draws, by how it is written: in a block of code or in a line, with either sign. */
const PICTURES = ["```mermaid\ngraph TD\nA[Local] --> B[Relay]\n```", "~~~mermaid\nflowchart LR\nOrder --> Paid\n~~~", `\`\`\`svg\n${SVG}\n\`\`\``, `\`\`\`xml\n${SVG}\n\`\`\``, `\`\`\`\n${SVG}\n\`\`\``];
const FORMULAS = ["```math\n\\int_0^1 x\\,dx\n```", "$$\na^2 + b^2\n$$", "\\[c^2\\]", "Is $d^2$ enough?", "Is \\(e_i\\) enough?"];
/** Where they may stand in a text. */
const PLACES: Record<string, (text: string) => string> = { alone: (text) => text, "in a list": (text) => `- One of them:\n\n${text.replace(/^/gm, "  ")}`, "in a quote": (text) => text.replace(/^/gm, "> ") };

const AGENTS = join(import.meta.dirname, "../../../packages/agents");
/** Of each agent the first recorded dialog on whose card Ovis has words of its own. */
const OWN = Object.values(Object.fromEntries([...new Bun.Glob("*/recordings/*.json").scanSync(AGENTS)].sort().reverse().flatMap((path) => {
  const { question } = JSON.parse(readFileSync(join(AGENTS, path), "utf8")) as { question?: Question & { cut?: true; under?: Record<string, string> } | null }, agent = path.split(/[\\/]/)[0]!;
  if (!question?.ours || question.cut) return [];
  const { under = {}, ...asked } = question;
  return [[agent, { ...asked, kind: "question" as const, id: agent, pane: "pay", asked: Date.now() - 60_000, ours: question.ours, options: asked.options.map((option) => ({ ...option, detail: under[option.id] ?? option.detail })) }]];
})));

/** With what somebody answers, and whether they go on in the message box then: no keyboard of a phone comes up for a finger or a voice. */
const HANDS: Record<string, { goesOn: { pc: boolean; phone: boolean }; answer: (page: Page) => Promise<void> }> = {
  mouse: { goesOn: { pc: true, phone: true }, answer: async (page) => { const { x, y, width, height } = (await card(page).locator(".option").first().boundingBox())!; await page.mouse.click(x + width / 2, y + height / 2); } },
  Enter: { goesOn: { pc: true, phone: true }, answer: async (page) => { await card(page).locator(".option").nth(1).focus(); await page.keyboard.press("Enter"); } },
  "the space bar": { goesOn: { pc: true, phone: true }, answer: async (page) => { await card(page).locator(".option").first().focus(); await page.keyboard.press("Space"); } },
  "own words": { goesOn: { pc: true, phone: true }, answer: async (page) => { await card(page).locator("textarea").fill("neither"); await page.keyboard.press("Control+Enter"); } },
  finger: { goesOn: { pc: false, phone: false }, answer: async (page) => { await card(page).locator(".option").first().dispatchEvent("pointerdown", { pointerType: "touch", bubbles: true }); await card(page).locator(".option").first().evaluate((one: HTMLElement) => { one.click(); }); } },
  voice: { goesOn: { pc: true, phone: false }, answer: async (page) => { await card(page).locator(".option").first().evaluate((one: HTMLElement) => { one.click(); }); } },
};
/** Answers one question after another so, of which each second one is followed by another: where the keyboard is then. */
async function answersBy({ page, pc, open }: Way, device: "pc" | "phone"): Promise<void> {
  pc.gone("question:q1");
  pc.put(asks("a0", "Which of 0?", "This", "That"));
  await open();
  const went: Record<string, boolean[]> = {};
  let n = 0;
  for (const [hand, { answer }] of Object.entries(HANDS)) for (const follows of [true, false]) {
    if (await card(page).count() === 0) pc.put(asks(`a${n}`, `Which of ${n}?`, "This", "That"));
    await see(card(page).getByText(`Which of ${n}?`));
    // nobody has read it before that
    await Bun.sleep(900);
    await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    await answer(page);
    await until(() => pc.typed.length === n + 1);
    pc.gone(`question:a${n}`);
    if (follows) pc.put(asks(`a${n + 1}`, `Which of ${n + 1}?`, "This", "That"));
    await gone(card(page).getByText(`Which of ${n}?`));
    await Bun.sleep(200);
    (went[hand] ??= []).push(await box(page).evaluate((field) => document.activeElement === field));
    n++;
  }
  deepEqual(went, Object.fromEntries(Object.entries(HANDS).map(([hand, { goesOn }]) => [hand, [goesOn[device], goesOn[device]]])));
}

export const CARD_WAYS: Ways = {
  "who answers a card by the mouse or a key goes on in the message box, whatever comes next (#475)": { size: { width: 1300, height: 900 }, device: { platform: "Linux x86_64", touch: 0 }, async walk(way) {
    await answersBy(way, "pc");
    // who has gone elsewhere by the time it is over stays there
    const { page, pc } = way;
    pc.put(asks("last", "Which at last?", "This", "That"));
    await see(card(page).getByText("Which at last?"));
    await Bun.sleep(900);
    await HANDS["mouse"]!.answer(page);
    const elsewhere = page.getByRole("button", { name: "More", exact: true }).first();
    await elsewhere.focus();
    pc.gone("question:last");
    await gone(card(page));
    await Bun.sleep(200);
    deepEqual(await elsewhere.evaluate((one) => document.activeElement === one), true);
  } },
  "on a phone too, with a mouse or a keyboard at it, and never by a finger, for which its own keyboard would come up (#475)": { device: ANDROID, async walk(way) { await answersBy(way, "phone"); } },

  "what Ovis writes itself on the card of an agent is in the language of whoever reads it, and what the agent says stays as it is (#1979)": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    deepEqual(OWN.map(({ id }) => id).sort(), ["claude", "devin", "gemini", "omo", "omp", "opencode"]);
    await open();
    for (const language of ["en", "ko", "ja", "zh"]) {
      await page.evaluate((language) => { localStorage.setItem("ovis:settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("ovis:settings") ?? "{}"), language })); }, language);
      await open();
      for (const question of OWN) {
        const id = `${question.id}-${language}`, told = { ...question, id }, theirs = question.options.flatMap(({ label }) => question.ours.includes(label) ? [] : [label.replace(/ \(recommended\)$/i, "")]);
        pc.put(told);
        await until(async () => await card(page).locator(".option").count() === question.options.length);
        const words = (await card(page).innerText()).replace(/\s+/g, " ");
        deepEqual([id, question.ours.filter((one) => words.includes(one.trim())), theirs.filter((label) => !words.includes(label))], [id, language === "en" ? question.ours : [], []]);
        pc.gone(`question:${id}`);
        await gone(card(page));
      }
    }
  } },

  "an answer that may allow more than its card shows is given in the terminal alone, and says so: a press on it does nothing, and the others stay (#8957)": { async walk({ page, pc, open }) {
    const more = " It may allow more than you see here. Answer it in the terminal.", list = "This will always allow the following patterns for this project.\n- git fetch *\n- npm ci *\n…";
    pc.gone("question:q1");
    pc.put({ kind: "question", id: "q2", pane: "pay", asked: Date.now() - 60_000, text: "Permission required", about: "git fetch && npm ci && rm -rf dist", many: false, write: false, ours: [more], options: [{ id: "1", label: "Allow once", detail: null }, { id: "2 x", label: "Always allow", detail: `${list}${more}`, away: true }, { id: "3", label: "Reject", detail: null }] });
    await open();
    const always = card(page).locator(".option").nth(1);
    deepEqual([await always.isDisabled(), (await always.locator("small").last().innerText()).split("\n")], [true, `${list}${more}`.split("\n")]);
    // nobody has read it before that
    await Bun.sleep(900);
    await always.evaluate((one: HTMLElement) => { one.click(); });
    await always.click({ force: true });
    await card(page).locator(".option").first().click();
    await until(() => pc.typed.length > 0);
    deepEqual(pc.typed, ["pay answers q2: 1"]);
  } },

  "what an answer comes to stands under it line by line, as in the preview of pi-ask's, and a card says where its answer is kept until the last one (#2218)": { async walk({ page, pc, open }) {
    const preview = "Pi's `ask_user` questions show as cards.\n+-----+\n| 1/3 |\n+-----+", question = asks("q2", "Which release note tone?", "Short", "Long");
    pc.gone("question:q1");
    pc.put({ ...question, kept: true, options: question.options.map((option, i) => ({ ...option, detail: i === 0 ? preview : null })) });
    await open();
    await see(card(page).getByText("Which release note tone?"));
    deepEqual((await card(page).locator(".option small").first().innerText()).split("\n"), preview.replaceAll("`", "").split("\n"));
    await see(card(page).getByText("Your answers go in together, once the last question is answered."));
  } },

  "nothing is drawn of what stands in a question, though the chat over it has the same drawn: its code is there, as in the terminal (#2320)": { async walk({ page, pc, open }) {
    const all = [...PICTURES, ...FORMULAS], drawn = (where: Locator): Promise<number[]> => Promise.all(["img", ".katex"].map((what) => where.locator(what).count()));
    /** What each of them says, but for the signs that open and close it. */
    const said = all.flatMap((text) => text.split("\n").filter((line) => !/^(?:```|~~~|\$\$)/.test(line)));
    pc.chats.set("pay", [{ type: "user", id: "a", at: Date.now() - 120_000, text: "Draw it", files: [] }, { type: "text", id: "b", at: Date.now() - 60_000, text: all.join("\n\n") }]);
    pc.gone("question:q1");
    await open();
    await until(async () => String(await drawn(page.getByRole("log"))) === String([PICTURES.length, FORMULAS.length]));
    for (const [place, put] of Object.entries(PLACES)) {
      const words = `Which way, ${place}?`;
      pc.put(asks("q2", `${words}\n\n${all.map(put).join("\n\n")}`, "Take $d^2$", "Take **\\(e_i\\)**"));
      await see(card(page).getByText(words));
      // what draws has had time for it
      await Bun.sleep(1_000);
      const told = await card(page).innerText();
      deepEqual([place, await drawn(card(page)), [...said, "Take $d^2$", "Take \\(e_i\\)"].filter((line) => !told.includes(line))], [place, [0, 0], []]);
    }
  } },
};
