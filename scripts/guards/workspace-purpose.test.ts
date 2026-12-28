import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { scanWorkspaceBatch } from "../workspace-imports.ts";

/**
 * Each workspace says in one line why it is a package of its own (`purpose` in its package.json). A shared package
 * under packages/ earns that by being imported from at least two other workspaces (tests included): one with a single
 * importer belongs inside it, unless FEWER_IMPORTERS names it.
 */
const repo = join(import.meta.dir, "../..");
type Manifest = { name: string; purpose?: unknown };
const MIN_IMPORTERS = 2;
/**
 * packages that stay apart with fewer: the terminal engine, a wasm build with a wrapper and tests of its own, has one
 * importing workspace, and the browser terminal none, as the client (next/) that draws with it is no workspace
 */
const FEWER_IMPORTERS: ReadonlyMap<string, number> = new Map([["packages/ghostty-wasm", 1], ["packages/terminal", 0]]);
const importersNeeded = (dir: string): number => FEWER_IMPORTERS.get(dir) ?? MIN_IMPORTERS;
const ONE_LINE = /^[^\r\n\u2028\u2029]+$/;

function purposeProblems(workspaces: ReadonlyMap<string, Manifest>, importers: ReadonlyMap<string, ReadonlySet<string>>): string[] {
  const problems: string[] = [];
  for (const [dir, manifest] of workspaces) {
    const purpose = manifest.purpose;
    if (typeof purpose !== "string" || purpose.trim() === "" || !ONE_LINE.test(purpose) || purpose.length > 160) {
      problems.push(`${dir}/package.json has no one-line purpose (at most 160 characters). Fix: add "purpose": why this is a package of its own`);
    }
    if (!dir.startsWith("packages/")) continue;
    const users = [...(importers.get(dir) ?? [])].sort();
    if (users.length < importersNeeded(dir)) {
      problems.push(`${dir} is a shared package that ${users.length ? `only ${users[0]}` : "no other workspace"} imports. Fix: move it into the workspace that uses it, or import it where a second one needs it`);
    }
  }
  return problems;
}

/** Two distinct importers prove a package is shared. A violation needs a complete scan. */
function workspaceImporters(dirs: readonly string[]): Map<string, Set<string>> {
  const files = spawnSync("git", ["ls-files", "-z", "--", ...dirs], { cwd: repo, encoding: "utf8" }).stdout.split("\0")
    .filter((file) => /\.(?:[cm]?[jt]sx?)$/.test(file) && !file.endsWith(".d.ts") && existsSync(join(repo, file)));
  const dirOf = new Map([...workspaces].map(([dir, manifest]) => [manifest.name, dir]));
  const owner = (path: string) => dirs.find((dir) => path === dir || path.startsWith(`${dir}/`));
  const importers = new Map<string, Set<string>>();
  // one that needs none would never leave it, and every file would be parsed for that
  const pending = new Set(dirs.filter((dir) => dir.startsWith("packages/") && importersNeeded(dir) > 0));
  const scan = (batch: string[]) => {
    for (const { file, target } of scanWorkspaceBatch(batch, dirOf)) {
      const from = owner(file);
      const to = target === undefined ? undefined : owner(target);
      if (from === undefined || to === undefined || from === to) continue;
      const users = importers.get(to) ?? new Set<string>();
      importers.set(to, users.add(from));
      if (users.size >= importersNeeded(to)) pending.delete(to);
    }
  };
  // Look first where a package is named directly. Only parsed imports count. Escaped names
  // and relative imports can still prove a missing second importer in the remaining files.
  const remaining: string[] = [];
  for (const file of files) {
    if (pending.size === 0) break;
    const from = owner(file);
    if (from === undefined) continue;
    const text = readFileSync(join(repo, file), "utf8");
    if ([...pending].some((dir) => dir !== from && !importers.get(dir)?.has(from)
      && (text.includes(dir) || text.includes(workspaces.get(dir)!.name)))) scan([file]);
    else remaining.push(file);
  }
  if (pending.size) scan(remaining);
  return importers;
}

const workspaces = new Map((JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as { workspaces: string[] }).workspaces
  .map((dir) => [dir, JSON.parse(readFileSync(join(repo, dir, "package.json"), "utf8")) as Manifest]));

describe("workspace purposes", () => {
  it("give every workspace one line on why it is its own package, and every shared package two importers", () => {
    expect(workspaces.size).toBeGreaterThan(0);
    expect(purposeProblems(workspaces, workspaceImporters([...workspaces.keys()]))).toEqual([]);
  });

  it("fail a missing, multi-line or too long purpose and a shared package with one importer", () => {
    const fixture = new Map<string, Manifest>([
      ["apps/a", { name: "@x/a", purpose: "an app" }],
      ["apps/b", { name: "@x/b", purpose: "two\nlines" }],
      ["apps/c", { name: "@x/c" }],
      ["apps/d", { name: "@x/d", purpose: "x".repeat(161) }],
      ["apps/e", { name: "@x/e", purpose: "line\u2028separator" }],
      ["apps/f", { name: "@x/f", purpose: "x".repeat(160) }],
      ["packages/shared", { name: "@x/shared", purpose: "shared by a and b" }],
      ["packages/single", { name: "@x/single", purpose: "used by a only" }],
    ]);
    const importers = new Map([["packages/shared", new Set(["apps/a", "apps/b"])], ["packages/single", new Set(["apps/a"])]]);
    const problems = purposeProblems(fixture, importers);
    expect(problems.map((problem) => problem.split(" ")[0])).toEqual(["apps/b/package.json", "apps/c/package.json", "apps/d/package.json", "apps/e/package.json", "packages/single"]);
    expect(problems.every((problem) => problem.includes("Fix: "))).toBe(true);
  });
});
