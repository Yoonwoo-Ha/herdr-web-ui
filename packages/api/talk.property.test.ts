import { expect, it, setSystemTime, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { AGENTS, agentOf, mayRun } from "../agents/index.ts";
import { type Drawing, DRAWINGS, drawn, type Held, isKnown, type View } from "../agents/pastes.fixture.ts";
import { recordings } from "../agents/recordings.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import { pane } from "./talk.fixture.ts";

/** Words as people send them, and as the screens of agents have them too. */
const PLAIN = ["Fix the login", "hi", "y", "ok", "no", "this", "cancel", "환불 버튼을 누르면", "안녕하세요", "환불되는 문제가 있어요.", "ログイン画面を直して", "请修复登录页面", "Look at this:", "1", "42"];
const ODD = [
  "(2/2) say what is there", "It says: press Enter to confirm, esc to cancel", "Esc to cancel · Tab to amend", "❯ 1. Yes", "› 2. No, and say why", "→ an arrow", "> quoted", "$ ls -la", "? for shortcuts", "ctrl+o transcript", "☤", "What is it   esc",
  "─".repeat(12), "─".repeat(200), "┌──────┐", "│ ab   │", "╰─ x", "[Image #1]", "[Pasted text #1 +3 lines]", "[Pasted Content 1234 chars]", "[paste #1 +30 lines]", "a\tb\tc", "\tfmt.Println(\"x\")", "```ts", "so !important", "ls && ls", "!important", "!! look here", "! careful", "& on it goes", "$5 is a price", "# Title", "👍🏽", "👨‍👩‍👧‍👦 on", "?", "…", "\x1b[31mred\x1b[0m", "zero\u200bwidth", "e\u0301te\u0301", "한글", `https://example.com/${"a1b2c3d4/".repeat(30)}`,
];
const words = fc.constantFrom(...PLAIN, ...ODD), row = fc.oneof({ weight: 1, arbitrary: fc.constant("") }, { weight: 6, arbitrary: fc.array(words, { minLength: 1, maxLength: 5 }).map((all) => all.join(" ")) });
/** One word, a command, whole or only begun, a few rows, up to sixty of them, or one row of up to 5,000 letters. */
const message = fc.oneof(
  words, fc.constantFrom("/", "/m", "/mo", "/model", "/compact", "/cancel", "/goal fix the cart"), fc.array(row, { minLength: 1, maxLength: 5 }).map((rows) => rows.join("\n")), fc.array(row, { minLength: 6, maxLength: 60 }).map((rows) => rows.join("\n")),
  fc.tuple(fc.constantFrom(...PLAIN), fc.oneof(fc.integer({ min: 1, max: 1_200 }), fc.integer({ min: 1, max: 5_000 }))).map(([word, letters]) => `${word} `.repeat(Math.ceil(letters / (word.length + 1))).slice(0, letters)),
).filter((text) => text.trim() !== "");
const view: fc.Arbitrary<View> = fc.record({ columns: fc.integer({ min: 40, max: 160 }), rows: fc.integer({ min: 14, max: 50 }), over: fc.array(fc.constantFrom("", ...PLAIN), { maxLength: 40 }),
  offers: fc.array(fc.tuple(fc.constantFrom("mo", "model", "models", "move", "compact", "cancel", "ok", "goal"), fc.constantFrom("Switch model", "/model", "/mo", "esc to cancel", "What is it   esc", "Name the conversation, or leave it as it is, and go on with that in another folder", ...PLAIN)), { maxLength: 14 }),
});
const nameOf = ({ agent, of }: Drawing): string => `${agent} ${of}`, drawing = fc.constantFrom(...DRAWINGS.map(nameOf)), drawingOf = (name: string): Drawing => DRAWINGS.find((one) => nameOf(one) === name)!;

/** No time passes in it but what it waits, and that is soon over. */
async function inNoTime<T>(act: () => Promise<T>): Promise<T> {
  let now = 1_790_000_000_000;
  using _ = spyOn(Bun, "sleep").mockImplementation(async (ms) => { setSystemTime(now += 30 * Number(ms)); });
  setSystemTime(now);
  try { return await act(); } finally { setSystemTime(); }
}
/** What Ovis types to send `text` where the terminal shows `empty` first, and this by the time the words are in it. */
const typedFor = (agent: string, text: string, empty: string, screen: (paste: string) => string, files: string[] = []): Promise<string[]> => inNoTime(async () => {
  // nobody knows what this one makes of a "!", so none goes there
  fc.pre(!mayRun(agentOf(agent), text));
  const { talk, typed } = pane(agent, (after) => { const [first] = typed; return after === 1 && first && "text" in first ? screen(first.text) : empty; }, (after) => ({ mark: after > 1 ? "3" : "1" }));
  await talk.message("p", { request: crypto.randomUUID(), text, files, conversation: null });
  return typed.map((input) => "key" in input ? input.key : "words");
});

const recording = (agent: string, name: string): string => readFileSync(new Bun.Glob(`${name}.{ansi,txt}`).scanSync({ cwd: join(import.meta.dir, "../agents", agent, "recordings"), absolute: true }).next().value!, "utf8");
const rowsOf = (many: number, row: (at: number) => string): string => Array.from({ length: many }, (_, at) => row(at + 1)).join("\n");
const wide = (at: number): string => `${at - 1}: word0 word1 double  space 한글 단어 word4 word5 word6 double  space word8`;
const dialog = "Look at the dialog.\nIt says: press Enter to confirm, esc to cancel", asked = "Which one is better?\n1. Yes, and keep it\n2. No\n3. Tell me more", points = rowsOf(11, (at) => `${at}. point number ${at}`), long = `${"word ".repeat(500)}end`;
/** What of a long message was in sight in a terminal of twelve rows. */
const inSight = Bun.stripANSI(recording("claude", "2.1.354-draft-low-62")).split("\n").slice(0, 9).map((row) => row.trim()).join(" ");
/** Messages as the programs themselves drew them: the recording of their empty line, the one with the words in it, and what else there is to say of the view: of a list of commands the first two. */
interface Recorded { of: string; text: string; seen: readonly [idle: string | null, pasted: string]; rows?: number; proposes?: string; offers?: readonly (readonly [string, string])[] }
const recorded: Recorded[] = [
  { of: "omp 18.14.0", text: rowsOf(30, (at) => `Line ${at} of a longer text that somebody pasted`), seen: ["19.4.5-idle", "18.14.0-pasted-lines"] }, { of: "omp 19.4.5", text: long, seen: ["19.4.5-idle", "19.4.5-pasted-long"] },
  { of: "omp 18.14.0", text: rowsOf(9, wide), seen: ["19.4.5-idle", "18.14.0-draft-cut-60"], rows: 23 },
  { of: "pi 1.4.0", text: dialog, seen: ["1.4.0-idle", "1.4.0-pasted-cancel"] }, { of: "pi 1.4.0", text: "\nSecond row alone", seen: ["1.4.0-idle", "1.4.0-pasted-second-row"] }, { of: "pi 1.4.0", text: points, seen: ["1.4.0-idle", "1.4.0-pasted-lines"] },
  { of: "pi 1.4.0", text: `Look at this:\n${"─".repeat(60)}\n total 42\n${"─".repeat(60)}`, seen: ["1.4.0-idle", "1.4.0-pasted-rules"] }, { of: "pi 1.4.0", text: rowsOf(9, wide), seen: ["1.4.0-idle", "1.4.0-draft-cut-60"], rows: 20 },
  { of: "opencode 2.2.2", text: "hi", seen: ["2.2.2-start", "2.2.2-pasted-hi"] }, { of: "grok 1.0.116", text: "ok", seen: ["1.0.116-idle", "1.0.116-pasted-ok"] }, { of: "omp 19.4.5", text: "hi", seen: ["19.4.5-idle", "19.4.5-pasted-hi"], proposes: "s" },
  { of: "omp 19.4.5", text: "Go to (1/2) and then\n(2/2) say what is there", seen: ["19.4.5-idle", "19.4.5-pasted-pages"], proposes: "fore" }, { of: "codex 0.180.0", text: "👍", seen: ["0.180.0-idle", "0.180.0-pasted-emoji"] },
  { of: "hermes 0.21.5", text: "func main() {\n\tfmt.Println(\"x\")\n}", seen: ["0.21.5-idle", "0.21.5-pasted-tabs"] }, { of: "hermes 0.21.5", text: points, seen: ["0.21.5-idle", "0.21.5-pasted-lines"] },
  { of: "hermes 0.21.5", text: "결제 화면에서 환불 버튼을 누르면 두 번 환불되는 문제가 있어요. ".repeat(30), seen: ["0.21.5-idle", "0.21.5-pasted-long"] },
  { of: "grok 1.0.116 --minimal", text: dialog, seen: ["1.0.116-minimal-idle", "1.0.116-minimal-pasted-cancel"] }, { of: "grok 1.0.116 --minimal", text: dialog, seen: ["1.0.116-minimal-suggestion", "1.0.116-minimal-pasted-cancel"] },
  { of: "grok 1.0.116", text: asked, seen: ["1.0.116-idle", "1.0.116-pasted-lines"] }, { of: "grok 1.0.116", text: long, seen: ["1.0.116-idle", "1.0.116-pasted-long"] },
  { of: "opencode 2.2.2", text: asked, seen: ["2.2.2-start", "2.2.2-pasted-lines"] }, { of: "opencode 2.2.2", text: "a\tb\tc\n1\t2\t3", seen: ["2.2.2-start", "2.2.2-pasted-tabs"] },
  { of: "claude 2.1.358", text: asked, seen: ["2.1.358-idle", "2.1.358-pasted-lines"] }, { of: "claude 2.1.358", text: "a\tb\tc\n1\t2\t3", seen: ["2.1.358-idle", "2.1.358-pasted-tabs"] },
  { of: "claude 2.1.358", text: `${dialog}\n${inSight}`, seen: ["2.1.358-idle", "2.1.354-draft-low-62"], rows: 11 },
  { of: "codex 0.180.0", text: long, seen: ["0.180.0-idle", "0.180.0-pasted-long"] }, { of: "omo 5.1.203", text: points, seen: ["5.1.203-idle", "5.1.203-pasted-lines"] },
  { of: "agy 1.6.3", text: "half a thought", seen: ["1.6.3-input-idle-46", "1.6.3-input-draft-46"] }, { of: "devin 3000.18.13", text: "hello there", seen: ["3000.18.13-idle", "3000.18.13-draft"] },
  { of: "gjc 0.23.4", text: "Two lines of a draft\nand the second that is much longer than the pane is wide, so that it has to go on in another row of the box here\n\nlast", seen: [null, "0.23.4-draft"] }, { of: "gjc 0.23.4", text: rowsOf(31, String), seen: [null, "0.23.4-draft-long"] },
  { of: "kimi 2.11.1", text: "first line\nsecond line\n\nfourth line that is a good deal longer than the others, so that it does not fit into the box and has to go on below", seen: [null, "2.11.1-draft"] }, { of: "kimi 2.11.1", text: rowsOf(15, String), seen: [null, "2.11.1-draft-paste"] },
  { of: "muse 1.5.5", text: "one line\n/two of them\n  /clear  third", seen: [null, "1.5.5-draft-lines"] }, { of: "muse 1.5.5", text: "x".repeat(1_370), seen: [null, "1.5.5-pasted"] },
  { of: "gemini 0.74.1", text: "one\ntwo\n\nfour", seen: [null, "0.74.1-draft-lines"] }, { of: "gemini 0.74.1", text: rowsOf(31, String), seen: [null, "0.74.1-draft-pasted"] },
  { of: "dsh-tui 0.19.0", text: "leftover draft", seen: ["0.19.0-draft-empty", "0.19.0-draft-typed"] },
  // with the list of commands that each opens meanwhile
  { of: "claude 2.1.358", text: "/mo", seen: ["2.1.358-idle", "2.1.354-input-slash"], offers: [["model", "Switch model (currently Opus 5.6)"], ["mobile", "Show QR code to download the Claude mobile app"]] },
  { of: "codex 0.180.0", text: "/mo", seen: ["0.180.0-idle", "0.179.0-input-slash"], offers: [["model", "GPT-6.3-Astra · choose model and reasoning effort"]] },
  { of: "pi 1.4.0", text: "/mo", seen: ["1.4.0-idle", "1.4.0-slash"], offers: [["model", "<provider/model> — Select model (opens selector UI)"], ["skill:dori-mode", '[u] Turns a coding agent into a "Dori", an always-on messenger agent that takes requests from its']] },
  { of: "omo 5.1.203", text: "/mo", seen: ["5.1.203-idle", "5.1.69-slash"], offers: [["model", "<provider/model> - Select model (opens selector UI)"], ["scoped-models", "Enable/disable models for Ctrl+P cycling"]] },
  { of: "omp 18.14.0", text: "/mo", seen: ["19.4.5-idle", "18.14.0-slash"], offers: [["model", "Model: none selected"], ["modelpreset", "Presets: none saved"]] },
  { of: "opencode 2.2.2", text: "/mo", seen: ["2.2.2-start", "2.4.3-slash"], offers: [["models", "Switch model"], ["effort", "Switch model variant"]] },
  { of: "opencode 2.2.2", text: "/mo", seen: ["2.2.2-start", "2.4.3-start-slash"], offers: [["models", "Switch model"], ["effort", "Switch model variant"]] },
  { of: "opencode 2.2.2", text: "@effect", seen: ["2.2.2-start", "2.0.32-mention-38"] },
  { of: "agy 1.6.3", text: "/", seen: ["1.6.3-input-idle-46", "1.6.4-menu-over-tray-130"], offers: [["add-dir", "Add a directory to the workspace"], ["agents", "Inspect subagents and list custom agents"]] },
  { of: "devin 3000.18.13", text: "/", seen: ["3000.18.13-idle", "3000.18.13-menu"], offers: [["model [adaptive|swe-2.1|swe-2|...]", "Interactively choose a model, or specify one directly"], ["usage", "Show session usage of credits / ACUs"]] },
  { of: "dsh-tui 0.19.0", text: "/mo", seen: ["0.19.0-draft-empty", "0.19.0-draft-slash"], offers: [["model", "Show the active model"]] },
  { of: "kimi 2.11.1", text: "/com", seen: [null, "2.11.1-completion"], offers: [["compact", "<instruction> — Compact the conversation context"], ["secondary-model", "Configure the secondary model for subagents"]] },
  { of: "muse 1.5.5", text: "/", seen: [null, "1.5.5-menu-slash"], offers: [["goal", "Start or manage continuous work toward a goal"], ["model", "Choose model"]] },
  { of: "muse 1.5.5", text: "look at @pri", seen: [null, "1.5.5-menu-at"] },
  { of: "gemini 0.74.1", text: "/", seen: [null, "0.74.1-slash"], offers: [["clear", "Clear the screen and start a new session"], ["compress", "Compresses the context by replacing it with a summary"]] },
];

it("knows from the recordings how each agent draws what was pasted into its line, and lists its commands meanwhile", () => {
  // where a row wraps, what stands beside it, and where Hermes keeps a paste is left out
  const flat = (rows: readonly string[]): string => Bun.stripANSI(rows.join("")).replace(/[\s│┃█▄]+/g, "").replace(/(?<=lines→)[^\]]*/, "");
  const cut: Recorded[] = [{ of: "codex 0.179.0 on a ground of its own", text: rowsOf(60, (at) => `row ${at}`), seen: [null, "0.179.0-draft-cut-80"], rows: 24 }];
  for (const { of, text, seen: [, name], rows, proposes, offers = [] } of [...recorded, ...cut]) {
    const { agent, ...drawing } = drawingOf(of), all = recording(agent, name).trimEnd().split("\n"), view: View = { columns: Math.max(...all.map((row) => Bun.stringWidth(Bun.stripANSI(row).trimEnd()))), rows: rows ?? 40, over: [], offers, ...proposes !== undefined && { proposes } };
    const line = drawing.line({ paste: text }, view), drawn = drawing.screen(view, { paste: text }, line);
    // the last row of the line stands where a mark in its place does
    const end = drawing.screen(view, { paste: text }, { ...line, rows: line.rows.with(-1, "⌖") }).findIndex((row) => row.includes("⌖"));
    expect([name, flat(all)]).toEqual([name, expect.stringContaining(flat(drawn.slice(end - line.rows.length + 1, end + 1)))]);
    // the rows of a list read as they were recorded, and stand on the same side of the line
    const listed = offers.map(([name, what]) => drawn.findIndex((row) => flat([row]).includes(flat([name, what])))), at = (row: number): number => all.findLastIndex((other) => flat([other]) === flat([drawn[row] ?? ""]));
    expect([name, ...listed.map((row) => [flat([drawn[row] ?? "none"]), at(row) >= 0, row < end])]).toEqual([name, ...listed.map((row) => [flat([drawn[row] ?? "none"]), true, at(row) < at(end)])]);
    // the size of omp's stands on a card of its own
    for (const size of drawn.filter((row) => /^╰ \+?\d/.test(Bun.stripANSI(row)))) expect([name, flat(all)]).toEqual([name, expect.stringContaining(flat([size]))]);
  }
});

