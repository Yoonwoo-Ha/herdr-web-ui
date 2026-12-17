import { expect, it } from "bun:test";
import { chmodSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withEnv, withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { openHeadlessPage } from "./headless-page.ts";

it("refuses at once a browser that cannot be started, rather than waiting on it", () => withTempDir("ovis-headless-", async (dir) => {
  const chrome = join(dir, "chrome");
  writeFileSync(chrome, "#!/bin/sh\n");
  chmodSync(chrome, 0o600);
  await withEnv({ OVIS_CHROME_PATH: chrome }, async () => {
    const existsBefore = new Set(readdirSync(tmpdir()));
    const exits: string[] = [];
    const opened = openHeadlessPage({ onFrame: () => undefined, onExit: () => exits.push("exit") });
    const failure = await opened.then(() => null, (error: unknown) => error as Error & { cause?: { code?: string } });
    expect(failure?.message).toBe("the browser could not be started (EACCES)");
    expect(failure?.cause?.code).toBe("EACCES");
    expect(exits).toEqual([]);
    expect(readdirSync(tmpdir()).some((name) => name.startsWith(`ovis-agent-browser-`) && !existsBefore.has(name))).toBe(false);
  });
}));
