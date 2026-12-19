import { afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { testGitEnv } from "./test-git.ts";

const MOVER = join(import.meta.dir, "server-move.ts");
const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

export const LAYERS = `export const LAYERS = ["platform", "herdr", "agents", "panes", "services", "core", "routes", "entry"] as const;
export const FOLDERS: Record<string, string> = { platform: "platform", panes: "panes", "": "entry" };
export const TOP_LEVEL = ["index.ts", "worker.ts", "layers.ts"];
export const PENDING: Record<string, string> = {
  "widget.ts": "platform",
  "gadget.ts": "panes",
};
`;

/** A small repository: two files to move, one with a test, and everything that names them. */
export const FILES: Record<string, string> = {
  "server/layers.ts": LAYERS,
  "server/index.ts": 'import { widget } from "./widget.ts";\nexport const started = widget();\n',
  "server/worker.ts": "export {};\n",
  "server/data.json": "{}\n",
  "server/fixtures/w.txt": "w\n",
  "server/widget.ts": [
    'import { join } from "node:path";',
    'import { gadget } from "./gadget.ts";',
    'export const fixture = join(import.meta.dir, "fixtures", "w.txt");',
    'export const data = new URL("./data.json", import.meta.url);',
    "export const here = import.meta.dir;",
    "export const widget = () => gadget;",
    "",
  ].join("\n"),
  "server/widget.test.ts": 'import { mock } from "bun:test";\nmock.module("./gadget.ts", () => ({ gadget: 2 }));\nimport { widget } from "./widget.ts";\nwidget();\n',
  "server/gadget.ts": "export const gadget = 1;\n",
  ".github/workflows/ci.yml": "on:\n  pull_request:\n    paths:\n      - 'server/widget.ts'\n      - 'server/gad*'\n",
  ".claude/skills/verify-widget/pins.json": '{\n  "server/widget.ts#widget": "5f2b"\n}\n',
  "scripts/ratchets/long-files.json": '{\n  "limit": 1500,\n  "files": {\n    "server/gadget.ts": 1600\n  }\n}\n',
  "scripts/ratchets/import-cycles.json": '[\n  [\n    "server/gadget.ts",\n    "server/index.ts"\n  ]\n]\n',
  "scripts/build.ts": 'import { join } from "node:path";\nexport const source = (root: string) => join(root, "server", "widget.ts");\n',
  "docs/widget.md": "The [widget](../server/widget.ts) reads `server/gadget.ts`.\n",
  "CHANGELOG.md": "- server/widget.ts learned a trick.\n",
};

export function repoOf(files: Record<string, string>): string {
  mkdirSync(tmpdir(), { recursive: true });
  const root = mkdtempSync(join(tmpdir(), "server-move-"));
  roots.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  return root;
}

export function git(root: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: root, env: testGitEnv(), stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString();
}

export function move(root: string, ...folders: string[]): { code: number | null; out: string } {
  const run = Bun.spawnSync([process.execPath, MOVER, ...folders, "--root", root], { stdout: "pipe", stderr: "pipe" });
  return { code: run.exitCode, out: run.stdout.toString() + run.stderr.toString() };
}

/** The tree the working copy holds, as git would commit it. */
export const tree = (root: string): string => { git(root, "add", "-A"); return git(root, "write-tree").trim(); };
export const read = (root: string, file: string): string => readFileSync(join(root, file), "utf8");
