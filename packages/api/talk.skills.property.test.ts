import { expect, it, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agentOf } from "../agents/index.ts";
import { type Ink, OpenCode, type Row, rowOf, type View } from "../agents/opencode/mentions.fixture.ts";
import { cells } from "../agents/screen.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import type { State } from "./runtime.ts";
import { inNoTime, pane } from "./talk.fixture.ts";

const recording = (name: string): string => readFileSync(join(import.meta.dir, "../agents/opencode/recordings", `${name}.ansi`), "utf8");
/** The rows of a box so wide that a recording has, with their colours. */
const boxed = (screen: string, width: number): string[] => screen.split("\n").filter((row) => /^ *┃/.test(Bun.stripANSI(row))).map((row) => { const all = cells(row), from = all.findIndex(({ char }) => char === "┃"); return seen(all.slice(from, from + width).map(({ char, color, back, bold }) => ({ char, color: color.slice(5), back: back.slice(5), bold }))); });
/** No sign can be seen of what a blank is written in. */
const seen = (row: readonly Omit<Ink, "wide">[]): string => row.map(({ char, color, back, bold }) => char === " " ? ` ${back}` : [char, color, back, bold].join(" ")).join("\n");
const RECORDED: Row[] = [{ name: "effect", kind: "skill", about: "Apply effect" }, { name: "effect-two", kind: "skill", about: "Apply effect-two" }, { name: "effect.ts" }];

it("knows from its recordings how OpenCode 2 draws its list behind an @, and what it has taken from there", () => {
  for (const [name, width, then] of [
    ["2.0.32-mention-120", 75, []], ["2.0.32-mention-120-second", 75, ["down"]], ["2.0.32-mention-120-taken", 75, ["tab"]], ["2.0.32-mention-120-again", 75, ["tab", "@effect", "tab"]],
    ["2.0.32-mention-38", 38, []], ["2.0.32-mention-38-third", 38, ["down", "down"]], ["2.0.32-mention-38-taken", 38, ["tab"]],
  ] as const) {
    // a small terminal has less beside it
    const program = new OpenCode({ columns: width + (width < 40 ? 2 : 4), rows: 24, look: "2.0.32" }, RECORDED), all = boxed(recording(name), width);
    for (const input of ["@effect", ...then]) {
      if (input.startsWith("@")) program.paste(input); else program.key(input);
      program.screen();
    }
    const { list, line } = program.box();
    expect([name, ...all.slice(0, list.length)]).toEqual([name, ...list.map(seen)]);
    expect([name, ...all.slice(list.length + 1, list.length + 1 + line.length)]).toEqual([name, ...line.map(seen)]);
  }
  // its later design, by its list of commands
  const later = recording("2.4.3-slash").split("\n").filter((row) => /\/(?:models|effort) /.test(Bun.stripANSI(row))).join("\n"), commands = [["/models      ", "Switch model"], ["/effort      ", "Switch model variant"]] as const;
  expect(boxed(later, 115)).toEqual(commands.map(([words, about], at) => seen(rowOf(115, "2.4.3", { words, about }, at === 0))));
});

/**
 * Something else that comes up: what the terminal shows from then on in place of OpenCode, and what the runtime says; or what somebody does there. `isListed`:
 * its list was seen with a skill that it is to take, and nothing has gone in since that closes it. `areSigns`: the last words that it sees now have no letter, or are folded. `where` it
 * changes the line: nobody sees that for certain where more than five rows are in it by then, as its first ones may be out of sight. Null where nothing changes just then.
 */
