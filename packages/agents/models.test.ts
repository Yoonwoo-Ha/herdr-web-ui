import { expect, it } from "bun:test";
import { join } from "node:path";
import { effortsNow } from "../wire/models.ts";
import type { Runs } from "../wire/v1.ts";
import { listed, models as agy, runs as agyRuns } from "./agy/models.ts";
import { models as claude, runs as claudeRuns, runsAfter } from "./claude/models.ts";
import { written as claudeWritten } from "./claude/screen.ts";
import { models as codex, runs } from "./codex/models.ts";
import { written as codexWritten } from "./codex/screen.ts";
import { runs as omoRuns } from "./omo/models.ts";
import { written as omoWritten } from "./omo/screen.ts";
import { models as pi, runs as piRuns } from "./pi/models.ts";
import { written as piWritten } from "./pi/screen.ts";

const recorded = (name: string): Promise<string> => Bun.file(join(import.meta.dir, name)).text();
const LISTED = [["gpt-6.3-astra", "GPT-6.3-Astra"], ["gpt-6.2-astra", "GPT-6.2-Astra"], ["gpt-5.6-sol", "GPT-5.6-Sol"], ["gpt-5.6-luna", "GPT-5.6-Luna"]]
  .map(([id, name]) => ({ id: id!, name: name!, efforts: ["low", "medium", "high", "xhigh", "max", "ultra"], usual: "low" }));

const TO = { request: "r", program: "p" };

it.each([
  ["to a model above", "scrolled", { model: "gpt-6.2-astra" }, "up"],
  ["to the one it stands at", "scrolled", { model: "gpt-5.6-sol" }, "enter"],
  ["to one that is not in sight yet", "scrolled", { model: "gpt-5.6-luna" }, "down"],
  ["to an effort in the first list", "effort", { effort: "high" }, "up"],
  ["to one behind its last row", "effort", { effort: "ultra" }, "enter"],
  ["with the effort it had", "effort", { model: "gpt-6.3-astra" }, "enter"],
  ["to the second of the two greatest", "advanced", { effort: "ultra" }, "down"],
  // Enter would make it the default for all that comes after
  ["to the one it stands at, for this conversation alone", "advanced", { effort: "max" }, "s"],
] as const)("goes through the menus of Codex %s", async (_, menu, to, key) => {
  const effort = await recorded("codex/recordings/0.179.0-models-effort.ansi"), { press } = codex.change({ ...TO, ...to }, { model: { id: "gpt-6.3-astra", name: "GPT-6.3-Astra" }, effort: "max" }, LISTED);
  // the second list says not whose it is: only by way of the first one
  if (menu === "advanced") { expect(press!(await recorded("codex/recordings/0.179.0-models-advanced.ansi"))).toBeNull(); press!(effort); }
  expect(press!(await recorded(`codex/recordings/0.179.0-models-${menu}.ansi`))).toMatchObject({ key });
});

it("leaves a menu of Codex that has not what is wanted", async () => {
  const change = codex.change({ ...TO, effort: "none" }, {}, LISTED), advanced = Bun.stripANSI(await recorded("codex/recordings/0.179.0-models-advanced.ansi"));
  const effort = await recorded("codex/recordings/0.179.0-models-effort.ansi");
  change.press!(effort);
  expect(change.press!(advanced)).toMatchObject({ key: "esc" });
  expect(change.press!(await recorded("codex/recordings/0.179.0-input-idle.ansi"))).toBeNull();
  // without its key for this conversation alone, Enter would make it the default
  const max = codex.change({ ...TO, effort: "max" }, {}, LISTED).press!;
  max(effort);
  expect([max(advanced), max(advanced.replace(" · s session", "")), max(advanced.replace("default · s session", "session"))]).toMatchObject([{ key: "s" }, { key: "esc" }, { key: "enter" }]);
});