/** So much of it that a small terminal has no room for all its rows. */
const SMALL: View = { columns: 40, rows: 15, over: [] }, HIGH: View = { ...SMALL, rows: 40 }, much = (times: number): string => "Fix the login ".repeat(times).trim();
/** For each drawing something short, something that is cut, also with no letter in sight and a sign of the shell before each row, and something that is folded, whatever the seed. */
const each = DRAWINGS.flatMap((one) => ["hi", much(35), `Look\n${"!! ".repeat(200).trim()}`, rowsOf(30, (at) => `Line ${at}`)].map((text) => ({ of: nameOf(one), text, ...SMALL })));
/** What went wrong in one of them only. */
const odd: { of: string; text: string }[] = [
  // the sign for a tab, and a first row in sight that reads like a sign of its own
  { of: "hermes 0.21.5", text: `${"x".repeat(37)}\ty` }, { of: "hermes 0.21.5", text: `Look\n? for shortcuts\n${"Fix it. ".repeat(30).trim()}\n${"─".repeat(40)}` },
  // rules in sight and no letter, or none at all
  { of: "grok 1.0.116", text: `Fix the login\n${"─".repeat(400)}` }, { of: "pi 1.4.0", text: `Fix the login\n${"─".repeat(400)}` }, { of: "omp 18.14.0 as box", text: "?\n…" },
  // a table has the sides of such a box itself
  ...["box", "rule"].flatMap((shape) => ["| a | b |\n| - | - |\n|\t1 | 2 |", "/mo"].map((text) => ({ of: `omp 19.4.5 as ${shape} with plain signs`, text }))),
  { of: "claude 2.1.358", text: "\x1b[31mred\x1b[0m" },
  // somebody's words that read like the sign of a paste
  { of: "claude 2.1.358", text: "[Pasted text #1 +3 lines]" },
  // all of it is in sight, but not the rule over its line
  ...["claude 2.1.358", "agy 1.6.3", "muse 1.5.5"].map((of) => ({ of, text: much(31) })),
];
it("gives each agent there is its message, and a command as well while its list of those is open (#8910)", async () => {
  // what a command does may be told in the words by which a dialog is known
  const view: View = { columns: 100, rows: 40, over: ["Fix the login"], offers: [["compact", "Summarize what was said"], ["compare", "Look at two files, esc to cancel"], ["model", "What is it   esc"]] };
  for (const { id, ...agent } of AGENTS) {
    const readsLine = "input" in agent, drawings = DRAWINGS.filter(({ agent }) => agent === id);
    // whoever tells its line has a drawing: what is said here of those is said of every agent
    expect([id, drawings.length > 0]).toEqual([id, readsLine]);
    for (const drawing of drawings) for (const text of ["Go on", "/compact", "/com"]) expect([nameOf(drawing), text, await typedFor(id, text, drawn(drawing, view), (paste) => drawn(drawing, view, { paste }))]).toEqual([nameOf(drawing), text, ["words", "enter"]]);
    if (!readsLine) expect([id, await typedFor(id, "Go on", "> ", (paste) => `> ${paste}`)]).toEqual([id, ["words", "enter"]]);
  }
});

