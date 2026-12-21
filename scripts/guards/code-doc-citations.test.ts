import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * Code comments send a reader to a doc section by name: `docs/account.md, "Adding a PC"` (the comma may be left out,
 * the quotes may be escaped inside a string, and a comment may break the line between the path and the quote, or inside
 * the quoted name: a line break followed by the comment's `*`, `//` or `#` reads as one space there). A
 * section that was renamed or cut leaves the comment pointing at nothing, so every such citation in a git-tracked
 * source file must name a doc git tracks and a section it has. scripts/docs.test.ts checks `doc.md#anchor` links; this
 * checks the citations by name, which have no anchor.
 *
 * A section is a heading, or the bold words that open a paragraph or a list item (`**Resume.** A session can ...`):
 * the docs name as many parts that way as with headings, and the citations point at both. The words must match as
 * written, case included. Inline-code backticks are dropped on both sides; an opener's closing `.` or `:` is dropped
 * from the doc's words, so a citation names the opener without it. Text inside a fenced code block is no section: a
 * fence ends only at a line of the same character, at least as long, with nothing after it.
 *
 * Only `docs/<path>.md` that starts a path counts. A path right after a letter, digit, `/`, `.`, `-`, `\`, a quote or a
 * backtick is something else: a doc of another project, written with that project in front (`senpi/docs/rpc.md`,
 * `vendor/docs/protocol/link.mdx`), a path held in a string, or an example shown as inline code (as scripts/docs.test.ts
 * shows one). None of those is checked.
 */
const repo = join(import.meta.dir, "../..");
const SELF = relative(repo, import.meta.path);
const SOURCE = /\.(?:[cm]?[jt]sx?|rs|swift|java|kt|go|py|sh|ps1|ya?ml|toml)$/;
const CONTINUED = /[ \t]*\n[ \t]*(?:\*|\/\/+|#)[ \t]*/g;
const CITATION = /(?<![\w/.\-"'`\\])(docs\/[\w./-]+\.md)(?:,[ \t]*|[ \t]+|(?=\n))(?:\n[ \t]*(?:\*|\/\/+|#)[ \t]*)?\\?"([A-Za-z`](?:[^"\\\n]|[ \t]*\n[ \t]*(?:\*|\/\/+|#)[ \t]*(?=[^\s"]))*)\\?"/g;

function git(...args: string[]): string[] {
  const listed = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  if (listed.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${listed.stderr}`);
  return listed.stdout.split("\0").filter((entry) => entry !== "");
}

function sectionsOf(text: string): ReadonlySet<string> {
  const found = new Set<string>();
  let fence: string | null = null;
  for (const line of text.split("\n")) {
    const run = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence !== null) {
      if (run !== null && run[1]![0] === fence[0] && run[1]!.length >= fence.length && run[2]!.trim() === "") fence = null;
      continue;
    }
    if (run !== null) { fence = run[1]!; continue; }
    const heading = /^#{1,6}\s+(.*?)(?:\s+#+)?\s*$/.exec(line)?.[1];
    const words = heading ?? /^\s*(?:[-*+]\s+|\d+\.\s+)?\*\*([^*]+?)\*\*/.exec(line)?.[1]?.replace(/[.:]$/, "");
    if (words !== undefined) found.add(words.replaceAll("`", ""));
  }
  return found;
}

/** `sections`: a tracked doc's sections, null for a doc git does not track. */
type Tree = { sections: (doc: string) => ReadonlySet<string> | null };

function citationProblems(file: string, text: string, tree: Tree): string[] {
  const problems: string[] = [];
  for (const match of text.matchAll(CITATION)) {
    const [, doc, written] = match as unknown as [string, string, string];
    const section = written.replace(CONTINUED, " ");
    const where = `${file}:${text.slice(0, match.index).split("\n").length} cites ${doc}, "${section}"`;
    const sections = tree.sections(doc);
    if (sections === null) problems.push(`${where}, but git tracks no ${doc}. Fix: cite the doc that holds it now`);
    else if (!sections.has(section.replaceAll("`", ""))) problems.push(`${where}, but ${doc} has no heading or bold paragraph opener with those words. Fix: name the section that holds it now, or drop the citation`);
  }
  return problems;
}

const tracked = git("ls-files", "-z").filter((file) => existsSync(join(repo, file)));
const trackedSet = new Set(tracked);
const read = new Map<string, ReadonlySet<string>>();
const tree: Tree = {
  sections: (doc) => {
    if (!trackedSet.has(doc)) return null;
    const known = read.get(doc) ?? sectionsOf(readFileSync(join(repo, doc), "utf8"));
    read.set(doc, known);
    return known;
  },
};
const sources = tracked.filter((file) => SOURCE.test(file) && file !== SELF);

describe("doc sections cited by name from code", () => {
  it("are in a tracked doc, under a heading or a paragraph opener with those words", () => {
    expect(sources.length).toBeGreaterThan(0);
    expect(sources.flatMap((file) => citationProblems(file, readFileSync(join(repo, file), "utf8"), tree))).toEqual([]);
  });

  it("fail a doc git does not track and words no section has, and leave paths and other text alone", () => {
    const doc = [
      "# A", "", "## How it works", "### The `ovis` command ##", "- **Local controls.** text", "**Resume:** text",
      "```", "## Fenced", "```", "plain **Mid line** bold",
      "````", "```", "## Ghost", "```", "````", "~~~", "~~~ x", "## Tilde ghost", "~~~~", "## After",
    ].join("\n");
    const fake: Tree = { sections: (path) => path === "docs/a.md" ? sectionsOf(doc) : null };
    expect(citationProblems("x.ts", '// (docs/a.md, "How it works"), docs/a.md "The `ovis` command" (docs/a.md,\n// "Local controls") docs/a.md, \\"Resume\\" docs/a.md "A" docs/a.md "After"\n * (docs/a.md, "How it\n * works")', fake)).toEqual([]);
    const problems = citationProblems("x.ts", [
      "a",
      '(docs/gone.md, "How it works") docs/a.md, "Fenced"',
      ' * docs/a.md, "Mid line" docs/a.md "how it works" (docs/a.md,',
      ' * "Gone")',
      '// docs/a.md, "Ghost" docs/a.md, "Tilde ghost" docs/a.md, "Resume:" (docs/a.md, "Gone',
      '// away")',
    ].join("\n"), fake);
    expect(problems.map((problem) => problem.split(", but")[0])).toEqual([
      'x.ts:2 cites docs/gone.md, "How it works"',
      'x.ts:2 cites docs/a.md, "Fenced"',
      'x.ts:3 cites docs/a.md, "Mid line"',
      'x.ts:3 cites docs/a.md, "how it works"',
      'x.ts:3 cites docs/a.md, "Gone"',
      'x.ts:5 cites docs/a.md, "Ghost"',
      'x.ts:5 cites docs/a.md, "Tilde ghost"',
      'x.ts:5 cites docs/a.md, "Resume:"',
      'x.ts:5 cites docs/a.md, "Gone away"',
    ]);
    expect(problems.every((problem) => problem.includes("Fix: "))).toBe(true);
    // each of these names a missing doc and would fail if the path's start were not checked
    expect(citationProblems("x.ts", '`docs/gone.md, "Gone"` xdocs/gone.md, "Gone" vendor/docs/gone.md, "Gone" \'docs/gone.md, "Gone"\' .docs/gone.md, "Gone"', fake)).toEqual([]);
    // a quote left open, then a line that is no comment, joins nothing
    expect(citationProblems("x.ts", 'docs/gone.md, "Gone\nconst x = "y" docs/gone.md#gone docs/gone.mdx, "Gone" docs/gone.md, ", "', fake)).toEqual([]);
  });
});
