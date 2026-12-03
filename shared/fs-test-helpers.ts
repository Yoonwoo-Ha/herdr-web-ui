import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function withCleanup<T>(run: () => T, cleanup: () => void): T;
function withCleanup(run: () => unknown, cleanup: () => void): unknown {
  let result: unknown;
  try {
    result = run();
  } catch (error) {
    cleanup();
    throw error;
  }
  if (result instanceof Promise) return result.finally(cleanup);
  cleanup();
  return result;
}

export function withTempDir<T>(prefix: string, run: (dir: string) => T): T {
  const dir = tempDir(prefix);
  return withCleanup(() => run(dir), () => rmSync(dir, { recursive: true, force: true }));
}

export function tempTracker(prefix: string) {
  const dirs: string[] = [];
  return {
    make(): string {
      const dir = tempDir(prefix);
      dirs.push(dir);
      return dir;
    },
    cleanup(): void {
      for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function withEnv<T>(patch: Readonly<Record<string, string | undefined>>, run: () => T): T {
  const previous = Object.keys(patch).map((key) => [key, process.env[key]] as const);
  return withCleanup(() => {
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return run();
  }, () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}