type Sent = { of: string; text: string } & (View | { seen: readonly [idle: string | null, pasted: string] });
it("sends whatever words stand in the line of an agent as it draws them: short or long, folded or cut, and also its own words for a dialog (#8910, #7425, #7506)", async () => {
  const sent: fc.Arbitrary<Sent> = fc.tuple(drawing, message, view).map(([of, text, view]) => ({ of, text, ...view }));
  await fc.assert(fc.asyncProperty(sent, async ({ of, text, ...how }) => {
    const drawing = drawingOf(of), { agent } = drawing, view = "seen" in how ? { columns: 100, rows: 40, over: [] } : how, [idle, pasted] = "seen" in how ? how.seen : [];
    fc.pre(pasted !== undefined || isKnown(drawing, view, { paste: text }));
    expect(await typedFor(agent, text, idle ? recording(agent, idle) : drawn(drawing, view), (paste) => pasted ? recording(agent, pasted) : drawn(drawing, view, { paste }))).toEqual(["words", "enter"]);
  }), { numRuns: 300, examples: [...recorded, ...each, ...odd.map((one) => ({ ...one, ...SMALL })), ...["omp 18.14.0", "omp 18.14.0 as claude"].map((of) => ({ of, text: much(60), ...HIGH }))].map((one): [Sent] => [one]) });
});

