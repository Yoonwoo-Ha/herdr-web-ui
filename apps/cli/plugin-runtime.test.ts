import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { activePluginScript, releaseCheckout } from "./plugin-runtime.ts";
import { updateStateDir } from "../host/platform/update-state.ts";
import { testGitEnv } from "../../scripts/test-git.ts";

async function removeScratch(dir: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (!["EPERM", "EBUSY", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      if (Date.now() > deadline) throw error;
    }
    await Bun.sleep(100);
  }
}

interface Fixture {
  root: string;
  state: string;
  updates: string;
  revision: string;
  release: string;
  save: (source_revision?: string, directory?: string) => void;
}

async function withFixture(run: (fixture: Fixture) => void | Promise<void>): Promise<void> {
  // the active release comes back canonical; macOS's tmpdir is a symlink into /private
  const root = realpathSync(mkdtempSync(join(tmpdir(), "herdr-plugin-runtime-")));
  const state = join(root, "state");
  const env = testGitEnv();
  try {
    Bun.spawnSync(["git", "init", "-q", root], { env, windowsHide: true });
    Bun.spawnSync(["git", "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-q", "--allow-empty", "-m", "fixture"], { cwd: root, env, windowsHide: true });
    const revision = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: root, env, windowsHide: true }).stdout.toString().trim();
    const updates = updateStateDir(root, 7317, state);
    const release = join(updates, "release-test");
    mkdirSync(join(release, "scripts"), { recursive: true });
    writeFileSync(join(release, "scripts", "plugin.ts"), "");
    const save = (source_revision = revision, directory = release) => {
      writeFileSync(join(updates, "current.json"), JSON.stringify({ source_revision, directory }));
    };
    await run({ root, state, updates, revision, release, save });
  } finally {
    await removeScratch(root);
  }
}

it("follows only this checkout and port's active release", () => withFixture(({ root, state, release, save }) => {
  save();
  expect(activePluginScript(root, 7317, state)).toBe(join(release, "scripts", "plugin.ts"));
  expect(activePluginScript(root, 7318, state)).toBe(join(root, "scripts", "plugin.ts"));
  save("old-revision");
  expect(activePluginScript(root, 7317, state)).toBe(join(root, "scripts", "plugin.ts"));
}), 30_000);

it("finds the checkout a release was cloned from only while that checkout runs it", () => withFixture(({ root, state, updates, revision, release, save }) => {
  // as apps/host/services/updates/updater.ts installs one: a clone of the checkout in the checkout's state dir
  const clone = join(updates, "release-clone");
  Bun.spawnSync(["git", "clone", "--quiet", "--no-checkout", "--no-hardlinks", root, clone], { env: testGitEnv(), windowsHide: true });
  mkdirSync(join(clone, "scripts"));
  writeFileSync(join(clone, "scripts", "plugin.ts"), "");
  save(revision, clone);
  expect(releaseCheckout(clone, 7317, state)).toBe(root);
  expect(releaseCheckout(clone, 7318, state)).toBeNull();
  expect(releaseCheckout(root, 7317, state)).toBeNull();
  // the checkout moved on, or runs another release: the release runs as it is
  save("old-revision", clone);
  expect(releaseCheckout(clone, 7317, state)).toBeNull();
  save();
  expect(releaseCheckout(clone, 7317, state)).toBeNull();
  expect(releaseCheckout(release, 7317, state)).toBeNull();
}), 30_000);

it("falls back for a missing, malformed or escaped release", () => withFixture(({ root, state, updates, revision, release, save }) => {
  expect(activePluginScript(root, 7317, state)).toBe(join(root, "scripts", "plugin.ts"));
  writeFileSync(join(updates, "current.json"), "broken");
  expect(activePluginScript(root, 7317, state)).toBe(join(root, "scripts", "plugin.ts"));
  save(revision, root);
  expect(activePluginScript(root, 7317, state)).toBe(join(root, "scripts", "plugin.ts"));
  save(); rmSync(join(release, "scripts", "plugin.ts"));
  expect(activePluginScript(root, 7317, state)).toBe(join(root, "scripts", "plugin.ts"));
}), 30_000);

it("keeps relative browser state paths anchored to the caller when the active release handles them", () => withFixture(({ root, state, release, save }) => {
  save();
  writeFileSync(join(release, "scripts", "plugin.ts"), 'import { resolve } from "node:path"; console.log(resolve(process.env["OVIS_STATE_DIR"]));');
  const env = { ...testGitEnv(), HOME: root, USERPROFILE: root, HERDR_PLUGIN_CONFIG_DIR: join(root, "settings"), HERDR_PLUGIN_ROOT: root, PORT: "7317", OVIS_STATE_DIR: relative(dirname(root), state) };
  const child = Bun.spawnSync([process.execPath, join(import.meta.dir, "plugin.ts"), "browser", "status"], { env, cwd: dirname(root), timeout: 20_000 });
  expect(child.exitCode).toBe(0);
  expect(child.stdout.toString().trim()).toBe(state);
}), 30_000);
