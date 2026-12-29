import { afterEach, expect, it } from "bun:test";
import { appendFileSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isAt, look } from "./collie-looks.ts";

const made: string[] = [];
afterEach(() => { for (const one of made.splice(0)) rmSync(one, { recursive: true, force: true }); });
function there() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "looks-"))), at = (...names: string[]): string => join(root, ...names);
  made.push(root);
  for (const folder of ["shop/pages", "shop/.ssh", "shop/node_modules/a", "other"]) mkdirSync(at(folder), { recursive: true });
  for (const [name, text] of [["shop/menu.md", "Soup\nHerbs of spring\nRice\n"], ["shop/pages/index.html", "<h1>Herbs of spring</h1>"], ["shop/.env", "KEY=Herbs of spring"], ["shop/.ssh/id_rsa", "Herbs of spring"], ["shop/node_modules/a/x.md", "Herbs of spring"], ["shop/bytes", "Herbs of spring\0"], ["other/MEMORY.md", "Herbs of spring"]] as const) writeFileSync(at(name), text);
  return { at, does: (tool: string, input: object) => look(tool, input, () => [at("other")]) };
}

it("reads a file, a part of it, and what is in a folder", async () => {
  const { at, does } = there();
  expect(await does("read", { path: at("shop/menu.md") })).toBe("1\tSoup\n2\tHerbs of spring\n3\tRice");
  expect(await does("read", { path: at("shop/menu.md"), from: 2, lines: 1 })).toBe("2\tHerbs of spring\n(3 lines in all)");
  expect(await does("list", { path: at("shop/pages") })).toBe("index.html");
  // what is closed is not even named
  expect((await does("list", { path: at("shop") })).split("\n")).toEqual(["bytes", "menu.md", "node_modules/", "pages/"]);
  expect(await does("list", { path: at() })).toBe("shop/");
  for (const [tool, input] of [["write", { path: at("shop/menu.md") }], ["read", {}], ["read", { path: at("shop/menu.md"), lines: 0 }], ["toString", {}]] as const) await expect(does(tool, input)).rejects.toThrow("no such tool");
});

it.skipIf(process.platform === "win32")("opens no place of keys and none that is closed, by its name, by a link or by a second name, and says the same of one that is not there", async () => {
  const { at, does } = there();
  symlinkSync(at("shop/.env"), at("shop/harmless.txt"));
  symlinkSync(at("other"), at("shop/friend"));
  linkSync(at("other/MEMORY.md"), at("shop/second.md"));
  const said = async (tool: string, path: string): Promise<string> => does(tool, { path }).then(() => "opened", (error: Error) => error.message);
  const none = await said("read", at("shop/none.md"));
  for (const name of ["shop/.env", "shop/harmless.txt", "shop/.ssh/id_rsa", "other/MEMORY.md", "shop/friend/MEMORY.md", "shop/pages/../../other/MEMORY.md", "shop/second.md", "shop/pages"]) expect([name, await said("read", at(name))]).toEqual([name, none]);
  for (const name of ["shop/.ssh", "other", "shop/friend"]) expect([name, await said("list", at(name))]).toEqual([name, await said("list", at("none"))]);
  expect(await said("read", "shop/menu.md")).toBe(none);
  expect(await said("read", "/proc/self/environ")).toBe(none);
});

it.skipIf(process.platform === "win32")("judges what it has opened and not only the name, and reads no more of a file than it had then", async () => {
  const { at } = there(), closed = (): string[] => [at("other")];
  // for a moment another folder stood there
  for (const [name, inOther] of [["shop/pages/MEMORY.md", "MEMORY.md"], ["shop/pages", ""]] as const) {
    if (inOther) writeFileSync(at(name), "mine");
    const own = await open(at(name)), theirs = await open(at("other", inOther));
    try { expect([await isAt(own, at(name), closed), await isAt(theirs, at(name), closed)]).toEqual([true, false]); } finally { await own.close(); await theirs.close(); }
  }
  let judged = 0;
  const grows = (): string[] => { if ((judged += 1) === 2) appendFileSync(at("shop/menu.md"), "Grown\n"); return closed(); };
  expect(await look("read", { path: at("shop/menu.md") }, grows)).toBe("1\tSoup\n2\tHerbs of spring\n3\tRice");
});

it("finds words as they are written, in the files that are called so, and nothing where it may not look", async () => {
  const { at, does } = there();
  const lines = (await does("search", { path: at(), words: "Herbs of spring" })).split("\n").sort();
  expect(lines).toEqual([`${at("shop/menu.md")}:2: Herbs of spring`, `${at("shop/pages/index.html")}:1: <h1>Herbs of spring</h1>`]);
  expect(await does("search", { path: at("shop"), words: "Herbs", files: "*.html" })).toBe(`${at("shop/pages/index.html")}:1: <h1>Herbs of spring</h1>`);
  expect(await does("search", { path: at("shop"), words: "H.rbs" })).toBe("Nothing was found.");
});
