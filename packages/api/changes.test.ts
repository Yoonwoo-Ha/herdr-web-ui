import { afterAll, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { branches, changes, type Compared, patch } from "./changes.ts";
import { Files } from "./files.ts";

// not under /tmp: it is a memory disk on the PCs where this runs
const shop = realpathSync(mkdtempSync(join(homedir(), ".next-changes-")));
afterAll(() => rmSync(shop, { recursive: true }));
const files = new Files([join(shop, "kept")]);
const git = (...args: string[]): string => {
  const run = Bun.spawnSync(["git", "-C", shop, "-c", "user.name=Shop", "-c", "user.email=shop@example.com", "-c", "commit.gpgsign=false", ...args]);
  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  return run.stdout.toString().trim();
};
const write = (name: string, text: string): void => writeFileSync(join(shop, name), text);
const short = async (branch: boolean): Promise<string[]> => (await changes(shop, branch ? "branch" : "files", files)).files.map(({ path, was, what, added, removed }) => `${what} ${was ? `${was} > ` : ""}${path} ${added}/${removed}`);

it("tells what changed since the last commit and since the branch began, and shows it file by file", async () => {
  git("init", "-q", "-b", "main");
  write("prices.txt", "apple 1\npear 2\n");
  expect(await short(false)).toEqual(["new prices.txt null/null"]);
  write("long name.txt", `${Array.from({ length: 30 }, (_, line) => `line ${line}`).join("\n")}\n`);
  write("old.txt", "old\n");
  git("add", "."); git("commit", "-qm", "Open the shop");
  const began = git("rev-parse", "HEAD");
  git("switch", "-qc", "sale");
  write("prices.txt", "apple 1\npear 1\n");
  git("commit", "-qam", "Cheaper pears");
  git("mv", "long name.txt", "사과.txt");
  git("rm", "-q", "old.txt");
  write("picture.bin", "\0\x01"); git("add", "picture.bin");
  write("note.txt", "new\n");

  const now = ["new note.txt null/null", "deleted old.txt 0/1", "added picture.bin null/null", "renamed long name.txt > 사과.txt 0/0"];
  expect(await short(false)).toEqual(now);
  expect(await short(true)).toEqual([...now.slice(0, 3), "changed prices.txt 1/1", now[3]!]);
  expect(await changes(shop, "branch", files)).toMatchObject({ root: shop, branch: "sale", main: "main", from: began, cut: false });
  // the one that its pull request is to go into comes first, where it is here
  git("branch", "spring", "HEAD~0");
  expect(await changes(shop, "branch", files, async (branch) => branch === "sale" ? "spring" : undefined)).toMatchObject({ main: "spring", from: git("rev-parse", "spring") });
  expect(await changes(shop, "branch", files, async () => "nowhere/*")).toMatchObject({ main: "main", from: began });
  // each is another one once it was written again
  const is = async (name: string) => (await changes(shop, "branch", files)).files.find(({ path }) => path === name)?.now, before = [await is("prices.txt"), await is("note.txt"), await is("old.txt")];
  expect(before).toEqual([expect.any(String), expect.any(String), "gone"]);
  expect([await is("prices.txt"), await is("note.txt")]).toEqual(before.slice(0, 2));
  write("prices.txt", "apple 1\npear 3\n"); write("note.txt", "newer\n");
  expect([await is("prices.txt") === before[0], await is("note.txt") === before[1]]).toEqual([false, false]);
  // a commit makes no other one of it
  const written = await is("note.txt");
  git("add", "note.txt");
  expect(await is("note.txt")).toBe(written);
  git("commit", "-qm", "A note", "note.txt");
  expect(await is("note.txt")).toBe(written);
  git("reset", "-q", "--soft", "HEAD~1"); git("reset", "-q", "--", "note.txt");
  write("prices.txt", "apple 1\npear 1\n"); write("note.txt", "new\n");
  // the branch is named that `origin/HEAD` leads to, and one with nothing in common is passed over
  const lone = git("commit-tree", "-m", "Begun anew", git("rev-parse", "HEAD^{tree}"));
  git("update-ref", "refs/remotes/origin/trunk", began); git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk"); git("update-ref", "refs/remotes/origin/lone", lone);
  expect(await changes(shop, "branch", files, async () => "lone")).toMatchObject({ main: "origin/trunk", from: began });
  // somebody names another one: a branch, one of a remote or a commit; what is not committed counts too
  git("tag", "spring", began);
  for (const [name, from] of [["spring", git("rev-parse", "refs/heads/spring")], ["origin/trunk", began], ["HEAD~1", began]] as const) expect(await changes(shop, { branch: name }, files)).toMatchObject({ main: name, from, files: expect.arrayContaining([expect.objectContaining({ path: "note.txt" })]) });
  for (const [name, code] of [["nowhere", "no_commit"], ["--all", "no_commit"], ["origin/lone", "no_shared"]] as const) await expect(changes(shop, { branch: name }, files)).rejects.toMatchObject({ code });
  expect((await branches(shop, files)).sort()).toEqual(["main", "origin/lone", "origin/trunk", "sale", "spring"]);
  git("tag", "-d", "spring");
  // one here may be called as one of a remote
  git("branch", "origin/trunk", "HEAD");
  expect((await branches(shop, files)).filter((name) => name.endsWith("trunk")).sort()).toEqual(["origin/trunk", "refs/remotes/origin/trunk"]);
  expect([(await changes(shop, { branch: "origin/trunk" }, files)).from, (await changes(shop, { branch: "refs/remotes/origin/trunk" }, files)).from]).toEqual([git("rev-parse", "HEAD"), began]);
  git("branch", "-D", "origin/trunk");
  git("symbolic-ref", "--delete", "refs/remotes/origin/HEAD"); git("update-ref", "-d", "refs/remotes/origin/trunk"); git("update-ref", "-d", "refs/remotes/origin/lone");

  expect(await patch(shop, began, "prices.txt", null, files)).toContain("\n-pear 2\n+pear 1\n");
  expect(await patch(shop, began, "사과.txt", "long name.txt", files)).toStartWith("diff --git a/long name.txt b/사과.txt\n");
  expect(await patch(shop, began, "old.txt", null, files)).toContain("\n-old\n");
});

it("tells what is staged and what lies between two commits, without what is in the files besides", async () => {
  const told = async (of: Compared): Promise<{ from: string; to: string | undefined; files: string[] }> => { const { from, to, files: all } = await changes(shop, of, files); return { from, to, files: all.map(({ path, what }) => `${what} ${path}`) }; };
  const last = git("rev-parse", "HEAD");
  write("half.txt", "one\n"); git("add", "half.txt"); write("half.txt", "one\ntwo\n"); write("loose.txt", "loose\n");
  const staged = await told("staged");
  expect(staged).toMatchObject({ from: last, to: "staged" });
  expect(staged.files).toContain("added half.txt");
  expect(staged.files.join()).not.toContain("loose.txt");
  expect(await patch(shop, last, "half.txt", null, files, "staged")).toEndWith("+one\n");
  const both = await told({ base: "HEAD~1", head: "" });
  expect(both).toEqual({ from: git("rev-parse", "HEAD~1"), to: last, files: ["changed prices.txt"] });
  expect(await patch(shop, both.from, "prices.txt", null, files, last)).toContain("\n-pear 2\n+pear 1\n");
  for (const base of ["nowhere", "--output=stolen", ""]) await expect(told({ base, head: "" })).rejects.toMatchObject({ code: "no_commit" });
  await expect(patch(shop, last, "half.txt", null, files, "--output=stolen")).rejects.toMatchObject({ code: "invalid" });
  git("rm", "-qf", "--cached", "half.txt"); rmSync(join(shop, "half.txt")); rmSync(join(shop, "loose.txt"));
});

it("shows no change of a secret, by no name, and runs nothing the repository names", async () => {
  mkdirSync(join(shop, "kept")); mkdirSync(join(shop, "config"));
  write("kept/token.txt", "token 1\n"); write("config/.env", "KEY=1\n"); write("config/a.txt", "a\n");
  git("add", "-f", "."); git("commit", "-qm", "Too much");
  const from = git("rev-parse", "HEAD");
  write("kept/token.txt", "token 2\n"); write("config/.env", "KEY=2\n"); write("config/a.txt", "b\n");
  git("config", "diff.external", `touch ${join(shop, "ran")}`);
  git("config", "core.fsmonitor", `touch ${join(shop, "ran")}`);
  expect(await patch(shop, from, "config/a.txt", null, files)).toContain("+b");
  for (const [path, was] of [["kept/token.txt", null], ["config/.env", null], ["config/a.txt", "config/.env"], ["config/a.txt", "kept/token.txt"]] as const)
    await expect(patch(shop, from, path, was, files)).rejects.toMatchObject({ code: "secret" });
  // a whole folder has the secret in it; a name that leads out, and what is no commit
  for (const path of ["config", "config/", ".", ":/config/a.txt"]) await expect(patch(shop, from, path, null, files)).rejects.toMatchObject({ code: path.startsWith(":") && process.platform === "win32" ? "invalid" : "not_found" });
  for (const path of ["", "../x", "config/../../x", "/etc/passwd"]) await expect(patch(shop, from, path, null, files)).rejects.toMatchObject({ code: "invalid" });
  await expect(patch(shop, "--output=ran", "config/a.txt", null, files)).rejects.toMatchObject({ code: "invalid" });
  // gone from the disk its name still says what it was
  rmSync(join(shop, "kept/token.txt")); rmSync(join(shop, "config/.env"));
  for (const path of ["kept/token.txt", "config/.env"]) await expect(patch(shop, from, path, null, files)).rejects.toMatchObject({ code: "secret" });
  expect(await Bun.file(join(shop, "ran")).exists()).toBe(false);
  symlinkSync(join(shop, "kept"), join(shop, "door"));
  await expect(changes(join(shop, "door"), "files", new Files([shop]))).rejects.toMatchObject({ code: "secret" });
  await expect(changes("/", "files", files)).rejects.toMatchObject({ code: "no_repository" });
});

it("says that there is no git, and not that a file is missing", async () => {
  const run = Bun.spawnSync([process.execPath, "-e", `const [{ changes }, { Files }] = await Promise.all([import(${JSON.stringify(join(import.meta.dir, "changes.ts"))}), import(${JSON.stringify(join(import.meta.dir, "files.ts"))})]);
    console.log(await changes(${JSON.stringify(shop)}, "files", new Files([])).catch(({ code }) => code));`], { env: { ...process.env, PATH: join(shop, "nothing") }, stdout: "pipe", stderr: "pipe" });
  expect(run.stdout.toString().trim()).toBe("git_unavailable");
});
