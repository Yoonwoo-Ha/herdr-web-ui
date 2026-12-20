import { describe, expect, test } from "bun:test";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changedImages, isImage, LEAK_FIXTURE, scanImages, textHits } from "./image-text-scan.ts";
import { parseWorkflow, root, triggerFilter } from "./shell-workflow-rules.ts";

describe("the text an image shows", () => {
  test("hits a home path, a tailnet host and a shell prompt, each by its rule and the line it is on", () => {
    expect(textHits("ls /home/demo-user/notes")).toEqual([{ rule: "home path", line: 1 }]);
    expect(textHits("Ovis\n\nopen /Users/demo/Library\ndir C:\\Users\\demo\\AppData")).toEqual([{ rule: "home path", line: 2 }, { rule: "home path", line: 3 }]);
    expect(textHits("https://demo.tail0000.ts.net:8443")).toEqual([{ rule: "tailnet host", line: 1 }]);
    expect(textHits("demo-user@demo-box:~$ ls")).toEqual([{ rule: "shell prompt", line: 1 }]);
    expect(textHits("[demo@box notes]$ ls")).toEqual([{ rule: "shell prompt", line: 1 }]);
  });

  test("leaves ordinary text alone: mail addresses, system paths, web paths and other hosts", () => {
    expect(textHits("Ovis settings: mail me@example.com, logs in /var/log, GET /api/users/12, https://ovis.sh, /home is empty")).toEqual([]);
  });
});

test("the scanner holds no list of names, hashed or not: those are checked outside this repository", () => {
  expect(readFileSync(join(root, "scripts/image-text-scan.ts"), "utf8")).not.toMatch(/\b[0-9a-f]{64}\b/i);
});

test("an image is a png, jpg, jpeg, webp or gif file, in any case", () => {
  expect(["a.png", "b/c.JPG", "d.jpeg", "e.webp", "f.gif", "g.svg", "h.png.txt", "png"].filter(isImage)).toEqual(["a.png", "b/c.JPG", "d.jpeg", "e.webp", "f.gif"]);
});

test("the workflow starts for every spelling of every extension the scanner reads", () => {
  const paths = (parseWorkflow(join(root, ".github/workflows/image-text.yml")).on["pull_request"] as { paths: string[] }).paths;
  const filters = paths.map(triggerFilter);
  const spellings = (ext: string): string[] => Array.from({ length: 2 ** ext.length }, (_, mask) => [...ext].map((c, at) => (mask & (1 << at) ? c.toUpperCase() : c)).join(""));
  const names = ["png", "jpg", "jpeg", "webp", "gif"].flatMap(spellings).map((ext) => `docs/media/a.${ext}`);
  expect(names.length).toBe(56);
  expect(names.filter((name) => !isImage(name) || !filters.some((filter) => filter.test(name)))).toEqual([]);
});

test("the images a branch adds, changes or renames since it left the base, and none it deleted or that the base changed", () => withTempDir("ovis-image-scan-", (dir) => {
  const git = (...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir, encoding: "utf8" });
  const body = Array.from({ length: 50 }, (_, line) => `line ${line}`).join("\n");
  git("init", "-q", "-b", "main");
  for (const name of ["kept.png", "changed.webp", "gone.gif"]) writeFileSync(join(dir, name), name);
  writeFileSync(join(dir, "old.png"), body);
  writeFileSync(join(dir, "notes.txt"), body);
  writeFileSync(join(dir, "linked.png"), "a picture");
  git("add", ".");
  git("commit", "-qm", "base");
  git("checkout", "-qb", "topic");
  writeFileSync(join(dir, "added.jpg"), "new");
  writeFileSync(join(dir, "changed.webp"), "changed");
  writeFileSync(join(dir, "readme.txt"), "not an image");
  rmSync(join(dir, "gone.gif"));
  // a rename with an edit, and a rename into an image's extension: git reports both as R, not A or M
  git("mv", "old.png", "moved.png");
  writeFileSync(join(dir, "moved.png"), `${body}\nedited`);
  git("mv", "notes.txt", "photo.png");
  // an image replaced by a symlink: git reports a type change, T
  rmSync(join(dir, "linked.png"));
  symlinkSync("kept.png", join(dir, "linked.png"));
  git("add", "-A");
  git("commit", "-qm", "topic");
  git("checkout", "-q", "main");
  writeFileSync(join(dir, "kept.png"), "changed on main");
  git("commit", "-qam", "main moves on");
  git("checkout", "-q", "topic");
  expect(git("diff", "-M", "--name-status", "main...topic")).toMatch(/^R\d+\told\.png\tmoved\.png$/m);
  expect(git("diff", "--name-status", "main...topic")).toMatch(/^T\tlinked\.png$/m);
  expect(changedImages("main", dir)).toEqual(["added.jpg", "changed.webp", "linked.png", "moved.png", "photo.png"]);
}));

test("an image path that is a symlink or no file is a hit for a person to check, and is never followed", () => withTempDir("ovis-image-scan-", (dir) => {
  symlinkSync(join(root, LEAK_FIXTURE), join(dir, "link.png"));
  mkdirSync(join(dir, "folder.png"));
  expect(scanImages(["link.png", "folder.png"], dir)).toEqual([
    { path: "link.png", rule: "not a regular file", line: 0 },
    { path: "folder.png", rule: "not a regular file", line: 0 },
  ]);
}));

// The workflow installs tesseract and sets OVIS_REQUIRE_OCR=1, so there a missing engine fails this rather than skipping it
const ocrTest = Bun.which("tesseract") !== null || process.env["OVIS_REQUIRE_OCR"] === "1" ? test : test.skip;
const CLEAN_FIXTURE = "scripts/fixtures/image-text-scan/clean.png";

ocrTest("OCR finds the fake home path, tailnet host and prompt in the fixture, and nothing in a clean image", () => {
  expect(scanImages([LEAK_FIXTURE], root)).toEqual([
    { path: LEAK_FIXTURE, rule: "home path", line: 1 },
    { path: LEAK_FIXTURE, rule: "tailnet host", line: 2 },
    { path: LEAK_FIXTURE, rule: "shell prompt", line: 1 },
  ]);
  expect(scanImages([CLEAN_FIXTURE], root)).toEqual([]);
});

ocrTest("an image the engine cannot read is a hit that carries none of the engine's message", () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-image-scan-"));
  try {
    writeFileSync(join(dir, "broken.png"), "not a picture");
    expect(scanImages(["broken.png"], dir)).toEqual([{ path: "broken.png", rule: "unreadable", line: 0 }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

ocrTest("the command fails on the fixture naming each hit's kind and line, never the text it matched", () => {
  const run = (path: string) => Bun.spawnSync(["bun", "scripts/image-text-scan.ts", path], { cwd: root, stdout: "pipe", stderr: "pipe" });
  const leak = run(LEAK_FIXTURE);
  const output = leak.stdout.toString() + leak.stderr.toString();
  expect(leak.exitCode).toBe(1);
  expect(output).toContain(`${LEAK_FIXTURE}: tailnet host (line 2)`);
  for (const shown of ["demo-user", "demo-box", "tail0000"]) expect(output).not.toContain(shown);
  expect(run(CLEAN_FIXTURE).exitCode).toBe(0);
});
