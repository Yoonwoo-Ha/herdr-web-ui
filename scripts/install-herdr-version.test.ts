import { afterAll, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { herdrCliVersion, MIN_HERDR_VERSION, supportedHerdrVersion } from "../apps/host/herdr/version.ts";
import { installerSandbox, ROOT } from "./install-sh.test-helpers.ts";
import { BUNDLE_HERDR_VERSION } from "./remote-bundle-assets.ts";

const { pc, sh, cleanup } = installerSandbox(["fail", "at_least", "require_herdr_version", "write_plugin"], "ovis-install-herdr-", ["MIN_HERDR_VERSION"]);
afterAll(cleanup);

it("uses one herdr minimum for the plugin, both installers and SSH", () => {
  const plugin = Bun.TOML.parse(readFileSync(join(ROOT, "herdr-plugin.toml"), "utf8"));
  expect(plugin).toMatchObject({ min_herdr_version: MIN_HERDR_VERSION });
  const windows = readFileSync(join(ROOT, "install.ps1"), "utf8");
  expect(windows).toContain(`$minHerdrVersion = '${MIN_HERDR_VERSION}'`);
  expect(supportedHerdrVersion(BUNDLE_HERDR_VERSION)).toBe(true);
});

it("reads the CLI version from its own line and rejects missing or unrelated output", () => {
  expect(herdrCliVersion("herdr 0.9.3\r\n")).toBe("0.9.3");
  expect(herdrCliVersion("login notice\nherdr 0.10.0-dev\n")).toBe("0.10.0-dev");
  for (const line of ["", "hc 0.1.23", "other herdr 0.9.3", "herdr 0.9", "herdr 0.9.3extra"]) {
    expect(herdrCliVersion(line)).toBeUndefined();
  }
});

it("refuses old herdr before writing the plugin and accepts the minimum and newer releases", () => {
  for (const version of ["0.9.0", "0.9.1", "0.9.2", MIN_HERDR_VERSION, "0.9.10", "0.10.0", "1.0.0"]) {
    const { home, env } = pc({ herdr: `[ "$1" = --version ] && echo 'herdr ${version}'` });
    const manifest = join(home, ".local/share/ovis/plugin/herdr-plugin.toml");
    const run = sh("require_herdr_version; version=1.2.3; write_plugin", env);
    if (!supportedHerdrVersion(version)) {
      expect(run.code).toBe(1);
      expect(run.out).toContain(`needs herdr ${MIN_HERDR_VERSION} or newer`);
      expect(existsSync(manifest)).toBe(false);
    } else {
      expect(run.code, run.out).toBe(0);
      expect(Bun.TOML.parse(readFileSync(manifest, "utf8"))).toMatchObject({ min_herdr_version: MIN_HERDR_VERSION });
    }
  }
});
