import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AGENT_CATALOG, catalogPlatform, type AgentCatalogResponse } from "../../../packages/protocol/agent-catalog.ts";
import { AgentDetector, catalogLocator, runVersion } from "../panes/agent-catalog-detect.ts";
import { handleAgentCatalogRequest } from "./agent-catalog-routes.ts";
import type { LoginPathProbe } from "../platform/login-shell.ts";
import { createServer } from "../index.ts";
import * as runtime from "../herdr-core/runtime.ts";
import { handleMachineRequest } from "./machine-api.ts";
import type { MachineManager } from "../services/machines/machines.ts";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";

const BROWSER_TOKEN = "catalog-browser-token";
const WATCH_TOKEN = "w".repeat(64);

describe("GET /api/agent-catalog", () => {
  let server: ReturnType<typeof createServer>;
  let root: string;
  let bin: string;
  let profileChecks = 0;
  const savedPath = process.env["PATH"];
  const url = (path: string) => `http://127.0.0.1:${server.port}${path}`;
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "ovis-catalog-route-"));
    bin = join(root, "bin");
    mkdirSync(bin);
    const state = join(root, "state");
    mkdirSync(state);
    writeFileSync(join(state, "devices.json"), JSON.stringify({ gate_closed_at: new Date().toISOString(), devices: [{ id: "0123456789abcdef", label: "Watch fixture", role: "watch", token_hash: createHash("sha256").update(WATCH_TOKEN).digest("hex"), created_at: new Date().toISOString(), last_seen_at: null }] }), { mode: 0o600 });
    const home = join(root, "home");
    const agyData = join(home, ".gemini", "antigravity-cli");
    mkdirSync(agyData, { recursive: true });
    writeFileSync(join(agyData, "settings.json"), '{"modelProvider":"gemini"}');
    const probe: LoginPathProbe = Object.assign(async () => ({ path: "/nonexistent" }), {
      profileRevision: async () => { profileChecks++; return 0; },
    });
    const agentDetector = new AgentDetector({ locate: catalogLocator({ probe }), home, env: {} });
    server = createServer({ port: 0, hostname: "127.0.0.1", stateDir: state, token: BROWSER_TOKEN, machines: false, sidecar: false, tailscaleOwner: null, agentDetector });
  });
  afterEach(() => { process.env["PATH"] = savedPath; });
  afterAll(async () => {
    await server.stop();
    rmSync(root, { recursive: true, force: true });
  });

  it.skipIf(process.platform === "win32")("discovers a newly installed CLI for sign-in on the same server as Settings (#8729)", async () => {
    const dir = join(root, "home", ".local", "bin"), cli = join(dir, "codex");
    process.env["PATH"] = bin;
    const installed = async (headers: Record<string, string>) => {
      const answer = await fetch(url("/api/usage/login?providers=codex"), { headers });
      expect(answer.status).toBe(200);
      return (await answer.json()).providers[0].installed;
    };
    expect(await installed(bearer(BROWSER_TOKEN))).toBe(false);
    mkdirSync(dir, { recursive: true });
    writeFileSync(cli, "#!/bin/sh\necho 'codex-cli 0.163.0'\n", { mode: 0o755 });
    try {
      const catalog: AgentCatalogResponse = await (await fetch(url("/api/agent-catalog"), { headers: bearer(BROWSER_TOKEN) })).json();
      expect(catalog.agents.find((row) => row.id === "codex")?.state).toMatchObject({ installed: true, on_path: false });
      expect(await installed(bearer(BROWSER_TOKEN))).toBe(true);
      const before = profileChecks;
      expect(await installed({ cookie: `ovis_device=${WATCH_TOKEN}`, "x-forwarded-for": "100.64.0.9" })).toBe(false);
      expect(profileChecks).toBe(before);
    } finally { rmSync(cli); }
  });

  it.skipIf(process.platform === "win32")("lists every catalog agent with this platform's commands and what is installed here", async () => {
    writeFileSync(join(bin, "claude"), "#!/bin/sh\necho '2.1.311 (Claude Code)'\n");
    chmodSync(join(bin, "claude"), 0o755);
    writeFileSync(join(bin, "agy"), "#!/bin/sh\necho '1.5.14'\n");
    chmodSync(join(bin, "agy"), 0o755);
    process.env["PATH"] = bin;
    const response = await fetch(url("/api/agent-catalog"), { headers: bearer(BROWSER_TOKEN) });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json() as AgentCatalogResponse;
    const platform = catalogPlatform(process.platform)!;
    expect(body.platform).toBe(platform);
    expect(body.agents.map((agent) => agent.id)).toEqual(AGENT_CATALOG.map((entry) => entry.id));
    const claude = body.agents.find((agent) => agent.id === "claude")!;
    expect(claude.install).toEqual(AGENT_CATALOG.find((entry) => entry.id === "claude")!.install[platform]);
    expect(claude.state).toEqual({ installed: true, binary: "claude", on_path: true, version: "2.1.311", version_error: null, meets_min_version: true });
    expect(body.agents.filter((agent) => Object.hasOwn(agent.state, "auth_mode")).map((agent) => [agent.id, agent.state.auth_mode])).toEqual([["agy", "gemini-api-key"]]);
    expect(body.agents.find((agent) => agent.id === "grok")!.state.installed).toBe(false);
  });

  it("says why an agent has no command on a platform", async () => {
    const detector = new AgentDetector({ home: root, env: {}, locate: async () => null });
    const response = await handleAgentCatalogRequest(new Request("http://x/api/agent-catalog"), "/api/agent-catalog", detector, "windows");
    const body = await response!.json() as AgentCatalogResponse;
    const dsh = body.agents.find((agent) => agent.id === "dsh-tui")!;
    expect([dsh.install, typeof dsh.no_install]).toEqual([null, "string"]);
  });

  it("answers a watch device and the owner, and refuses no credential and a write", async () => {
    process.env["PATH"] = bin;
    const checks = profileChecks;
    expect((await fetch(url("/api/agent-catalog"))).status).toBe(401);
    const watched = await fetch(url("/api/agent-catalog"), { headers: { cookie: `ovis_device=${WATCH_TOKEN}`, "x-forwarded-for": "100.64.0.9" } });
    expect(watched.status).toBe(200);
    expect((await fetch(url("/api/agent-catalog?profile-recheck=0"), { headers: bearer(BROWSER_TOKEN) })).status).toBe(200);
    expect(profileChecks).toBe(checks);
    expect((await fetch(url("/api/agent-catalog"), { headers: bearer(BROWSER_TOKEN) })).status).toBe(200);
    expect(profileChecks).toBeGreaterThan(checks);
    const watchPost = await fetch(url("/api/agent-catalog"), { method: "POST", headers: { cookie: `ovis_device=${WATCH_TOKEN}`, "x-forwarded-for": "100.64.0.9", origin: url("") } });
    expect([watchPost.status, ((await watchPost.json()) as { error: { code: string } }).error.code]).toEqual([403, "read_only"]);
    const post = await fetch(url("/api/agent-catalog"), { method: "POST", headers: { ...bearer(BROWSER_TOKEN), origin: url("") } });
    expect([post.status, ((await post.json()) as { error: { code: string } }).error.code]).toEqual([400, "method_not_allowed"]);
  });

  it("answers another machine of the core as unknown, with nothing to install or sign in to from this PC", async () => {
    writeFileSync(join(bin, "claude"), "#!/bin/sh\necho '2.1.311 (Claude Code)'\n");
    chmodSync(join(bin, "claude"), 0o755);
    process.env["PATH"] = bin;
    const machine = spyOn(runtime, "hcMachine").mockReturnValue({ name: "lab", id: "lab-id" });
    try {
      const body = await (await fetch(url("/api/agent-catalog"), { headers: bearer(BROWSER_TOKEN) })).json() as AgentCatalogResponse;
      expect(body.platform).toBeNull();
      expect(body.agents.map((agent) => agent.id)).toEqual(AGENT_CATALOG.map((entry) => entry.id));
      for (const agent of body.agents) {
        expect(agent.install).toBeNull();
        expect(agent.state).toEqual({ installed: null, binary: null, on_path: null, version: null, version_error: null, meets_min_version: null });
      }
      const refused = await fetch(url("/api/agent-catalog/install"), { method: "POST", headers: { ...bearer(BROWSER_TOKEN), origin: url(""), "content-type": "application/json" }, body: JSON.stringify({ agent: "codex" }) });
      expect([refused.status, ((await refused.json()) as { error: { code: string } }).error.code]).toEqual([409, "other_machine"]);
    } finally {
      machine.mockRestore();
    }
  });

  it("reaches another PC's catalog through the PC proxy with its endpoint's token", async () => {
    process.env["PATH"] = bin;
    const manager = { endpoint: (id: string) => id === "remote" ? { url: url(""), token: BROWSER_TOKEN } : null, trackTerminal: () => () => {} } as unknown as MachineManager;
    const response = await handleMachineRequest(new Request("http://127.0.0.1/api/machines/remote/agent-catalog"), manager);
    expect(response.status).toBe(200);
    const direct = await (await fetch(url("/api/agent-catalog"), { headers: bearer(BROWSER_TOKEN) })).json();
    expect(await response.json()).toEqual(direct);
  });

  it.each([["", "codex"], ["?providers=claude", null], ["?providers=codex", "codex"]] as const)("only advertises Codex usage to catalog clients that know it (%s)", async (query, provider) => {
    const response = await fetch(url(`/api/agent-catalog${query}`), { headers: bearer(BROWSER_TOKEN) });
    expect(response.status).toBe(200);
    const catalog: AgentCatalogResponse = await response.json();
    expect(catalog.agents.find(({ id }) => id === "codex")?.sign_in?.provider).toBe(provider);
  });
});

