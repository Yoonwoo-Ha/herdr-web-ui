import { afterEach, beforeEach, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChromePipe } from "./chrome.ts";

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "ovis-chrome-start-")); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

it.skipIf(process.platform === "win32")("ends a browser that runs but never answers its first command, and frees its profile", async () => {
  // a stand-in that starts and says nothing on the pipe, its pid where the test reads it
  const program = join(root, "chrome");
  writeFileSync(program, `#!/bin/sh\necho $$ > "${join(root, "pid")}"\nexec sleep 60\n`);
  chmodSync(program, 0o755);
  await expect(ChromePipe.start({ program, profile: join(root, "profile"), proxyPort: 9 }, 200)).rejects.toThrow(/did not answer/);
  const pid = Number(readFileSync(join(root, "pid"), "utf8"));
  // it runs no more: gone, or a zombie its parent has yet to reap (Bun tells the exit first), which holds no file
  const state = (await Bun.$`ps -o stat= -p ${pid}`.nothrow().text()).trim();
  expect(state === "" || state.startsWith("Z")).toBe(true);
}, 10_000);