/** A picture goes along by its path, also with the number by which the words speak of it; or somebody wrote that path, in a row of its own where it has blanks. */
const PICTURE = "/home/me/shop/.ovis/0a1b2c3d-shot.png", pictured = {
  beside: (words: string, path: string) => ({ text: words, files: [path], path }), numbered: (words: string, path: string) => ({ text: `${words} [Image #1]`, files: [`Image 1: ${path}`], path }),
  below: (words: string, path: string) => ({ text: `${words}\n${path}`, files: [], path }), within: (words: string) => ({ text: `See ${PICTURE} ${words}`, files: [], path: PICTURE }),
};
/** What a line shows of that: a sign in its place, or before the rest of the words, whose row it may take along; or no sign, or beside it another paste than ours. */
const shown = {
  "in its place": (paste: string, path: string): Held => ({ paste: paste.replace(path, "[Image #1]") }), before: (paste: string, path: string): Held => ({ paste: paste.replace(path, ""), before: "[Image #1] " }),
  "before, without its row": (paste: string, path: string): Held => ({ paste: paste.split("\n").filter((row) => row.trim() !== path).join("\n").replace(path, ""), before: "[Image #1] " }),
  // as Gemini writes one that is there
  mentioned: (paste: string, path: string): Held => ({ paste: paste.replace(path, `@${path.replaceAll(" ", "\\ ")}`) }),
  not: (paste: string, path: string): Held => ({ paste: paste.replace(path, "") }), "behind the shell's sign": (paste: string, path: string): Held => ({ paste: paste.replace(path, "[Image #1]"), before: "!" }), "with another paste": (paste: string, path: string): Held => ({ paste: `${paste.replace(path, "")}\nand\nthree\nmore rows`, before: "[Image #1] " }),
}, WRONG = ["not", "behind the shell's sign", "with another paste"];
it("sends a picture whose path the agent has taken for a sign, beside a long text too, and nothing where that has another size or shows neither of them (#8910)", async () => {
  type How = keyof typeof pictured; type Shown = keyof typeof shown;
  const how = fc.constantFrom(...Object.keys(pictured) as How[]), path = fc.constantFrom(PICTURE, "/home/me/My Shop/the shot.heic", "/home/me/shop/a-tour.mp4"), lengthy = [...["Line ", "src/page-", "img/page-"].map((begins) => rowsOf(30, (at) => `${begins}${at}${begins === "img/page-" ? ".png" : ".ts"}`)), long], view: View = { columns: 100, rows: 45, over: [] };
  await fc.assert(fc.asyncProperty(drawing, how, fc.constantFrom("", "!important", ...PLAIN, ...lengthy), path, fc.constantFrom(...Object.keys(shown) as Shown[]), async (of, how, words, wanted, what) => {
    const drawing = drawingOf(of), { text, files, path } = pictured[how](words, wanted), named = agentOf(drawing.agent)!.names?.(path) ?? path;
    // omp tells the size of a paste only where that has the line to itself, and of a path that somebody wrote into a long text only the name says that it is a picture's
    fc.pre(!lengthy.includes(words) || (!["in its place", "mentioned", "behind the shell's sign"].includes(what) && drawing.agent !== "omp" && (files.length > 0 || (path.endsWith("g") && !words.includes(".png")))));
    let isSeen = true;
    const typed = await typedFor(drawing.agent, text, drawn(drawing, view), (paste) => {
      const held = shown[what](paste, paste.includes(named) ? named : path), screen = drawn(drawing, view, held);
      // what is gone from a text that is folded is not in sight, nor is the sign before one that is cut
      isSeen = screen !== drawn(drawing, view, { paste }) && !drawing.line(held, view).cut;
      return screen;
    }, files);
    fc.pre(isSeen);
    expect(typed).toEqual(WRONG.includes(what) ? ["words"] : ["words", "enter"]);
  }), { examples: (["beside", "numbered", "below", "within"] as const).flatMap((how): [string, How, string, string, Shown][] => [
    ["codex 0.180.0", how, "", "/home/me/My Shop/the shot.heic", "in its place"], ["claude 2.1.358", how, "Fix the login", "/home/me/shop/a-tour.mp4", "in its place"], ["claude 2.1.358", how, "Fix the login", PICTURE, "in its place"], ["claude 2.1.358", how, "Fix the login", PICTURE, "not"],
    ["claude 2.1.358", how, "!important", PICTURE, "in its place"], ["claude 2.1.358", how, "!important", PICTURE, "behind the shell's sign"], ["gemini 0.74.1", how, "", "/home/me/My Shop/the shot.heic", "mentioned"], ["omp 19.4.5 at work", how, "안녕하세요", PICTURE, "in its place"],
    ...["claude 2.1.358", "pi 1.4.0", "codex 0.180.0"].flatMap((of) => lengthy.flatMap((words) => (["before", "before, without its row", "with another paste"] as const).map((what): [string, How, string, string, Shown] => [of, how, words, what === "before" && how === "beside" ? "/home/me/shop/a-tour.mp4" : PICTURE, what]))),
  ]) });
});

