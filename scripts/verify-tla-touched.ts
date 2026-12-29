/**
 * Which TypeScript models (`formal/*.tla.ts`) a pull request needs: those that read a file it changed. The merge queue
 * runs all but the slow ones, so a miss of those is found before the merge, only later. A slow model runs here for the
 * files it reads, and otherwise once a week (formal-full.yml). What cannot be told counts as changed, or fails the run.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { repo, stripComments } from "./source-scan.ts";
import type { TsModel } from "./verify-tla-models.ts";

/** A change of one of these may change what any model does. A folder ends in a slash. */
const SHARED = [
  "scripts/verify-tla.ts", "scripts/verify-tla-models.ts", "scripts/verify-tla-touched.ts", "scripts/verify-tla-ts-worker.mjs", "scripts/source-scan.ts", "scripts/check.ts",
  ".claude/tla-tools/", "patches/", ".github/actions/setup-ci/", ".github/workflows/ci.yml",
] as const;
/** In any folder but those of the new Ovis (apps/web/, packages/{api,agents,wire}/), which no model reads: what decides which tools and modules an install brings, and how an import resolves. */
const RESOLUTION = /^(package\.json|bun\.lock|bunfig\.toml|tsconfig\b.*\.json)$/;

const isShared = (file: string, models: ReadonlySet<string>): boolean =>
  SHARED.some((shared) => (shared.endsWith("/") ? file.startsWith(shared) : file === shared)) || (RESOLUTION.test(posix.basename(file)) && !/^(?:apps\/web\/(?:client\/|bridge\/|demo\/|ways\/|tsconfig)|packages\/(?:api|agents|wire)\/)/.test(file)) || (file.startsWith("formal/") && !models.has(file));

const transpilers = { ts: new Bun.Transpiler({ loader: "ts" }), tsx: new Bun.Transpiler({ loader: "tsx" }) };

/**
 * The files `model` runs, and those it names types from: an action takes every value of its parameter's type. Types that
 * production files take from each other change no step. An installed package changes with bun.lock, which is shared. Null
 * where an import leads to a workspace by its package name, or to no file.
 */
export function modelReads(model: string, root: string = repo): ReadonlySet<string> | null {
  const text = (file: string): string => readFileSync(join(root, file), "utf8");
  const runs = new Set([model]);
  for (const file of runs) {
    for (const { path } of transpilers[file.endsWith("x") ? "tsx" : "ts"].scanImports(text(file))) {
      if (path.startsWith("node:") || path === "bun" || path.startsWith("bun:")) continue;
      if (!path.startsWith(".") && !path.startsWith("@ovis/")) continue;
      const target = posix.join(posix.dirname(file), path);
      if (!path.startsWith(".") || !/\.tsx?$/.test(target) || !existsSync(join(root, target))) return null;
      runs.add(target);
    }
  }
  const types = [...stripComments(text(model)).matchAll(/\bfrom\s*"(\.[^"]+)"/g)].map(([, path]) => posix.join(posix.dirname(model), path!));
  return new Set([...runs, ...types]);
}

/** The files that differ from the commit `base`, uncommitted ones too. Throws where git cannot tell: the slow models that are needed would be left out unseen. */
export function changedSince(base: string, root: string = repo): string[] {
  const git = (...args: string[]): string => {
    const { status, signal, stdout, stderr, error } = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (status === 0 && !error) return stdout;
    const said = error?.message ?? (stderr.trim() || `git ${args[0]} ended with ${status ?? signal}`);
    throw new Error(`Which models to run is not known: git cannot tell what changed since ${base} (${said}). Fetch that commit first.`);
  };
  const commit = git("rev-parse", "--verify", "--end-of-options", `${base}^{commit}`).trim();
  return [git("diff", "--no-renames", "--name-only", "-z", commit, "--"), git("ls-files", "--others", "--exclude-standard", "-z")].flatMap((files) => files.split("\0").filter(Boolean));
}

/**
 * The models of `models` to run for the files `changed`, and why in words. A slow one runs for a file it reads, but not
 * beside every other model: both together would come near the time limit of CI's Fast checks.
 */
export function touchedModels<Model extends Pick<TsModel, "name" | "file" | "data" | "slow">>(
  models: readonly Model[], changed: readonly string[], root: string = repo,
): { readonly models: readonly Model[]; readonly why: string } {
  const files = new Set(models.flatMap(({ file, data }) => [file, data]));
  const shared = changed.find((file) => isShared(file, files));
  if (changed.length === 0 || shared !== undefined) {
    const fast = models.filter(({ slow }) => !slow);
    return { models: fast, why: `${shared === undefined ? "no file changed" : `${shared} changed`}, so every ${fast.length < models.length ? "model but the slow ones" : "model"} runs` };
  }
  const touched = models.filter(({ file, data }) => {
    const reads = modelReads(file, root);
    return reads === null || changed.some((path) => path === data || reads.has(path));
  });
  if (touched.length === 0) return { models: touched, why: `no model reads a changed file, so none of the ${models.length} ran` };
  return { models: touched, why: `${touched.length} of ${models.length} models read a changed file: ${touched.map(({ name }) => name).join(", ")}` };
}