type Other = (program: OpenCode, isListed: boolean, areSigns: boolean) => { screen?: string; state?: Partial<State>; where?: "front" | "end" } | null;
/** `known`: the skills that its folders have. `behind`: by so many looks what it draws is late. `other`: from which look on, once something was typed, it may come up, `late` only right after that look. The rest is as the model has it. */
interface How { files?: readonly string[]; known?: readonly string[]; behind?: number; slow?: number; mute?: boolean; other?: { at: number; late: boolean; does: Other } }
/** What comes of a message to OpenCode 2 whose list has these rows. `after`: how many inputs went in once the other thing could be seen; null where that never came. */
async function sends(text: string, view: View, rows: readonly Row[], { files = [], known = skillsOf(rows), behind = 0, other, ...ways }: How = {}) {
  const program = new OpenCode(view, rows, { pictures: [...files, ...PICTURES, ...SCREENS, BESIDE, BEHIND, ...DEEP], ...ways }), drawn: string[] = [];
  let done = 0, looks = 0, since: number | null = null, instead: ReturnType<Other> = null, listed: string | null = null;
  const takes = (): void => { for (; done < at.typed.length; done++) { const input = at.typed[done]!; if (instead?.screen !== undefined) continue; if ("text" in input) program.paste(input.text); else if ("key" in input) program.key(input.key); } };
  // what comes at the end is in sight, unless something of ours went in behind it at that very moment
  const isSeen = (): boolean => program.sent.length === 0 && (!instead?.where || (instead.where === "end" && !other?.late) || program.box().line.length < 6);
  const at = pane("opencode", () => {
    takes();
    if (instead && isSeen()) since ??= at.typed.length;
    drawn.push(program.screen());
    const before = listed, last = at.typed.findLast((input) => "text" in input), words = last && "text" in last ? last.text.trim() : "", isOurs = program.lists !== null && skillsOf(rows).includes(program.lists) && !program.has(program.lists) && words !== "";
    listed = program.lists;
    if (!other || instead || at.typed.length === 0 || program.sent.length > 0 || ++looks < other.at) return instead?.screen ?? drawn[Math.max(0, drawn.length - 1 - behind)]!;
    instead = other.does(program, isOurs && (other.late || before === listed), !other.late && words !== "" && (!lettersOf(words) || words.split("\n").length > 2 || words.length > 150));
    if (!instead || other.late) return drawn.at(-1)!;
    if (isSeen()) since = at.typed.length;
    return instead.screen ?? program.screen();
  }, () => { takes(); return instead?.state ?? (program.sent.length > 0 ? { status: "working", mark: "2" } : {}); });
  // what lies in the folders of this PC is another matter: ../agents/opencode/commands.property.test.ts
  using _ = spyOn(agentOf("opencode")!, "commands").mockImplementation(async () => [{ name: "review", about: "Review the changes" }, ...known.map((name) => ({ name, about: "", sign: "@" as const, inside: true as const }))]);
  const { request: _request, place: _place, ...result } = await inNoTime(() => at.talk.message("p", { request: crypto.randomUUID(), text, files: [...files], conversation: null })) as { request: string; place?: unknown; result: string; noEnter?: true };
  takes();
  const keys = at.typed.flatMap((input) => "key" in input ? [input.key] : []);
  return { result, sent: program.sent.map(({ text, ...taken }) => ({ text: rowsOf(text), ...taken })), keys, isEntered: keys.at(-1) === "enter", after: since === null ? null : at.typed.length - since };
}
/** Row by row, with each blank but those at an end: behind a skill it puts one itself, and behind what it folds. */
const rowsOf = (text: string): string => text.normalize("NFC").replace(/ +$/gm, "").trimEnd();
const lettersOf = (text: string): string => text.replace(/[^\p{L}\p{N}]+/gu, "");
const skillsOf = (rows: readonly Row[]): string[] => rows.flatMap(({ name, kind }) => kind === "skill" ? [name] : []);

