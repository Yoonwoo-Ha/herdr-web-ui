import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize } from "node:path";
import type { Changes } from "../protocol/v1.ts";
import { type Files, Refused } from "./files.ts";

const MOST_FILES = 2_000;
const MOST_LIST = 2 * 1024 * 1024;
/** A longer one is no reading for a person, and the file itself can still be opened. */
const MOST_PATCH = 1024 * 1024;
/** For one call of git; a request makes five after each other at most, and has a minute. */
const DEADLINE_MS = 8_000;

/** Nothing here runs a program that the repository or its settings name, asks for a password, or writes. */
const QUIET = ["--no-pager", "--no-optional-locks", "--literal-pathspecs", "-c", "core.quotePath=false", "-c", "core.fsmonitor=", "-c", "color.ui=never"];
const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--find-renames", "-l1000", "--ignore-submodules=dirty", "--submodule=short", "--src-prefix=a/", "--dst-prefix=b/", "--no-abbrev", "-z", "--raw"];
/** The branch that others start from, by its usual names. */
const MAIN = ["remotes/origin/HEAD", "remotes/origin/main", "remotes/origin/master", "heads/main", "heads/master"].map((name) => `refs/${name}`);
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const WHAT: Record<string, Changes["files"][number]["what"]> = { A: "added", D: "deleted", R: "renamed", U: "conflict" };

/** What git printed, `cut` where that was more than `most`; null where it refused. */
export async function git(folder: string, args: string[], most = 64 * 1024): Promise<{ text: string; cut: boolean } | null> {
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))), GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
  if (Bun.which("git") === null) throw new Refused(409, "git_unavailable", "git is not installed on this PC");
  const run = Bun.spawn(["git", ...QUIET, "-C", folder, ...args], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: DEADLINE_MS, killSignal: "SIGKILL", maxBuffer: most });
  const [bytes, fault] = await Promise.all([new Response(run.stdout).bytes(), new Response(run.stderr).text(), run.exited]);
  if (bytes.length >= most) return { text: new TextDecoder().decode(bytes.subarray(0, most)), cut: true };
  if (run.signalCode) throw new Refused(504, "too_slow", "Git did not answer in time");
  if (fault.includes("dubious ownership")) throw new Refused(409, "not_trusted", "Git does not trust this folder, as it belongs to another user");
  return run.exitCode === 0 ? { text: new TextDecoder().decode(bytes), cut: false } : null;
}
const line = async (folder: string, ...args: string[]): Promise<string | null> => (await git(folder, args))?.text.replace(process.platform === "win32" ? /\r?\n$/ : /\n$/, "") || null;

async function rootOf(folder: string, files: Files): Promise<string> {
  const root = isAbsolute(folder) ? await line(folder, "rev-parse", "--show-toplevel") : null;
  if (!root) throw new Refused(404, "no_repository", "This folder is in no Git repository");
  return await files.reach(normalize(root), folder);
}

/** What is compared: the files with the last commit, or with where the branch began, what is staged with the last commit, or two commits by the names that somebody typed. */
export type Compared = "files" | "branch" | "staged" | { branch: string } | { base: string; head: string };

const MOST_BRANCHES = 200;
/** The names of the branches here and of the remotes, the one with the last commit first; one of a remote that is called as one here is told by its whole name. */
export async function branches(folder: string, files: Files): Promise<string[]> {
  const found = await git(await rootOf(folder, files), ["for-each-ref", "--sort=-committerdate", `--count=${2 * MOST_BRANCHES}`, "--format=%(refname) %(symref)", "refs/heads", "refs/remotes"], MOST_LIST);
  // `origin/HEAD` only leads to another one
  const all = (found?.text.split("\n") ?? []).flatMap((ref) => { const [name, leads] = ref.split(" "); return name && !leads ? [name] : []; }), here = new Set(all);
  return all.map((name) => name.startsWith("refs/heads/") ? name.slice("refs/heads/".length) : here.has(name.replace("refs/remotes/", "refs/heads/")) ? name : name.slice("refs/remotes/".length)).slice(0, MOST_BRANCHES);
}

