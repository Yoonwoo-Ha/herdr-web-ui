// Fast checks compares the PR merge commit with its first parent. Count moves on both sides for the net
// totals, but let Git recognize renames in the patch so moving an existing long line is not a new one.
import { SOURCE_EXTENSIONS, folderOf, repo } from "../source-scan.ts";
import { gitIn } from "./count-moves.ts";
import { isTestFile } from "./measure.ts";

const extensions = [...SOURCE_EXTENSIONS, ".java", ".swift", ".rs"];
const areaOf = (file: string) => folderOf(file) ?? (file.startsWith("formal/") ? "formal" : "other");

export function netLines(numstat: string): Map<string, { source: number; tests: number }> {
  const areas = new Map<string, { source: number; tests: number }>();
  for (const row of numstat.split("\0")) {
    const match = /^(\d+)\t(\d+)\t(.+)$/s.exec(row);
    if (!match) continue; // binary or the final empty field
    const file = match[3]!;
    if (!extensions.some((ext) => file.endsWith(ext))) continue;
    const area = areaOf(file);
    const totals = areas.get(area) ?? { source: 0, tests: 0 };
    totals[isTestFile(file) ? "tests" : "source"] += Number(match[1]) - Number(match[2]);
    areas.set(area, totals);
  }
  return areas;
}

/** Count added physical lines, including replacements. Inside a hunk even "+++ " is file content. */
export function longAdditions(patch: string): Map<string, number> {
  const counts = new Map<string, number>();
  let area: string | undefined;
  let inHunk = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      area = undefined;
      inHunk = false;
    } else if (!inHunk && line.startsWith("+++ ")) {
      // Git quotes unusual paths and can append a tab to a header containing spaces.
      const file = /^\+\+\+ "?b\/(.+?)"?\t?$/.exec(line)?.[1];
      if (file && extensions.some((ext) => file.endsWith(ext))) area = areaOf(file);
    } else if (line.startsWith("@@ ")) {
      inHunk = true;
    } else if (inHunk && area && line.startsWith("+") && line.length > 401) {
      const text = line.slice(1).replace(/\r$/, "");
      if (Array.from(text).length > 400) counts.set(area, (counts.get(area) ?? 0) + 1);
    }
  }
  return counts;
}

export function lineReport(base: string | undefined, cwd = repo): string {
  if (!base) return "Net lines unavailable (no pull request base).";
  const diff = gitIn(cwd, "diff", "--numstat", "-z", "--no-renames", base, "HEAD", "--");
  if (diff.status !== 0) return "Net lines unavailable (could not compare the pull request with its base).";
  const areas = netLines(diff.stdout);
  const patch = gitIn(cwd, "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--find-renames", "--unified=0",
    "--dst-prefix=b/", base, "HEAD", "--", ...extensions.map((ext) => `*${ext}`));
  const wide = patch.status === 0 ? longAdditions(patch.stdout) : undefined;
  const width = Math.max(4, ...[...areas.keys()].map((area) => area.length));
  const row = (area: string, source: string, tests: string, added: string) =>
    `${area.padEnd(width)}  ${source.padStart(9)}  ${tests.padStart(9)}  ${added.padStart(10)}`;
  const signed = (n: number) => n > 0 ? `+${n}` : String(n);
  return [
    "Net lines added by this pull request",
    row("Area", "Source", "Tests", "Added >400"),
    ...[...areas.keys()].sort().map((area) => {
      const { source, tests } = areas.get(area)!;
      return row(area, signed(source), signed(tests), wide ? String(wide.get(area) ?? 0) : "n/a");
    }),
    ...areas.size ? [] : ["No source or test files changed."],
  ].join("\n");
}

if (import.meta.main) console.log(lineReport(process.env["RATCHET_BASE"]));
