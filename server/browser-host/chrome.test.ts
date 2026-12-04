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

it("tells an agent the person's browser still asks them to allow Ovis, and lets the next command in once they did", async () => {
  // a browser whose connection waits for the person's Allow, as one opened from chrome://inspect does
  const allowed = Promise.withResolvers<void>();
  let asked = 0;
  const browser = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    async fetch(request, server) {
      asked += 1;
      await allowed.promise;
      return server.upgrade(request) ? undefined : new Response(null, { status: 400 });
    },
    websocket: { message(socket, text) {
      const { id, method } = JSON.parse(String(text)) as { id: number; method: string };
      socket.send(JSON.stringify({ id, result: method === "Browser.getVersion" ? { product: "Chrome/1" } : {} }));
    } },
  });
  const portFile = join(root, "DevToolsActivePort"), tokensDir = join(root, "tokens"), key = `claude-${"a".repeat(32)}`, token = "A".repeat(43);
  writeFileSync(portFile, `${browser.port}\n/devtools/browser/abc\n`);
  mkdirSync(tokensDir, { mode: 0o700 });
  writeFileSync(join(tokensDir, `${key}.token`), token, { mode: 0o600 });
  writeFileSync(join(tokensDir, `${key}.pane`), "pa", { mode: 0o600 });
  const host = new ServerBrowser({ dir: join(root, "browser"), tokensDir, program: () => null, attach: () => ({ id: "chrome", name: "Chrome", portFile }), enabled: () => true, allowWaitMs: 200,
    rules: { policy: () => ({ blocked: [], ovis: [] }), ownAddresses: () => [] } });
  await host.start();
  const agent = new WebSocket(`ws://127.0.0.1:${host.door.address}/devtools/browser/${token}`);
  type Answer = { result?: unknown; error?: { message: string } };
  const answers = new Map<number, (answer: Answer) => void>();
  const answer = (id: number) => new Promise<Answer>((heard) => { answers.set(id, heard); });
  agent.onmessage = (event) => { const message = JSON.parse(String(event.data)) as Answer & { id?: number }; if (message.id !== undefined) answers.get(message.id)?.(message); };
  try {
    await new Promise((open, failed) => { agent.onopen = open; agent.onerror = failed; });
    const first = answer(1);
    agent.send(JSON.stringify({ id: 1, method: "Target.getTargets" }));
    expect((await first).error?.message).toMatch(/Chrome is asking the person to allow Ovis/);
    allowed.resolve();
    const second = answer(2);
    agent.send(JSON.stringify({ id: 2, method: "Target.getTargets" }));
    expect(await second).toEqual({ id: 2, result: { targetInfos: [] } } as never);
    // the one asking went on: the person was asked once
    expect(asked).toBe(1);
  } finally {
    agent.close();
    await host.stop(false);
    browser.stop(true);
  }
}, 10_000);

it("answers a browser discovery while the person's browser asks, and stops without waiting for their answer", async () => {
  // a browser that never gets the person's answer
  const browser = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Promise<Response>(() => {}) });
  const portFile = join(root, "DevToolsActivePort"), tokensDir = join(root, "tokens"), key = `claude-${"a".repeat(32)}`, token = "A".repeat(43);
  writeFileSync(portFile, `${browser.port}\n/devtools/browser/abc\n`);
  mkdirSync(tokensDir, { mode: 0o700 });
  writeFileSync(join(tokensDir, `${key}.token`), token, { mode: 0o600 });
  writeFileSync(join(tokensDir, `${key}.pane`), "pa", { mode: 0o600 });
  const host = new ServerBrowser({ dir: join(root, "browser"), tokensDir, program: () => null, attach: () => ({ id: "chrome", name: "Chrome", portFile }), enabled: () => true, allowWaitMs: 200,
    rules: { policy: () => ({ blocked: [], ovis: [] }), ownAddresses: () => [] } });
  await host.start();
  try {
    // what Playwright's connectOverCDP asks first
    const version = await fetch(`http://127.0.0.1:${host.door.address}/${token}/json/version`);
    expect(version.status).toBe(503);
    expect(await version.text()).toMatch(/Chrome is asking the person to allow Ovis/);
    // the right panel's tabs are none meanwhile, not an answer that waits for the person
    expect(await host.tabs()).toEqual([]);
  } finally {
    // within the test's 10 s, far under the two minutes the asking would go on for
    await host.stop(false);
    browser.stop(true);
  }
}, 10_000);

