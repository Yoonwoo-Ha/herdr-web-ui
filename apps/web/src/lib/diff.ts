import { diffArrays } from "diff";

interface LineChange {
  kind: "same" | "add" | "del";
  lines: string[];
}

export function lineDiff(before: string, after: string) {
  const a = before === "" ? [] : before.split("\n");
  const b = after === "" ? [] : after.split("\n");
  const limit = Math.min(a.length, b.length);
  let start = 0, end = 0;
  while (start < limit && a[start] === b[start]) start++;
  while (end < limit - start && a[a.length - end - 1] === b[b.length - end - 1]) end++;

  const changes: LineChange[] = [];
  const stats = { added: 0, removed: 0 };
  let i = start, j = start, runStart = 0;
  function editUntil(oldEnd: number, newEnd: number) {
    if (i > runStart) changes.push({ kind: "same", lines: a.slice(runStart, i) });
    if (i < oldEnd) changes.push({ kind: "del", lines: a.slice(i, oldEnd) });
    if (j < newEnd) changes.push({ kind: "add", lines: b.slice(j, newEnd) });
    stats.removed += oldEnd - i;
    stats.added += newEnd - j;
    runStart = oldEnd;
    i = oldEnd;
    j = newEnd;
  }

  // Exclude lines missing from the other side before searching, so a full rewrite
  // takes linear work. The gaps between matches restore those lines in order.
  const left = a.slice(start, a.length - end), right = b.slice(start, b.length - end);
  if (left.length && right.length && (left.length > 1 || right.length > 1)) {
    const old = new Set(left), next = new Set(right);
    // Keep exact counts within the old comparison budget. Beyond it, bound the search
    // for moved lines and fall back to replacing the middle if the search stops.
    const maxEditLength = left.length * right.length > 250_000 ? 128 : left.length + right.length;
    const groups = diffArrays(left.filter(s => next.has(s)), right.filter(s => old.has(s)), { maxEditLength });
    for (const group of groups ?? []) {
      if (group.added || group.removed) continue;
      for (const line of group.value) {
        if (a[i] !== line || b[j] !== line) editUntil(a.indexOf(line, i), b.indexOf(line, j));
        i++;
        j++;
      }
    }
  }
  editUntil(a.length - end, b.length - end);
  if (end) changes.push({ kind: "same", lines: a.slice(-end) });
  return { changes, stats };
}