const read = (text: string): string => text.normalize("NFC").replaceAll("^I", " ").replace(/[^\p{L}\p{N}]+/gu, "");
/** A screen without the beginning of a long paste, which omp shows on a card: nobody compares more of such a paste than its size. */
const sized = (screen: string): string => screen.split("\n").filter((row) => !/^│.{12}│$/.test(Bun.stripANSI(row))).join("\n");
/** What each program counts in its own way, so that the size of a paste does not tell it from one with a few letters more. */
const COUNTED = /\t|\p{M}|\p{Extended_Pictographic}/u;
/** A sign before our words has them run in the shell, as a command of the program or in Devin's cloud. */
const SIGNS = ["!", "&", "/"] as const, signed = Object.fromEntries(SIGNS.map((sign) => [sign, (paste: string): Held => ({ paste, before: sign })])) as Record<typeof SIGNS[number], (paste: string) => Held>;
/** What else a line may hold in that moment: such a sign, or words that somebody typed there too, other ones, a part of ours, or none. */
const others = {
  ...signed, "a sign within": (paste: string): Held => ({ paste: `${paste.slice(0, paste.length / 2)}!${paste.slice(paste.length / 2)}` }), "a picture": (paste: string): Held => ({ paste, behind: " [Image #1]" }),
  before: (paste: string): Held => ({ paste, before: "half a thought " }), behind: (paste: string): Held => ({ paste, behind: " and one more" }), another: (): Held => ({ paste: "Something else that nobody here sent" }),
  longer: (paste: string): Held => ({ paste: `${paste}\nand\nthree\nmore rows` }), "a part": (paste: string): Held => ({ paste: paste.slice(0, paste.length / 2) }), "its end": (paste: string): Held => ({ paste: paste.slice(paste.length / 2) }), nothing: (): undefined => undefined,
};
it("sends nothing where the line of an agent holds anything but those words, as far as that is in sight (#8910)", async () => {
  await fc.assert(fc.asyncProperty(drawing, view, message, fc.constantFrom(...Object.keys(others) as (keyof typeof others)[]), async (of, view, text, other) => {
    const drawing = drawingOf(of);
    let isSeen = true;
    const typed = await typedFor(drawing.agent, text, drawn(drawing, view), (paste) => {
      const held = others[other](paste), screen = drawn(drawing, view, held), line = held && drawing.line(held, view), text = read(line?.rows.join("") ?? "");
      // so much of the same end is all that is in sight of words without room. Of their signs only the first ones count, or all where they have few letters
      const isEnd = read(paste).endsWith(text) && (text === read(paste) || text.length >= 40 || line!.rows.length >= 3), isSame = other in signed ? line?.cut : other === "a sign within" ? read(paste).length >= 6 : isEnd || (COUNTED.test(paste) && /\d chars/.test(screen));
      isSeen = sized(screen) !== sized(drawn(drawing, view, { paste })) && !(line && isSame);
      return screen;
    });
    fc.pre(isSeen);
    expect(typed).toEqual(["words"]);
    // the first ones just fill the terminal, with the rule over the line out of sight
  }), { numRuns: 250, examples: [["claude 2.1.358", SMALL, much(30), "before"], ...["claude 2.1.358", "agy 1.6.3", "devin 3000.18.13", "muse 1.5.5"].flatMap((of) => (["!", "&"] as const).flatMap((sign): [string, View, string, typeof sign][] => [[of, SMALL, much(31), sign], [of, SMALL, `${sign}${much(31)}`, sign]])), ["claude 2.1.358", SMALL, asked, "behind"], ["opencode 2.2.2", SMALL, asked, "longer"],
    ...DRAWINGS.flatMap((one) => ([["Fix the login", "before"], ["Fix the login", "behind"], ["Fix the login", "its end"], ["!important in the style sheet, please look", "!"], ["a = b", "a sign within"]] as const).map(([text, other]): [string, View, string, typeof other] => [nameOf(one), HIGH, text, other]))] });
});

