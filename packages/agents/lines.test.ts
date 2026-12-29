import { expect, it } from "bun:test";
import type { Json } from "./jsonl.ts";
import { type Counted, linesOf } from "./lines.ts";

const counts = (added: number, removed: number): Counted => ({ added, removed }), whole = (lines: readonly string[]): string => lines.map((line) => `${line}\n`).join("");
/** The edit from one text to the other as Codex writes it down, and as Claude Code does, with all lines around it. */
const codex = (was: readonly string[], is: readonly string[]): Json => ({ patch: `@@ -1,${was.length} +1,${is.length} @@\n${whole([...was.map((line) => `-${line}`), ...is.map((line) => `+${line}`)])}` });
const claude = (was: readonly string[], is: readonly string[]): Json => ({ before: whole(was), patch: [{ newStart: 1, lines: [...was.map((line) => `-${line}`), ...is.map((line) => `+${line}`)] }] });

it("counts the lines of a file as they are after several edits, and not each edit by itself", () => {
  const all = "one\ntwo\nthree\n";
  expect(linesOf([{ added: "a", all }])).toEqual(counts(3, 0));
  expect(linesOf([{ added: "a", all: "one\n\n\ntwo" }])).toEqual(counts(4, 0));
  expect(linesOf([{ added: "a", all: "" }])).toEqual(counts(0, 0));
  // a line of a new file that changes is one new line, and one that goes again was never there
  expect(linesOf([{ added: "a", all }, { patch: "@@ -1,3 +1,3 @@\n one\n-two\n+2\n three\n" }, { patch: "@@ -2,2 +2 @@\n-2\n three\n" }])).toEqual(counts(2, 0));
  // the second patch counts its lines as the first has left them
  expect(linesOf([{ patch: "@@ -10,0 +11,2 @@\n+new\n+too\n@@ -20 +21,0 @@\n-old\n" }, { patch: "@@ -12 +12 @@\n-too\n+as well\n@@ -30,2 +30 @@\n-older\n-oldest\n+both\n" }])).toEqual(counts(3, 3));
  // one that goes takes along what the turn had put into it
  expect(linesOf([{ patch: "@@ -1,0 +2 @@\n+new\n" }, { deleted: "a", all: "one\nnew\ntwo\n" }])).toEqual(counts(0, 2));
});

it("counts no line that stands there again as it was", () => {
  for (const edit of [codex, claude]) {
    expect(linesOf([edit(["a", "b"], ["a", "x"]), edit(["a", "x"], ["a", "b"])])).toEqual(counts(0, 0));
    expect(linesOf([edit(["a", "b", "c"], ["c"]), edit(["c"], ["a", "b", "c", "d"])])).toEqual(counts(1, 0));
  }
  // a file that is written anew: what stands in it still is not new
  const lines = Array.from({ length: 300 }, (_, i) => `line ${i}`), anew = whole(lines.with(7, "seven").with(200, "two hundred"));
  expect(linesOf([{ deleted: "a", all: whole(lines) }, { added: "a", all: anew }])).toEqual(counts(2, 2));
  expect(linesOf([{ changed: "a", before: whole(lines), all: anew }])).toEqual(counts(2, 2));
});

it("goes by what stood in the file before the last edit, for a command may have changed it", () => {
  const was = ["a", "b", "c"];
  // `git checkout` took the forty lines out again
  expect(linesOf([claude(was, [...was, ...Array<string>(40).fill("x")]), claude(was, ["a", "b", "c", "d"])])).toEqual(counts(1, 0));
  // a formatter made more of a file that is new
  expect(linesOf([{ added: "a", before: null, all: "x\n" }, claude(["x", "y", "z"], ["x", "y"])])).toEqual(counts(2, 0));
  // Codex tells only the lines of its patch: these are not the ones that it left there
  expect(linesOf([codex(was, ["a", "x", "c"]), codex(was, ["a", "y", "c"])])).toBeNull();
});

it("knows a line of Claude Code again that begins with tabs", () => {
  const before = "if (a) {\n\t\tb();\n}\n", part = (was: string, is: string): Json[] => [{ newStart: 1, lines: [" if (a) {", `-${was}`, `+${is}`, " }"] }];
  expect(linesOf([{ before, patch: part("    b();", "    c();") }, { before: before.replace("b", "c"), patch: part("    c();", "    b();") }])).toEqual(counts(0, 0));
});

