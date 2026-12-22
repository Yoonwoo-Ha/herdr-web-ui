import { afterEach, describe, expect, it } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { bunRefusal, bunUpdate } from "../apps/host/platform/bun-update.ts";
import { typecheckAnswer } from "./bun-floor.ts";

const repo = join(import.meta.dir, "..");
const dirs: string[] = [];
const scratch = (): string => { const dir = mkdtempSync(join(tmpdir(), "ovis-bun-floor-")); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const manifest = (floor: string) => JSON.stringify({ version: "0.5.19", packageManager: "bun@1.5.0", engines: { bun: floor } });
const release = "/home/u/.config/ovis/updates/0123456789abcdef/release-AbC123";
const bun = "/home/u/.bun/bin/bun";

describe("the type check on an older Bun", () => {
  it("runs on the Bun it came with, and newer", () => {
    for (const have of ["1.5.0", "1.5.3", "2.0.0"]) for (const root of [release, "/home/u/ovis"]) expect(typecheckAnswer({ root, manifest: manifest(">=1.4.0"), have, bun, asked: false })).toBeNull();
  });

  it("is left out of an update with one line: a PC that updates has no use for it (#7313, #7383)", () => {
    for (const have of ["1.4.0", "1.4.2", "1.4.5"]) {
      expect(typecheckAnswer({ root: release, manifest: manifest(">=1.4.0"), have, bun, asked: false })).toEqual({ line: `Type check left out: it needs Bun 1.5, this PC has ${have}, and CI checked this release.`, code: 0 });
    }
  });

  it("ends an update on a Bun older than Ovis runs on with the sentence the app shows", () => {
    expect(typecheckAnswer({ root: release, manifest: manifest(">=1.4.4"), have: "1.4.2", bun, asked: false }))
      .toEqual({ line: "Ovis 0.5.19 needs Bun 1.4.4 or newer; this PC has 1.4.2. Run `bun upgrade` on the PC, then press Update and restart.", code: 2 });
  });

  it("is never left out of a checkout, nor where bun run check or CI asks for it", () => {
    const refused = { line: "The type check needs Bun 1.5 or newer; this is Bun 1.4.5. Update it with: bun upgrade", code: 2 as const };
    expect(typecheckAnswer({ root: "/home/runner/work/ovis/ovis", manifest: manifest(">=1.4.0"), have: "1.4.5", bun, asked: false })).toEqual(refused);
    expect(typecheckAnswer({ root: release, manifest: manifest(">=1.4.0"), have: "1.4.5", bun, asked: true })).toEqual(refused);
  });
});

describe("what a PC's Bun is told", () => {
  it("nothing where it is new enough, where the release names no oldest Bun, or where its version cannot be read", () => {
    expect(bunRefusal(manifest(">=1.4.0"), "0.5.19", "1.4.0\n", bun)).toBeNull();
    expect(bunRefusal(manifest(">=1.4.0"), "0.5.19", "1.5.0-canary.12", bun)).toBeNull();
    expect(bunRefusal('{"packageManager":"bun@1.5.0"}', "0.5.18", "1.2.0", bun)).toBeNull();
    expect(bunRefusal(manifest(">=1.5.0"), "0.5.19", "unknown", bun)).toBeNull();
  });

  it("Homebrew's command for a Bun in its prefix or a Cellar, or a link to one", () => {
    expect(bunUpdate("/home/u/.bun/bin/bun")).toBe("bun upgrade");
    expect(bunUpdate("/opt/homebrew/bin/bun")).toBe("brew upgrade bun");
    expect(bunUpdate("/usr/local/Cellar/bun/1.4.2/bin/bun")).toBe("brew upgrade bun");
    const dir = scratch(), kept = join(dir, "Cellar", "bun", "1.4.2", "bin", "bun");
    mkdirSync(dirname(kept), { recursive: true });
    writeFileSync(kept, "");
    symlinkSync(kept, join(dir, "bun"));
    expect(bunUpdate(join(dir, "bun"))).toBe("brew upgrade bun");
  });
});

describe.skipIf(process.platform === "win32")("scripts/preflight.sh", () => {
  // the files a plugin's checkout has before `bun install`: no node_modules
  const preflight = (floor: string) => {
    const root = scratch();
    for (const file of ["scripts/preflight.sh", "scripts/bun-path.sh", "scripts/bun-floor.ts", "apps/host/platform/bun-update.ts", "apps/host/platform/semver.ts", "apps/host/platform/update-state.ts", "packages/protocol/bun-requirement.ts"]) cpSync(join(repo, file), join(root, file));
    writeFileSync(join(root, "package.json"), manifest(floor));
    const { exitCode, stdout } = Bun.spawnSync(["sh", "scripts/preflight.sh"], { cwd: root, env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: root } });
    return { exitCode, said: stdout.toString() };
  };

  it("lets a Bun through that Ovis runs on, and says in one line what an older one is missing", () => {
    expect(preflight(">=1.4.0")).toEqual({ exitCode: 0, said: "" });
    const refused = preflight(">=99.0.0");
    expect(refused.exitCode).toBe(1);
    expect(refused.said).toMatch(/^Ovis 0\.5\.19 needs Bun 99\.0 or newer; this PC has \d+\.\d+\.\d+\. Update it with: (?:brew upgrade bun|bun upgrade)\n$/);
  });

  it("holds this checkout to its own package.json", () => {
    expect(JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).engines.bun).toMatch(/^>=\d+\.\d+\.\d+$/);
  });
});
