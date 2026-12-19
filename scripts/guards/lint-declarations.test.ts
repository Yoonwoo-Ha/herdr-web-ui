import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { repo } from "../source-scan.ts";
import { LintSetupError, gitAt, lint, lintCounts, lintReads, writeMoves } from "../ratchets/lint.ts";
import { LINT_CORRECTNESS } from "../ratchets/measure.ts";

describe("the project a type-aware lint reads a file in", () => {
  const read = (file: string): string => readFileSync(join(repo, file), "utf8");

  // Type-aware lint takes a file's project from the nearest tsconfig.json and its references alone: a file that config
  // excludes, and that only tsconfig.tools.json checks, would be checked outside the project's types.
  it("is tsconfig.json for every file the lint reads under the folders it includes: it excludes none of them", () => {
    const reads = lintReads(read("package.json"), read(".oxlintrc.json"));
    const { exclude = [] } = JSON.parse(read("tsconfig.json")) as { exclude?: string[] };
    expect(exclude.filter((entry) => !entry.includes("*") && reads(entry)), "Check these files with tsconfig.json instead of excluding them: type-aware lint finds no other project for them.").toEqual([]);
  });
});

describe("the project references a type-aware lint reads", () => {
  const LIMIT = 60_000;
  const options = { strict: true, target: "ES2022", module: "ESNext", moduleResolution: "bundler", allowImportingTsExtensions: true };
  /**
   * A checkout as a fresh clone has it, nothing built: src/ imports lib/, a composite project in tsconfig.build.json,
   * through tsconfig.json's reference with disableSourceOfProjectReferenceRedirect, as the repository's vendor boundary
   * is. `bun lint --type-aware` reads referenced projects directly from source without needing emitted .d.ts files, so
   * src/use.ts resolves `Value` cleanly with no .tsbuild/ present. Its scripts/typecheck.ts runs `bun check --no-script`
   * on the composite build and tsconfig.json, as the repository's does.
   */
  const fresh = (lib: string) => {
    const root = mkdtempSync(join(tmpdir(), "ovis-lint-declarations-"));
    const files = {
      "package.json": JSON.stringify({ scripts: { lint: "bun scripts/ratchets/lint.ts --type-aware src" } }),
      ".oxlintrc.json": JSON.stringify({ plugins: ["typescript"], categories: { correctness: "error" } }),
      [LINT_CORRECTNESS]: "{}",
      "tsconfig.json": JSON.stringify({ compilerOptions: { ...options, noEmit: true, disableSourceOfProjectReferenceRedirect: true }, include: ["src"], references: [{ path: "./lib" }] }),
      "tsconfig.build.json": JSON.stringify({ files: [], references: [{ path: "./lib" }] }),
      "lib/tsconfig.json": JSON.stringify({ compilerOptions: { ...options, composite: true, emitDeclarationOnly: true, rootDir: ".", outDir: "../.tsbuild/lib" }, include: ["*.ts"] }),
      "lib/value.ts": lib,
      "src/use.ts": 'import type { Value } from "../lib/value.ts";\nexport type Either = Value | string;\n',
      "scripts/typecheck.ts": [
        'for (const args of [["-b", "tsconfig.build.json"], ["-p", "tsconfig.json"]]) {',
        '  const run = Bun.spawnSync([process.execPath, "check", "--no-script", ...args], { stdout: "inherit", stderr: "inherit" });',
        "  if (run.exitCode !== 0) process.exit(run.exitCode ?? 1);",
        "}",
        "",
      ].join("\n"),
      ".gitignore": "node_modules\n.tsbuild\n",
    };
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    symlinkSync(join(repo, "node_modules"), join(root, "node_modules"), "dir");
    return root;
  };
  const inFresh = (check: (root: string) => void, lib = "export type Value = { n: number };\n") => () => {
    const root = fresh(lib);
    try {
      check(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  const built = (root: string) => existsSync(join(root, ".tsbuild", "lib", "value.d.ts"));
  /** The message of the LintSetupError `run` throws. */
  const setupError = (run: () => unknown): string => {
    let thrown: unknown;
    try {
      run();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(LintSetupError);
    return (thrown as Error).message;
  };
  /** A source that does not typecheck: it imports a module that is not there. */
  const unresolved = 'import type { Gone } from "./gone.ts";\nexport type Missing = Gone | string;\n';

  it("are resolved directly from source without building .d.ts files, leaving no false error-type diagnostics", inFresh((root) => {
    expect(built(root)).toBe(false);
    expect(lint(["--type-aware", "src"], root, () => ({}))).toEqual([]);
    expect(built(root)).toBe(false);
  }), LIMIT);

  it("are resolved cleanly by the tighten measure without building .d.ts files", inFresh((root) => {
    expect(built(root)).toBe(false);
    expect(lintCounts("correctness", root)).toEqual({});
    expect(built(root)).toBe(false);
  }), LIMIT);

  describe("and the typecheck a command that writes a record runs first", () => {
    it("refuses the tighten measure, in one line, when a referenced project fails typecheck", inFresh((root) => {
      const message = setupError(() => lintCounts("correctness", root));
      expect(message.split("\n")).toHaveLength(1);
      expect(message).toContain("scripts/typecheck.ts");
      expect(message).toMatch(/value\.ts\(2,14\): error TS2322:/);
    }, 'export type Value = { n: number };\nexport const broken: number = "text";\n'), LIMIT);

    it("refuses the tighten measure, in one line, when a file outside the composite build does not typecheck", inFresh((root) => {
      writeFileSync(join(root, "src", "broken.ts"), unresolved);
      const message = setupError(() => lintCounts("correctness", root));
      expect(message.split("\n")).toHaveLength(1);
      expect(message).toContain("scripts/typecheck.ts");
      expect(message).toMatch(/broken\.ts\(1,\d+\): error TS2307:/);
    }), LIMIT);

    it("refuses --moves when the typecheck fails, and writes no record", inFresh((root) => {
      const git = gitAt(root);
      git("init", "-q");
      git("add", "-A");
      git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "base");
      const base = git("rev-parse", "HEAD").stdout.trim();
      writeFileSync(join(root, "src", "broken.ts"), unresolved);
      const message = setupError(() => writeMoves(root, { RATCHET_BASE: base }));
      expect(message).toMatch(/broken\.ts\(1,\d+\): error TS2307:/);
      expect(readFileSync(join(root, LINT_CORRECTNESS), "utf8")).toBe("{}");
    }), LIMIT);
  });
});