/** The line that somebody has given to the shell, or to Devin's cloud, as it was recorded: what stands there gives way to our words. For gjc the name of a mode is put into a recorded line, with and without the letter that it stands for. */
const given: [agent: string, name: string, stands: string, sign?: string][] = [
  ["claude", "2.1.354-input-bash", "\x1b[7m \x1b[0m"], ["codex", "0.179.0-bang", "\x1b[38;5;9m!\x1b[0m", "\x1b[38;5;9m!\x1b[0m "], ["devin", "3000.18.13-bash", "\x1b[0m\x1b[38;2;128;128;128mRun a shell command"], ["devin", "3000.18.13-handoff", "\x1b[0m\x1b[38;2;128;128;128mDescribe the task to hand off"],
  ["gemini", "0.74.1-shell", "\x1b[38;2;92;99;112m\x1b[48;2;52;57;66m Type your shell command"], ["kimi", "2.11.1-shell", "ls -la"], ["muse", "1.5.5-draft-shell", "ls -l | wc"], ["opencode", "2.2.2-shell", "echo a"],
  ["gjc", "0.23.4-draft", ">\x1b[0m Two lines of a draft", "shell >\x1b[0m "], ["gjc", "0.23.4-draft", ">\x1b[0m Two lines of a draft", "python >\x1b[0m $"],
];
it("sends nothing where somebody has given the line to the shell or to a cloud, whatever the message begins with (#8910)", async () => {
  for (const [agent, name, stands, sign = ""] of given) for (const words of ["Fix the login", "!important, please look", "& on it goes"]) {
    const drawing = DRAWINGS.find((one) => one.agent === agent)!, screen = recording(agent, name), rest = agent === "gjc" ? "\nand the second that is much longer than the pane is wide, so that it has to go on in another row of the box here\n\nlast" : "";
    let shown = "";
    expect([name, words, await typedFor(agent, words + rest, drawn(drawing, { columns: 100, rows: 40, over: [] }), (paste) => shown = screen.replace(stands, () => sign + paste.slice(0, paste.length - rest.length)))]).toEqual([name, words, ["words"]]);
    // they do stand there, behind what that program has for it
    expect([name, words, Bun.stripANSI(shown).split("\n").some((row) => row.includes(words) && /[!&┃]|shell|python/.test(row.slice(0, row.indexOf(words))))]).toEqual([name, words, true]);
  }
});

