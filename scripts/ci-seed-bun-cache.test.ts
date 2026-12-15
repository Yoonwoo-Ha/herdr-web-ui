import { expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dir, "ci-seed-bun-cache.sh");

function seed(current: string, cache: string) {
  const result = Bun.spawnSync(["bash", script], {
    env: { PATH: process.env.PATH, CI_HOST_BUN_CACHE: current, BUN_INSTALL_CACHE_DIR: cache },
  });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
}

// Root can write through chmod's read-only mode, unlike the runner account.
it.skipIf(process.platform !== "linux" || process.getuid?.() === 0)("pins cached versions but lets the job add versions and update indexes inside a scope", () => {
  const root = mkdtempSync(join(tmpdir(), "bun-seed-"));
  const current = join(root, "current");
  const host = join(root, "first");
  const cache = join(root, "job");
  mkdirSync(host);
  try {
    const versions = ["plain@1.0.0@@@1", "@scope/pkg@1.0.0@@@1"];
    for (const version of versions) mkdirSync(join(host, version), { recursive: true });
    mkdirSync(join(host, "@scope/pkg"));
    chmodSync(host, 0o555);
    symlinkSync(host, current);
    seed(current, cache);
    unlinkSync(current);
    symlinkSync(join(root, "second"), current);
    for (const version of versions) expect(realpathSync(join(cache, version))).toBe(join(host, version));
    for (const path of ["@scope/pkg", "@scope/pkg@2.0.0@@@1", ".tmp"]) mkdirSync(join(cache, path));
    expect(existsSync(join(host, "@scope/pkg@2.0.0@@@1"))).toBe(false);
  } finally {
    chmodSync(host, 0o755);
    rmSync(root, { recursive: true, force: true });
  }
});

it.skipIf(process.platform !== "linux")("leaves an existing job cache intact and keeps a writable seed independent", () => {
  const root = mkdtempSync(join(tmpdir(), "bun-seed-"));
  const host = join(root, "host");
  const cache = join(root, "job");
  const file = "plain@1.0.0@@@1/package.json";
  try {
    mkdirSync(join(host, "plain@1.0.0@@@1"), { recursive: true });
    writeFileSync(join(host, file), "original");
    seed(host, cache);
    writeFileSync(join(cache, file), "job");
    seed(host, cache);
    expect(readFileSync(join(host, file), "utf8")).toBe("original");
    expect(readFileSync(join(cache, file), "utf8")).toBe("job");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
