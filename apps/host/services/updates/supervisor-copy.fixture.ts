import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "../../../..");

/**
 * Copies `entry` (this repository's supervisor by default) and every file it imports by a relative path into `into`,
 * at the same place, so the copy runs as a release's own supervisor: its ROOT is `into`.
 */
export function copySupervisor(into: string, entry = join(REPO, "apps/host/supervisor.ts")): void {
  const transpiler = new Bun.Transpiler({ loader: "ts" });
  const files = [entry];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    const copy = join(into, relative(REPO, file));
    mkdirSync(dirname(copy), { recursive: true });
    writeFileSync(copy, source);
    for (const { path, kind } of transpiler.scanImports(source)) {
      if (kind !== "import-statement") continue;
      const imported = resolve(dirname(file), path);
      if (path.startsWith(".") && !files.includes(imported)) files.push(imported);
    }
  }
}
