import { expect, it } from "bun:test";
import { join } from "node:path";
import { partOf, waysOf } from "./all.ts";

const workflow = Bun.YAML.parse(await Bun.file(join(import.meta.dirname, "../../.github/workflows/next-ways.yml")).text()) as { jobs: { ways: { strategy: { matrix: { include: { browser: string; part: string }[] } } } } };

it.each(["chromium", "webkit"] as const)("the parts that CI walks on %s are all its ways, and none twice, whatever order each machine has them in", (engine) => {
  const ways = waysOf(engine), all = ways.map(({ name }) => name);
  const parts = workflow.jobs.ways.strategy.matrix.include.filter(({ browser }) => browser === engine).map(({ part }, i) => partOf(i % 2 === 0 ? ways : ways.toReversed(), part).map(({ name }) => name));
  expect(all).not.toBeEmpty();
  expect(new Set(all).size).toBe(all.length);
  expect(parts.flat().sort()).toEqual(all.sort());
  expect(Math.max(...parts.map(({ length }) => length)) - Math.min(...parts.map(({ length }) => length))).toBeLessThanOrEqual(1);
});

it("knows each file of ways", async () => {
  const all = await Bun.file(join(import.meta.dirname, "all.ts")).text(), files = [...new Bun.Glob("ways*.ts").scanSync(import.meta.dirname)];
  expect(files.filter((file) => !new RegExp(`^import \\{ [A-Z_]+ \\} from "\\./${file}";$`, "m").test(all))).toEqual([]);
});

it("divides what is asked for by name, too, and takes no part that there is not", () => {
  const all = waysOf("webkit", ["key"]);
  expect([...waysOf("webkit", ["key"], "1/2"), ...waysOf("webkit", ["key"], "2/2")]).toHaveLength(all.length);
  for (const none of ["", "0/2", "3/2", "1", "1/0", "a/b"]) expect(() => waysOf("webkit", [], none)).toThrow("OVIS_WAYS_PART");
});
