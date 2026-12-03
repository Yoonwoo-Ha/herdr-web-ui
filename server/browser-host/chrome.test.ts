import { afterEach, beforeEach, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachEndpoint, ChromePipe, ChromeSocket } from "./chrome.ts";
import { ServerBrowser } from "./host.ts";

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

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("starts nothing when the folders of the run before cannot be cleared", async () => {
  const program = join(root, "chrome");
  writeFileSync(program, `#!/bin/sh\necho $$ > "${join(root, "pid")}"\nexec sleep 60\n`);
  chmodSync(program, 0o755);
  const dir = join(root, "browser"), tokensDir = join(root, "tokens"), key = `claude-${"a".repeat(32)}`, token = "A".repeat(43);
  // a download kept in a folder this server may not empty
  mkdirSync(join(dir, "downloads", "kept"), { recursive: true });
  writeFileSync(join(dir, "downloads", "kept", "file"), "");
  chmodSync(join(dir, "downloads", "kept"), 0o500);
  mkdirSync(tokensDir, { mode: 0o700 });
  writeFileSync(join(tokensDir, `${key}.token`), token, { mode: 0o600 });
  writeFileSync(join(tokensDir, `${key}.pane`), "pa", { mode: 0o600 });
  const host = new ServerBrowser({ dir, tokensDir, program: () => program, enabled: () => true, rules: { policy: () => ({ blocked: [], ovis: [] }), ownAddresses: () => [] } });
  await host.start();
  try {
    // an agent's first request starts the browser
    expect((await fetch(`http://127.0.0.1:${host.door.address}/${token}/json/version`)).status).toBe(503);
    expect(existsSync(join(root, "pid"))).toBe(false);
  } finally {
    await host.stop(false);
    chmodSync(join(dir, "downloads", "kept"), 0o700);
  }
}, 10_000);

it("finds the person's browser's socket in the file it writes while open to agents", async () => {
  const file = join(root, "DevToolsActivePort");
  writeFileSync(file, "9333\n/devtools/browser/0b5c7e2e-a1f4-4c38-9d6a-0123456789ab\n");
  expect(await attachEndpoint(file)).toBe("ws://127.0.0.1:9333/devtools/browser/0b5c7e2e-a1f4-4c38-9d6a-0123456789ab");
  // nothing but a port and a browser's socket path, on this PC alone
  for (const text of ["9333\n", "x\n/devtools/browser/a\n", "9333\n/devtools/page/a\n", "9333\nws://evil.example/devtools/browser/a\n"]) {
    writeFileSync(file, text);
    await expect(attachEndpoint(file)).rejects.toThrow(/does not name a debugging socket/);
  }
  await expect(attachEndpoint(join(root, "none"))).rejects.toThrow();
});

it("says the person's browser refused when it closes the connection before letting Ovis in", async () => {
  // a browser that turned remote debugging off, or whose person pressed Cancel on its allow prompt
  const refusing = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(null, { status: 403 }) });
  try {
    const file = join(root, "DevToolsActivePort");
    writeFileSync(file, `${refusing.port}\n/devtools/browser/abc\n`);
    await expect(ChromeSocket.connect(file, 2000)).rejects.toThrow(/refused the connection/);
  } finally {
    refusing.stop(true);
  }
});
