import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser } from "playwright-core";
import { unitHerdrOnly } from "../../scripts/test-herdr.ts";
import { BROWSER_TOKENS_DIR } from "../../shared/browser-tools.ts";
import { connectionData } from "../core/index.ts";
import { createServer } from "../index.ts";
import { chromeProgram } from "./chrome.ts";

/**
 * A tab of the server's own browser held over the relay: a relay session's sockets open and close through the core's
 * `socketHandlers` (server/relay/link.ts, direct.ts), not Bun's own WebSocket, and its closing gives the tab back to
 * its agent all the same.
 */
afterAll(unitHerdrOnly());
const program = chromeProgram(process.platform, process.env);
const key = `claude-${"d".repeat(32)}`, token = "D".repeat(43);
let root: string;
let app: ReturnType<typeof createServer>;
let agent: Browser;

beforeAll(async () => {
  if (program === null) return;
  root = mkdtempSync(join(tmpdir(), "ovis-server-browser-relay-"));
  app = createServer({ port: 0, hostname: "127.0.0.1", stateDir: root, token: "", tailscaleOwner: null, machines: false, sidecar: false });
  const { preferences, serverBrowser } = app.context.services;
  preferences.set({ settings: { ...preferences.get().settings, builtInBrowser: true } });
  // the endpoint opens once the setting is heard (server/index.ts followBrowserSetting)
  const deadline = Date.now() + 10_000;
  while (serverBrowser?.door.address == null && Date.now() < deadline) await Bun.sleep(20);
  mkdirSync(join(root, BROWSER_TOKENS_DIR), { recursive: true, mode: 0o700 });
  writeFileSync(join(root, BROWSER_TOKENS_DIR, `${key}.token`), token, { mode: 0o600 });
  writeFileSync(join(root, BROWSER_TOKENS_DIR, `${key}.pane`), "p1", { mode: 0o600 });
  agent = await chromium.connectOverCDP(`http://127.0.0.1:${serverBrowser!.door.address}/${token}`, { timeout: 60_000 });
  await agent.contexts()[0]!.newPage();
}, 120_000);

afterAll(async () => {
  if (program === null) return;
  await agent?.close();
  app.stop();
  app.context.services.serverBrowser?.stop(false);
  rmSync(root, { recursive: true, force: true });
});

describe.skipIf(program === null)("a tab held through the relay", () => {
  it("goes back to its agent when that relay connection closes", async () => {
    const browser = app.context.services.serverBrowser!;
    const [tab] = await browser.tabs();
    const relayed = { data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN, send: () => 1, getBufferedAmount: () => 0, close() {} };
    expect(await browser.take(tab!.id, relayed)).toBe(true);
    app.context.services.core.socketHandlers.close(relayed, 1006, "relay gone");
    // another device takes it at once: nobody holds it any more
    expect(await browser.take(tab!.id, {})).toBe(true);
  }, 60_000);
});
