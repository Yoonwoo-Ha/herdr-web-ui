import { afterEach, describe, expect, it } from "bun:test";

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { releaseFile } from "./server-manifest.ts";
import { cleanDirs, pc, PLATFORM, release, sha256 } from "./install-binary.fixture.ts";

afterEach(cleanDirs);


describe.skipIf(process.platform === "win32")("install.sh binary install overlap lock", () => {
  it("never leaves bin without a whole release when two installs overlap, and at least one of them succeeds", async () => {
    const { releases, key, start, ovis, home } = pc();
    const shas = new Map(["1.2.3", "1.2.4"].map((version) => [sha256(join(release(releases, version, key.privateKeyPem), releaseFile(PLATFORM))), version]));
    for (let pair = 0; pair < 20; pair++) {
      const barrier = join(home, `barrier-${pair}`);
      const wait = `while [ ! -e "${barrier}" ]; do sleep 0.01; done; `;
      const [first, second] = [pair % 2 ? "1.2.3" : "1.2.4", pair % 2 ? "1.2.4" : "1.2.3"];
      const runs = [start(`${wait}install_binary ${first}`), start(`${wait}install_binary ${second}`)];
      writeFileSync(barrier, "");
      const results = await Promise.all(runs);
      expect(results.some((result) => result.code === 0), results.map((result) => result.out).join("\n")).toBe(true);
      for (const result of results) if (result.code !== 0) expect(result.out).toContain("another install is running");
      const running = join(ovis, "bin");
      const version = shas.get(sha256(join(running, "ovis-server")));
      expect(version, `pair ${pair}: bin holds no whole release`).toBeDefined();
      expect(readFileSync(join(running, "ovis-server.json"), "utf8")).toContain(`"version": "${version}"`);
      expect(readFileSync(join(running, "dist", "index.html"), "utf8")).toContain(version!);
      expect(readdirSync(join(ovis, "releases")).filter((name) => name.startsWith("."))).toEqual([]);
      expect(existsSync(join(ovis, ".install.lock"))).toBe(false);
    }
  }, 120_000);

  for (const mkdirExcludes of [true, false]) it(`lets a second install in only after the first has swapped bin, not into its window${mkdirExcludes ? "" : ", with a mkdir that never refuses"}`, async () => {
    const { releases, key, start, standIn, ovis, home } = pc();
    // some mkdir commands report success to two callers at once (uutils coreutils): the lock may not rest on it
    if (!mkdirExcludes) standIn("mkdir", `exec "${Bun.which("mkdir")}" -p "$@"`);
    release(releases, "1.2.3", key.privateKeyPem);
    release(releases, "1.2.4", key.privateKeyPem);
    const sync = join(home, "sync");
    mkdirSync(sync);
    standIn("tar", `if [ "$RUN" = first ] && [ "$1" = -tzf ]; then
  : > "${sync}/first-in"
  n=0; until [ -e "${sync}/second-in" ] || grep -qs "waiting for it" "${sync}/second.out"; do n=$((n + 1)); [ "$n" -lt 3000 ] || break; sleep 0.01; done
fi
[ "$RUN" != second ] || [ "$1" != -tzf ] || : > "${sync}/second-in"
exec "${Bun.which("tar")}" "$@"`);
    const first = start("install_binary 1.2.3", { RUN: "first" });
    const second = start(`until [ -e "${sync}/first-in" ]; do sleep 0.01; done; install_binary 1.2.4 > "${sync}/second.out" 2>&1`, { RUN: "second" });
    const [one, two] = await Promise.all([first, second]);
    const said = readFileSync(join(sync, "second.out"), "utf8");
    expect(one.code, one.out).toBe(0);
    expect(two.code, said).toBe(0);
    expect(said).toContain("waiting for it");
    expect(existsSync(join(sync, "second-in"))).toBe(true);
    expect(readFileSync(join(ovis, "bin", "ovis-server.json"), "utf8")).toContain('"version": "1.2.4"');
  });
});