it("says why the interactive shell's PATH was not read, and has Check again read it afresh", async () => {
  let rereads = 0;
  let problem: string | null = "/bin/zsh -l timed out after 2000 ms";
  const probe: LoginPathProbe = Object.assign(async () => ({ path: "/nonexistent" }), { reread: () => { rereads += 1; problem = null; }, problem: () => problem });
  await withTempDir("ovis-catalog-problem-", async (home) => {
    const detector = new AgentDetector({ locate: catalogLocator({ probe, servicePath: () => "/nonexistent" }), home, env: {} });
    const read = async (query: string, readOnly = false) => (await (await handleAgentCatalogRequest(new Request(`http://ovis/api/agent-catalog${query}`), "/api/agent-catalog", detector, "linux", readOnly))!.json()) as AgentCatalogResponse;
    expect((await read("")).path_problem).toBe("/bin/zsh -l timed out after 2000 ms");
    expect(rereads).toBe(0);
    // a watching device reads it as kept: it never has the user's shell run again
    expect((await read("?recheck=1", true)).path_problem).toBe("/bin/zsh -l timed out after 2000 ms");
    expect(rereads).toBe(0);
    const again = await read("?recheck=1");
    expect(rereads).toBe(1);
    expect("path_problem" in again).toBe(false);
  });
});