it("reads what pi, OmO and Antigravity run under their boxes", async () => {
  const at = (line: string, name: string): string => `────────\n${line.padEnd(40)}${name}\n`, model = (id: string, name = id) => ({ id, name });
  const context = { used: 0, window: 128_000 };
  expect(piRuns(await recorded("pi/recordings/1.4.0-changed.ansi"), {})).toEqual({ model: model("stub-plain"), effort: null, context: { used: 0, window: 200_000 } });
  expect(piRuns(at("0.0%/128k (auto)", "(stub) stub-small • medium"), {})).toEqual({ model: model("stub/stub-small", "stub-small"), effort: "medium", context });
  expect(piRuns(at("↑1 ↓1 12.5%/1.0M (auto)", "stub-small • thinking off"), {})).toEqual({ model: model("stub-small"), effort: "off", context: { used: 125_000, window: 1_000_000 } });
  for (const file of ["5.1.193-effort-100", "5.1.195-effort-69"]) expect(omoRuns(await recorded(`omo/recordings/${file}.txt`), {})).toEqual({ model: model("stub/stub-large", "stub-large"), effort: "medium", context: { used: 1_536, window: 128_000 } });
  expect(omoRuns(await recorded("omo/recordings/5.1.188-changed.ansi"), {})).toEqual({ model: model("stub-plain"), effort: null, context: { used: 0, window: 200_000 } });
  expect(omoRuns(await recorded("omo/recordings/5.1.188-working-56.ansi"), {})).toEqual({ model: model("stub-small"), effort: "medium", context });
  expect(omoRuns(at("~/work • 0/200K (0.0%) (auto)", "stub-large • effort max (shift+tab)"), {})).toEqual({ model: model("stub-large"), effort: "max", context: { used: 0, window: 200_000 } });
  expect(agyRuns(await recorded("agy/recordings/1.6.3-changed.ansi"), {})).toEqual({ model: model("Gemini 4 Carbon"), effort: "high" });
  // also with nothing before it, or with what waits
  for (const name of ["input-draft-46", "input-queued"]) expect(agyRuns(await recorded(`agy/recordings/1.6.3-${name}.ansi`), {})).toEqual({ model: model("Claude Sonnet 5.5"), effort: "low" });
  // and with what goes on besides, or what is left of a limit, behind it
  for (const name of ["menu-over-tray", "tray-draft", "tray-focus", "tray-swarm"]) expect(agyRuns(await recorded(`agy/recordings/1.6.4-${name}-130.ansi`), {})).toEqual({ model: model("Gemini 4 Neon"), effort: "high" });
  expect(agyRuns(await recorded("agy/recordings/1.6.3-edit.ansi"), {})).toEqual({ model: model("Claude Sonnet 5.5"), effort: "low" });
  const box = "────────\n>\n────────", ran = (screen: string): string => { const { model, effort } = agyRuns(screen, null); return model ? `${model.name}/${effort}` : ""; };
  for (const mode of ["", "auto · ", "accept-edits · "]) for (const more of ["", " ▇ 82%", " ▇ 82%(3h)", " resets 3h", " · 1 task(s) · /tasks", " · 2 tasks(s) · /tasks"]) {
    expect(ran(`${box}\n? for shortcuts    ${mode}Gemini Neon · high${more}`)).toBe("Gemini Neon/high");
  }
  // a narrow pane leaves less room between, and cuts what stands at the left
  expect(["esc to cancel   ", "esc to can  ", "      "].map((left) => ran(`${box}\n${left}Gemini Neon · high · 1 task(s) · /tasks`))).toEqual(Array(3).fill("Gemini Neon/high"));
  // a mode is one word: with more before it, it is another row
  expect(["", " · 1 task(s) · /tasks"].map((more) => ran(`${box}\n? for shortcuts    test cases · Release notes · high${more}`))).toEqual(["", ""]);
  // its own row alone, and the last one of it: never a line of the person's own, a dialog or a command
  const asks = "Question\n────────\n     Gemini Neon · high · 1 task(s) · /tasks\n> 1. Yes\n  2. No", keys = "\n↑/↓ Navigate · enter Select · esc Skip";
  expect([`${await recorded("agy/recordings/1.6.3-ask-46.ansi")}\nmain · clean    CPU · high ▇ 82%`, asks, asks + keys, "● Ran metrics\n  ⎿     CPU · high ▇ 82%"].map(ran)).toEqual(["", "", "", ""]);
  expect([`${asks}${keys}\nesc to cancel    Claude · low`, `${box}\n? for shortcuts    Neon · high · 1 task(s) · /tasks\nesc to cancel    Claude · low`, `${box}\n      Claude · low\nmain · clean    CPU · high`].map(ran)).toEqual(Array(3).fill("Claude/low"));
  const began = performance.now();
  expect(ran(`${box}\n${" ".repeat(50_000)}${"x".repeat(50_000)}`)).toBe("");
  expect(performance.now() - began).toBeLessThan(1_000);
  // what their records said is the whole of it, but for how full it is: that they say there alone, and do not know after they shortened a conversation
  const known = { model: model("a/b", "b"), effort: "low" };
  expect([omoRuns(at("~/work • 0/128K (0.0%) (auto)", "x:high"), known), omoRuns(at("~/work • ?/128K (?) (auto)", "x:high"), null)]).toEqual([{ ...known, context }, { context: null }]);
  expect([piRuns(at("0.0%/128k (auto)", "x • high"), known), piRuns(at("?/128k (auto)", "x • high"), null)]).toEqual([{ ...known, context }, { context: null }]);
  // a narrow pane cuts the name first. What cannot be read any more, or has no model, is not as full as it was
  expect([piRuns(at("↑12k ↓3k 62.5%/128k (auto)", "  a-long-na"), null), piRuns(at("↑12k ↓3k R1.2M W20k $0.12 62.5%/1…", ""), null), piRuns(at("0.0%/0 (auto)", "no-model"), null)]).toEqual([{ context: { used: 80_000, window: 128_000 } }, { context: null }, { context: null }]);
});