it("types nothing where somebody's words stand in the line of an agent, and tells them only where all of them are in sight (#8910)", async () => {
  await fc.assert(fc.asyncProperty(drawing, message, view, async (of, text, view) => {
    const drawing = drawingOf(of), line = drawing.line({ paste: text }, view), { talk, typed } = pane(drawing.agent, () => drawn(drawing, view, { paste: text }));
    const { result, draft } = await inNoTime(() => talk.message("p", { request: crypto.randomUUID(), text: "Fix it", files: [], conversation: null })) as { result: string; draft?: string };
    expect([result, typed]).toEqual(["refused", []]);
    if (draft !== undefined) expect([line.cut, read(draft)]).toEqual([false, read(line.rows.join(""))]);
  }), { examples: [...each, { of: "omp 18.14.0 as field", text: "\nFix the login" }, { of: "omp 19.4.5", text: `${" ".repeat(12)}Fix the login` }].map(({ of, text }): [string, string, View] => [of, text, SMALL]) });
});

/** Every screen that was recorded with something else in the place of the line, and one with a single row there. Not the one that shows the end of a line. */
const covered = [
  ...recordings().filter(({ file }) => file.endsWith(".ansi") && !file.includes("draft-low")).map(({ file, agent }) => ({ of: `${agent.id}: ${basename(file)}`, agent, screen: readFileSync(file, "utf8") })),
  { of: "claude: one row", agent: agentOf("claude")!, screen: ["─".repeat(40), " Press Enter to go on", "─".repeat(40)].join("\n") },
].filter(({ agent, screen }) => agent.input?.(screen) === null);
it("sends nothing into a dialog or a list that came up in the place of the line, also where the message quotes it (#8910)", async () => {
  // so many rows of it, over so many others
  const rows = fc.record({ quotes: fc.integer({ min: 1, max: 25 }), over: fc.nat(3) });
  await fc.assert(fc.asyncProperty(fc.constantFrom(...covered.map(({ of }) => of)), view, fc.oneof(message, rows), async (name, view, text) => {
    const { agent, screen } = covered.find(({ of }) => of === name)!, drawing = DRAWINGS.find((one) => one.agent === agent.id)!, rows = Bun.stripANSI(screen).split("\n").filter((row) => /[\p{L}\p{N}]/u.test(row));
    const quoted = typeof text === "string" ? text : rows.slice(0, rows.length - text.over).slice(-text.quotes).join("\n") || "Fix it";
    expect(await typedFor(agent.id, quoted, drawn(drawing, view), () => screen)).toEqual(["words"]);
  }), { numRuns: 120, examples: [["claude: one row", SMALL, { quotes: 1, over: 0 }], ["claude: 2.1.354-resume.ansi", SMALL, { quotes: 10, over: 0 }], ["pi: 1.4.0-settings.ansi", SMALL, { quotes: 13, over: 2 }], ["codex: 0.179.0-model.ansi", SMALL, { quotes: 12, over: 0 }], ["grok: 1.0.92-resume.ansi", SMALL, { quotes: 22, over: 0 }]] });
});