it("lets go of a browser still asking when another is chosen, and drives the chosen one at once", async () => {
  // Chrome never gets the person's answer; Edge lets Ovis in at once
  const chrome = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Promise<Response>(() => {}) });
  const edge = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    fetch: (request, server) => server.upgrade(request) ? undefined : new Response(null, { status: 400 }),
    websocket: { message(socket, text) {
      const { id, method } = JSON.parse(String(text)) as { id: number; method: string };
      socket.send(JSON.stringify({ id, result: method === "Browser.getVersion" ? { product: "Edge/1", userAgent: "Edge", jsVersion: "1" } : {} }));
    } },
  });
  const files = { chrome: join(root, "chrome-port"), edge: join(root, "edge-port") };
  writeFileSync(files.chrome, `${chrome.port}\n/devtools/browser/abc\n`);
  writeFileSync(files.edge, `${edge.port}\n/devtools/browser/abc\n`);
  const tokensDir = join(root, "tokens"), key = `claude-${"a".repeat(32)}`, token = "A".repeat(43);
  mkdirSync(tokensDir, { mode: 0o700 });
  writeFileSync(join(tokensDir, `${key}.token`), token, { mode: 0o600 });
  writeFileSync(join(tokensDir, `${key}.pane`), "pa", { mode: 0o600 });
  let chosen: "chrome" | "edge" = "chrome";
  const host = new ServerBrowser({ dir: join(root, "browser"), tokensDir, program: () => null, attach: () => ({ id: chosen, name: chosen === "chrome" ? "Chrome" : "Edge", portFile: files[chosen] }), enabled: () => true, allowWaitMs: 200,
    rules: { policy: () => ({ blocked: [], ovis: [] }), ownAddresses: () => [] } });
  await host.start();
  const version = () => fetch(`http://127.0.0.1:${host.door.address}/${token}/json/version`);
  try {
    expect(await (await version()).text()).toMatch(/Chrome is asking/);
    chosen = "edge";
    const answer = await version();
    expect(answer.status).toBe(200);
    expect((await answer.json() as { Browser: string }).Browser).toBe("Edge/1");
  } finally {
    await host.stop(false);
    chrome.stop(true);
    edge.stop(true);
  }
}, 10_000);

it("lets go of a browser still asking once another is chosen, with no agent calling", async () => {
  let letGo = false;
  const chrome = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => new Promise<Response>(() => { request.signal.addEventListener("abort", () => { letGo = true; }); }) });
  const files = { chrome: join(root, "chrome-port"), edge: join(root, "edge-port") };
  writeFileSync(files.chrome, `${chrome.port}\n/devtools/browser/abc\n`);
  writeFileSync(files.edge, "9\n/devtools/browser/abc\n");
  const tokensDir = join(root, "tokens"), key = `claude-${"a".repeat(32)}`, token = "A".repeat(43);
  mkdirSync(tokensDir, { mode: 0o700 });
  writeFileSync(join(tokensDir, `${key}.token`), token, { mode: 0o600 });
  writeFileSync(join(tokensDir, `${key}.pane`), "pa", { mode: 0o600 });
  let chosen: "chrome" | "edge" = "chrome";
  const host = new ServerBrowser({ dir: join(root, "browser"), tokensDir, program: () => null, attach: () => ({ id: chosen, name: chosen, portFile: files[chosen] }), enabled: () => true, allowWaitMs: 200,
    rules: { policy: () => ({ blocked: [], ovis: [] }), ownAddresses: () => [] } });
  await host.start();
  try {
    expect((await fetch(`http://127.0.0.1:${host.door.address}/${token}/json/version`)).status).toBe(503);
    chosen = "edge";
    await host.sweep();
    expect(host.started).toBe(false);
    await new Promise<void>((done, failed) => {
      const timer = setTimeout(() => failed(new Error("Chrome's ask was not let go of")), 5000);
      const look = setInterval(() => { if (letGo) { clearInterval(look); clearTimeout(timer); done(); } }, 10);
    });
  } finally {
    await host.stop(false);
    chrome.stop(true);
  }
}, 10_000);