it("says nothing of a file as soon as something about it is not told", () => {
  const patch = "@@ -1 +1 @@\n-a\n+b\n", next = "@@ -1 +1 @@\n-b\n+c\n";
  expect(linesOf([{ patch }, { patch: next }])).toEqual(counts(1, 1));
  expect(linesOf([{ patch }, {}, { patch: next }])).toBeNull();
  // Claude Code leaves the parts out where they took it too long
  expect(linesOf([{ before: "a\n", patch: [] }])).toBeNull();
  for (const none of [undefined, [{}], "Binary files a and b differ\n", "@@ -9999999 +9999999 @@\n-a\n+b\n"]) expect(linesOf([{ patch: none }])).toBeNull();
  // a command wrote it anew, or changed how long it is
  expect(linesOf([{ patch }, { added: "a", all: "b\n" }])).toBeNull();
  expect(linesOf([{ patch }, { deleted: "a", all: "c\n" }])).toBeNull();
  expect(linesOf([{ added: "a", all: "b\n" }, { patch: "@@ -9 +9 @@\n-a\n+b\n" }])).toBeNull();
});

it("leaves a file alone in which very many lines stand between the changes", () => {
  const lines = Array.from({ length: 30_000 }, (_, i) => `line ${i}`), near = lines.with(15_000, "x").with(16_000, "y"), far = lines.with(1, "x").with(29_000, "y");
  expect([near, far].map((now) => linesOf([{ changed: "a", before: whole(lines), all: whole(now) }]))).toEqual([counts(2, 2), null]);
});

it("counts as few lines as can tell one file from the other, after any edits", () => {
  let seed = 46;
  const below = (n: number): number => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor(seed / 2_147_483_648 * n); };
  /** The slow way, by all pairs of lines. */
  const between = (was: readonly string[], is: readonly string[]): Counted => {
    let above = Array<number>(is.length + 1).fill(0);
    for (const line of was) { const row = [0]; for (const [i, other] of is.entries()) row.push(line === other ? above[i]! + 1 : Math.max(row[i]!, above[i + 1]!)); above = row; }
    return counts(is.length - above.at(-1)!, was.length - above.at(-1)!);
  };
  /** Another text, and its parts as the programs write them, with the line above. */
  const change = (file: readonly string[], next: () => string): { now: string[]; parts: { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] }[] } => {
    const now: string[] = [], parts = [];
    for (let at = 0; at < file.length;) {
      const kept = file.slice(at, at + below(12) + 1), gone = file.slice(at + kept.length, at + kept.length + below(4)), come = Array.from({ length: below(4) }, next);
      now.push(...kept);
      if (gone.length + come.length > 0) parts.push({ oldStart: at + kept.length, oldLines: 1 + gone.length, newStart: now.length, newLines: 1 + come.length, lines: [` ${now.at(-1)}`, ...gone.map((line) => `-${line}`), ...come.map((line) => `+${line}`)] });
      now.push(...come);
      at += kept.length + gone.length;
    }
    return { now, parts };
  };
  // Claude Code tells all lines, so the same one may stand there often; a command changes some between the edits
  const often = (): string => `line ${below(9)}`;
  for (let turn = 0; turn < 200; turn++) {
    const edits: Json[] = [];
    let file = Array.from({ length: below(40) + 1 }, often), first = file;
    for (let edit = 0; edit < 6; edit++) {
      if (below(3) === 0) file = change(file, often).now;
      if (edits.length === 0) first = file;
      const { now, parts } = change(file, often);
      if (parts.length > 0) edits.push({ before: whole(file), patch: parts });
      if (parts.length > 0) file = now;
      if (parts.length > 0) expect(linesOf(edits)).toEqual(between(first, file));
    }
  }
  // Codex tells only those of its patches: some of its lines are new, and some were there before and come back
  for (let turn = 0; turn < 200; turn++) {
    const edits: Json[] = [], first = Array.from({ length: below(40) + 1 }, (_, i) => `old ${i}`);
    let file = first, made = 0;
    for (let edit = 0; edit < 6; edit++) {
      const gone = first.filter((line) => !file.includes(line)), { now, parts } = change(file, () => (below(2) ? gone.splice(below(gone.length), 1)[0] : undefined) ?? `new ${made++}`);
      if (parts.length > 0) edits.push({ patch: parts.map(({ oldStart, oldLines, newStart, newLines, lines }) => `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@\n${whole(lines)}`).join("") });
      file = now;
      if (parts.length > 0) expect(linesOf(edits)).toEqual(between(first, file));
    }
  }
});