it("fills only what OmO's record leaves out from the current model's footer", () => {
  const foot = (right: string) => `~/work • 42/128K (0.0%) (auto)    ${right}`, model = { id: "lab/team/large:v2", name: "team/large:v2" }, context = { used: 0, window: 128_000 };
  const wide = foot("(lab) team/large:v2 • effort xhigh (shift+tab)"), narrow = foot("(lab) team/large:v2:off");
  for (const cut of ["… (1.2%) (auto)  stub-large:medium", "…  stub-large:medium"]) expect(omoRuns(`────────\n${cut}`, {})).toEqual({ model: { id: "stub-large", name: "stub-large" }, effort: "medium", context: null });
  expect(omoRuns(wide, {})).toEqual({ model, effort: "xhigh", context });
  expect(omoRuns(narrow, { model })).toEqual({ model, effort: "off", context });
  expect(omoRuns(narrow, { effort: "high" })).toEqual({ model, effort: "high", context });
  expect(omoRuns(wide, { model, effort: "low" })).toEqual({ model, effort: "low", context });
  expect(omoRuns(foot("(lab) team/large:v2"), {})).toEqual({ model, effort: null, context });
  expect(omoRuns(foot("team/large:v2:high"), {})).toEqual({ model: { id: model.name, name: model.name }, effort: "high", context });
  expect(omoRuns(foot("(other) team/large:v2:low"), { model })).toEqual({ model, context });
  for (const cut of ["(lab) team/lar…", "(lab) team/large:v2 • effort m…", "(lab)"]) {
    expect(omoRuns(`${wide}\n${foot(cut)}`, {})).toEqual({ context });
  }
});

it("takes no line for its own where a question of OmO's waits for the next words, and leaves out the sign an extension of pi's puts there", async () => {
  expect(omoWritten(await recorded("omo/recordings/5.1.188-pending-56.ansi"))).toBeNull();
  expect(omoWritten(await recorded("omo/recordings/5.1.188-changed.ansi"))).toBe("");
  const line = Bun.stripANSI(await recorded("pi/recordings/powerline-empty.ansi"));
  expect([line, line.replace(/^ >/m, " >/model a/b")].map((screen) => piWritten(screen))).toEqual(["", "/model a/b"]);
});

it("makes one model of Antigravity's rows for each effort, and none of what nothing tells apart", () => {
  const rows = ["Fetching available models...", "gemini-4-neon-high\tGemini 4 Neon (High)", "gemini-4-neon-low\tGemini 4 Neon (Low)", "plain\tPlain", "one-low\tTwin (Low)", "two-low\tTwin (Low)"];
  expect(listed(rows)).toEqual([{ id: "gemini-4-neon", name: "Gemini 4 Neon", usual: null, efforts: ["low", "high"] }, { id: "plain", name: "Plain", usual: null, efforts: [] }]);
  expect(listed(["You are not signed in."])).toEqual([]);
});

