import { afterAll, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, promises, rmSync, utimesSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Named } from "./named.ts";

// not under /tmp: it is a memory disk on the PCs where this runs
const home = mkdtempSync(join(homedir(), ".next-named-"));
afterAll(() => rmSync(home, { recursive: true }));
const write = (...names: string[]): void => { for (const name of names) { mkdirSync(dirname(join(home, name)), { recursive: true }); writeFileSync(join(home, name), ""); } };

it("finds the files somebody means, in a repository without what it ignores, and in any other folder too", async () => {
  write("shop/src/orders.ts", "shop/src/orders.test.ts", "shop/docs/how to order.md", "shop/node_modules/orders/index.js", "shop/.gitignore", "shop/사과.txt".normalize("NFD"));
  writeFileSync(join(home, "shop/.gitignore"), "node_modules\n");
  const folder = join(home, "shop"), plain = new Named();
  // a plain folder leaves out what nobody wrote by hand
  expect(await plain.find(folder, "orders")).toEqual(["src/orders.ts", "src/orders.test.ts"]);
  expect(Bun.spawnSync(["git", "-C", folder, "init", "-q"]).exitCode).toBe(0);
  const named = new Named();
  expect(await named.find(folder, "ORDERS.ts")).toEqual(["src/orders.ts", "src/orders.test.ts"]);
  // one that Git still knows and nobody has any more
  expect(Bun.spawnSync(["git", "-C", folder, "add", "src"]).exitCode).toBe(0);
  rmSync(join(folder, "src/orders.test.ts"));
  expect(await new Named().find(folder, "orders")).toEqual(["src/orders.ts"]);
  write("shop/src/orders.test.ts");
  expect(await named.find(folder, "srcord")).toEqual(["src/orders.ts", "src/orders.test.ts"]);
  expect((await named.find(folder, "사과")).map((name) => name.normalize("NFC"))).toEqual(["사과.txt"]);
  // another repository inside is no file, and what is closed is not told
  expect(Bun.spawnSync(["git", "init", "-q", join(folder, "nested")]).exitCode).toBe(0);
  expect(await new Named([join(folder, "docs")]).find(folder, "e")).not.toContainEqual(expect.stringMatching(/^(?:nested|docs)/));
  write("shop/..config/keys.txt");
  expect(await new Named([join(folder, "..config")]).find(folder, "keys")).toEqual([]);
  expect(await named.find(folder, "")).toEqual([]);
  expect(await named.find(folder, "nothing like it")).toEqual([]);
  expect(await named.find(join(home, "gone"), "a")).toEqual([]);
  // of a folder that Git ignores, what is in it
  expect(await named.find(join(folder, "node_modules"), "index")).toEqual(["orders/index.js"]);
  expect([await named.find(folder, "ignore"), await named.find(folder, "ignore", { plain: true }), await named.find(folder, "orders", { most: 1 })]).toEqual([[".gitignore"], [], ["src/orders.ts"]]);
  // where keys are nobody looks, and a new file is found once the old list is forgotten
  write(".ssh/id_rsa", "shop/next.md");
  expect([await plain.find(home, "id_rsa"), await named.find(folder, "next.md")]).toEqual([[], []]);
  named.forget();
  expect(await named.find(folder, "next.md")).toEqual(["next.md"]);
  // the one that was written last is the first
  utimesSync(join(folder, "docs/how to order.md"), 1_000, 1_000);
  utimesSync(join(folder, "next.md"), 2_000, 2_000);
  expect(await named.documents(folder, true)).toEqual({ files: ["next.md", "docs/how to order.md"], more: false, changed: [2_000_000, 1_000_000] });
  // a disk that never answers for one keeps nobody waiting: that one comes last, without a time
  const real = promises.stat, stuck = spyOn(promises, "stat").mockImplementation(((path: string) => path.endsWith("next.md") ? new Promise(() => {}) : real(path)) as typeof promises.stat);
  const late = { files: ["docs/how to order.md", "next.md"], more: false, changed: [1_000_000] };
  expect(await named.documents(folder, true)).toEqual(late);
  // it is not asked for that one again and again meanwhile
  expect(await named.documents(folder, true)).toEqual(late);
  expect(stuck.mock.calls.filter(([path]) => String(path).endsWith("next.md"))).toHaveLength(1);
  stuck.mockRestore();
  // and one that a disk cannot tell of is there all the same
  const failing = new Named(), fails = spyOn(promises, "stat").mockImplementation(((path: string) => path.endsWith("next.md") ? Promise.reject(Object.assign(new Error("the disk"), { code: "EIO" })) : real(path)) as typeof promises.stat);
  expect(await failing.documents(folder, true)).toEqual(late);
  fails.mockRestore();
  // whoever looks for a document is told that not all of them were looked at
  write(...Array.from({ length: 1_000 }, (_, i) => `shop/many/${i}.md`));
  named.forget();
  expect(await named.documents(folder, true)).toMatchObject({ files: { length: 1_000 }, more: true });
});

