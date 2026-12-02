import { afterEach, beforeEach, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ServerBrowser } from "./host.ts";

/**
 * A stand-in for Chrome on the pipe (chrome.ts): it opens tabs, and refuses to close them, as a Chrome that is busy
 * or going away does. Each close it was asked for is a line in `closes`.
 */
const FAKE = `
import { createReadStream, createWriteStream, appendFileSync } from "node:fs";
const input = createReadStream("", { fd: 3 }), output = createWriteStream("", { fd: 4 });
const say = (message) => output.write(JSON.stringify(message) + "\\0");
const info = { targetId: "T1", type: "page", title: "", url: "about:blank", attached: false };
let buffered = "";
input.on("data", (chunk) => {
  buffered += chunk.toString();
  for (let end = buffered.indexOf("\\0"); end >= 0; end = buffered.indexOf("\\0")) {
    const { id, method } = JSON.parse(buffered.slice(0, end));
    buffered = buffered.slice(end + 1);
    if (method === "Browser.getVersion") say({ id, result: { product: "Fake/1", userAgent: "fake", jsVersion: "1" } });
    else if (method === "Target.createTarget") { say({ method: "Target.targetCreated", params: { targetInfo: info } }); say({ id, result: { targetId: "T1" } }); }
    else if (method === "Target.getTargetInfo") say({ id, result: { targetInfo: info } });
    else if (method === "Target.closeTarget") { appendFileSync(process.env.FAKE_CLOSES, "T1\\n"); say({ id, error: { code: -32000, message: "busy" } }); }
    else say({ id, result: {} });
  }
});
`;

const KEY = `claude-${"a".repeat(32)}`, TOKEN = "A".repeat(43);
let root: string;
let host: ServerBrowser;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "ovis-sweep-"));
  mkdirSync(join(root, "tokens"));
  writeFileSync(join(root, "tokens", `${KEY}.token`), TOKEN);
  writeFileSync(join(root, "tokens", `${KEY}.pane`), "p1");
  writeFileSync(join(root, "fake.mjs"), FAKE);
  writeFileSync(join(root, "closes"), "");
  const program = join(root, "chrome");
  writeFileSync(program, `#!/bin/sh\nFAKE_CLOSES="${join(root, "closes")}" exec "${process.execPath}" "${join(root, "fake.mjs")}"\n`);
  chmodSync(program, 0o755);
  host = new ServerBrowser({
    dir: join(root, "browser"), tokensDir: join(root, "tokens"), program: () => program, enabled: () => true,
    rules: { policy: () => ({ blocked: [], ovis: [] }), ownAddresses: () => [] },
  });
  await host.start();
});

afterEach(async () => {
  await host.stop(false);
  rmSync(root, { recursive: true, force: true });
});

it.skipIf(process.platform === "win32")("closes a revoked launch's tab once per sweep, however often the browser refuses", async () => {
  const socket = new WebSocket(`ws://127.0.0.1:${host.door.address}/devtools/browser/${TOKEN}`);
  await new Promise((open, failed) => { socket.onopen = open; socket.onerror = failed; });
  const opened = new Promise((answered) => { socket.onmessage = (event) => { if (JSON.parse(String(event.data)).id === 1) answered(null); }; });
  socket.send(JSON.stringify({ id: 1, method: "Target.createTarget", params: { url: "about:blank" } }));
  await opened;
  socket.close();
  rmSync(join(root, "tokens", `${KEY}.token`));
  const closes = () => readFileSync(join(root, "closes"), "utf8").split("\n").filter(Boolean).length;
  await host.sweep();
  expect(closes()).toBe(1);
  await host.sweep();
  expect(closes()).toBe(2);
}, 10_000);