it("serves the first agent catalog GET from the startup warm cache without another version read", async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-catalog-warm-"));
  const executable = join(root, "claude");
  writeFileSync(executable, "fixture executable");
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const warmed = Promise.withResolvers<void>();
  const overlapping = Promise.withResolvers<void>();
  let reads = 0;
  let claudeCalls = 0;
  class Detector extends AgentDetector {
    override async state(...args: Parameters<AgentDetector["state"]>) {
      const pending = super.state(...args);
      if (args[0].id === "claude" && ++claudeCalls === 2) overlapping.resolve();
      const state = await pending;
      if (args[0].id === "claude") warmed.resolve();
      return state;
    }
  }
  const agentDetector = new Detector({
    locate: async (binary) => binary === "claude" ? executable : null,
    home: root,
    env: {},
    run: async () => {
      reads++;
      started.resolve();
      await release.promise;
      return { stdout: "2.1.311", stderr: "", exitCode: 0, timedOut: false };
    },
  });
  const server = createServer({ port: 0, hostname: "127.0.0.1", stateDir: root, token: "", machines: false, sidecar: false, tailscaleOwner: null, agentDetector });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("startup catalog signal did not arrive")), 2_000);
  });
  try {
    server.warmAgentCatalog();
    await Promise.race([started.promise, deadline]);
    expect((await fetch(`http://127.0.0.1:${server.port}/api/health?scope=bridge`)).status).toBe(200);
    const duringWarmup = fetch(`http://127.0.0.1:${server.port}/api/agent-catalog`);
    await Promise.race([overlapping.promise, deadline]);
    release.resolve();
    const overlappingResponse = await Promise.race([duringWarmup, deadline]);
    expect(overlappingResponse.status).toBe(200);
    const overlappingBody: AgentCatalogResponse = await overlappingResponse.json();
    expect(overlappingBody.agents.find((agent) => agent.id === "claude")?.state.version).toBe("2.1.311");
    await Promise.race([warmed.promise, deadline]);
    expect(reads).toBe(1);
    const response = await fetch(`http://127.0.0.1:${server.port}/api/agent-catalog`);
    const body: AgentCatalogResponse = await response.json();
    expect(response.status).toBe(200);
    expect(body.agents.find((agent) => agent.id === "claude")?.state.version).toBe("2.1.311");
    expect(reads).toBe(1);
  } finally {
    clearTimeout(timer);
    release.resolve();
    await server.stop();
    rmSync(root, { recursive: true, force: true });
  }
}, 5_000);