/** The files that differ from the last commit, or from where the branch began: what is committed since, staged, unstaged and new. `into`: which branch the pull request of a branch is to go into. */
export async function changes(folder: string, of: Compared, files: Files, into: (branch: string, root: string) => Promise<string | undefined> = async () => undefined): Promise<Changes> {
  const root = await rootOf(folder, files);
  const [name, head] = await Promise.all([line(root, "symbolic-ref", "--quiet", "--short", "HEAD"), line(root, "rev-parse", "--quiet", "--verify", "HEAD^{commit}")]);
  let main: string | null = null, from = head ?? await line(root, "hash-object", "-t", "tree", "--stdin"), to: string | undefined = of === "staged" ? of : undefined;
  // what begins with a dash is an option to Git
  const commit = (name: string): Promise<string | null> => !name || name.startsWith("-") ? Promise.resolve(null) : line(root, "rev-parse", "--quiet", "--verify", `${name}^{commit}`);
  if (typeof of === "object" && "branch" in of) {
    // a branch comes before a tag of its name
    const base = await commit(`refs/heads/${of.branch}`) ?? await commit(`refs/remotes/${of.branch}`) ?? await commit(of.branch);
    if (!base || !head) throw new Refused(404, "no_commit", "This repository has no such branch");
    [from, main] = [await line(root, "merge-base", base, "HEAD"), of.branch];
    if (!from) throw new Refused(409, "no_shared", "That branch has nothing in common with this one");
  } else if (typeof of === "object") {
    const [base, until] = await Promise.all([commit(of.base), of.head ? commit(of.head) : head]);
    if (!base || !until) throw new Refused(404, "no_commit", "This repository has no such commit");
    [from, to] = [base, until];
  }
  if (of === "branch") {
    const base = name === null ? undefined : await into(name, root);
    // no name of a branch has these in it, and Git would look for others with them
    const all = [...base && !/[*?[\]\\]/.test(base) ? [`refs/remotes/origin/${base}`, `refs/heads/${base}`] : [], ...MAIN];
    // `origin/HEAD` only leads to the one that is meant
    const there = new Map((await git(root, ["for-each-ref", "--format=%(refname) %(symref)", ...all]))?.text.split("\n").map((ref) => { const [name, leads] = ref.split(" "); return [name!, leads || name!]; }));
    from = null;
    // one that has nothing in common with this branch, as after somebody has begun it anew, says nothing
    for (const one of new Set(all.flatMap((name) => there.get(name) ?? []))) if (!from && head) [from, main] = [await line(root, "merge-base", one, "HEAD"), one.replace(/^refs\/(?:remotes|heads)\//, "")];
    if (!from) throw new Refused(409, "no_base", "This repository has no main branch to compare with");
  }
  if (!from) throw new Refused(500, "failed", "Git could not compare this repository");
  const [changed, fresh] = await Promise.all([git(root, [...DIFF, "--numstat", ...between(from, to), "--"], MOST_LIST), to === undefined ? git(root, ["ls-files", "-z", "--others", "--exclude-standard"], MOST_LIST) : { text: "", cut: false }]);
  if (!changed || !fresh) throw new Refused(500, "failed", "Git could not compare this repository");
  const { entries, rest } = raw(changed.text);
  const found = new Map<string, Changes["files"][number]>();
  for (const { path, was, what, now } of entries) if (found.get(path)?.what !== "conflict") found.set(path, { path, was, what, added: null, removed: null, now });
  // `added<TAB>removed<TAB>path`, where a renamed file has its two names behind it; `-` for what is no text
  const counts = rest.split("\0").slice(0, -1);
  for (let at = 0; at < counts.length; at++) {
    const [added, removed, ...name] = counts[at]!.split("\t");
    const file = found.get(name.join("\t") || counts[at += 2] || "");
    if (file && added !== "-") Object.assign(file, { added: Number(added), removed: Number(removed) });
  }
  for (const path of fresh.text.split("\0").slice(0, -1)) if (!found.has(path)) found.set(path, { path, was: null, what: "new", added: null, removed: null });
  const all = [...found.values()].sort((a, b) => a.path < b.path ? -1 : 1), told = all.slice(0, MOST_FILES), { length } = from;
  for (let at = 0; at < told.length; at += 50) await Promise.all(told.slice(at, at + 50).map(async (file) => { file.now ??= to === undefined ? await idOf(join(root, file.path), length, files) : "gone"; }));
  return { root, branch: name, main, from, ...to !== undefined && { to }, files: told, cut: changed.cut || fresh.cut || all.length > MOST_FILES };
}

const between = (from: string, to: string | null | undefined): string[] => to === "staged" ? ["--cached", from] : to ? [from, to] : [from];

/** By path, size and time, as nobody has written it since. */
const ids = new Map<string, string>();
/** What Git would call the text of a file that it does not have like this yet, so that a commit makes no other one of it. A long one, and one that nobody may read here, goes by its time. */
async function idOf(path: string, length: number, files: Files): Promise<string> {
  const it = await lstat(path).catch(() => null);
  if (!it) return "gone";
  const { size, mtimeMs } = it, mark = `${size} ${mtimeMs}`, key = `${path} ${mark}`, known = ids.get(key);
  if (known || !it.isFile() || size > MOST_PATCH) return known ?? mark;
  try {
    await files.reach(path, path);
    const text = await readFile(path), id = createHash(length === 64 ? "sha256" : "sha1").update(`blob ${text.length}\0`).update(text).digest("hex");
    if (ids.size > 2 * MOST_FILES) ids.clear();
    ids.set(key, id);
    return id;
  } catch { return mark; }
}

/** What changed in one file since the commit `from`, up to `to` or as it is now; `was` is its name there. */
export async function patch(folder: string, from: string, path: string, was: string | null, files: Files, to: string | null = null): Promise<string> {
  const names = was === null ? [path] : [was, path];
  if (!COMMIT.test(from) || (to !== null && to !== "staged" && !COMMIT.test(to)) || names.some((name) => !name || isAbsolute(name) || /^\.\.(?:[\\/]|$)/.test(normalize(name)))) throw new Refused(400, "invalid", "This names no change");
  const root = await rootOf(folder, files);
  for (const name of names) await reachable(join(root, name), files);
  const run = await git(root, [...DIFF, "--patch", ...between(from, to), "--", ...names], MOST_PATCH);
  if (run?.cut) throw new Refused(413, "too_large", "This change is too long to show");
  const { entries, rest } = raw(run?.text ?? "");
  // a folder's name would answer with all that is in it, also with what is kept from everybody
  if (entries.length === 0 || entries.some((entry) => entry.path !== path || entry.was !== was)) throw new Refused(404, "not_found", "Nothing changed there");
  return rest.replace(/^\0/, "");
}

/** The same rules as for reading the file; one that is gone is judged by its name and the folder that is left. */
async function reachable(path: string, files: Files): Promise<void> {
  for (let at = path; ; at = dirname(at)) {
    try { await files.reach(at, path); return; } catch (error) {
      if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "") || dirname(at) === at) throw error;
    }
  }
}

/** The records at the start of what `--raw -z` prints, `:modes ids letter`, the name, and for a renamed file its new name; and what follows them. */
type Entry = Pick<Changes["files"][number], "path" | "was" | "what" | "now">;
function raw(text: string): { entries: Entry[]; rest: string } {
  const entries: Entry[] = [];
  const next = (): string | null => {
    const end = text.indexOf("\0");
    if (end < 0) return null;
    const field = text.slice(0, end);
    text = text.slice(end + 1);
    return field;
  };
  while (text.startsWith(":")) {
    const [, , , id = "", word = ""] = next()?.split(" ") ?? [], letter = word[0] ?? "", first = next(), second = letter === "R" || letter === "C" ? next() : null;
    if (first === null) break;
    entries.push({ path: second ?? first, was: second === null ? null : first, what: WHAT[letter] ?? "changed", now: /^0*$/.test(id) ? undefined : id });
  }
  return { entries, rest: text };
}