/** Pictures by long paths, as somebody drags them into the box one after the other, or as a Mac keeps them, whose folders have each syllable in parts. */
const SCREENS = [1, 2, 3].map((at) => `/home/me/shop/screens/login-000${at}.png`), BESIDE = `/home/me/${"x".repeat(64)}/mockup.png`, BEHIND = `/home/me/shop/a.pngx${"한".repeat(80)}.png`, DEEP = Array.from({ length: 24 }, (_, more) => `/Users/me/${"x".repeat(more)}/${`${"디자인 시안".normalize("NFD")} 🚀/`.repeat(5)}shot.png`);
/** What there is of these in the folder that it works in, or elsewhere: a paste of nothing but such paths it takes for the pictures. */
const PICTURES = ["mockup.png", "logo.svg", "my shots/the last.jpeg", "/home/me/shop/a.png"];
const PLAIN = ["Fix the login", "hi", "환불 버튼을 누르면", "ログイン画面を直して", "Look at this:", "1", "(see below)", "and then", "@src/a.ts", "ask @nobody", "mail me@effect.dev", "/review", "[Pasted ~4 lines]", "a\tb", "?", "+", "👍", "…", "- 👨‍👩‍👧 !", ...PICTURES, "mockup.png logo.svg"];
/** So many of these letters: OpenCode has a sign for more than 150 in a row, and for more than two rows. */
const long = (letters: number): string => "환불되는 문제가 있어요. Fix it. ".repeat(30).slice(0, letters).trim();
const words = fc.oneof({ weight: 6, arbitrary: fc.constantFrom(...PLAIN) }, { weight: 1, arbitrary: fc.constantFrom(SCREENS.join(" "), BESIDE, BEHIND, ...DEEP) }, { weight: 1, arbitrary: fc.integer({ min: 100, max: 700 }).map(long) }, { weight: 1, arbitrary: fc.array(fc.constantFrom(...PLAIN, ""), { minLength: 3, maxLength: 9 }).map((rows) => `Now\n${rows.join("\n")}\nat last`) });
/** Code with that name in it, which is no skill there. */
const CODE: ((name: string) => string)[] = [(name) => `\`\`\`java\npublic interface Shop {\n  @${name}\n\n  void sell();\n}\n\`\`\``, (name) => `~~~~\n@${name}\n~~~\n@${name}\n~~~~`, (name) => `> \`\`\`\n> npx skills add @${name}\n> \`\`\``, (name) => `1. \`\`\`\n   @${name}\n   \`\`\``, (name) => `\`npx skills add @${name} -y\``, (name) => `Write \`\`a \` @${name}\nb\`\``, (name) => `${"`".repeat(4)}npx skills add @${name}${"`".repeat(4)}`];
/** As a Mac keeps the name of a folder. Whoever writes it writes whole syllables. */
const DECOMPOSED = "결제-배포".normalize("NFD");
const LONG = `${"very-".repeat(12)}long`, name = fc.oneof(fc.constantFrom("effect", "effect-two", "review", "a", "skill", "배포", "Write_Tests", "3d", "verification-before-completion", LONG, DECOMPOSED), fc.stringMatching(/^[a-z\d]{1,9}(?:[-_.][a-z\d]{1,9}){0,4}$/));
const view: fc.Arbitrary<View> = fc.record({ columns: fc.integer({ min: 40, max: 160 }), rows: fc.integer({ min: 23, max: 28 }), look: fc.constantFrom("2.0.32", "2.4.3"), breaks: fc.constantFrom("blanks", "signs", "letters") });
/** What else a list may have for the letters of a name: names like it, a subagent of that very name, and files. */
const like = fc.constantFrom<((name: string) => Row)[]>((name) => ({ name, kind: "agent", about: "The same name" }), (name) => ({ name: `${name}-two`, kind: "skill" }), (name) => ({ name: `my-${name}`, kind: "skill", about: "Ends with it  skill" }), (name) => ({ name: `${name}.ts` }), (name) => ({ name: `docs/${name}` }), (name) => ({ name: `the-${name}`, kind: "reference", about: "/home/me/shop" }));
/** A message, the list for it, and the skills that it names, as their folders are called. */
interface Said { text: string; rows: Row[]; skills: string[] }
interface Piece { text: string; skill?: string; isCode?: boolean }
/** With so much between a name and the words beside it one would be all that is in sight of the line: there it stays a word. */
const FAR = ["\n".repeat(9), " ".repeat(70)];
/** With one to three skills in it, some of them more than once, also in code, which has rows of its own; and the list in any order, each row there from some look on. */
const message: fc.Arbitrary<Said> = fc.uniqueArray(name, { minLength: 1, maxLength: 3 }).chain((names) => {
  const skill = (name: string): Piece => ({ text: `@${name.normalize("NFC")}`, skill: name }), any = fc.constantFrom(...names);
  return fc.record({
    parts: fc.array(fc.oneof({ weight: 4, arbitrary: words.map((text): Piece => ({ text })) }, { weight: 2, arbitrary: any.map(skill) }, { weight: 1, arbitrary: fc.tuple(fc.constantFrom(...CODE), any).map(([code, name]): Piece => ({ text: code(name.normalize("NFC")), isCode: true })) }), { maxLength: 5 }).chain((more) => { const all = [...names.map(skill), ...more]; return fc.shuffledSubarray(all, { minLength: all.length }); }),
    between: fc.constantFrom(" ", "\n", "\n\n", "  ", " \n", "\n".repeat(4), ...FAR),
    rows: fc.array(fc.tuple(any, like, fc.nat(3)), { maxLength: 6 }).chain((others) => {
      const all: Row[] = [...names.map((name): Row => ({ name, kind: "skill", about: "What it is for: this, and that" })), ...others.map(([name, row, after]) => ({ ...row(name), after }))];
      const each = all.filter((row, at) => all.findIndex(({ name, kind }) => name === row.name && kind === row.kind) === at);
      return fc.shuffledSubarray(each, { minLength: each.length });
    }),
  });
}).map(({ parts, between, rows }) => {
  const before = parts.map(({ isCode }, at) => at === 0 ? "" : (isCode || parts[at - 1]!.isCode) && !between.includes("\n") ? "\n" : between), isFar = (at: number): boolean => FAR.includes(before[at] ?? "");
  return { text: parts.map(({ text }, at) => before[at]! + text).join(""), rows, skills: [...new Set(parts.flatMap(({ skill }, at) => skill === undefined || isFar(at) || isFar(at + 1) ? [] : skill))] };
}), naming = message.filter(({ skills }) => skills.length > 0);
/** One of these, with a list that has no more than the recordings. */
const said = (text: string, skills = ["effect"], more: Row[] = []): Said => ({ text, rows: [...more, ...RECORDED], skills });