it("takes the word of pi and Antigravity only for what was asked for", () => {
  const all = listed(["gemini-4-neon-high\tGemini 4 Neon (High)", "gemini-4-neon-lite-high\tGemini 4 Neon Lite (High)"]);
  const [neon, high] = [agy.change({ ...TO, model: "gemini-4-neon" }, {}, all), agy.change({ ...TO, effort: "high" }, {}, all)], [large, low] = [pi.change({ ...TO, model: "stub/large" }, {}, []), pi.change({ ...TO, effort: "low" }, {}, [])];
  expect(["⎿ Model set to Gemini 4 Neon (High) ───", "⎿ Model already set to Gemini 4 Neon (High)", "⎿ Model set to Gemini 4 Neon Lite (High)", "⎿ Invalid model \"gemini-4-neon\""].map((line) => neon.done.test(line))).toEqual([true, true, false, false]);
  expect(["⎿ Effort set to high ───", "⎿ Effort set to xhigh", "⎿ gemini-4-neon has no \"high\" effort"].map((line) => high.done.test(line))).toEqual([true, false, false]);
  expect([" Model: large ───", " Model: large-2", "/model stub/large"].map((line) => large.done.test(line))).toEqual([true, false, false]);
  expect([" Thinking level: low ───", " Thinking level: lower", " Default thinking level: low"].map((line) => low.done.test(line))).toEqual([true, false, false]);
});

it("presses nothing in a menu of Codex about another model, nor in one that is over", () => {
  // as 0.171.0 draws it in a narrow pane
  const narrow = "  Select Reasoning Level for\n  GPT-5.6-Sol\n\n\n  1. Low\n› 2. Medium (default) (current)\n  3. High\n\n  enter default · s session ·\n  esc back\n";
  const only = "  Select Model and Effort\n\n› 1. GPT-5.6-Sol (default)\n  2. GPT-5.6-Luna\n\n  enter default · s session · esc back\n";
  const to = (model: string) => codex.change({ ...TO, model }, { effort: "medium" }, LISTED).press!;
  expect(to("gpt-5.6-sol")(narrow)).toMatchObject({ key: "s" });
  expect(to("gpt-5.6-luna")(narrow)).toBeNull();
  expect(to("gpt-5.6-sol")(`${narrow}\n› hi\n\n  GPT-5.6-Sol low · ~/work\n`)).toBeNull();
  // without an effort to keep it takes the row the list stands at, whatever was said before
  expect(codex.change({ ...TO, model: "gpt-5.6-sol" }, {}, LISTED).press!(`› 3. Run the tests\n\n${narrow}`)).toMatchObject({ key: "s" });
  // one with a single effort is taken in the first list
  expect([to("gpt-5.6-sol")(only), to("gpt-5.6-luna")(only), to("gpt-5.6-sol")(only.replace(" · s session", ""))]).toMatchObject([{ key: "s" }, { key: "down" }, { key: "esc" }]);
  expect(to("gpt-5.6-luna")(`${only}\n› hi\n\n  GPT-5.6-Sol low · ~/work\n`)).toBeNull();
});

it("says yes to Claude's question only about the model that was asked for", async () => {
  const asked = await recorded("claude/recordings/2.1.356-model-switch.txt"), to = (model: string) => claude.change({ ...TO, model }, {}, []);
  expect(to("claude-fable-5-2").press!(asked)).toMatchObject({ key: "enter" });
  expect([to("claude-sonnet-5-6").press!(asked), to("claude-fable-5").press!(asked), to("claude-fable-5-2[1m]").press!(asked), claude.change({ ...TO, effort: "high" }, {}, []).press]).toEqual([null, null, null, undefined]);
  const done = (model: string, line: string): boolean => to(model).done.test(`⎿ Set model to ${line}`);
  expect([done("claude-sonnet-5-6", "Sonnet 5.6 and saved"), done("claude-sonnet-5-6[1m]", "Sonnet 5.6 (1M context) for this session"), done("us.anthropic.x", "`us.anthropic.x` with")]).toEqual([true, true, true]);
  expect([done("claude-sonnet-5-6", "Fable 5.2 and saved"), done("claude-fable-5", "Fable 5.2 and saved"), done("claude-opus-5-5", "Opus 5.56"), done("claude-sonnet-5-6[1m]", "Sonnet 5.6 and saved"), done("claude-sonnet-5-6", "Sonnet 5.6 (1M context) and saved")]).toEqual([false, false, false, false, false]);
});

it("knows by its box alone what stands in an agent's line", async () => {
  // its list of commands shows the whole of what is only begun
  expect(codexWritten(await recorded("codex/recordings/0.179.0-input-slash.ansi"))).toBe("/mo");
  expect(claudeWritten(await recorded("claude/recordings/2.1.354-input-draft.ansi"))).toBe("leftover 글");
});

