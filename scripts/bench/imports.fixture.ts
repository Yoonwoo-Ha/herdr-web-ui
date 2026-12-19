// Executed in the benchmark's temporary checkout. Compare the complete ordered
// set of imports, including lines, computed loads and type-only declarations.
import assert from "node:assert/strict";
import { posix } from "node:path";
import { HOME, isTestCode, read, SOURCE_EXTENSIONS } from "../source-scan.ts";
import { scanWorkspaceBatch, scanWorkspaceFiles } from "../workspace-imports.ts";

const git = Bun.spawnSync(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
assert.equal(git.exitCode, 0, git.stderr.toString());
const all = git.stdout.toString().split("\0").sort();
const dirs = new Map<string, string>();
for (const file of all) {
  if (!file.endsWith("/package.json")) continue;
  const { name } = JSON.parse(read(file)) as { name?: string };
  if (name?.startsWith("@ovis/")) dirs.set(name, posix.dirname(file));
}
const files = all.filter((file) => !file.startsWith(`${HOME.host}/herdr/legacy/`) && !isTestCode(file) && SOURCE_EXTENSIONS.some((ext) => file.endsWith(ext)));
// The original guard skipped files without these literal keywords.
const old = scanWorkspaceBatch(files.filter((file) => /\b(?:import|export|require)\b/.test(read(file))), dirs);
const next = await scanWorkspaceFiles(files, dirs, () => undefined);
assert.ok(old.length > 0);
assert.deepEqual(next, old);
console.log(JSON.stringify({ files: files.length, edges: old.length, sha256: Bun.SHA256.hash(JSON.stringify(old), "hex") }));
