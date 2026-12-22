/** Test support, never served: what Linux's /proc tells about a process, as a test says it. */
import { spyOn } from "bun:test";
import * as fs from "node:fs";
import * as fsPromises from "node:fs/promises";

/** A process name the kernel writes as it is: only the last ") " ends it. */
export const ODD_NAME = "c) S 1 (x";

/** A `stat` line: its state, parent, process group, session, terminal, the group in front, and the start in ticks after boot. */
export function statLine({ name = "codex", state = "S", parent = 1, group = 7, session = 7, tty = 34817, front = 7, start = "4242" } = {}): string {
  return `7 (${name}) ${[state, parent, group, session, tty, front, ...Array(13).fill(0), start, 0, 0].join(" ")}\n`;
}

/** Until disposed, each of these files reads as its text or fails with its code, whichever way it is read. The others read as they are. */
export function procFiles(files: Record<string, string | { code: string }>): Disposable {
  const { readFileSync } = fs;
  const { readFile } = fsPromises;
  const read = (path: unknown, real: () => unknown) => {
    const file = typeof path === "string" ? files[path] : undefined;
    if (file === undefined || typeof file === "string") return file ?? real();
    throw Object.assign(new Error(`${file.code}: ${String(path)}`), file);
  };
  const spies = [
    spyOn(fs, "readFileSync").mockImplementation(((path: string, ...rest: []) => read(path, () => readFileSync(path, ...rest))) as never),
    spyOn(fsPromises, "readFile").mockImplementation((async (path: string, ...rest: []) => read(path, () => readFile(path, ...rest))) as never),
  ];
  return { [Symbol.dispose]() { for (const spy of spies) spy.mockRestore(); } };
}