it("finds a file by the end of its path, whole names only, also one that Git ignores and one a Mac has named", async () => {
  write("app/web/src/pay.ts", "app/api/src/pay.ts", "app/api/src/prepay.ts", "app/web/shots/first run.png", "app/web/shots/결과.png".normalize("NFD"), "app/closed/pay.ts", "app/build/pay.apk", "app/second/other.ts");
  const folder = join(home, "app"), named = new Named([join(folder, "closed")]), files = (end: string): Promise<string[]> => named.ending(folder, end);
  writeFileSync(join(folder, ".gitignore"), "shots\nbuild\nnode_modules\n.trees\n");
  // packages and a second worktree have the same names once more, another repository has files of its own
  write("app/node_modules/x/src/pay.ts", "app/.trees/one/src/pay.ts");
  writeFileSync(join(folder, ".trees/one/.git"), "gitdir: /somewhere/.git/worktrees/one\n");
  for (const at of [folder, join(folder, "second")]) expect(Bun.spawnSync(["git", "-C", at, "init", "-q"]).exitCode).toBe(0);
  expect(await Promise.all(["pay.ts", "src/pay.ts", "api/src/pay.ts", "ay.ts", "PAY.ts", "first run.png", "pay.apk", "other.ts"].map(files)))
    .toEqual([["api/src/pay.ts", "web/src/pay.ts"], ["api/src/pay.ts", "web/src/pay.ts"], ["api/src/pay.ts"], [], [], ["web/shots/first run.png"], ["build/pay.apk"], ["second/other.ts"]]);
  expect(await files("결과.png")).toEqual(["web/shots/결과.png".normalize("NFD")]);
  // a folder by its slash, each once however many files are in it
  expect(await Promise.all(["src/", "web/src/", "rc/", "SRC/", "web/shots/", "pay.ts/", "x/"].map(files))).toEqual([["api/src/", "web/src/"], ["web/src/"], [], [], ["web/shots/"], [], []]);
  // in a folder that holds nothing but worktrees they are what is meant
  expect(await named.ending(join(folder, ".trees"), "pay.ts")).toEqual(["one/src/pay.ts"]);
  // behind @ only what is somebody's own is offered, as before
  expect(await named.find(folder, "first run")).toEqual([]);
  // the names of one chat have one list, and a while later there is a new one for what was made and moved meanwhile
  write("app/web/shots/second.png", "app/lib/prepay.ts");
  rmSync(join(folder, "api/src/prepay.ts"));
  expect(await files("second.png")).toEqual([]);
  await Bun.sleep(1_100);
  expect([await files("second.png"), await files("prepay.ts")]).toEqual([["web/shots/second.png"], ["lib/prepay.ts"]]);
});

it("tells one file once whose letters Git writes as one and the disk takes apart, as on a Mac", async () => {
  const folder = join(home, "mac"), whole = promises.readdir, read = spyOn(promises, "readdir");
  write("mac/요약.md".normalize("NFC"));
  expect(Bun.spawnSync(["git", "-C", folder, "init", "-q"]).exitCode).toBe(0);
  read.mockImplementation((async (path: string, how: object) => (await (whole as unknown as (path: string, how: object) => Promise<{ name: string }[]>)(path, how)).map((entry) => Object.assign(entry, { name: entry.name.normalize("NFD") }))) as unknown as typeof promises.readdir);
  try { expect(await new Named().ending(folder, "요약.md")).toEqual(["요약.md".normalize("NFC")]); } finally { read.mockRestore(); }
});

it("waits for no disk that hangs, and holds up one thread there for all who ask", async () => {
  const whole = promises.readdir, read = spyOn(promises, "readdir"), stuck = join(home, "slow", "z-stuck/");
  read.mockImplementation(((path: string, how: object) => path === stuck ? new Promise(() => {}) : (whole as (path: string, how: object) => unknown)(path, how)) as typeof promises.readdir);
  write("slow/a.md", "slow/z-stuck/b.md");
  try {
    for (let n = 0; n < 2; n++) expect(await new Named().ending(join(home, "slow"), "a.md")).toEqual(["a.md"]);
    expect(read.mock.calls.filter(([path]) => path === stuck)).toHaveLength(1);
  } finally { read.mockRestore(); }
}, 20_000);
