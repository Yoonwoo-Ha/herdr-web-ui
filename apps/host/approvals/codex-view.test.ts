import { expect, it } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { projectSafeCommand } from "../platform/entries.ts";
import { withHeaders } from "../platform/websocket.test-helpers.ts";
import { VIEW_CHOICE, viewerSelection } from "./codex-selection.ts";
import { LAUNCH_PREFIX, SOCKET_NAME } from "./codex-server-wire.ts";

const unix = it.skipIf(process.platform === "win32");
const cli = [process.execPath, join(import.meta.dir, "../../cli/main.ts"), "codex-view"];
const source = projectSafeCommand("codex-view");

function open(client: WebSocket): Promise<boolean> {
  return new Promise((resolve) => {
    client.onopen = () => resolve(true);
    client.onerror = client.onclose = () => resolve(false);
  });
}

function launch(run: (dir: string) => Promise<void>): Promise<void> {
  return withTempDir(LAUNCH_PREFIX, async (folder) => {
    const dir = realpathSync(folder);
    writeFileSync(join(dir, "launch"), "", { mode: 0o700 });
    await run(dir);
  });
}

function appServer(dir: string) {
  const requests: string[] = [];
  const response = '{"id": 1, "result":{"thread":{"id":"second","title":"private title"}}}';
  const server = Bun.serve({
    unix: join(dir, SOCKET_NAME),
    fetch: (request, server) => server.upgrade(request) ? undefined : new Response(null, { status: 400 }),
    websocket: {
      message(client, data) {
        requests.push(String(data));
        client.send(response);
      },
    },
  });
  return { server, requests, response };
}

async function viewAddress(dir: string) {
  const view = join(dir, "view.sock");
  const deadline = Date.now() + 3000;
  while (!existsSync(view) && Date.now() < deadline) await Bun.sleep(10);
  expect(lstatSync(view).mode & 0o777).toBe(0o600);
  return `ws+unix://${view}:/`;
}

unix("only the private TUI can use the viewer and its idle resume is recorded before delivery", () => launch(async dir => {
  const { server, requests, response } = appServer(dir);
  const child = Bun.spawn([...cli, dir], { stdout: "pipe", stderr: "pipe" });
  try {
    const url = await viewAddress(dir);
    expect(await open(withHeaders({ origin: "https://example.org" })(url))).toBe(false);
    const tui = new WebSocket(url);
    expect(await open(tui)).toBe(true);
    expect(await open(new WebSocket(url))).toBe(false);
    const reply = new Promise<unknown>(resolve => { tui.onmessage = event => resolve(event.data); });
    const request = '{"id":1, "method":"thread/resume","params":{"threadId":"second","cwd":"/private"}}';
    tui.send(request);
    expect(await reply).toBe(response);
    expect(requests).toEqual([request]);
    expect(viewerSelection(dir)?.threadId).toBe("second");
    expect(readFileSync(join(dir, VIEW_CHOICE), "utf8")).not.toContain("private");
    tui.close();
    expect(await child.exited).toBe(0);
    expect(viewerSelection(dir)).toBeNull();
    expect(existsSync(join(dir, "view.sock"))).toBe(false);
    expect(await new Response(child.stdout).text()).toBe("");
    expect(await new Response(child.stderr).text()).toBe("");
  } finally {
    child.kill();
    await server.stop(true);
  }
}));

unix("the viewer path appears only once its socket takes connections", () => launch(async dir => {
  const { server } = appServer(dir);
  // Bun.serve binds, which makes the file, and only then listens: a file there as it returns was there before it listened
  const seen = join(dir, "seen");
  const preload = join(dir, "preload.ts");
  writeFileSync(preload, `import { existsSync, writeFileSync } from "node:fs";
const serve = Bun.serve;
Bun.serve = (options) => {
  const server = serve(options);
  writeFileSync(${JSON.stringify(seen)}, String(existsSync(${JSON.stringify(join(dir, "view.sock"))})));
  return server;
};
`);
  const child = Bun.spawn([source[0]!, "--preload", preload, ...source.slice(1), dir]);
  try {
    const tui = new WebSocket(await viewAddress(dir));
    expect(await open(tui)).toBe(true);
    expect(readFileSync(seen, "utf8")).toBe("false");
    expect(readdirSync(dir).filter(name => name.startsWith("view."))).toEqual(["view.sock"]);
    tui.close();
    expect(await child.exited).toBe(0);
  } finally {
    child.kill();
    await server.stop(true);
  }
}));

unix("the source helper ends the TUI connection if its app server goes away", () => launch(async dir => {
  const { server } = appServer(dir);
  const child = Bun.spawn([...source, dir]);
  try {
    const tui = new WebSocket(await viewAddress(dir));
    expect(await open(tui)).toBe(true);
    const closed = new Promise<void>(resolve => { tui.onclose = () => resolve(); });
    await server.stop(true);
    await closed;
    expect(await child.exited).toBe(0);
  } finally {
    child.kill();
    await server.stop(true);
  }
}));

unix("a tracker write failure ends the link before the request reaches Codex", () => launch(async dir => {
  const { server, requests } = appServer(dir);
  const child = Bun.spawn([...source, dir], { stdout: "pipe", stderr: "pipe" });
  try {
    const tui = new WebSocket(await viewAddress(dir));
    expect(await open(tui)).toBe(true);
    mkdirSync(join(dir, VIEW_CHOICE));
    tui.send('{"id":1,"method":"thread/start","params":{"cwd":"/private"}}');
    expect(await child.exited).not.toBe(0);
    expect(requests).toEqual([]);
    expect(await new Response(child.stderr).text()).toBe("");
  } finally {
    child.kill();
    await server.stop(true);
  }
}));

unix("refuses an unrelated address, a linked or public launch folder and an occupied viewer path", () => launch(async dir => {
  const refused = async (path: string) => {
    const child = Bun.spawn([...source, path], { timeout: 2000, killSignal: "SIGKILL" });
    expect(await child.exited).toBe(1);
  };
  await refused("wss://example.org");
  await refused(dir);
  const { server } = appServer(dir);
  try {
    const alias = join(dir, LAUNCH_PREFIX + "alias");
    symlinkSync(dir, alias);
    await refused(alias);
    await refused(dir + "/.");
    chmodSync(dir, 0o755);
    await refused(dir);
    chmodSync(dir, 0o700);
    const occupied = join(dir, "view.sock");
    writeFileSync(occupied, "in use");
    await refused(dir);
    expect(readFileSync(occupied, "utf8")).toBe("in use");
  } finally { await server.stop(true); }
}));

unix("the helper leaves when the launcher dies even if both sockets remain open", () => launch(async dir => {
  const { server } = appServer(dir);
  const launcher = Bun.spawn(["/bin/sh", "-c", '"$@" & wait', "launch", ...source, dir]);
  try {
    const tui = new WebSocket(await viewAddress(dir));
    expect(await open(tui)).toBe(true);
    const closed = new Promise<boolean>(resolve => { tui.onclose = () => resolve(true); });
    launcher.kill("SIGKILL");
    await launcher.exited;
    // codex-view detects a dead launcher by polling its parent once a second. A busy runner can delay
    // that timer, so allow several polls while keeping the failure bounded.
    expect(await Promise.race([closed, Bun.sleep(5000).then(() => false)])).toBe(true);
  } finally {
    launcher.kill();
    await server.stop(true);
  }
}));