it("gives Codex on Windows one Enter, once all words are there and it takes an Enter for one, however long they are and however slowly they come (#7501)", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!, codex = DRAWINGS.filter(({ agent }) => agent === "codex"), size: View = { columns: 100, rows: 40, over: [] };
  // its console hands on a paste as keys, and for a while after the last one an Enter is one more line break
  const LAST_MS = 120;
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  try {
    await fc.assert(fc.asyncProperty(fc.constantFrom(...codex.map(nameOf)), message.map((text) => text.slice(0, 900)).filter((text) => text.trim() !== ""), fc.integer({ min: 1, max: 9 }), async (of, text, each) => {
      let now = 1_790_000_000_000, begun = 0, all = 0;
      using _ = spyOn(Bun, "sleep").mockImplementation(async (ms) => { setSystemTime(now += Number(ms)); });
      setSystemTime(now);
      try {
        const entered: number[] = [], { talk, typed } = pane("codex", (after) => {
          const [first] = typed;
          if (after === 0 || !first || !("text" in first)) return drawn(drawingOf(of), size);
          begun ||= now;
          all = begun + each * first.text.length;
          if (after > 1 && entered.push(now) && now >= all + LAST_MS) return drawn(drawingOf(of), size);
          return drawn(drawingOf(of), size, { paste: first.text.slice(0, Math.floor((now - begun) / each)) });
        }, (after) => ({ mark: after > 1 ? "3" : "1" }));
        expect((await talk.message("p", { request: crypto.randomUUID(), text, files: [], conversation: null })).result).toBe("delivered");
        expect(typed.map((input) => "key" in input ? input.key : "words")).toEqual(["words", "enter"]);
        expect(entered[0]! - all).toBeGreaterThanOrEqual(LAST_MS);
      } finally { setSystemTime(); }
    }), { numRuns: 25, examples: [["codex 0.180.0", "word ".repeat(170), 4], ["codex 0.179.0 on a ground of its own", "hi", 4]] });
  } finally { Object.defineProperty(process, "platform", platform); }
});
