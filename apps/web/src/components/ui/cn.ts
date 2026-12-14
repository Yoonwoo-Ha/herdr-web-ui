export function cn(...parts: ReadonlyArray<string | false | null | undefined>): string {
  let out = "";
  for (const part of parts) {
    if (!part) continue;
    out = out === "" ? part : `${out} ${part}`;
  }
  return out;
}
