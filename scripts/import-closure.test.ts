import { expect, it } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { importClosure } from "./import-closure.ts";

it("past an import it cannot follow, still follows the file's other imports, and says the set is not whole", () => withTempDir("import-closure-", (root) => {
  mkdirSync(join(root, "scripts"));
  writeFileSync(join(root, "scripts", "entry.ts"), 'import "./helper.ts";\nconst name = "late";\nawait import(`./${name}.ts`);\n');
  writeFileSync(join(root, "scripts", "helper.ts"), 'import "./deeper.ts";\n');
  writeFileSync(join(root, "scripts", "deeper.ts"), "");
  const { files, unresolved } = importClosure(root, "scripts/entry.ts");
  expect([...files].sort()).toEqual(["scripts/deeper.ts", "scripts/entry.ts", "scripts/helper.ts"]);
  expect(unresolved).toBe(true);
}));
