import { expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { withTempDir } from "../../packages/protocol/fs-test-helpers.ts";

it("reports offline status, rejects invalid options before writes and can remove an absent build", () => withTempDir("ovis-browser-cli-", async (home) => {
  const state = join(home, "state");
  const env = { PATH: process.env["PATH"], HOME: home, USERPROFILE: home, OVIS_STATE_DIR: state, HERDR_PLUGIN_CONFIG_DIR: join(home, "plugin"), OVIS_CHROME_PATH: join(home, "missing") };
  const run = (...args: string[]) => Bun.spawnSync(["bun", "apps/cli/plugin.ts", "browser", ...args], { env, timeout: 60_000 });
  const info = run("--json");
  expect(info.exitCode).toBe(0);
  expect(JSON.parse(info.stdout.toString())).toMatchObject({ selected: null, automatic: false, managed: null, diagnostics: [expect.stringContaining("OVIS_CHROME_PATH")] });
  expect(run("install", "--typo").exitCode).toBe(2);
  expect(run("remove").exitCode).toBe(0);
  expect(existsSync(join(state, "browsers"))).toBe(false);
}));