it("a GET during the warm-up joins its version reads: no agent's --version runs twice, queued ones included", async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-catalog-warm-join-"));
  const ids = ["claude", "codex", "omp", "opencode", "grok", "pi"];
  const executables = new Map(ids.map((id) => [id, join(root, id)]));
  for (const path of executables.values()) writeFileSync(path, "fixture executable");
  const runs = new Map<string, number>();
  const release = Promise.withResolvers<void>();
  const first = Promise.withResolvers<void>();
  const asked = new Map<string, number>();
  const bothAsked = Promise.withResolvers<void>();
  class Detector extends AgentDetector {
    override async state(...args: Parameters<AgentDetector["state"]>) {
      const pending = super.state(...args);
      if (ids.includes(args[0].id)) {
        asked.set(args[0].id, (asked.get(args[0].id) ?? 0) + 1);
        if (ids.every((id) => (asked.get(id) ?? 0) >= 2)) bothAsked.resolve();
      }
      return pending;
    }
  }
  const agentDetector = new Detector({
    locate: async (binary) => executables.get(binary) ?? null,
    home: root,
    env: {},
    run: async (executable) => {
      runs.set(executable, (runs.get(executable) ?? 0) + 1);
      first.resolve();
      await release.promise;
      return { stdout: "1.0.0", stderr: "", exitCode: 0, timedOut: false };
    },
  });
  const server = createServer({ port: 0, hostname: "127.0.0.1", stateDir: root, token: "", machines: false, sidecar: false, tailscaleOwner: null, agentDetector });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("the catalog did not answer")), 3_000); });
  try {
    server.warmAgentCatalog();
    await Promise.race([first.promise, deadline]);
    const during = fetch(`http://127.0.0.1:${server.port}/api/agent-catalog`);
    await Promise.race([bothAsked.promise, deadline]);
    release.resolve();
    const response = await Promise.race([during, deadline]);
    const body: AgentCatalogResponse = await response.json();
    expect(body.agents.filter((agent) => ids.includes(agent.id)).map((agent) => agent.state.version)).toEqual(ids.map(() => "1.0.0"));
    expect([...runs.values()].every((count) => count === 1)).toBe(true);
    expect(runs.size).toBe(ids.length);
  } finally {
    clearTimeout(timer);
    release.resolve();
    await server.stop();
    rmSync(root, { recursive: true, force: true });
  }
}, 5_000);

