import { afterEach, beforeEach, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BEFORE_MARK, BEFORE_PAGE, beforeFiles, missingFrom, unpackBefore } from "./before-shell.ts";
import { nextIndexHtml } from "./next-shell-build.ts";

let dir: string, from: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "before-shell-"));
  from = join(dir, "from");
  for (const [name, text] of Object.entries({ "index.html": '<head>\n<link rel="manifest" href="manifest.webmanifest?v=2" />', "assets/index-old.js": "old", "assets/pdf/worker-1.js": "worker", "assets/font-1.woff2": "font", "assets/index-old.js.gz": "packed then", "assets/404.html": "theirs", "sw.js": "their worker", "_headers": "their headers" })) {
    mkdirSync(dirname(join(from, name)), { recursive: true });
    writeFileSync(join(from, name), text);
  }
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

it("takes the page and the hashed files of the release, and nothing that the shell has itself", () => {
  const own: Record<string, string> = { "assets/font-1.woff2": "font" }, joins = new Map(missingFrom((name) => own[name], beforeFiles(from)));
  expect([...joins.keys()].sort()).toEqual(["assets/index-old.js", "assets/pdf/worker-1.js", BEFORE_PAGE]);
  // from one step further down, the manifest is that of the PC
  expect(String(joins.get(BEFORE_PAGE))).toContain('href="../manifest.webmanifest?v=2"');
});

it("refuses a file of the shell's name that is another one, unless the name is made from what is in it", () => {
  expect(() => missingFrom((name) => name === "assets/pdf/worker-1.js" ? "another" : undefined, beforeFiles(from))).toThrow("assets/pdf/worker-1.js");
  // a build has such a file before it is minified
  writeFileSync(join(from, "assets/RepoDiff-CfQv798M5w.css"), ".a{b:c}");
  expect(missingFrom((name) => name.includes("RepoDiff") ? ".a { b: c }" : undefined, beforeFiles(from)).map(([name]) => name)).not.toContain("assets/RepoDiff-CfQv798M5w.css");
});

it("unpacks the archive that was pinned and no other", () => {
  const archive = join(dir, "dist-shell.tar.gz"), into = join(dir, "into");
  mkdirSync(into);
  expect(Bun.spawnSync(["tar", "-czf", archive, "-C", from, "."]).exitCode).toBe(0);
  expect(() => unpackBefore(archive, into)).toThrow("is not the dist-shell.tar.gz of v0.5.19");
  expect(existsSync(join(into, "index.html"))).toBe(false);
  unpackBefore(archive, into, createHash("sha256").update(readFileSync(archive)).digest("hex"));
  expect(existsSync(join(into, "assets/index-old.js"))).toBe(true);
});

it.each(["index.html", "first.html"])("is named by %s of the new client, from where a PC that old is handed to it, in a build that has it alone", (page) => {
  const html = readFileSync(join(import.meta.dir, "../apps/web/client", page), "utf8");
  expect(nextIndexHtml(html, { OVIS_BEFORE_SHELL: "dist-shell.tar.gz" }).split(BEFORE_MARK).length).toBe(2);
  expect(nextIndexHtml(html, {})).not.toContain(BEFORE_MARK);
});
