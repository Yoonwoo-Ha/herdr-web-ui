import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A document that cites code as `path:line` or `path:first-last` sends a reader to that line. A citation whose file is
 * gone, or whose line is past the end of it, is a claim nobody can check, so every one in the repository's own
 * Markdown must resolve. A path counts as a citation when it starts at a top-level entry git tracks.
 */
const repo = join(import.meta.dir, "../..");
const NOT_DOCS = /^(?:CHANGELOG\.md|changelog\.d\/|release-summaries\.json|THIRD_PARTY_NOTICES\.md)$|^changelog\.d\/|(?:^|\/)fixtures(?:-[\w-]+)?\//;
const CITATION = /(?<![\w./@-])(\.?[A-Za-z0-9_][\w.@-]*(?:\/[\w.@-]+)*):(\d+)(?:-(\d+))?(?![\w-])/g;

function git(...args: string[]): string[] {
  const listed = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  if (listed.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${listed.stderr}`);
  return listed.stdout.split("\0").filter((entry) => entry !== "");
}

type Tree = { tops: ReadonlySet<string>; lines: (path: string) => number | null };

function citationProblems(doc: string, text: string, tree: Tree): string[] {
  const problems: string[] = [];
  text.split("\n").forEach((line, at) => {
    for (const match of line.matchAll(CITATION)) {
      const [cited, path, first, last] = match as unknown as [string, string, string, string | undefined];
      if (!tree.tops.has(path.split("/")[0]!)) continue;
      const where = `${doc}:${at + 1} cites ${cited}`;
      const length = tree.lines(path);
      const start = Number(first);
      const end = last === undefined ? start : Number(last);
      if (length === null) problems.push(`${where}, but git tracks no ${path}. Fix: point it at the file's current path, or drop the line number`);
      else if (start < 1 || end < start) problems.push(`${where}, which is no line range. Fix: write path:line or path:first-last with first <= last`);
      else if (end > length) problems.push(`${where}, but ${path} has ${length} lines. Fix: cite the line as it is now`);
    }
  });
  return problems;
}

const tracked = git("ls-files", "-z").filter((file) => existsSync(join(repo, file)));
const trackedSet = new Set(tracked);
const tree: Tree = {
  tops: new Set(tracked.map((file) => file.split("/")[0]!)),
  lines: (path) => {
    if (!trackedSet.has(path)) return null;
    const text = readFileSync(join(repo, path), "utf8");
    return text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  },
};
const docs = tracked.filter((file) => file.endsWith(".md") && !NOT_DOCS.test(file));

describe("citations in the repository's Markdown", () => {
  it("point at a tracked file and lines it has", () => {
    expect(docs.length).toBeGreaterThan(0);
    expect(docs.flatMap((doc) => citationProblems(doc, readFileSync(join(repo, doc), "utf8"), tree))).toEqual([]);
  });

  it("fail a missing file, a line past the end and a backwards range, and leave other text alone", () => {
    const fake: Tree = { tops: new Set(["apps", "README.md", ".github", ".claude", "LICENSE", "empty.txt"]), lines: (path) => ({ "apps/a.ts": 10, "README.md": 3, ".github/w.yml": 5, ".claude/c.md": 4, "apps/@scope/x.ts": 2, LICENSE: 21, "empty.txt": 0 } as Record<string, number>)[path] ?? null };
    expect(citationProblems("d.md", "see `apps/a.ts:10`, apps/a.ts:2-4, README.md:3, LICENSE:21, .claude/c.md:4, apps/@scope/x.ts:2 and .github/w.yml:1-5", fake)).toEqual([]);
    const problems = citationProblems("d.md", "a\n`apps/gone.ts:1` apps/a.ts:11 apps/a.ts:4-2 apps/a.ts:0 README.md:9 LICENSE:999999 empty.txt:1 .github/w.yml:6 .claude/missing.ts:1 apps/@scope/x.ts:3", fake);
    expect(problems.map((problem) => problem.split(", ")[0])).toEqual([
      "d.md:2 cites apps/gone.ts:1",
      "d.md:2 cites apps/a.ts:11",
      "d.md:2 cites apps/a.ts:4-2",
      "d.md:2 cites apps/a.ts:0",
      "d.md:2 cites README.md:9",
      "d.md:2 cites LICENSE:999999",
      "d.md:2 cites empty.txt:1",
      "d.md:2 cites .github/w.yml:6",
      "d.md:2 cites .claude/missing.ts:1",
      "d.md:2 cites apps/@scope/x.ts:3",
    ]);
    expect(problems.every((problem) => problem.includes("Fix: "))).toBe(true);
    expect(citationProblems("d.md", "localhost:7421, 10:30, other/a.ts:1, https://x.io/apps/a.ts:99, v0.5.16:3", fake)).toEqual([]);
  });
});
