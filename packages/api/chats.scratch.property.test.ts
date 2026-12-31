/** Where a link of Claude's to a file leads that its words name without the folders before it, by the server's own address for files (fast-check). */
import { afterAll, beforeAll, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import { createNext } from "./index.ts";
import type { Runtime } from "./runtime.ts";

const NAMES = ["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR", "TMPDIR"], before = NAMES.map((name) => process.env[name]);
let root = "", count = 0;
beforeAll(() => {
  // not under a folder for passing things, whose files nobody is asked for
  root = realpathSync(mkdtempSync(join(homedir(), ".scratch-")));
  process.env["HOME"] = process.env["USERPROFILE"] = root;
  process.env["CLAUDE_CONFIG_DIR"] = join(root, ".claude");
  process.env["TMPDIR"] = join(root, "passing");
});
afterAll(() => {
  for (const [at, name] of NAMES.entries()) if (before[at] === undefined) delete process.env[name]; else process.env[name] = before[at];
  rmSync(root, { recursive: true, force: true });
});

const file = fc.constantFrom("x.md", "notes.txt", "보고.md"), below = fc.constantFrom("", "scratchpad/", "scratchpad/a/", "a/", "dist/");
const files = fc.uniqueArray(fc.tuple(below, file).map((parts) => parts.join("")), { maxLength: 4 });

it.skipIf(process.platform === "win32")("opens what Claude names from the folder that it keeps for a conversation beside the project, where the project has no such file (#1134)", async () => {
  await fc.assert(fc.asyncProperty(files, files, files, fc.tuple(below, file).map((parts) => parts.join("")), async (ours, its, anothers, asked) => {
    const id = (n: number): string => `${n.toString(16).padStart(8, "0")}-4b5c-4d6e-8f70-81a2b3c4d5e6`, session = id(++count), folder = join(root, `shop-${count}`), project = folder.replaceAll(/[^A-Za-z0-9]/g, "-"), record = join(root, ".claude", "projects", project, `${session}.jsonl`);
    const beside = join(root, "passing", `claude-${process.getuid!()}`, project, session), other = join(dirname(beside), id(++count));
    for (const path of [folder, dirname(record)]) mkdirSync(path, { recursive: true });
    writeFileSync(record, `${JSON.stringify({ type: "user", uuid: "1", parentUuid: null, cwd: folder, message: { role: "user", content: "Write it down" } })}\n`);
    for (const [at, all] of [[folder, ours], [beside, its], [other, anothers]] as const) for (const name of all) { mkdirSync(dirname(join(at, name)), { recursive: true }); writeFileSync(join(at, name), join(at, name)); }
    const next = createNext({
      kind: "herdr", history: async () => "", state: async () => ({ agent: "claude", status: "idle", mark: "1", since: 1 }), running: async () => ({ folder, processes: [], session: null, held: async () => record }),
      read: async () => ({ version: "1", workspaces: [], tabs: [], panes: [], marks: new Map() }),
    } as unknown as Runtime);
    try {
      const answer = await next.fetch(new Request(`http://pc/v1/files?${new URLSearchParams({ pane: "p", path: asked, named: asked, meant: "" })}`));
      // the nearer one: that very path before one that only ends so, and what the project has before all that lies beside it
      const [at, all] = ours.some((name) => `/${name}`.endsWith(`/${asked}`) && !name.startsWith("dist/")) || ours.includes(asked) ? [folder, ours] as const : [beside, its] as const;
      const wanted = all.includes(asked) ? [asked] : all.filter((name) => `/${name}`.endsWith(`/${asked}`) && !name.startsWith("dist/"));
      const told = answer!.ok ? [relative(at, await answer!.text())] : ((await answer!.json()) as { error: { files: string[] } }).error.files.map((path) => relative(at, path));
      expect([answer!.status, told.sort()]).toEqual([wanted.length === 1 ? 200 : 404, wanted.sort()]);
    } finally { await next.stop(); }
  }), { numRuns: 60, examples: [[[], ["scratchpad/x.md"], [], "scratchpad/x.md"], [[], ["scratchpad/x.md"], ["scratchpad/x.md"], "x.md"], [["a/x.md"], ["scratchpad/x.md", "x.md"], [], "x.md"], [[], ["x.md", "a/x.md"], [], "x.md"]] });
});
