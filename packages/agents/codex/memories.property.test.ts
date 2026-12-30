import { afterAll, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../../protocol/property.test-helpers.ts";
import { codex } from "./agent.ts";

const folder = mkdtempSync(join(tmpdir(), "codex-memories-"));
afterAll(() => rmSync(folder, { recursive: true }));

const CITES = "<oai-mem-citation>", ENDS = "</oai-mem-citation>";
/** Stands in what is generated where Codex says which memories it used. */
const REAL = "\uE000";
/** What it says there: as it is, also with code in a note, on one line, with signs that begin code or a quote, and with the tag itself. */
const CODED = "\n<citation_entries>\nMEMORY.md:3-4|note=[how `bun test` is run]\n</citation_entries>\n", NOTES = ["\n<citation_entries>\nMEMORY.md:12-14|note=[how to test]\n</citation_entries>\n<rollout_ids>\n01a2a900-42de-7f63-b3f1-ee23b6a494e4\n</rollout_ids>\n", CODED, "one", "\n~~~xml\n`open\n", "\n> ```\n\n- a\n", `\n${CITES}\n`];

/** Somebody's word: the tag in code, with its end or without it, and that alone. */
const quoted = fc.constantFrom(CITES, `${CITES}sample${ENDS}`, `${CITES}literal tag`, ENDS);
/** Code among words may go over the ends of lines, also all of a citation with what it says. */
const over = fc.tuple(fc.constantFrom("`", "``"), fc.array(fc.oneof({ weight: 3, arbitrary: quoted }, fc.constantFrom("literal", "한글", `${CITES}${NOTES[0]!}${ENDS}`)), { minLength: 1, maxLength: 3 }), fc.tuple(...["", " ", ""].map((by) => fc.constantFrom(by, "\n"))))
  .map(([ticks, words, [before, between, after]]) => `${ticks}${before!}${words.join(between)}${after!}${ticks}`);
const piece = fc.oneof(fc.constantFrom("It is done.", "한글", "an escaped \\` sign", "x"), fc.tuple(fc.constantFrom("`", "``", "```"), quoted).map(([ticks, tag]) => `${ticks} ${tag} ${ticks}`), quoted.map((tag) => `\`${tag}\``), over, fc.constant(REAL));
/** Before the words of a line that goes on with those of the one before it. What these are set in need not be said again there. */
const ON = "\uE001";
/** A paragraph. A sign of code that nothing ends stands in it once at most: two would have all between them for code, over the end of a line too. What the citation behind it says may have another one, which is none of these words. */
const words = fc.oneof(
  { weight: 5, arbitrary: fc.tuple(fc.constantFrom("", "", "", "a ```` sign "), fc.array(fc.array(piece, { minLength: 1, maxLength: 4 }).map((pieces) => pieces.join(" ")), { minLength: 1, maxLength: 2 })).map(([alone, lines]) => `${alone}${lines.join("\n")}`) },
  { weight: 1, arbitrary: fc.tuple(fc.constantFrom("a ` sign", "a `` b` sign"), fc.constantFrom(" ", "\n"), fc.constantFrom("", " and more")).map(([alone, by, rest]) => `${alone}${by}${REAL}.${rest}`) },
).map((text) => text.split("\n").map((line, at) => at === 0 ? line : ON + line));
/** A line of what is set in. One that leaves that out has nothing before its words: a sign further in would begin something else. */
const within = (line: string, by: string, isLazy: boolean): string => isLazy && line.includes(ON) ? line.slice(line.indexOf(ON)) : by + line;

interface Block { lines: string[]; /** It goes on to the end of what it stands in. */ open?: true; /** What is set in behind it would belong to it. */ list?: true }
const fence = fc.record({ sign: fc.constantFrom("`", "~"), many: fc.integer({ min: 3, max: 5 }), at: fc.nat(3), says: fc.constantFrom("", "xml", " text"), code: fc.array(fc.oneof(quoted, quoted, fc.constantFrom("explanation", "", "``", "- a", "> b", "less", "other")), { maxLength: 4 }), isOpen: fc.nat(3).map((n) => n === 0), least: fc.boolean() })
  .map(({ sign, many, at, says, code, isOpen, least }): Block => {
    const begins = " ".repeat(at) + sign.repeat(many), other = sign === "`" ? "~" : "`";
    // one that is shorter, or of the other sign, ends nothing
    const lines = code.map((text) => text === "less" ? sign.repeat(many - 1) : text === "other" ? other.repeat(many) : text);
    return { lines: [`${begins}${says}`, ...lines, ...isOpen ? [] : [sign.repeat(many + Number(least))]], ...isOpen && { open: true } };
  });
const { block } = fc.letrec<{ block: Block; blocks: Block }>((tie) => ({
  block: fc.oneof({ depthSize: "small", withCrossShrink: true },
    words.map((lines): Block => ({ lines })),
    { weight: 2, arbitrary: fence },
    fc.array(quoted, { minLength: 1, maxLength: 2 }).map((code): Block => ({ lines: code.map((text) => `    ${text}`) })),
    fc.tuple(tie("blocks"), fc.boolean(), fc.boolean()).map(([{ lines }, close, isLazy]): Block => ({ lines: lines.map((text) => within(text, close && !text.startsWith(" ") ? ">" : "> ", isLazy)) })),
    fc.array(fc.tuple(tie("blocks"), fc.constantFrom("- ", "* ", "+   ", "1. ", "10) "), fc.boolean()), { minLength: 1, maxLength: 2 }).map((points): Block => ({
      // its words begin where the first one does, so no blank stands before that
      lines: points.flatMap(([{ lines }, sign, isLazy]) => lines[0]!.startsWith("    ") ? [] : lines.map((text, at) => at === 0 ? sign + text.trimStart() : text && within(text, " ".repeat(sign.length), isLazy))), list: true,
    }))),
  // nothing follows what is open; words end a list, and stand between that and what is set in
  blocks: fc.array(tie("block"), { minLength: 1, maxLength: 3 }).map((all): Block => {
    const last = all.findIndex(({ open }) => open), lines = all.slice(0, last < 0 ? undefined : last + 1).filter(({ lines }) => lines.length > 0).flatMap(({ lines, list }, at) => [...at > 0 ? [""] : [], ...lines, ...list ? ["", "Then."] : []]);
    return { lines: lines.length > 0 ? lines : ["Nothing."] };
  }),
}));

let runs = 0;
/** What the chat has of an answer. */
async function told(text: string): Promise<string> {
  const file = join(folder, `${++runs}.jsonl`);
  writeFileSync(file, `${JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text }] } })}\n`);
  return (await codex.records!.read(file))!.entries.map((entry) => "text" in entry ? entry.text : entry.type).join();
}

it("an answer loses what it says of the memories that it used, and nothing that stands in code nor what comes after that, in whatever quotes and lists (#514, #8892)", async () => {
  const one = (text: string, note = NOTES[0]!): [Block, string[], boolean, boolean] => [{ lines: text.split("\n") }, [note], false, false], sample = `${CITES}sample${ENDS}`;
  await fc.assert(fc.asyncProperty(fc.oneof(block, fc.array(block, { minLength: 2, maxLength: 4 }).map((all): Block => {
    const last = all.findIndex(({ open }) => open);
    return { lines: all.slice(0, last < 0 ? undefined : last + 1).flatMap(({ lines, list }) => [...lines, "", ...list ? ["Then.", ""] : []]) };
  })), fc.array(fc.constantFrom(...NOTES), { minLength: 1, maxLength: 3 }), fc.boolean(), fc.boolean(), async ({ lines }, notes, isCut, windows) => {
    const said = lines.join("\n").replaceAll(ON, ""), ends = windows ? "\r\n" : "\n";
    let n = 0;
    const last = said.split(REAL).length - 1, isLast = said.trimEnd().endsWith(REAL);
    // the last one may not be whole yet
    const text = said.replaceAll(REAL, () => `${CITES}${notes[n % notes.length]!}${++n === last && isLast && isCut ? "" : ENDS}`);
    expect(await told(text.replaceAll("\n", ends))).toBe(said.replaceAll(REAL, "").replaceAll("\n", ends).trim());
  }), { examples: [
    one(`Example:\n~~~~xml\n${sample}\n~~~~\nExplanation follows.`), one(`> \`\`\`xml\n> ${CITES}literal tag\n> explanation\n\nOutside`), one(`- Example:\n  \`\`\`xml\n  ${CITES}literal tag\n  explanation\n\nOutside`),
    // the quote or the point ends, and with it the code that is open in it
    one(`> > \`\`\`xml\n> > ${CITES}literal tag\n> Parent quote\n> ${REAL}`), one(`1. Example:\n   - \`\`\`xml\n     ${CITES}literal tag\n     explanation\nOutside\n${REAL}`),
    // a sign that is escaped, or that nothing ends, quotes nothing; nor do four blanks behind words
    one(`An escaped \\\` sign ${REAL} and \\\` more.`), one(`An unmatched \` sign.\n${REAL}\n\nA second \` sign.`), one(`An unmatched \` sign.\n${REAL}`, CODED), one(`Code:\n    ~~~xml\n${REAL}\n    ~~~\nAfter`),
    // code that ends on a later line, which need not say again that it is in the quote or the point; and all of a citation in it
    one(`Example: \`${CITES}literal\n\`\nAfter`), one(`> Example: \`${CITES}literal\n\`\n> After`), one(`- Example: \`\`\n${CITES}literal\`\` and\n- more\n\nThen. ${REAL}`), one(`So: \`${CITES}${CODED.replaceAll("`", "")}${ENDS}\` is all.\n\n${REAL}`, CODED),
    // a point is set in as it was, though its first words are gone; and what is still being written
    one(`- ${REAL} It is done.\n\n      ${CITES}\n\n  So it looks.`), [{ lines: ["It is done.", "", REAL] }, [NOTES[0]!], true, false],
  ] });
});

it("an answer that is full of such tags is read for a moment only, and what was not read of it stays as it is (#8892)", async () => {
  const all = `${CITES}${CODED}${ENDS}\n`.repeat(3_000), left = await told(all);
  expect(all.trim().endsWith(left)).toBe(true);
  expect([left.startsWith(CITES), left.length < all.trim().length]).toEqual([true, true]);
});
