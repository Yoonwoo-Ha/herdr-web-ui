import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "bun:test";
import { COLLIE, CollieAbout } from "../protocol/v1.ts";
import { CollieList } from "./collie-list.ts";

const made: string[] = [];
afterEach(() => { for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true }); });
const there = () => { const folder = mkdtempSync(join(tmpdir(), "collies-")), path = join(folder, "collies.json"); made.push(folder); return { folder, path, list: new CollieList(path) }; };
const shop = { name: "Shop", about: "Orders and refunds", face: "tan", request: "shop" };

it("knows after a restart which there are, what each is called and how far it came", () => {
  const { path, list } = there(), tried: string[] = [];
  const one = list.add(shop, (id) => tried.push(id) > 1), two = list.add({ ...shop, name: "Blog", request: "blog" }, () => true);
  expect(list.add(shop, () => true)).toEqual(one);
  list.turn(one.id, "there");
  list.turn(two.id, "away");
  list.change(one.id, { ...shop, name: "Shop two" });
  list.change(COLLIE, { ...shop, name: "Bori" });
  // one that did not go is taken back, and with it no other
  for (const id of [one.id, COLLIE]) list.change(id, { ...shop, name: "Taken back", agent: "codex" })();
  const next = new CollieList(path);
  expect(next.others).toMatchObject([{ id: tried[1]!, name: "Shop two", state: "there" }, { id: two.id, name: "Blog", state: "away" }]);
  expect([tried.length, tried[0] === one.id, next.about(COLLIE)?.name, next.about(one.id)?.agent, next.about(COLLIE)?.agent]).toEqual([2, false, "Bori", undefined, undefined]);
});

it.each([["no JSON", "{"], ["another shape", JSON.stringify({ others: [{ id: "../x" }] })], ["one id twice", JSON.stringify({ others: [1, 2].map((at) => ({ ...shop, id: "collie-0a0a0a0a", at, state: "there", request: `${at}` })) })]])("writes nothing over a list that it cannot read: %s", (_, text) => {
  const { path } = there();
  writeFileSync(path, text);
  const list = new CollieList(path);
  expect([list.isWhole, list.others.length]).toEqual([false, 0]);
  expect(() => list.add(shop, () => true)).toThrow();
  expect(() => list.change(COLLIE, shop)).toThrow();
  expect(readFileSync(path, "utf8")).toBe(text);
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("is as it was where nothing can be written", () => {
  const { folder, list } = there(), one = list.add(shop, () => true);
  chmodSync(folder, 0o500);
  try {
    expect(() => list.turn(one.id, "there")).toThrow();
    expect(() => list.add({ ...shop, request: "blog" }, () => true)).toThrow();
  } finally { chmodSync(folder, 0o700); }
  expect(list.others).toEqual([one]);
});

it("takes a name of one line, and a face by its word alone", () => {
  expect([shop, { ...shop, name: " " }, { ...shop, name: "a\nb" }, { ...shop, name: "x".repeat(41) }, { ...shop, about: "x".repeat(501) }, { ...shop, face: "../tan" }].map((about) => CollieAbout.safeParse(about).success)).toEqual([true, false, false, false, false, false]);
});
