/** Which files of the repository a file loads, for whoever picks tests by what a change reaches. */
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const isFile = (path: string): boolean => existsSync(path) && statSync(path).isFile();
/**
 * import() or require() (spaces or a comment may come before the parenthesis) of anything but one
 * plain string or a data: URL (code it carries, no file), import.meta.glob, or a
 * `new URL(…, import.meta.url)` whose first argument is not one plain string: a name worked out as
 * the file runs.
 */
const COMPUTED_IMPORT = /\b(?:import|require)\s*(?:\/\*[\s\S]*?\*\/\s*)*\(\s*(?!["'][^"'\n]*["']\s*[),]|`data:)[^\s)]|import\.meta\.glob|new URL\(\s*(?!["'`][^"'`$\n]+["'`]\s*,\s*import\.meta\.url)[^;]*?,\s*import\.meta\.url\s*\)/;
const CODE = /\.(?:[cm]?[jt]sx?)$/;

/** A file's imports importClosure could follow, and whether they are all it loads. */
export interface FileImports { readonly imports: string[]; readonly whole: boolean }

/**
 * The repository files `entry` loads, itself included, by its static and dynamic imports and the
 * files it names with `new URL("…", import.meta.url)` (a worker, an entry it bundles), followed
 * through relative and root paths (scripts/conventions.test.ts allows no alias); a package is not
 * followed. `unresolved` is true when an import names a file that is not there, a code file
 * does not parse, or a file loads one whose name it works out as it runs (import() or require() of
 * anything but a plain string, import.meta.glob, a `new URL` entry that is not a plain string): no caller may take the set as proof of what the
 * entry does not load then. The imports such a file names plainly are still followed: what it does load is in the set.
 */
export function importClosure(root: string, entry: string, cache = new Map<string, FileImports>()): { files: Set<string>; unresolved: boolean } {
  const files = new Set([entry]);
  const next = [entry];
  let unresolved = false;
  while (next.length > 0) {
    const file = next.pop()!;
    let known = cache.get(file);
    if (known === undefined) {
      const found: string[] = [];
      let whole = true;
      const text = readFileSync(join(root, file), "utf8");
      let imports: { path: string }[] = [];
      if (CODE.test(file)) {
        try { imports = new Bun.Transpiler({ loader: /\.[jt]sx$/.test(file) ? "tsx" : "ts" }).scanImports(text); } catch { whole = false; }
      }
      if (COMPUTED_IMPORT.test(text)) whole = false;
      const urls = [...text.matchAll(/new URL\(\s*["'`]([^"'`$]+)["'`]\s*,\s*import\.meta\.url\s*\)/g)].map((match) => ({ path: match[1]! }));
      for (const { path: written } of [...imports, ...urls]) {
        const path = written.replace(/[?#].*$/, "");
        const base = path.startsWith(".") ? resolve(root, dirname(file), path) : path.startsWith("/") ? join(root, path) : null;
        if (base === null) continue;
        const target = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx"), base.replace(/\.js$/, ".ts")].find(isFile);
        // a URL may name a folder (vite.config.ts's own, the shared folder's), which loads nothing by itself
        if (target === undefined && urls.some((url) => url.path === written) && existsSync(base) && statSync(base).isDirectory()) continue;
        if (target === undefined) { whole = false; continue; }
        found.push(relative(root, target).replaceAll(sep, "/"));
      }
      known = { imports: found, whole };
      cache.set(file, known);
    }
    if (!known.whole) unresolved = true;
    for (const dependency of known.imports) if (!files.has(dependency)) { files.add(dependency); next.push(dependency); }
  }
  return { files, unresolved };
}
