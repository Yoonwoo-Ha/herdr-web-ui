import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNext } from "./index.ts";
import type { Reading, Runtime } from "./runtime.ts";
import { installed } from "./work.ts";

/** A clone whose forge has pull request 42, in a workspace that was opened a moment ago. */
function opened() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "opened-"))), shop = join(root, "shop");
  const git = (folder: string, ...args: string[]): string => {
    const { exitCode, stdout, stderr } = Bun.spawnSync(["git", "-C", join(root, folder), "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
    if (exitCode !== 0) throw new Error(String(stderr));
    return String(stdout).trim();
  };
  mkdirSync(join(root, "forge"));
  git("forge", "init", "-q", "-b", "main");
  git("forge", "commit", "-q", "--allow-empty", "-m", "one");
  git("forge", "clone", "-q", ".", "../shop");
  git("forge", "commit", "-q", "--allow-empty", "-m", "theirs");
  git("forge", "update-ref", "refs/pull/42/head", "HEAD");
  const reading = (folder: string | null): Reading => ({
    version: "1", marks: new Map(), tabs: [],
    workspaces: folder === null ? [] : [{ kind: "workspace", id: "w1", name: "shop", tabs: [], panes: ["w1:p1"], ...folder && { folder } }],
    panes: folder === null ? [] : [{ kind: "pane", id: "w1:p1", agent: null, status: "idle", folder, given: null, titled: null, terminal: "" }],
  });
  const done: object[] = [], now = { shows: reading(null), waits: Promise.resolve() };
  let reads = 0;
  const next = createNext({ kind: "herdr", read: async () => { await now.waits; reads += 1; return now.shows; }, change: async (change: object) => { done.push(change); return "w9:p1"; } } as unknown as Runtime);
  const change = async (body: object, until?: (stop: () => void) => () => void): Promise<{ status: number; pane?: string; error?: { message: string } }> => {
    const answer = (await next.fetch(new Request("http://pc/v1/layout", { method: "POST", body: JSON.stringify(body) }), until))!;
    return { status: answer.status, ...await answer.json() as object };
  };
  /** The list has read what is shown now. */
  const isRead = async (): Promise<void> => { const before = reads; await change({ do: "name_workspace", workspace: "w1", name: "shop" }); while (reads === before) await Bun.sleep(5); done.length = 0; };
  return { shop, git, reading, now, done, change, isRead, async [Symbol.asyncDispose]() { await next.stop(); rmSync(root, { recursive: true, force: true }); } };
}
const TREE = { do: "new_worktree", workspace: "w1", branch: "fix/cart", base: "refs/pull/42/head" }, TAB = { do: "new_tab", workspace: "w1", base: "refs/pull/42/head" };

for (const [what, folder] of [["that the list does not have yet", null], ["whose folder the list does not know yet", ""]] as const) {
  it(`begins a worktree at a pull request in a workspace ${what}`, async () => {
    await using here = opened();
    const { shop, git, reading, now, done, change, isRead } = here;
    now.shows = reading(folder);
    await isRead();
    now.shows = reading(shop);
    expect(await change(TREE)).toEqual({ status: 200, pane: "w9:p1" });
    expect(done).toEqual([{ ...TREE, base: git("forge", "rev-parse", "HEAD") }]);
  });

  it(`looks whether a workspace ${what} is of the pull request before it opens a tab there`, async () => {
    await using here = opened();
    const { shop, git, reading, now, done, change, isRead } = here;
    now.shows = reading(folder);
    await isRead();
    git("shop", "commit", "-q", "--allow-empty", "-m", "of something else");
    now.shows = reading(shop);
    expect(await change(TAB)).toMatchObject({ status: 409, error: { message: "There is already another branch called main here" } });
    expect(done).toEqual([]);
  });
}

it("begins a worktree only of a repository that is inside the folder of the workspace, also at a pull request", async () => {
  await using here = opened();
  const { shop, git, reading, now, done, change, isRead } = here, root = join(shop, "..");
  now.shows = reading(root);
  await isRead();
  expect(await change({ ...TREE, repository: shop })).toEqual({ status: 200, pane: "w9:p1" });
  expect(done).toEqual([{ ...TREE, repository: shop, base: git("forge", "rev-parse", "HEAD") }]);
  for (const repository of [tmpdir(), join(shop, "../gone"), root]) for (const wanted of [{ ...TREE, repository }, { do: "open_worktree", workspace: "w1", path: shop, repository }]) expect(await change(wanted)).toMatchObject({ status: 409, error: { message: expect.stringContaining("is no Git repository of this workspace") } });
  expect(done.length).toBe(1);
  // a workspace that is in a repository itself has none to choose from
  git("shop", "init", "-q", "inner");
  now.shows = reading(shop);
  await isRead();
  expect(await change({ ...TREE, repository: join(shop, "inner") })).toMatchObject({ status: 409 });
  expect(done).toEqual([]);
});

it("names the terminal that stands open where the agent could not be started in it, and none where nothing was opened", async () => {
  const bin = realpathSync(mkdtempSync(join(tmpdir(), "agents-"))), path = process.env["PATH"], done: string[] = [];
  writeFileSync(join(bin, "claude"), "#!/bin/sh\n", { mode: 0o755 });
  process.env["PATH"] = `${bin}:${path}`;
  // its shell went elsewhere by itself, which is no place to start an agent in
  const runtime = { kind: "herdr", read: async () => ({ version: "1", marks: new Map(), tabs: [], workspaces: [], panes: [] }), change: async (change: { do: string }) => { done.push(change.do); return "w9:p1"; },
    screen: async () => "$ ", running: async () => ({ folder: tmpdir(), session: null, processes: [{ pid: process.pid, argv: ["-zsh"] }] }) } as unknown as Runtime;
  const next = createNext(runtime);
  try {
    await installed(runtime, true);
    const change = async (body: object): Promise<unknown> => { const answer = (await next.fetch(new Request("http://pc/v1/layout", { method: "POST", body: JSON.stringify(body) })))!; return { status: answer.status, ...await answer.json() as object }; };
    expect(await change({ do: "new_workspace", folder: bin, start: { agent: "claude" } })).toMatchObject({ status: 409, error: { message: expect.stringContaining("nothing was started in it"), pane: "w9:p1" } });
    expect(done).toEqual(["new_workspace"]);
    expect(await change({ do: "new_workspace", folder: join(bin, "nowhere"), start: { agent: "claude" } })).toEqual({ status: 409, error: { code: "not_done", message: `There is no folder ${join(bin, "nowhere")}` } });
  } finally {
    process.env["PATH"] = path;
    await next.stop();
    rmSync(bin, { recursive: true, force: true });
  }
});

it("begins nothing at a pull request where no folder is known, and says so", async () => {
  await using here = opened();
  const { reading, now, done, change } = here;
  for (const folder of [null, ""]) {
    now.shows = reading(folder);
    for (const wanted of [TREE, TAB]) expect(await change(wanted)).toMatchObject({ status: 409, error: { message: "Ovis does not know the folder of this workspace yet. Start again in a moment" } });
  }
  expect(done).toEqual([]);
});

it("does not wait for a folder where the base is a branch, a tag or a commit", async () => {
  await using here = opened();
  const { now, done, change } = here;
  now.waits = new Promise(() => {});
  for (const base of ["main", "v1.2", "279132c"]) for (const wanted of [TREE, TAB]) expect((await change({ ...wanted, base })).status).toBe(200);
  const { base: _, ...tab } = TAB;
  expect(done).toEqual(["main", "v1.2", "279132c"].flatMap((base) => [{ ...TREE, base }, tab]));
});

it("begins nothing for whom lost their access while the folder was looked for, and nobody else waits for that", async () => {
  await using here = opened();
  const { shop, reading, now, done, change } = here, { promise, resolve } = Promise.withResolvers<void>();
  now.waits = promise;
  let stop = (): void => {};
  const wanted = change(TREE, (stops) => { stop = stops; return () => {}; }), name = { do: "name_workspace", workspace: "w2", name: "other" };
  expect((await change(name)).status).toBe(200);
  stop();
  now.shows = reading(shop);
  resolve();
  expect((await wanted).status).not.toBe(200);
  expect(done).toEqual([name]);
});
