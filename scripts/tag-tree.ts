/**
 * A released tag's own modules, read from git into a temporary tree so a test can run them beside this checkout's: the
 * relay compatibility tests drive a tag's client against this PC and this client against a tag's PC.
 *
 * Only the files the entries load are read, at the tag's paths, with the relative imports Bun's scanner finds in them
 * (static and dynamic imports with a literal path; `require.resolve` and computed paths are not followed). A relative
 * import resolves to the file it names, its `.js` name to the `.ts` or `.tsx` file, or with `.ts`, `.tsx` or
 * `/index.ts` added: the forms the relay modules of the tags below use, not every form Bun loads. One that resolves to
 * none fails the read rather than load this checkout's file. Their packages are taken from this checkout's
 * node_modules: each one is listed with the files that import it, and one this checkout lacks fails the read by name.
 * A tag that is not in the checkout, or that names another commit than the one expected, fails it too. Nothing here skips.
 */
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";

const repo = join(import.meta.dir, "..");

/**
 * The relay tests run this release's client against the current PC and its PC against the current client.
 * CI fetches the pinned tag in both jobs. The PC's minimum client version is set in apps/host/relay/client-floor.ts.
 */
export const RELAY_COMPAT_TAGS = [
  ["v0.5.16", "8556abc1dba265355fd9d83a0ea121e3a887c142"],
] as const;
const SCANNED = /\.(?:[cm]?[jt]s|tsx)$/;

export interface TagTree {
  readonly tag: string;
  /** the temporary folder that holds the tag's files at their paths in the tag */
  readonly root: string;
  /** every file read from the tag, by its path there */
  readonly files: readonly string[];
  /** each package the files import, by the name they import it with, and the files that do */
  readonly packages: ReadonlyMap<string, readonly string[]>;
  remove(): void;
}

function git(args: readonly string[]): Buffer {
  const run = Bun.spawnSync(["git", ...args], { cwd: repo, env: { ...process.env, GIT_MASTER: "1" }, stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${run.stderr.toString().trim()}`);
  return run.stdout;
}

const fetchHint = (tag: string): string => `git fetch --no-tags --depth=1 origin refs/tags/${tag}:refs/tags/${tag}`;

/** The file a relative import of `from` names in `known`, as Bun resolves it: a `.js` import may name the `.ts` file. */
function resolveIn(known: ReadonlySet<string>, from: string, specifier: string): string | undefined {
  const path = posix.normalize(posix.join(posix.dirname(from), specifier.replace(/\?.*$/, "")));
  return [path, path.replace(/\.js$/, ".ts"), path.replace(/\.js$/, ".tsx"), `${path}.ts`, `${path}.tsx`, `${path}/index.ts`].find((file) => known.has(file));
}

/** The name a package is installed under: `@scope/name` or `name`, without a path into it. */
const packageName = (specifier: string): string => specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");

/**
 * Reads `entries` of `tag`, and every file they load, into a new folder under the temporary directory. `commit`: the
 * commit the tag must name; every read is from that commit, so a tag moved meanwhile changes nothing that is read.
 */
export async function tagTree(tag: string, commit: string, entries: readonly string[]): Promise<TagTree> {
  const peeled = Bun.spawnSync(["git", "rev-parse", "--verify", "--quiet", `refs/tags/${tag}^{commit}`], { cwd: repo, env: { ...process.env, GIT_MASTER: "1" }, stdout: "pipe", stderr: "pipe" });
  if (peeled.exitCode !== 0) throw new Error(`Tag ${tag} is not in this checkout, and the compatibility tests do not skip it: fetch it with \`${fetchHint(tag)}\`.`);
  const named = peeled.stdout.toString().trim();
  if (named !== commit) throw new Error(`Tag ${tag} names commit ${named}, not the release commit ${commit}.`);
  const modules = join(repo, "node_modules");
  if (!existsSync(modules)) throw new Error(`This checkout has no node_modules for tag ${tag}'s packages: run \`bun install\` first.`);
  const known = new Set(git(["ls-tree", "-r", "--name-only", commit]).toString().split("\n").filter(Boolean));
  for (const entry of entries) if (!known.has(entry)) throw new Error(`Tag ${tag} has no ${entry}.`);
  const root = mkdtempSync(join(tmpdir(), `ovis-tag-${tag}-`));
  try {
    const files = new Set<string>();
    const packages = new Map<string, string[]>();
    const parsers = { ts: new Bun.Transpiler({ loader: "ts" }), tsx: new Bun.Transpiler({ loader: "tsx" }) };
    // one read per level of the import graph: a file's imports are known only once it is on disk
    let level = [...new Set(entries)];
    while (level.length > 0) {
      for (const file of level) files.add(file);
      await new Bun.Archive(git(["archive", commit, "--", ...level])).extract(root);
      const next = new Set<string>();
      for (const file of level.filter((path) => SCANNED.test(path))) {
        const imports = parsers[file.endsWith(".tsx") ? "tsx" : "ts"].scanImports(await Bun.file(join(root, file)).text());
        for (const { path: specifier, kind } of imports) {
          if (kind === "require-resolve") continue;
          if (specifier.startsWith(".")) {
            const target = resolveIn(known, file, specifier);
            if (target === undefined) throw new Error(`Tag ${tag}'s ${file} imports ${specifier}, which the tag does not hold.`);
            if (!files.has(target)) next.add(target);
          } else if (specifier !== "bun" && !specifier.startsWith("bun:") && !isBuiltin(specifier)) {
            packages.set(specifier, [...packages.get(specifier) ?? [], file]);
          }
        }
      }
      level = [...next];
    }
    symlinkSync(modules, join(root, "node_modules"), "junction");
    const missing = [...packages].flatMap(([specifier, importers]) => {
      try { Bun.resolveSync(specifier, root); return []; }
      catch { return [`${packageName(specifier)} (${specifier}, imported by ${importers.join(", ")})`]; }
    });
    if (missing.length > 0) throw new Error(`Tag ${tag} imports packages this checkout's node_modules does not hold: ${missing.join("; ")}.`);
    return { tag, root, files: [...files], packages, remove: () => rmSync(root, { recursive: true, force: true }) };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}
