import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { actionlintArchive } from "./actionlint-asset.ts";

/** Exercise the real check CLI against a small valid archive and a fixture pin, without network access. */
export function checkWithActionlintFixture(cwd: string, executable = "#!/bin/sh\nexit 0\n"): string {
  const archive = join(cwd, actionlintArchive);
  mkdirSync(dirname(archive), { recursive: true });
  const fixture = mkdtempSync(join(dirname(archive), "fixture-"));
  writeFileSync(join(fixture, "actionlint"), executable, { mode: 0o755 });
  const tar = Bun.spawnSync(["tar", "czf", archive, "-C", fixture, "actionlint"], { env: process.env, stderr: "pipe" });
  if (tar.exitCode !== 0) throw new Error(`Could not archive the actionlint fixture: ${tar.stderr.toString()}`);
  const sha = createHash("sha256").update(readFileSync(archive)).digest("hex");
  const source = (file: string) => readFileSync(join(import.meta.dir, file), "utf8").replace(
    /from "(\.\.?\/[^"]+)"/g,
    (matched, imported: string) => imported === "./actionlint-asset.ts" ? matched : `from ${JSON.stringify(join(import.meta.dir, imported))}`,
  );
  const pin = /const sha256 = "[a-f0-9]{64}";/;
  const asset = source("actionlint-asset.ts");
  if (!pin.test(asset)) throw new Error("Missing the actionlint fixture's pin to replace");
  writeFileSync(join(fixture, "actionlint-asset.ts"), asset.replace(pin, `const sha256 = "${sha}";`));
  const script = join(fixture, "check.ts");
  writeFileSync(script, source("check.ts"));
  return script;
}
