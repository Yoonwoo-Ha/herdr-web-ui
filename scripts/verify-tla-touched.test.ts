import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { changedSince, modelReads, touchedModels } from "./verify-tla-touched.ts";
import { loadTsModels } from "./verify-tla-models.ts";

const write = (root: string, files: Readonly<Record<string, string>>): void => {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, dirname(file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
};

const MODELS = [
  { name: "one", file: "formal/one.tla.ts", data: "formal/one.model.json" },
  { name: "two", file: "formal/two.tla.ts", data: "formal/two.model.json" },
] as const;
const TREE = {
  "formal/one.tla.ts": 'import { one } from "../app/one.ts";\nimport type { Kind } from "../app/kinds.ts";\n// moved here from "../app/gone.ts"\nexport const act = (kind: Kind): void => { one(kind); };\n',
  "formal/two.tla.ts": 'import { two } from "../app/two.ts";\nexport const act = (): void => { two(); };\n',
  "app/one.ts": 'import type { Big } from "./big.ts";\nimport { shared } from "./shared.ts";\nexport const one = (value: Big | string): void => { shared(value); };\n',
  "app/two.ts": 'import { join } from "node:path";\nexport const two = (): string => join("a");\n',
  "app/shared.ts": "export const shared = (_: unknown): void => {};\n",
  "app/kinds.ts": 'export type Kind = "a" | "b";\n',
  "app/big.ts": "export type Big = number;\n",
};

describe("the models a pull request needs", () => {
  it("finds what every model reads, its target among it", () => {
    for (const { file, target } of loadTsModels()) {
      const reads = modelReads(file);
      expect(reads, `${file} imports a workspace by name or a missing file, so every pull request runs it`).not.toBeNull();
      expect([...reads!]).toContain(target);
    }
  });

  it("runs a model for its own file, for one it runs, however deep, and for one it takes an action's values from", () => withTempDir("tla-touched-", (root) => {
    write(root, TREE);
    const names = (...changed: string[]): string[] => touchedModels(MODELS, changed, root).models.map(({ name }) => name);
    expect(names("formal/one.tla.ts")).toEqual(["one"]);
    expect(names("formal/two.model.json")).toEqual(["two"]);
    expect(names("app/one.ts")).toEqual(["one"]);
    expect(names("app/shared.ts")).toEqual(["one"]);
    expect(names("app/kinds.ts")).toEqual(["one"]);
    expect(names("app/two.ts", "app/shared.ts")).toEqual(["one", "two"]);
    expect(names("app/big.ts", "app/gone.ts", "README.md", "packages/api/tsconfig.bun.json")).toEqual([]);
  }));

  it("runs every model where no file changed, or one that may change them all", () => withTempDir("tla-touched-", (root) => {
    write(root, TREE);
    expect(touchedModels(MODELS, [], root)).toEqual({ models: MODELS, why: "no file changed, so every model runs" });
    for (const shared of ["formal/bounds.ts", "formal/three.tla.ts", "formal/three.model.json", "scripts/verify-tla.ts", "scripts/verify-tla-models.ts", "scripts/verify-tla-ts-worker.mjs", ".claude/tla-tools/bun.lock",
      "bun.lock", "bunfig.toml", "package.json", "apps/web/package.json", "patches/one@1.0.0.patch", "tsconfig.json", "packages/mux/tsconfig.bun.json"]) {
      expect(touchedModels(MODELS, ["README.md", shared], root)).toEqual({ models: MODELS, why: `${shared} changed, so every model runs` });
    }
    expect(touchedModels(MODELS, ["bun.lock"], root).models).toEqual(MODELS);
  }));

  it("says that no model ran where none reads a changed file", () => withTempDir("tla-touched-", (root) => {
    write(root, TREE);
    expect(touchedModels(MODELS, ["README.md"], root)).toEqual({ models: [], why: "no model reads a changed file, so none of the 2 ran" });
  }));

  it("runs a slow model for a file it reads, but not beside every other model", () => withTempDir("tla-touched-", (root) => {
    write(root, TREE);
    const [one, two] = [MODELS[0], { ...MODELS[1], slow: true as const }];
    const run = (changed: readonly string[]) => touchedModels([one, two], changed, root);
    for (const own of ["app/two.ts", "formal/two.tla.ts", "formal/two.model.json"]) expect(run([own]).models).toEqual([two]);
    expect(run(["app/one.ts"]).models).toEqual([one]);
    for (const changed of [[], ["bun.lock"], ["formal/bounds.ts", "app/two.ts"]]) expect(run(changed).models).toEqual([one]);
    expect(run(["bun.lock"]).why).toBe("bun.lock changed, so every model but the slow ones runs");
  }));

  it("needs no file for an installed package, which bun.lock decides", () => withTempDir("tla-touched-", (root) => {
    write(root, { ...TREE, "app/two.ts": 'import { sha256 } from "@noble/hashes/sha2.js";\nexport const two = (): unknown => sha256;\n' });
    expect(modelReads("formal/two.tla.ts", root)).toEqual(new Set(["formal/two.tla.ts", "app/two.ts"]));
  }));

  it("always runs a model whose imports lead out of its sight", () => withTempDir("tla-touched-", (root) => {
    for (const lost of ['import { z } from "@ovis/protocol";', 'import { z } from "./gone.ts";', 'import z from "./table.json";']) {
      write(root, { ...TREE, "app/table.json": "{}", "app/two.ts": `${lost}\nexport const two = (): unknown => z;\n` });
      expect(modelReads("formal/two.tla.ts", root)).toBeNull();
      expect(touchedModels(MODELS, ["README.md"], root).models.map(({ name }) => name)).toEqual(["two"]);
    }
  }));

  it("lists changed, added, deleted and both names of moved files, and throws where git cannot tell", () => withTempDir("tla-touched-", (root) => {
    const git = (...args: string[]): string => {
      const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: root, encoding: "utf8" });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim();
    };
    git("init", "-q");
    write(root, TREE);
    git("add", "."); git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    expect(changedSince(base, root)).toEqual([]);
    renameSync(join(root, "app/two.ts"), join(root, "app/moved.ts"));
    rmSync(join(root, "app/big.ts"));
    git("add", "-A"); git("commit", "-qm", "change");
    write(root, { "app/one.ts": "export {};\n", "app/new file.ts": "export {};\n" });
    expect(changedSince(base, root)!.sort()).toEqual(["app/big.ts", "app/moved.ts", "app/new file.ts", "app/one.ts", "app/two.ts"]);
    for (const unknown of ["f".repeat(40), "no-such-branch", "--output=x"]) expect(() => changedSince(unknown, root)).toThrow(`git cannot tell what changed since ${unknown} (fatal: `);
    expect(() => changedSince(base, join(root, "gone"))).toThrow(`git cannot tell what changed since ${base} (`);
  }));
});
