import { describe, expect, test } from "bun:test";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { gzipSync } from "node:zlib";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { parseWorkflow, root } from "./shell-workflow-rules.ts";
import { BudgetsError, checkAsar, checkInitialJs, initialChunks, loadBudgets, type Budgets, type Manifest } from "./size-budgets.ts";
import { evaluateValue, type Contexts } from "./workflow-expression.ts";

// a manifest of the shape `vite build apps/web --manifest` writes: the page's entry, a chunk it imports statically
// (and one that chunk imports), and a lazy surface the entry only imports dynamically
const MANIFEST: Manifest = {
  "index.html": { file: "assets/index-a.js", isEntry: true, imports: ["_runtime-b.js"], dynamicImports: ["src/Settings.tsx"], css: ["assets/index-a.css"] },
  "_runtime-b.js": { file: "assets/runtime-b.js", imports: ["_shared-c.js"] },
  "_shared-c.js": { file: "assets/shared-c.js" },
  "src/Settings.tsx": { file: "assets/Settings-d.js", isDynamicEntry: true, imports: ["_shared-c.js"] },
};

const BUDGETS: Budgets = {
  initialJs: { comment: "fixture", rawBytes: 1000, gzipBytes: 1000 },
  appAsar: { comment: "fixture", bytes: 1000 },
};

