import { expect, it } from "bun:test";
import { chmodSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withEnv, withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { AgentBrowser } from "./headless-page.ts";

it("refuses at once a browser that cannot be started, rather than waiting on it, and tries again for the next page", () => withTempDir("ovis-headless-", async (dir) => {
  const chrome = join(dir, "chrome");
  writeFileSync(chrome, "#!/bin/sh\n");
  chmodSync(chrome, 0o600);
  await withEnv({ OVIS_CHROME_PATH: chrome }, async () => {
    const profile = join(dir, "agent-browser");
    // a folder left open to others, by an earlier release or by hand
    mkdirSync(profile, { mode: 0o755 });
    chmodSync(profile, 0o755);
    const browser = new AgentBrowser(profile);
    const exits: string[] = [];
    const open = () => browser.openPage({ onFrame: () => undefined, onExit: () => exits.push("exit") }).then(() => null, (error: unknown) => error as Error & { cause?: { code?: string } });
    for (const failure of [await open(), await open()]) {
      expect(failure?.message).toBe("the browser could not be started (EACCES)");
      expect(failure?.cause?.code).toBe("EACCES");
    }
    expect(exits).toEqual([]);
    // the agent's sign-ins are this user's alone
    if (process.platform !== "win32") expect(statSync(profile).mode & 0o777).toBe(0o700);
  });
}));