it("does not warm the agent catalog until explicitly requested", async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-catalog-no-warm-"));
  const agentDetector = new AgentDetector({ locate: async () => null, home: root, env: {} });
  const state = spyOn(agentDetector, "state");
  const server = createServer({ port: 0, hostname: "127.0.0.1", stateDir: root, token: "", machines: false, sidecar: false, tailscaleOwner: null, agentDetector });
  try {
    expect(state).not.toHaveBeenCalled();
  } finally {
    await server.stop();
    state.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

it("runs and looks up nothing for a device that only watches, which gets what is known already", async () => {
  await withTempDir("ovis-catalog-watched-", async (home) => {
    const claude = join(home, "claude");
    writeFileSync(claude, "fixture executable");
    let runs = 0, lookups = 0;
    const detector = new AgentDetector({ home, env: {}, locate: async (binary) => { lookups++; return binary === "claude" ? claude : null; }, run: async () => { runs++; return { stdout: `2.1.${runs}`, stderr: "", exitCode: 0, timedOut: false }; } });
    const read = async (readOnly: boolean, looks?: boolean): Promise<AgentCatalogResponse> => (await handleAgentCatalogRequest(new Request("http://ovis/api/agent-catalog?recheck=1"), "/api/agent-catalog", detector, "linux", readOnly, looks))!.json() as Promise<AgentCatalogResponse>;
    const state = (catalog: AgentCatalogResponse) => catalog.agents.find((agent) => agent.id === "claude")!.state;
    // nobody who drives this PC has looked yet, and one that watches it from another PC is told no more
    for (const catalog of [await read(true), await read(false, false)]) {
      expect(catalog.agents.map((agent) => agent.id)).toEqual(AGENT_CATALOG.map((entry) => entry.id));
      expect(catalog.agents.every((agent) => agent.state.installed === null && agent.state.version === null)).toBe(true);
    }
    expect([runs, lookups]).toEqual([0, 0]);
    expect(state(await read(false))).toMatchObject({ installed: true, version: "2.1.1" });
    const looked = lookups;
    // also once the agent is another one
    writeFileSync(claude, "another fixture executable");
    expect(state(await read(true))).toMatchObject({ installed: true, version: "2.1.1" });
    expect([runs, lookups]).toEqual([1, looked]);
    expect(state(await read(false))).toMatchObject({ version: "2.1.2" });
    expect(state(await read(true))).toMatchObject({ version: "2.1.2" });
  });
});

it("checks installer state before looking for agents and omits it for watchers", async () => {
  const steps: string[] = [], installs = { claude: { pane_id: "w1:p9", ended: true } };
  const detector = new AgentDetector({ home: "/nonexistent", env: {}, locate: async (binary) => { if (binary === "claude") steps.push("agents"); return null; } });
  const read = async (readOnly: boolean, looks?: boolean, begun = async (): Promise<AgentCatalogResponse["installs"]> => { await Promise.resolve(); steps.push("installs"); return installs; }): Promise<AgentCatalogResponse> => {
    steps.length = 0;
    return (await handleAgentCatalogRequest(new Request("http://ovis/api/agent-catalog"), "/api/agent-catalog", detector, "linux", readOnly, looks, begun))!.json() as Promise<AgentCatalogResponse>;
  };
  expect((await read(false)).installs).toEqual(installs);
  // an installer that has ended has put its agent in place by then
  expect(steps).toEqual(["installs", "agents"]);
  for (const [readOnly, looks] of [[true, undefined], [false, false]] as const) {
    expect(Object.hasOwn(await read(readOnly, looks), "installs")).toBe(false);
    expect(steps).toEqual([]);
  }
  // a runtime that does not answer takes nothing else away
  const without = await read(false, undefined, async () => { throw new Error("herdr did not answer"); });
  expect([Object.hasOwn(without, "installs"), without.agents.length]).toEqual([false, AGENT_CATALOG.length]);
});

it("logs a failed startup catalog warm-up and keeps serving requests", async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-catalog-warm-error-"));
  const logged = Promise.withResolvers<void>();
  const log = spyOn(console, "error").mockImplementation((message: unknown) => {
    if (typeof message === "string" && message.includes("agent catalog warm-up failed: fixture lookup failed")) logged.resolve();
  });
  const agentDetector = new AgentDetector({ locate: async () => { throw new Error("fixture lookup failed"); }, home: root, env: {} });
  const server = createServer({ port: 0, hostname: "127.0.0.1", stateDir: root, token: "", machines: false, sidecar: false, tailscaleOwner: null, agentDetector });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("warm-up failure was not logged")), 2_000);
  });
  try {
    server.warmAgentCatalog();
    await Promise.race([logged.promise, deadline]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("agent catalog warm-up failed: fixture lookup failed"));
    expect((await fetch(`http://127.0.0.1:${server.port}/api/health?scope=bridge`)).status).toBe(200);
  } finally {
    clearTimeout(timer);
    await server.stop();
    log.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === "win32")("kills held warm-up processes on stop without launching queued or new probes", async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-catalog-warm-stop-"));
  const started = Promise.withResolvers<void>();
  const ended = Promise.withResolvers<void>();
  let launches = 0;
  let versionRuns = 0;
  let exits = 0;
  const listener = Bun.listen({
    hostname: "127.0.0.1", port: 0,
    socket: {
      open() { if (++launches === 4) started.resolve(); },
      data() {},
      close() { if (++exits === 4) ended.resolve(); },
    },
  });
  const binaries = new Set(AGENT_CATALOG.flatMap((entry) => entry.detect.binaries));
  for (const binary of binaries) {
    const executable = join(root, binary);
    writeFileSync(executable, `#!${process.execPath}\nawait Bun.connect({ hostname: "127.0.0.1", port: ${listener.port}, socket: { data() {}, close() {} } });\nsetInterval(() => {}, 60000);\n`);
    chmodSync(executable, 0o755);
  }
  const pending: Promise<unknown>[] = [];
  class Detector extends AgentDetector {
    override state(...args: Parameters<AgentDetector["state"]>) {
      const state = super.state(...args);
      pending.push(state);
      return state;
    }
  }
  const agentDetector = new Detector({
    locate: async (binary) => binaries.has(binary) ? join(root, binary) : null, home: root, env: {},
    run: (...args) => { versionRuns++; return runVersion(...args); },
  });
  const server = createServer({ port: 0, hostname: "127.0.0.1", stateDir: root, token: "", machines: false, sidecar: false, tailscaleOwner: null, agentDetector });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("warm-up processes did not start or stop")), 5_000);
  });
  try {
    server.warmAgentCatalog();
    await Promise.race([started.promise, deadline]);
    expect(pending.length).toBeGreaterThan(launches);
    await server.stop();
    await Promise.race([Promise.all([ended.promise, ...pending]), deadline]);
    expect(exits).toBe(4);
    expect(launches).toBe(4);
    expect(versionRuns).toBe(4);
    const fresh = AGENT_CATALOG.find((entry) => entry.id === "claude");
    if (!fresh) throw new Error("fixture agent missing");
    writeFileSync(join(root, "claude"), "changed executable");
    await Promise.race([agentDetector.state(fresh, "linux"), deadline]);
    expect(versionRuns).toBe(4);
  } finally {
    clearTimeout(timer);
    await server.stop();
    listener.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
}, 10_000);
