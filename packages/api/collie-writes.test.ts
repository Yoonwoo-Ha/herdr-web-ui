import { afterEach, expect, it } from "bun:test";
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writes } from "./collie-writes.ts";

const made: string[] = [];
afterEach(() => { for (const one of made.splice(0)) rmSync(one, { recursive: true, force: true }); });
const there = () => { const root = realpathSync(mkdtempSync(join(tmpdir(), "writes-"))); made.push(root); mkdirSync(join(root, "shop")); return (...names: string[]): string => join(root, "shop", ...names); };

it.skipIf(process.platform === "win32")("writes a file whole and leaves it what others may do with it, and nothing beside it", () => {
  const at = there(), menu = at("menu.sh");
  writes("Write", { file_path: menu, content: "Soup\n" });
  chmodSync(menu, 0o750);
  writes("Write", { file_path: menu, content: "Rice\nRice\n" });
  expect([readFileSync(menu, "utf8"), statSync(menu).mode & 0o777, readdirSync(at())]).toEqual(["Rice\nRice\n", 0o750, ["menu.sh"]]);
  expect(() => writes("Edit", { file_path: menu, old_string: "Rice", new_string: "$& Soup" })).toThrow("more than once");
  expect(() => writes("Edit", { file_path: menu, old_string: "Fish", new_string: "Soup" })).toThrow("not in this file");
  expect(() => writes("Edit", { file_path: menu, old_string: "e", new_string: "x".repeat(10_000_001), replace_all: true })).toThrow("too large");
  writes("Edit", { file_path: menu, old_string: "Rice", new_string: "$& Soup", replace_all: true });
  expect(readFileSync(menu, "utf8")).toBe("$& Soup\n$& Soup\n");
  // nor does either leave more there than may be changed again
  for (const [tool, input] of [["Write", { content: "x".repeat(20_000_001) }], ["Edit", { old_string: "$& Soup\n$&", new_string: "x".repeat(20_000_000) }]] as const) expect(() => writes(tool, { file_path: menu, ...input })).toThrow("too large");
  expect(readFileSync(menu, "utf8")).toBe("$& Soup\n$& Soup\n");
  truncateSync(menu, 20_000_001);
  expect(() => writes("Edit", { file_path: menu, old_string: "Soup", new_string: "Rice" })).toThrow("too large");
});

it.skipIf(process.platform === "win32")("writes to the place that stood on the card alone: through no link, to no second name, and into nothing that is no text", () => {
  const at = there();
  writeFileSync(at("menu"), "Soup");
  symlinkSync(at("menu"), at("link"));
  symlinkSync(at(), at("..", "way"));
  linkSync(at("menu"), at("second"));
  writeFileSync(at("bytes"), Buffer.from([0x61, 0xff]));
  for (const path of [at("link"), at("..", "way", "new"), at("second"), at(), at("none", "new"), "menu", `${at()}/../shop/new`]) expect(() => writes("Write", { file_path: path, content: "x" })).toThrow();
  for (const path of [at("bytes"), at("none")]) expect(() => writes("Edit", { file_path: path, old_string: "a", new_string: "b" })).toThrow();
  expect([readFileSync(at("menu"), "utf8"), readdirSync(at()).sort()]).toEqual(["Soup", ["bytes", "link", "menu", "second"]]);
});