/** Pictures that go along, one of them by a path with blanks in it. */
const SHOTS = ["/home/me/shop/.ovis/0a1b2c3d-shot.png", "/home/me/My Shop/the shot.png"], files = fc.oneof({ weight: 3, arbitrary: fc.constant([]) }, { weight: 1, arbitrary: fc.subarray(SHOTS) });
const WIDE: View = { columns: 100, rows: 24, look: "2.0.32" }, NARROW: View = { columns: 40, rows: 24, look: "2.4.3" };
const SHOP = "```java\npublic interface Shop {\n  @effect\n  void sell();\n}\n```";
it("sends a message so that OpenCode 2 has each skill it names from its own list, but none that stands in code, and all other words row by row as they are, whatever else that list has, in whatever order and however late (#3174, #1991, #2185)", async () => {
  await fc.assert(fc.asyncProperty(message, files, view, fc.nat(2), fc.nat(4), async ({ text, rows, skills }, files, view, behind, slow) => {
    const { result, sent, keys } = await sends(text, view, rows, { files, behind, slow });
    expect([result, sent]).toEqual([{ result: "delivered" }, [{ text: rowsOf([text, ...files].join("\n")), skills, others: [] }]]);
    expect(keys.filter((key) => key !== "down")).toEqual([...skills.map(() => "tab"), "enter"]);
  }), { numRuns: 36, examples: [
    [said("@effect Look at the login"), [], WIDE, 0, 0], [said("Look at the login by @effect"), [], NARROW, 0, 0],
    [said("Compare @effect\n@effect-two and @effect", ["effect", "effect-two"]), [], WIDE, 0, 0],
    // a subagent of the same name stands over it, it comes last, and what a key does is seen late
    [{ text: "Use @review", rows: [{ name: "review", kind: "agent" }, { name: "review", kind: "skill", after: 8 }], skills: ["review"] }, [], NARROW, 2, 0],
    // the sign for one long row, with a name of one row behind it, or another one that is nearly as long
    [said(`@effect ${long(160)} @effect-two`, ["effect", "effect-two"]), [], NARROW, 0, 0], [said(`${long(160)} @effect ${long(110)}`), [], NARROW, 0, 0],
    // it fills all the rows that the line has room for, the first of them an empty one
    [said("Fix the login\n\n@effect\n\n@review\n\n@effect\n\n@effect-two", ["effect", "review", "effect-two"], [{ name: "review", kind: "skill" }]), [], { ...NARROW, rows: 23 }, 0, 0],
    // a row ends within the sign for three
    [said("@verification-before-completion Fix\nthe\nlogin", ["verification-before-completion"], [{ name: "verification-before-completion", kind: "skill" }]), [], { ...NARROW, breaks: "letters" }, 0, 0],
    [said("@결제-배포 한 다음", [DECOMPOSED], [{ name: DECOMPOSED, kind: "skill" }]), [], WIDE, 0, 0],
    // it takes the blanks off a paste that it folds: code that ends right before the name, and rows of a list on both sides
    [said("Fix this:\n```\nlet a = 1;\n```\n@effect and test it"), [], WIDE, 0, 0], [said("Look at these:\n- a.ts\n- b.ts\n\n@effect\n\nThen do this:\n- one\n- two"), [], NARROW, 0, 1],
    // what goes in last has the letters that fill the line already, and takes longer than the looks before Enter; or there are as many empty rows beside a name as may be, and more
    [said("@effect\n\n+\n\n@effect-two\n\n@effect\n\n@effect-two", ["effect", "effect-two"]), [], { ...NARROW, rows: 23 }, 0, 6], [said(`?${"\n".repeat(4)}@effect${"\n".repeat(4)}@effect-two${"\n".repeat(4)}!`, ["effect", "effect-two"]), [], WIDE, 0, 1], [said(`Fix the login${"\n".repeat(9)}@effect`, []), [], WIDE, 0, 1],
    // the list of a name that is none stands open as the break comes
    [said("ask @nobody\n@effect\n\n1\n2\n3"), [], WIDE, 0, 4],
    // nothing in the last words is a letter, or in the first, and they come late, or are folded
    [said("Is this right @effect ?"), [], WIDE, 0, 4], [said("@effect 👍"), [], WIDE, 0, 4], [said("👍 @effect"), [], WIDE, 0, 7], [said("@effect\n+\n?\n+"), [], NARROW, 0, 4], [said("by @effect \u200b"), [], WIDE, 0, 0],
    // the name is one of the code's own words, also where that has no end; one backtick makes no code, nor do two in two paragraphs
    [said(`Fix this:\n${SHOP}\n\nby @effect-two`, ["effect-two"]), [], WIDE, 0, 0], [said("Run `npx skills add @effect -y` or ````npx skills add @effect```` by @effect-two", ["effect-two"]), [], WIDE, 0, 0], [said("Look, it`s @effect\n```\n@effect-two"), [], WIDE, 0, 0], [said("It`s this:\n\n@effect\n\nIt`s that"), [], WIDE, 0, 0],
    // nothing but the path of a picture is left behind it, or stands before it
    [said("@effect mockup.png"), [], WIDE, 0, 0], [said("my shots/the last.jpeg @effect"), [], NARROW, 0, 0], [said("@effect"), SHOTS, NARROW, 0, 0],
    // paths that are longer than what is not folded: three in one row, one whose name another picture has here, one that begins with the path of another, and one with signs of several letters
    [said(`${SCREENS.join(" ")} @effect`), [], WIDE, 0, 0], [said(`@effect ${BESIDE}`), [], WIDE, 0, 0], [said(`@effect ${BEHIND}`), [], WIDE, 0, 0], ...DEEP.slice(0, 2).map((path): [Said, string[], View, number, number] => [said(`@effect ${path}`), [], WIDE, 0, 0]),
  ] });
});