it("refuses a command while the person's browser let Ovis in but does not answer, never running it later", async () => {
  // a browser that lets Ovis in and then says nothing
  const browser = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request, server) => server.upgrade(request) ? undefined : new Response(null, { status: 400 }), websocket: { message() {} } });
  const portFile = join(root, "DevToolsActivePort"), tokensDir = join(root, "tokens"), key = `claude-${"a".repeat(32)}`, token = "A".repeat(43);
  writeFileSync(portFile, `${browser.port}\n/devtools/browser/abc\n`);
  mkdirSync(tokensDir, { mode: 0o700 });
  writeFileSync(join(tokensDir, `${key}.token`), token, { mode: 0o600 });
  writeFileSync(join(tokensDir, `${key}.pane`), "pa", { mode: 0o600 });
  const host = new ServerBrowser({ dir: join(root, "browser"), tokensDir, program: () => null, attach: () => ({ id: "chrome", name: "Chrome", portFile }), enabled: () => true, allowWaitMs: 200,
    rules: { policy: () => ({ blocked: [], ovis: [] }), ownAddresses: () => [] } });
  await host.start();
  try {
    const version = await fetch(`http://127.0.0.1:${host.door.address}/${token}/json/version`);
    expect(version.status).toBe(503);
    expect(await version.text()).toMatch(/Chrome let Ovis in but has not answered yet/);
  } finally {
    await host.stop(false);
    browser.stop(true);
  }
}, 10_000);

/** a browser of the person's: its connection waits for `allowed`, and it answers only the commands `answers` names */
function ownBrowser(allowed: Promise<void>, answers: (method: string) => boolean, asked: () => void = () => {}) {
  return Bun.serve({
    port: 0, hostname: "127.0.0.1",
    async fetch(request, server) {
      asked();
      await allowed;
      return server.upgrade(request) ? undefined : new Response(null, { status: 400 });
    },
    websocket: { message(socket, text) {
      const { id, method } = JSON.parse(String(text)) as { id: number; method: string };
      if (answers(method)) socket.send(JSON.stringify({ id, result: method === "Browser.getVersion" ? { product: "Chrome/1", userAgent: "Chrome", jsVersion: "1" } : {} }));
    } },
  });
}

function ownHost(portFile: () => string | null, name = "Chrome", allowWaitMs = 200): ServerBrowser {
  const tokensDir = join(root, "tokens");
  mkdirSync(tokensDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(tokensDir, `claude-${"a".repeat(32)}.token`), "A".repeat(43), { mode: 0o600 });
  writeFileSync(join(tokensDir, `claude-${"a".repeat(32)}.pane`), "pa", { mode: 0o600 });
  return new ServerBrowser({ dir: join(root, "browser"), tokensDir, program: () => null, enabled: () => true, allowWaitMs,
    attach: () => { const file = portFile(); return file === null ? null : { id: "chrome", name, portFile: file }; },
    rules: { policy: () => ({ blocked: [], ovis: [] }), ownAddresses: () => [] } });
}

it("never runs a command waiting on the person's browser there once another browser was chosen", async () => {
  const allowed = Promise.withResolvers<void>(), asked = Promise.withResolvers<void>();
  const browser = ownBrowser(allowed.promise, () => true, asked.resolve);
  const portFile = join(root, "DevToolsActivePort");
  writeFileSync(portFile, `${browser.port}\n/devtools/browser/abc\n`);
  let chosen: string | null = portFile;
  const host = ownHost(() => chosen, "Chrome", 1000);
  await host.start();
  try {
    const waiting = fetch(`http://127.0.0.1:${host.door.address}/${"A".repeat(43)}/json/version`);
    await asked.promise;
    // the person picks the Ovis browser, then presses Allow in Chrome: the command was Chrome's, and goes nowhere
    chosen = null;
    allowed.resolve();
    const answer = await waiting;
    expect(answer.status).toBe(503);
    expect(await answer.text()).toMatch(/Another browser was chosen for agents/);
  } finally {
    await host.stop(false);
    browser.stop(true);
  }
}, 10_000);

it("lets go of the person's browser that falls silent while it is set up, never waiting on it", async () => {
  // it answers its version, then nothing
  const browser = ownBrowser(Promise.resolve(), (method) => method === "Browser.getVersion");
  const portFile = join(root, "DevToolsActivePort");
  writeFileSync(portFile, `${browser.port}\n/devtools/browser/abc\n`);
  const host = ownHost(() => portFile);
  await host.start();
  try {
    const answer = await fetch(`http://127.0.0.1:${host.door.address}/${"A".repeat(43)}/json/version`);
    expect(await answer.text()).toMatch(/Chrome let Ovis in but has not answered yet/);
    expect(await host.tabs()).toEqual([]);
  } finally {
    // within the test's 10 s: the setup's commands fail as the connection is let go of
    await host.stop(false);
    browser.stop(true);
  }
}, 10_000);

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
