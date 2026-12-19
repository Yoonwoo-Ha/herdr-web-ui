import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MIN_HC_VERSION, supportedHcVersion } from "../packages/protocol/hc-version.ts";
import { HC_RELEASE } from "../apps/host/herdr-core/install.ts";
import { installerSandbox, type Pc, ROOT } from "./install-sh.test-helpers.ts";

/**
 * install.sh's download of the pinned herdr-core (install_hc), against a stand-in curl that hands out an archive the
 * test builds: nothing is downloaded, and nothing outside the test's HOME is written.
 */

const { pc, sh, cleanup } = installerSandbox(["say", "fail", "sha256", "kill_tree", "bounded", "hc_is", "hc_pin", "install_hc"], "ovis-install-hc-", ["BIN_DIR", "HC_VERSION", "MIN_HC_VERSION"]);
afterAll(cleanup);

/**
 * a release archive whose herdr-core answers `hc <version>` with `status`, counting each time it is asked; `onlyInBin`:
 * it runs only from ~/.local/bin, as on a PC whose temporary folder is mounted noexec
 */
function archive(version: string, status = 0, onlyInBin = false): { file: string; sha: string } {
  const at = pc();
  const work = join(at.home, "release");
  mkdirSync(work);
  const noexec = onlyInBin ? `case "$0" in "$HOME/.local/bin/"*) ;; *) exit 126 ;; esac\n` : "";
  writeFileSync(join(work, "herdr-core"), `#!/bin/sh\n${noexec}echo asked >>"$HOME/asked"\n[ "$1" = --version ] && echo "hc ${version}" && exit ${status}\nexit 1\n`, { mode: 0o755 });
  writeFileSync(join(work, "LICENSE"), "MIT\n");
  const file = join(at.home, "herdr-core.tar.gz");
  expect(Bun.spawnSync(["tar", "-czf", file, "-C", work, "herdr-core", "LICENSE"]).exitCode).toBe(0);
  return { file, sha: new Bun.CryptoHasher("sha256").update(readFileSync(file)).digest("hex") };
}
// a curl that records the address it was asked for and hands out the test's archive
const curl = (file: string) => `out=""; while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift ;; https://*) echo "$1" >>"$HOME/fetched" ;; esac; shift; done; cp '${file}' "$out"`;
const install = (at: Pc, sha: string) => sh(`platform=linux-x64; hc_pin() { echo "linux-x86_64 ${sha}"; }; install_hc; echo "CORE $core"`, at.env);
const bin = (at: Pc) => join(at.home, ".local", "bin");

describe("install_hc", () => {
  it("puts the pinned release's herdr-core into ~/.local/bin with hc linked to it, asking it once, in place", () => {
    const { file, sha } = archive(HC_RELEASE.version);
    const at = pc({ curl: curl(file) });
    const result = install(at, sha);
    expect(result.code, result.out).toBe(0);
    expect(readFileSync(join(at.home, "fetched"), "utf8")).toBe(`https://releases.herdr.dev/core/${HC_RELEASE.version}/herdr-core-linux-x86_64.tar.gz\n`);
    expect(result.out).toContain(`CORE ${bin(at)}/herdr-core\n`);
    expect(statSync(join(bin(at), "herdr-core")).mode & 0o111).not.toBe(0);
    expect(readlinkSync(join(bin(at), "hc"))).toBe("herdr-core");
    expect(readdirSync(bin(at)).sort()).toEqual(["hc", "herdr-core"]);
    expect(readFileSync(join(at.home, "asked"), "utf8")).toBe("asked\n");
  });

  it("installs a herdr-core that runs from ~/.local/bin though the temporary folder it was unpacked in is mounted noexec", () => {
    const { file, sha } = archive(HC_RELEASE.version, 0, true);
    const at = pc({ curl: curl(file) });
    const result = install(at, sha);
    expect(result.code, result.out).toBe(0);
    expect(result.out).toContain(`CORE ${bin(at)}/herdr-core\n`);
  });

  it("refuses a download that does not match its pinned checksum, answers another version or fails its answer, leaving ~/.local/bin untouched", () => {
    const pinned = archive(HC_RELEASE.version);
    const wrong = pc({ curl: curl(pinned.file) });
    const refused = install(wrong, "0".repeat(64));
    expect(refused.code).toBe(1);
    expect(refused.out).toContain("checksum");
    expect(existsSync(bin(wrong))).toBe(false);
    for (const answer of [archive("0.1.22"), archive(HC_RELEASE.version, 1)]) {
      const at = pc({ curl: curl(answer.file) });
      const result = install(at, answer.sha);
      expect(result.code).toBe(1);
      expect(result.out).toContain(`not herdr-core ${HC_RELEASE.version}`);
      expect(existsSync(bin(at))).toBe(false);
    }
  });

  it("replaces no herdr-core already in ~/.local/bin, and leaves an hc there, a dangling one too, or one on PATH as it is", () => {
    const { file, sha } = archive(HC_RELEASE.version);
    const taken = pc({ curl: curl(file) });
    mkdirSync(bin(taken), { recursive: true });
    writeFileSync(join(bin(taken), "herdr-core"), "mine\n");
    expect(install(taken, sha).code).toBe(1);
    expect(readFileSync(join(bin(taken), "herdr-core"), "utf8")).toBe("mine\n");
    const local = pc({ curl: curl(file) });
    mkdirSync(bin(local), { recursive: true });
    writeFileSync(join(bin(local), "hc"), "herbstclient\n", { mode: 0o755 });
    expect(install(local, sha).code).toBe(0);
    expect(readFileSync(join(bin(local), "hc"), "utf8")).toBe("herbstclient\n");
    const dangling = pc({ curl: curl(file) });
    mkdirSync(bin(dangling), { recursive: true });
    symlinkSync(join(dangling.home, "gone"), join(bin(dangling), "hc"));
    expect(install(dangling, sha).code).toBe(0);
    expect(lstatSync(join(bin(dangling), "hc")).isSymbolicLink() && readlinkSync(join(bin(dangling), "hc"))).toBe(join(dangling.home, "gone"));
    const onPath = pc({ curl: curl(file), hc: "echo herbstclient" });
    expect(install(onPath, sha).code).toBe(0);
    expect(readdirSync(bin(onPath))).toEqual(["herdr-core"]);
  });
});

describe("hc_pin", () => {
  it("keeps both installers on the runtime minimum and ships a supported release", () => {
    expect(sh('echo "$MIN_HC_VERSION"', pc().env).out.trim()).toBe(MIN_HC_VERSION);
    expect(readFileSync(join(ROOT, "install.ps1"), "utf8")).toContain(`$minHcVersion = '${MIN_HC_VERSION}'`);
    expect(supportedHcVersion(HC_RELEASE.version)).toBe(true);
  });

  it("pins the herdr-core Ovis's own install pins, per platform, and nothing for others", () => {
    expect(sh(`echo "$HC_VERSION"`, pc().env).out).toBe(`${HC_RELEASE.version}\n`);
    for (const [platform, target] of Object.entries(HC_RELEASE.targets)) {
      const name = new RegExp(`^https://releases\\.herdr\\.dev/core/${HC_RELEASE.version}/herdr-core-(.+)\\.tar\\.gz$`).exec(target!.url)?.[1];
      expect(sh(`platform=${platform}; hc_pin`, pc().env).out).toBe(`${name} ${target!.sha256}\n`);
    }
    expect(sh(`platform=linux-riscv64; hc_pin`, pc().env).code).toBe(1);
  });
});
