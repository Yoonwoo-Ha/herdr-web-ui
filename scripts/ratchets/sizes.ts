// A file's entry replaces the default, even when stricter. A new role or measure starts at its measured sizes.
// Later changes may leave slack for tighten.ts, but may never raise a default or a file's ceiling.
import { HOME, folders, isTestCode } from "../source-scan.ts";
import { claimedTwice } from "./count-moves.ts";
import { type FileLimit, type LongFiles, type SizeRecord, sizeLimit } from "./measure.ts";

type Roots = Readonly<Record<string, string | readonly string[]>>;
const roots: Roots = Object.fromEntries(Object.entries(HOME).map(([role, home]) => [role, folders(home)]));
const ceiling = (at: FileLimit, file: string): number => at.files[file] ?? sizeLimit(at, file);

export function tooLong(lengths: ReadonlyMap<string, number>, at: FileLimit, unit = "lines"): string[] {
  return [...lengths].filter(([file, size]) => size > ceiling(at, file))
    .map(([file, size]) => `${file}: ${size} ${unit}, ${file in at.files ? "its entry" : "the limit"} ${ceiling(at, file)}`);
}

// Older revisions held only non-test .ts and .tsx files to a line limit.
type Revision = LongFiles & Partial<Pick<SizeRecord, "bytes">>;

export function raised(now: Revision, base: Revision, renames: ReadonlyMap<string, string>, baseRoots: Roots = roots): string[] {
  const readByBase = (file: string): boolean =>
    base.roles.some((role) => [baseRoots[role] ?? []].flat().some((folder) => file.startsWith(`${folder}/`)))
    && (base.bytes !== undefined || (/\.tsx?$/.test(file) && !isTestCode(file)));

  const compare = (after: FileLimit, before: FileLimit): string[] => {
    const destinations = new Map<string, string[]>();
    for (const [to, from] of renames) destinations.set(from, [...destinations.get(from) ?? [], to]);
    const problems = claimedTwice(after.files, before.files, renames);
    if (after.limit > before.limit) problems.push(`limit: ${after.limit}, the base has ${before.limit}`);
    for (const [from, size] of Object.entries(before.files)) {
      // A move to a test can raise the default even if the old path still has an entry.
      for (const file of destinations.get(from) ?? [from]) {
        const limit = sizeLimit(after, file);
        if (size < limit && !(file in after.files)) problems.push(`${file}: its entry of ${size}, under the limit, is gone, and the limit of ${limit} would hold it`);
      }
    }
    for (const [file, size] of Object.entries(after.files)) {
      const from = renames.get(file) ?? file;
      if (readByBase(from) && size > ceiling(before, from)) problems.push(`${file}: ${size}, the base allows ${ceiling(before, from)}`);
    }
    return problems;
  };

  const problems = base.roles.filter((role) => !now.roles.includes(role)).map((role) => `roles: ${role} is no longer read, the base reads it`);
  problems.push(...compare(now, base));
  if (base.bytes) {
    if (!now.bytes) problems.push("bytes: the base measures it");
    else problems.push(...compare(now.bytes, base.bytes).map((message) => `bytes: ${message}`));
  }
  return problems;
}
