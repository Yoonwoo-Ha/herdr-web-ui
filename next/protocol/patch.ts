/** A part of a file that changed, with what stands around it. `after`: the first line behind it, in the file as it is now; `was`: where it began before. */
export interface Hunk { from: number; was: number; after: number; lines: { n: number; text: string; sign?: "+" | "-" }[] }

/** What Git writes of one file, without the lines that only name it. */
export function hunksOf(patch: string): Hunk[] {
  const hunks: Hunk[] = [];
  let old = 0, now = 0, left = 0;
  for (const line of patch.split("\n")) {
    const [, was, wasMany, is, isMany] = left > 0 ? [] : /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line) ?? [];
    if (is !== undefined) {
      [old, now, left] = [Number(was), Number(is), Number(wasMany ?? 1) + Number(isMany ?? 1)];
      // of a part that is only gone Git names the line before it
      const from = isMany === "0" ? now + 1 : now;
      hunks.push({ from, was: wasMany === "0" ? old + 1 : old, after: from + Number(isMany ?? 1), lines: [] });
    } else if (left > 0 && !line.startsWith("\\")) {
      const sign = line[0], text = line.slice(1).replace(/\r$/, "");
      hunks[hunks.length - 1]!.lines.push(sign === "+" || sign === "-" ? { n: sign === "+" ? now : old, text, sign } : { n: now, text });
      if (sign !== "-") { now++; left--; }
      if (sign !== "+") { old++; left--; }
    }
  }
  return hunks;
}