const blocked = { status: "blocked", mark: "9" } as const;
const others: Record<string, Other> = {
  "a permission": () => ({ screen: recording("2.2.2-permission"), state: blocked }), "a question": () => ({ screen: recording("2.2.2-question-long"), state: blocked }), "a view over the line": () => ({ screen: recording("2.2.2-sessions") }), "a permission that is not drawn yet": () => ({ state: blocked }),
  "its shell": () => ({ screen: recording("2.2.2-shell") }), "no agent": () => ({ screen: "$ ", state: { agent: "" } }), "somebody types": (program) => { program.type("x"); return { where: "end" }; },
  "somebody types a sign": (program, _, areSigns) => { if (!areSigns || program.waits) return null; program.type("."); return { where: "end" }; },
  "somebody puts empty rows in": (program) => { program.type("\n".repeat(10)); return { where: "end" }; },
  "somebody takes out what went in first": (program) => { const before = lettersOf(program.words); program.begin(); return program.words && lettersOf(program.words) !== before ? { where: "front" } : null; },
  "somebody makes a command of it": (program) => { if (program.words === "") return null; program.begin("/"); return { where: "front" }; },
  "somebody closes the list": (program, isListed) => { if (!isListed) return null; program.key("escape"); return {}; }, "somebody types a blank": (program, isListed) => { if (!isListed) return null; program.type(" "); return {}; },
  "somebody takes another row": (program) => { const before = program.words; program.key("down"); program.key("tab"); return program.words.trimEnd() === before.trimEnd() ? null : { where: "end" }; },
};
it("types nothing more, and no Enter, once something else comes up while it has OpenCode 2 take a skill, or waits for one that never comes (#3174, #1991, #2185)", async () => {
  const other = fc.constantFrom(...Object.keys(others)), at = fc.integer({ min: 1, max: 14 });
  await fc.assert(fc.asyncProperty(naming, view, other, at, fc.boolean(), fc.boolean(), async ({ text, rows }, view, other, at, late, isThere) => {
    const { result, sent, isEntered, after } = await sends(text, view, isThere ? rows : rows.filter(({ kind }) => kind !== "skill"), { known: skillsOf(rows), other: { at, late, does: others[other]! } });
    fc.pre(after !== null);
    expect([after, sent]).toEqual([0, []]);
    // a command may open a view itself: whose one is that comes up right as Enter goes in nobody can tell
    if (!text.startsWith("/") || !isEntered) expect(result.result).not.toBe("delivered");
  }), { numRuns: 24, examples: [
    // while its list is open, or once it has taken the skill
    ...Object.keys(others).filter((other) => !other.endsWith("a sign")).map((other): [Said, View, string, number, boolean, boolean] => [said("Look at the login by @effect"), WIDE, other, /first|command|empty/.test(other) ? 4 : 2, /closes|a blank/.test(other), true]),
    [said("Look at the login by @effect"), WIDE, "a permission that is not drawn yet", 4, false, true],
    ...["Is this right @effect ?", "@effect 1\n2\n3"].map((text): [Said, View, string, number, boolean, boolean] => [said(text), WIDE, "somebody types a sign", 4, false, true]),
    // three rows are left of it, which begin with one of ours
    [said("(see below) @verification-before-completion @effect-two and then", [], [{ name: "verification-before-completion", kind: "skill" }]), NARROW, "somebody takes out what went in first", 5, false, true],
    // while it waits for one that is not there
    ...["a question", "somebody types"].map((other): [Said, View, string, number, boolean, boolean] => [said("Look at the login by @effect"), WIDE, other, 9, false, false]),
  ] });
});

