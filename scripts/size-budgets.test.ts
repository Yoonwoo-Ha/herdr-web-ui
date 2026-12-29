import { describe, expect, test } from "bun:test";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { gzipSync } from "node:zlib";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { parseWorkflow, root } from "./shell-workflow-rules.ts";
import { BudgetsError, checkInitialJs, initialChunks, loadBudgets, type Budgets, type Manifest } from "./size-budgets.ts";

// a manifest of the shape `vite build apps/web/client --manifest` writes: the page's entry, a chunk it imports statically
// (and one that chunk imports), and a lazy surface the entry only imports dynamically
const MANIFEST: Manifest = {
  "index.html": { file: "assets/index-a.js", isEntry: true, imports: ["_runtime-b.js"], dynamicImports: ["src/Settings.tsx"], css: ["assets/index-a.css"] },
  "_runtime-b.js": { file: "assets/runtime-b.js", imports: ["_shared-c.js"] },
  "_shared-c.js": { file: "assets/shared-c.js" },
  "src/Settings.tsx": { file: "assets/Settings-d.js", isDynamicEntry: true, imports: ["_shared-c.js"] },
};

const BUDGETS: Budgets = {
  initialJs: { comment: "fixture", rawBytes: 1000, gzipBytes: 1000 },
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

  test("the command exits 1 over a limit or with no build output, and 0 under", () => withTempDir("size-budgets-cli-", (dir) => {
    const run = (...args: string[]) => Bun.spawnSync([process.execPath, join(import.meta.dir, "size-budgets.ts"), ...args], { stdout: "pipe", stderr: "pipe" });
    writeFileSync(join(dir, "budgets.json"), JSON.stringify(BUDGETS));
    const under = dist(small), big = dist({ ...small, "assets/index-a.js": "x".repeat(2000) });
    try {
      expect(run("web", under, "--budgets", join(dir, "budgets.json")).exitCode).toBe(0);
      const over = run("web", big, "--budgets", join(dir, "budgets.json"));
      expect([over.exitCode, over.stderr.toString()]).toEqual([1, expect.stringContaining("initial JS (raw)")]);
      expect(run("web", join(dir, "no-dist"), "--budgets", join(dir, "budgets.json")).exitCode).toBe(1);
      expect(run("web", under, big, "--budgets", join(dir, "budgets.json")).exitCode).toBe(2);
    } finally {
      rmSync(under, { recursive: true, force: true });
      rmSync(big, { recursive: true, force: true });
    }
  }));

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
        if (specifier.startsWith("bun:") || specifier.startsWith("node:")) continue;
        queue.push(Bun.resolveSync(specifier, dirname(file)));
      }
    }
    return new Set([...seen].filter((file) => !file.includes("/node_modules/")).map((file) => relative(root, file)));
  }
  const filters = (workflow: string): string[] => (parseWorkflow(join(root, ".github/workflows", workflow)).on["pull_request"] as { paths: string[] }).paths;
  const uncovered = (paths: Iterable<string>, patterns: string[]): string[] => [...paths].filter((path) => !patterns.some((pattern) => new Bun.Glob(pattern).match(path))).sort();

  for (const [workflow, entries, extra] of [
    ["size-budgets.yml", ["apps/web/client/main.tsx", "apps/web/bridge/served.ts", "apps/web/bridge/vite.config.ts"], ["apps/web/client/index.html"]],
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
    const withGzip = (gzipBytes: unknown) => ({ initialJs: { comment: "x", rawBytes: 1000, gzipBytes } });
    expect(load({ initialJs: { comment: "x", rawBytes: 1000, gzipByte: 1000 } })).toThrow(new BudgetsError("initialJs.gzipBytes is missing or not a positive whole number of bytes"));
    expect(load({})).toThrow("initialJs.rawBytes");
    for (const bytes of ["1000", 0, -1, 1.5, null]) expect(load(withGzip(bytes))).toThrow("initialJs.gzipBytes");
    // JSON has no NaN or Infinity: a number too large to hold reads as Infinity
    expect(load(null, JSON.stringify(withGzip(1)).replace('"gzipBytes":1', '"gzipBytes":1e999'))).toThrow("initialJs.gzipBytes");
    expect(load(null, JSON.stringify(withGzip(1)).replace('"gzipBytes":1', '"gzipBytes":NaN'))).toThrow();
    expect(load([1, 2])).toThrow("initialJs.rawBytes");
    expect(load(BUDGETS)()).toEqual(BUDGETS);

    writeFileSync(join(dir, "budgets.json"), JSON.stringify(withGzip(0)));
    const run = Bun.spawnSync([process.execPath, join(import.meta.dir, "size-budgets.ts"), "web", dir, "--budgets", join(dir, "budgets.json")], { stdout: "pipe", stderr: "pipe" });
    expect([run.exitCode, run.stderr.toString()]).toEqual([2, expect.stringContaining("initialJs.gzipBytes")]);
  }));

  test("the repository's budget file holds a positive limit for every item", () => {
    const budgets = loadBudgets();
    for (const limit of [budgets.initialJs.rawBytes, budgets.initialJs.gzipBytes]) expect(limit).toBeGreaterThan(0);
  });
});
