import { readFileSync } from "node:fs";

/** Reads and parses a JSON file, returning `null` if missing, unreadable, or invalid JSON. */
export function readJsonSync<T = unknown>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

/** Reads and parses a JSON file, returning `undefined` on ENOENT and rethrowing other read or parse errors. */
export function readJsonOrUndefined(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}
