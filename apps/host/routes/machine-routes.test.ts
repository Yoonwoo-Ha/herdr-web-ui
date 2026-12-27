import { expect, it, spyOn } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SocketOwner } from "../core/connections.ts";
import { testGitEnv } from "../../../scripts/test-git.ts";
import { createServer } from "../index.ts";
import type { MachineHc } from "../services/files/machine-files.ts";
import { handleRequest } from "./dispatch.ts";

it("cancels only the pending remote terminal when its browser disconnects", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-terminal-opening-"));
  const token = "terminal-opening-test";
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token, machines: true, sidecar: false, tailscaleOwner: null, accountService: { url: "off" } });
  const machines = app.context.services.core.machines!;
  const pending = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<Response>();
  const disconnected = Promise.withResolvers<void>();
  let pendingFirst = true;
  const bridge = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request, server) {
      if (pendingFirst) {
        pendingFirst = false;
        request.signal.addEventListener("abort", () => disconnected.resolve(), { once: true });
        pending.resolve();
        return answer.promise;
      }
      return server.upgrade(request) ? undefined : new Response(null, { status: 400 });
    },
    websocket: { message() {} },
  });
  let tracked = 0;
  const endpoint = spyOn(machines, "endpoint").mockReturnValue({ url: bridge.url.origin, token: "test" });
  const track = spyOn(machines, "trackTerminal").mockImplementation(() => { tracked++; return () => { tracked--; }; });
  const upgraded: SocketOwner[] = [];
  const origin = `http://127.0.0.1:${app.port}`;
  const open = (signal: AbortSignal) => handleRequest(new Request(`${origin}/ws?machine_id=desk`, {
    signal, headers: { origin, host: new URL(origin).host, authorization: `Bearer ${token}` },
  }), {
    ...app.context,
    requestIP: () => ({ address: "127.0.0.1" }),
    upgrade(_request, { data }) { upgraded.push(data.relay!); return true; },
  });
  try {
    const first = new AbortController();
    const opening = open(first.signal);
    await pending.promise;
    expect(tracked).toBe(1);
    const second = new AbortController();
    expect(await open(second.signal)).toBeUndefined();
    expect(tracked).toBe(2);
    first.abort();
    expect(tracked).toBe(1);
    expect((await opening)?.status).toBe(502);
    await disconnected.promise;
    expect(upgraded).toHaveLength(1);
    // Once upgraded, only the socket owner should release the relay.
    second.abort();
    expect(tracked).toBe(1);
    upgraded[0]!.close();
    expect(tracked).toBe(0);
    expect((await open(first.signal))?.status).toBe(502);
    expect(endpoint).toHaveBeenCalledTimes(2);
  } finally {
    answer.resolve(new Response(null, { status: 503 }));
    for (const relay of upgraded) relay.close();
    endpoint.mockRestore();
    track.mockRestore();
    await bridge.stop(true);
    await app.stop();
    rmSync(stateDir, { recursive: true, force: true });
  }
});