function dist(files: Record<string, string>, manifest: Manifest | null = MANIFEST): string {
  const dir = mkdtempSync(join(tmpdir(), "size-budgets-"));
  mkdirSync(join(dir, "assets"));
  if (manifest) {
    mkdirSync(join(dir, ".vite"));
    writeFileSync(join(dir, ".vite", "manifest.json"), JSON.stringify(manifest));
  }
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

const small = { "assets/index-a.js": "a".repeat(100), "assets/runtime-b.js": "b".repeat(50), "assets/shared-c.js": "c".repeat(25), "assets/Settings-d.js": "d".repeat(5000) };

describe("size budgets", () => {
  test("the initial chunks are the entry and everything it imports statically, not what it imports lazily", () => {
    expect(initialChunks(MANIFEST)).toEqual(["assets/index-a.js", "assets/runtime-b.js", "assets/shared-c.js"]);
  });

  test("a manifest whose entry imports a key it does not hold is refused", () => {
    expect(() => initialChunks({ "index.html": { file: "assets/index-a.js", isEntry: true, imports: ["_gone.js"] } })).toThrow("_gone.js");
  });

  test("a manifest with no JavaScript entry is refused, never measured as 0 bytes, and an entry under another name still counts", () => {
    expect(() => initialChunks({})).toThrow("no JavaScript entry");
    expect(() => initialChunks({ "_runtime-b.js": { file: "assets/runtime-b.js" } })).toThrow("no JavaScript entry");
    expect(() => initialChunks({ "index.html": { file: "assets/index-a.css", isEntry: true } })).toThrow("no JavaScript entry");
    expect(initialChunks({ "app/start.html": { file: "assets/start-e.js", isEntry: true, imports: ["_runtime-b.js"] }, "_runtime-b.js": { file: "assets/runtime-b.js" } }))
      .toEqual(["assets/runtime-b.js", "assets/start-e.js"]);
    const dir = dist(small, { "_runtime-b.js": { file: "assets/runtime-b.js" } });
    try {
      expect(() => checkInitialJs(dir, BUDGETS)).toThrow("no JavaScript entry");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("passes under the limits, counting raw and gzip bytes of the initial chunks alone", () => {
    const dir = dist(small);
    try {
      const result = checkInitialJs(dir, BUDGETS);
      const gzip = ["a".repeat(100), "b".repeat(50), "c".repeat(25)].reduce((sum, text) => sum + gzipSync(text).length, 0);
      expect(result.over).toEqual([]);
      expect(result.rows).toEqual([
        { name: "initial JS (raw)", measured: 175, limit: 1000 },
        { name: "initial JS (gzip)", measured: gzip, limit: 1000 },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("fails over a limit, naming the item and the budget to raise", () => {
    const dir = dist({ ...small, "assets/index-a.js": "x".repeat(2000) });
    try {
      const result = checkInitialJs(dir, BUDGETS);
      expect(result.over).toEqual(["initial JS (raw)"]);
      expect(result.lines.join("\n")).toContain("initialJs.rawBytes");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("refuses a build with no manifest or with a chunk the manifest names missing", () => {
    const bare = dist(small, null);
    const partial = dist({ "assets/index-a.js": "a" });
    try {
      expect(() => checkInitialJs(bare, BUDGETS)).toThrow("--manifest");
      expect(() => checkInitialJs(partial, BUDGETS)).toThrow(join("assets", "runtime-b.js"));
    } finally {
      rmSync(bare, { recursive: true, force: true });
      rmSync(partial, { recursive: true, force: true });
    }
  });

  test("measures app.asar against its limit, and refuses a missing one", () => withTempDir("size-budgets-asar-", (dir) => {
    writeFileSync(join(dir, "under.asar"), Buffer.alloc(999));
    writeFileSync(join(dir, "over.asar"), Buffer.alloc(1001));
    expect(checkAsar(join(dir, "under.asar"), BUDGETS)).toMatchObject({ over: [], rows: [{ name: "app.asar", measured: 999, limit: 1000 }] });
    expect(checkAsar(join(dir, "over.asar"), BUDGETS).over).toEqual(["app.asar"]);
    expect(() => checkAsar(join(dir, "missing.asar"), BUDGETS)).toThrow("missing.asar");
    mkdirSync(join(dir, "folder.asar"));
    expect(() => checkAsar(join(dir, "folder.asar"), BUDGETS)).toThrow("not a regular file");
  }));

  test("the command exits 1 over a limit or with no build output, and 0 under", () => withTempDir("size-budgets-cli-", (dir) => {
    const run = (...args: string[]) => Bun.spawnSync([process.execPath, join(import.meta.dir, "size-budgets.ts"), ...args], { stdout: "pipe", stderr: "pipe" });
    writeFileSync(join(dir, "budgets.json"), JSON.stringify(BUDGETS));
    writeFileSync(join(dir, "app.asar"), Buffer.alloc(10));
    writeFileSync(join(dir, "big.asar"), Buffer.alloc(5000));
    expect(run("asar", join(dir, "app.asar"), "--budgets", join(dir, "budgets.json")).exitCode).toBe(0);
    const over = run("asar", join(dir, "big.asar"), "--budgets", join(dir, "budgets.json"));
    expect([over.exitCode, over.stderr.toString()]).toEqual([1, expect.stringContaining("app.asar")]);
    expect(run("web", join(dir, "no-dist"), "--budgets", join(dir, "budgets.json")).exitCode).toBe(1);
    // a glob that matched twice: the second archive must not go unmeasured
    expect(run("asar", join(dir, "app.asar"), join(dir, "big.asar"), "--budgets", join(dir, "budgets.json")).exitCode).toBe(2);
  }));

  test.skipIf(process.platform === "win32")("desktop-check measures its own platform's one app.asar, and fails on none, two, or a directory", () => {
    const job = parseWorkflow(join(root, ".github/workflows/desktop-check.yml")).jobs["check"]!;
    const step = job.steps!.find((each) => each.name === "Hold app.asar to its budget")!;
    const unpacked = (target: string) => evaluateValue(step.env!["UNPACKED"], { matrix: { target } } as Contexts);
    expect([unpacked("linux-x64"), unpacked("win32-x64")]).toEqual(["linux-unpacked", "win-unpacked"]);
    const archive = (folder: string) => `apps/desktop/dist/${folder}/resources/app.asar`;
    const cases: [string, Record<string, "file" | "dir">, string | null][] = [
      ["linux-unpacked", { [archive("linux-unpacked")]: "file" }, archive("linux-unpacked")],
      ["win-unpacked", { [archive("win-unpacked")]: "file" }, archive("win-unpacked")],
      ["linux-unpacked", {}, null],
      ["linux-unpacked", { [archive("linux-unpacked")]: "file", [archive("win-unpacked")]: "file" }, null],
      ["linux-unpacked", { [archive("win-unpacked")]: "file" }, null],
      ["linux-unpacked", { [archive("linux-unpacked")]: "dir" }, null],
    ];
    for (const [folder, layout, measured] of cases) {
      const dir = mkdtempSync(join(tmpdir(), "size-budgets-step-"));
      try {
        for (const [path, kind] of Object.entries(layout)) {
          mkdirSync(join(dir, kind === "dir" ? path : dirname(path)), { recursive: true });
          if (kind === "file") writeFileSync(join(dir, path), "asar");
        }
        // the step's `bun`, standing in for the checker: it records what it was asked to measure
        mkdirSync(join(dir, "bin"));
        writeFileSync(join(dir, "bin", "bun"), `#!/bin/sh\nprintf '%s\\n' "$*" > "${join(dir, "called")}"\n`);
        chmodSync(join(dir, "bin", "bun"), 0o755);
        const result = Bun.spawnSync(["bash", "-eo", "pipefail", "-c", step.run!], { cwd: dir, env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env["PATH"]}`, UNPACKED: folder }, stdout: "pipe", stderr: "pipe" });
        const called = Bun.file(join(dir, "called")).size > 0 ? readFileSync(join(dir, "called"), "utf8").trim() : null;
        expect([folder, Object.keys(layout), result.exitCode === 0, called]).toEqual([folder, Object.keys(layout), measured !== null, measured && `scripts/size-budgets.ts asar ${measured}`]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  // Every file a shipped entry reaches by import must select its budget's workflow, or a pull request growing it skips the check.
  // Packages resolve into node_modules, which only bun.lock and the patches change.
  const typescript = new Bun.Transpiler({ loader: "ts" });
  const tsx = new Bun.Transpiler({ loader: "tsx" });
  function reached(entries: string[]): Set<string> {
    const seen = new Set<string>();
    const queue = entries.map((entry) => join(root, entry));
    for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
      if (seen.has(file)) continue;
      seen.add(file);
      if (file.includes("/node_modules/") || !/\.(m?[jt]sx?)$/.test(file)) continue;
      const code = readFileSync(file, "utf8");
      for (const { path } of (file.endsWith("x") ? tsx : typescript).scanImports(code)) {
        const specifier = path.replace(/\?.*$/, "");
        if (specifier.startsWith("bun:") || specifier.startsWith("node:") || specifier === "electron") continue;
        queue.push(Bun.resolveSync(specifier, dirname(file)));
      }
    }
    return new Set([...seen].filter((file) => !file.includes("/node_modules/")).map((file) => relative(root, file)));
  }
  const filters = (workflow: string): string[] => (parseWorkflow(join(root, ".github/workflows", workflow)).on["pull_request"] as { paths: string[] }).paths;
  const uncovered = (paths: Iterable<string>, patterns: string[]): string[] => [...paths].filter((path) => !patterns.some((pattern) => new Bun.Glob(pattern).match(path))).sort();

  for (const [workflow, entries, extra] of [
    ["size-budgets.yml", ["apps/web/src/main.tsx", "apps/web/src/pwa.ts", "apps/web/vite.config.ts"], ["apps/web/index.html"]],
    // app.asar holds the main process and preload bundles, renderer/ (where build.ts copies the logo) and package.json
    ["desktop-check.yml", ["apps/desktop/src/main.ts", "apps/desktop/src/preload.ts"], ["apps/mobile/web/ovis-logo.png", "apps/desktop/electron-builder.yml"]],
  ] as const) {
    test(`${workflow} runs for a change to anything its budgeted output is built from`, () => {
      const patterns = filters(workflow);
      expect(uncovered([...reached([...entries]), ...extra, "bun.lock", "package.json", "patches/@legendapp%2Flist@3.3.5.patch", "apps/mobile/patches/x.patch", "scripts/size-budgets.ts", "scripts/size-budgets.json"], patterns)).toEqual([]);
    });
  }

  test("a budget file whose limit is misspelled, missing or not a positive whole number is refused, naming the key", () => withTempDir("size-budgets-file-", (dir) => {
    const load = (budgets: unknown, raw?: string) => {
      writeFileSync(join(dir, "budgets.json"), raw ?? JSON.stringify(budgets));
      return () => loadBudgets(join(dir, "budgets.json"));
    };
    const withAsar = (appAsar: unknown) => ({ ...BUDGETS, appAsar });
    expect(load(withAsar({ comment: "x", byte: 1000 }))).toThrow(new BudgetsError("appAsar.bytes is missing or not a positive whole number of bytes"));
    expect(load({ appAsar: BUDGETS.appAsar })).toThrow("initialJs.rawBytes");
    expect(load({ ...BUDGETS, initialJs: { comment: "x", rawBytes: 1000 } })).toThrow("initialJs.gzipBytes");
    for (const bytes of ["1000", 0, -1, 1.5, null]) expect(load(withAsar({ comment: "x", bytes }))).toThrow("appAsar.bytes");
    // JSON has no NaN or Infinity: a number too large to hold reads as Infinity
    expect(load(null, JSON.stringify(withAsar({ comment: "x", bytes: 1 })).replace('"bytes":1', '"bytes":1e999'))).toThrow("appAsar.bytes");
    expect(load(null, JSON.stringify(withAsar({ comment: "x", bytes: 1 })).replace('"bytes":1', '"bytes":NaN'))).toThrow();
    expect(load([1, 2])).toThrow("initialJs.rawBytes");
    expect(load(BUDGETS)()).toEqual(BUDGETS);

    writeFileSync(join(dir, "app.asar"), Buffer.alloc(10));
    writeFileSync(join(dir, "budgets.json"), JSON.stringify(withAsar({ comment: "x", byte: 1000 })));
    const run = Bun.spawnSync([process.execPath, join(import.meta.dir, "size-budgets.ts"), "asar", join(dir, "app.asar"), "--budgets", join(dir, "budgets.json")], { stdout: "pipe", stderr: "pipe" });
    expect([run.exitCode, run.stderr.toString()]).toEqual([2, expect.stringContaining("appAsar.bytes")]);
  }));

  test("the repository's budget file holds a positive limit for every item", () => {
    const budgets = loadBudgets();
    for (const limit of [budgets.initialJs.rawBytes, budgets.initialJs.gzipBytes, budgets.appAsar.bytes]) expect(limit).toBeGreaterThan(0);
  });
});