/** Another name that reads the same where a row has no room for it. */
const alike = (name: string): string => `${name.slice(0, name.length / 2)}x${name.slice(name.length / 2)}`;
/** Lists that do not have the skill, or do not tell for certain which row it is; null where none comes at all. */
const without: Record<string, (name: string, rows: readonly Row[]) => Row[] | null> = {
  "no such row": (name, rows) => rows.filter((row) => row.kind !== "skill" || row.name !== name), "one that never comes": (name, rows) => rows.map((row) => row.kind === "skill" && row.name === name ? { ...row, after: Infinity } : row),
  "one that reads the same": (name, rows) => rows.map((row) => row.kind === "skill" && row.name === name ? { ...row, name: alike(name) } : row),
  "a reference of that name": (name, rows) => [...rows, { name, kind: "reference", about: "/home/me/shop" }], nothing: () => [], "no list": () => null,
};
it("sends a skill that the list of OpenCode 2 does not have as a plain word, once, with all others from that list and with every row of the message, and takes nothing else there (#3174, #1991, #2185)", async () => {
  await fc.assert(fc.asyncProperty(naming, view, fc.constantFrom(...Object.keys(without)), fc.nat(2), fc.nat(5), async ({ text, rows, skills }, view, how, which, slow) => {
    const lacks = skills[which % skills.length]!, there = without[how]!(lacks, rows), left = there?.length ? skills.filter((name) => name !== lacks) : [];
    const { result, sent, keys } = await sends(text, view, there ?? [], { known: [...new Set([...skillsOf(rows), ...skillsOf(there ?? [])])], slow, mute: there === null });
    expect([result, sent]).toEqual([{ result: "delivered" }, [{ text: rowsOf(text), skills: left, others: [] }]]);
    expect(keys.filter((key) => key !== "down")).toEqual([...left.map(() => "tab"), "enter"]);
    // the blank that closes the list takes longer than the looks before Enter
  }), { numRuns: 14, examples: [...Object.keys(without).map((how): [Said, View, string, number, number] => [said("Look at the login by @effect"), WIDE, how, 0, 5]),
    [said("Fix it by @verification-before-completion", ["verification-before-completion"], [{ name: "verification-before-completion", kind: "skill" }]), NARROW, "one that reads the same", 0, 0], [said("@effect-two Fix this:\n1\n2\n3\n@effect\n\nThen:\n1\n2\n3", ["effect-two", "effect"]), NARROW, "no such row", 1, 4]] });
});