it("refuses local-alias file routes when localFiles is false instead of reaching local disk (#6562)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-local-alias-files-"));
  const stateDir = join(dir, "state");
  const diskDir = join(dir, "disk");
  const token = "local-alias-files-test";
  writeFileSync(join(dir, "secret.txt"), "local-only");
  const app = createServer({
    port: 0, hostname: "127.0.0.1", stateDir, token,
    machines: true, localFiles: false, sidecar: false, tailscaleOwner: null, accountService: { url: "off" },
  });
  const origin = `http://127.0.0.1:${app.port}`;
  const host = new URL(origin).host;
  const q = encodeURIComponent;
  const ask = (path: string, init: RequestInit = {}, extraHeaders: Record<string, string> = {}) =>
    handleRequest(new Request(`${origin}${path}`, {
      ...init,
      headers: {
        origin, host, authorization: `Bearer ${token}`,
        ...(init.method && init.method !== "GET" ? { "x-herdr-machine": "1" } : {}),
        ...extraHeaders,
      },
    }), { ...app.context, requestIP: () => ({ address: "127.0.0.1" }) });
  const error = async (res: Response | undefined) => [res?.status, ((await res!.json()) as { error: { code: string } }).error.code];
  try {
    // Every OTHER_MACHINE_FILES endpoint reachable via /api/machines/local/... is refused with 501 unsupported.
    for (const [path, init] of [
      [`/api/machines/local/workspace/diff/files?directory=${q(dir)}`, {}],
      [`/api/machines/local/workspace/git/log?directory=${q(dir)}`, {}],
      [`/api/machines/local/workspace/pr?directory=${q(dir)}`, {}],
      [`/api/machines/local/workspace/directories?path=${q(dir)}`, {}],
      ["/api/machines/local/workspace/directories", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: dir, name: "leaked" }),
      }],
      ["/api/machines/local/pane/files?pane_id=t1", {}],
      ["/api/machines/local/pane/docs?pane_id=t1", {}],
      ["/api/machines/local/pane/image", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pane_id: "t1" }),
      }],
      // Dot segments normalize onto the local alias file routes and must still be refused with 501.
      [`/api/machines/local/workspace/./directories?path=${q(dir)}`, {}],
      [`/api/machines/local/workspace/%2e/directories?path=${q(dir)}`, {}],
    ] as const) {
      expect([path, ...await error(await ask(path, init))]).toEqual([path, 501, "unsupported"]);
    }
    expect(existsSync(join(dir, "leaked"))).toBe(false);
    expect(existsSync(diskDir)).toBe(false);

    // /api/machines/local/fs/... is not a registered local alias endpoint and is refused with 400 invalid_route.
    expect(await error(await ask(`/api/machines/local/fs/file?path=${q(join(dir, "secret.txt"))}`))).toEqual([400, "invalid_route"]);

    // Case variations, encoded alias/segments, double slashes, and trailing slashes never reach local disk.
    for (const [path, status, code] of [
      [`/api/machines/LOCAL/workspace/directories?path=${q(dir)}`, 503, "machine_offline"],
      [`/api/machines/lo%63al/workspace/directories?path=${q(dir)}`, 503, "machine_offline"],
      [`/api/machines/local//workspace/directories?path=${q(dir)}`, 404, "not_found"],
      [`/api/machines/local/workspace/directories/?path=${q(dir)}`, 404, "not_found"],
      [`/api/machines/local/workspace%2Fdirectories?path=${q(dir)}`, 404, "not_found"],
      [`/api/machines/local/workspace/DIRECTORIES?path=${q(dir)}`, 404, "not_found"],
      ["/api/machines/local/pane/%66iles?pane_id=t1", 404, "not_found"],
    ] as const) {
      expect([path, ...await error(await ask(path))]).toEqual([path, status, code]);
    }

    // Cross-origin requests on the local alias still fail the origin guard first.
    expect(await error(await ask(`/api/machines/local/workspace/diff/files?directory=${q(dir)}`, {}, { origin: "https://elsewhere.example" }))).toEqual([403, "invalid_origin"]);
  } finally {
    await app.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("looks up, clones and lists nothing on this disk for a machine of herdr-core", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-other-machine-git-")), token = "other-machine-git-test", from = join(dir, "from", "web.git"), into = join(dir, "web");
  expect(Bun.spawnSync(["git", "init", "-q", "--bare", from], { env: testGitEnv() }).success).toBe(true);
  // what is asked of github.com is read from that folder
  const env = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.${join(dir, "from")}/.insteadOf`, GIT_CONFIG_VALUE_0: "https://github.com/acme/" }, was = Object.keys(env).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, env);
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir: join(dir, "state"), token, machines: true, localFiles: false, sidecar: false, tailscaleOwner: null, accountService: { url: "off" } }), origin = `http://127.0.0.1:${app.port}`;
  try {
    for (const alias of ["", "machines/local/"]) for (const [path, body] of [["git-resolve", { input: "acme/web" }], ["clone", { clone_url: "https://github.com/acme/web.git", target_dir: into }], ["prs", null]] as const) {
      const answer = await handleRequest(new Request(`${origin}/api/${alias}workspace/${path}`, {
        ...body && { method: "POST", body: JSON.stringify(body) }, headers: { origin, host: new URL(origin).host, authorization: `Bearer ${token}`, "x-herdr-machine": "1", "content-type": "application/json" },
      }), { ...app.context, requestIP: () => ({ address: "127.0.0.1" }) });
      expect([alias, path, answer?.status, existsSync(into)]).toEqual([alias, path, 501, false]);
    }
  } finally {
    for (const [name, value] of was) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    await app.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("delegates supported local-alias file reads to machineFiles when localFiles is false (#6562)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-local-alias-machine-files-"));
  const stateDir = join(dir, "state");
  const token = "local-alias-machine-files-test";
  const calls: string[] = [];
  const hc: MachineHc = {
    hello: async () => ({ version: "0.1.18", core: { id: "core", name: "core" }, methods: ["machine.exec"], features: [] }),
    call: (async (method: string) => {
      calls.push(method);
      const stdout = Buffer.from("/remote-home\0/remote-dir\0d 0 sub\0").toString("base64");
      return { code: 0, signal: null, ms: 1, timed_out: false, truncated: false, stdout, stderr: "" };
    }) as MachineHc["call"],
  };
  const app = createServer({
    port: 0, hostname: "127.0.0.1", stateDir, token,
    machines: true, localFiles: false, machineFiles: () => hc, sidecar: false, tailscaleOwner: null, accountService: { url: "off" },
  });
  const origin = `http://127.0.0.1:${app.port}`;
  const host = new URL(origin).host;
  const ask = (path: string) =>
    handleRequest(new Request(`${origin}${path}`, { headers: { origin, host, authorization: `Bearer ${token}` } }), {
      ...app.context, requestIP: () => ({ address: "127.0.0.1" }),
    });
  try {
    const listed = await ask("/api/machines/local/workspace/directories?path=/remote-dir");
    expect(listed?.status).toBe(200);
    expect(await listed!.json()).toMatchObject({ path: "/remote-dir", home: "/remote-home", directories: ["sub"] });
    expect(calls).toEqual(["machine.exec"]);

    const diff = await ask(`/api/machines/local/workspace/diff/files?directory=${encodeURIComponent(dir)}`);
    expect(diff?.status).toBe(501);
    expect(((await diff!.json()) as { error: { code: string } }).error.code).toBe("unsupported");
  } finally {
    await app.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
