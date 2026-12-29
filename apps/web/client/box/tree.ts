/** A folder of files that changed. One that holds a single folder and nothing else stands in one row with it. */
export interface Branch { path: string; name: string; files: number; entries: Twig[] }
/** A file by its place among those that were given, or a folder of them. */
export type Twig = Branch | number;

/** The files under the folders they lie in, each where the first of it stood. */
export function treeOf(paths: readonly string[]): Twig[] {
  const top: Branch = { path: "", name: "", files: 0, entries: [] }, all = new Map([["", top]]);
  const at = (path: string): Branch => {
    const known = all.get(path);
    if (known) return known;
    const cut = path.lastIndexOf("/"), made: Branch = { path, name: path.slice(cut + 1), files: 0, entries: [] };
    all.set(path, made);
    at(path.slice(0, Math.max(cut, 0))).entries.push(made);
    return made;
  };
  paths.forEach((path, index) => {
    let folder = path.slice(0, Math.max(path.lastIndexOf("/"), 0));
    at(folder).entries.push(index);
    for (;; folder = folder.slice(0, Math.max(folder.lastIndexOf("/"), 0))) { at(folder).files++; if (!folder) break; }
  });
  const joined = (twig: Twig): Twig => {
    if (typeof twig === "number") return twig;
    const [only] = twig.entries;
    if (twig.entries.length === 1 && typeof only === "object") return joined({ ...only, name: `${twig.name}/${only.name}` });
    return { ...twig, entries: twig.entries.map(joined) };
  };
  return top.entries.map(joined);
}
export const foldersOf = (twigs: readonly Twig[]): string[] => twigs.flatMap((twig) => typeof twig === "number" ? [] : [twig.path, ...foldersOf(twig.entries)]);

const TEST_FOLDER = /(?:^|\/)(?:__tests__|__mocks__|__fixtures__|tests?|specs?)\//i;
const TEST_FILE = /(?:\.(?:test|spec|e2e|stories)\.[^./]+|_(?:test|spec)\.[^./]+|(?:^|\/)tests?_[^/]+\.py|\.snap)$/i;
/** Whether a file is there to test others, by the names that languages have for them; the same as in today's screens. */
export const isTest = (path: string): boolean => TEST_FOLDER.test(path) || TEST_FILE.test(path) || /(?:Tests?|Spec)\.(?:java|kts?|cs|swift|mm?)$/.test(path);