it("takes only the program's own line about what was asked for its word", () => {
  const told = (change: { done: RegExp }, line: string): boolean => change.done.test(line);
  const model = codex.change({ ...TO, model: "gpt-5.6-sol" }, {}, LISTED), effort = codex.change({ ...TO, effort: "high" }, { model: { id: "gpt-6.3-astra", name: "" } }, LISTED);
  expect(["• Model changed to gpt-5.6-sol low for this session only", "• Model changed to gpt-5x6-sol low", "• Model changed to gpt-5.6-sol-mini low"].map((line) => told(model, line))).toEqual([true, false, false]);
  expect(["• Model changed to gpt-6.3-astra high for this session only", "• Model changed to gpt-6.3-astra low", "• Model changed to gpt-5.6-sol high"].map((line) => told(effort, line))).toEqual([true, false, false]);
  expect(["⎿ Set effort level to high (saved", "⎿ Set effort level to xhigh (saved", "/effort high"].map((line) => told(claude.change({ ...TO, effort: "high" }, {}, []), line))).toEqual([true, false, false]);
});

it.each<[string, Runs | null]>([
  ["Set model to Opus 5.6 and saved as your default for new sessions", { model: { id: "claude-opus-5-6", name: "Opus 5.6" } }],
  ["Set model to `us.anthropic.claude-x` with `high` effort", { model: { id: "us.anthropic.claude-x", name: "us.anthropic.claude-x" }, effort: "high" }],
  ["Set effort level to low (saved as your default for new sessions): Quick", { effort: "low" }],
  ["Effort level set to auto", { effort: null }],
  ["Kept model as Sonnet 5.6", null],
])("knows what Claude runs after it says %s", (said, after) => { expect(runsAfter(said)).toEqual(after); });

it("keeps what Claude's record said where it says nothing new, whatever its sign said when it began", () => {
  const sign = " ▐▛███▛█   Claude Code v2.1.356\n▝▜██████▀  Opus 5.6 · API Usage Billing\n";
  expect(claudeRuns(sign, null)).toEqual({});
  expect(claudeRuns(sign, { effort: "low" })).toEqual({ model: { id: "claude-opus-5-6", name: "Opus 5.6" }, effort: "low" });
  expect(claudeRuns(sign, {})).toEqual({ model: { id: "claude-opus-5-6", name: "Opus 5.6" } });
});

it("reads the mode Claude is in under its box, and leaves it open where a dialog covers that", async () => {
  const resting = await recorded("claude/recordings/2.1.357-light-tip.ansi"), known = { model: { id: "claude-opus-5-6", name: "Opus 5.6" }, plans: true };
  expect([claudeRuns(resting, known), claudeRuns(resting.replace("manual mode on", "plan mode on"), null)]).toEqual([{ ...known, plans: false }, { plans: true }]);
  expect(claudeRuns(await recorded("claude/recordings/2.1.354-approve-write-tall.ansi"), known)).toEqual(known);
});

it("offers the efforts of what runs, and those of all models where nobody knows what does", () => {
  const model = (id: string, name: string, ...efforts: string[]) => ({ id, name, efforts, usual: null }), models = [model("a", "A", "low", "high", "max"), model("b", "B", "low", "high")];
  expect([effortsNow(models, { model: { id: "a", name: "" } }), effortsNow(models, { model: { id: "x", name: "B" } }), effortsNow(models, { model: { id: "x", name: "X" } }), effortsNow(models, {}), effortsNow([model("x/a", "", "low"), model("y/b", "", "max")], { model: { id: "a", name: "a" } })])
    .toEqual([["low", "high", "max"], ["low", "high"], [], ["low", "high"], ["low"]]);
});

it("reads what Codex runs under its box, and keeps what was known while an animation covers that", () => {
  const known = { model: { id: "gpt-6.2-astra", name: "GPT-6.2-Astra" }, effort: "low" };
  expect(runs("› hi\n\n  GPT-6.3-Astra xhigh · ~/work · hello", known)).toEqual({ model: { id: "gpt-6.3-astra", name: "GPT-6.3-Astra" }, effort: "xhigh" });
  expect(runs("  GPT-6.1 Terra high Fast · ~/work", known)).toEqual({ model: { id: "gpt-6.1-terra", name: "GPT-6.1 Terra" }, effort: "high" });
  expect(runs("› hi\n\n        U  L T R  A", known)).toEqual(known);
});
