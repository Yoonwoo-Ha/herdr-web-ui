import { expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeProjectDir, claudeStoreOf } from "../agents/claude/claude-store.ts";
import { ShellAgentLocator } from "../agents/shell-agents.ts";
import * as herdr from "../herdr/client.ts";
import { serveWire, type HerdrWire } from "../herdr/wire.ts";
import { launchedAgents } from "../panes/launched-agents.ts";
import { AgentController } from "./agent-controller.ts";
import { SessionManager } from "./session-manager.ts";

const created = { tab: { workspace_id: "w", tab_id: "t" }, root_pane: { pane_id: "p", terminal_id: "term-p" } };

function serve(call: HerdrWire["call"]) {
  const saved = process.env["HERDR_SOCKET"];
  const socket = process.platform === "win32" ? "\\\\.\\pipe\\ovis-session-manager-test" : "/nonexistent/ovis-session-manager-test.sock";
  const stop = serveWire(socket, { call, subscribe: () => { throw new Error("no subscriptions"); } });
  process.env["HERDR_SOCKET"] = socket;
  return { [Symbol.dispose]() {
    stop();
    if (saved === undefined) delete process.env["HERDR_SOCKET"];
    else process.env["HERDR_SOCKET"] = saved;
  } };
}

it.each(["workspace", "tab"])("distinguishes a cancelled %s creation from a stale reply", async kind => {
  let runtime = "one";
  const sessions = new SessionManager(() => runtime);
  const calls: string[] = [];
  const target = kind === "workspace" ? {} : { workspaceId: "w" };
  using _wire = serve(async method => {
    calls.push(method);
    runtime = "three";
    return { result: created };
  });
  const creating = sessions.create(target);
  runtime = "two";
  await expect(creating).rejects.toMatchObject({ code: "cancelled" });
  expect(calls).toEqual([]);
  await expect(sessions.create(target)).rejects.toMatchObject({ code: "connect_failed" });
  expect(calls).toEqual([`${kind}.create`]);
  expect(await sessions.create(target)).toEqual({ workspace_id: "w", pane_id: "p", terminal_id: "term-p" });
});

it("checks all queued closes at dispatch and keeps a confirmed workspace close", async () => {
  let runtime = "one";
  const sessions = new SessionManager(() => runtime);
  const calls: string[] = [];
  const ready = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  using _wire = serve(async method => {
    calls.push(method);
    if (method === "pane.focus") { ready.resolve(); await release.promise; }
    if (method === "workspace.close") runtime = "three";
    return { result: {} };
  });
  let changed = 0;
  const workspace = { workspaceId: "w", group: true, changed: () => { changed++; } };
  const focus = herdr.paneFocus("p");
  await ready.promise;
  const queued = Promise.allSettled([sessions.close({ paneId: "p" }), sessions.close({ tabId: "t" }), sessions.close(workspace)]);
  runtime = "two";
  release.resolve();
  await focus;
  for (const result of await queued) expect(result).toMatchObject({ status: "rejected", reason: { code: "cancelled" } });
  expect(calls).toEqual(["pane.focus"]);
  expect(changed).toBe(0);
  await sessions.close(workspace);
  expect(calls).toEqual(["pane.focus", "workspace.close"]);
  expect(changed).toBe(1);
});

it.each(["first attempt", "agent_name_taken", "agent_pane_busy"])("never sends a launch whose roster read crossed replacement (%s)", async attempt => {
  let runtime = "one", starts = 0, reads = 0;
  const agents = new AgentController({}, new SessionManager(() => runtime));
  using _wire = serve(async method => {
    if (method === "workspace.create") return { result: created };
    if (method === "session.snapshot") {
      if (++reads === (attempt === "first attempt" ? 1 : 2)) runtime = "two";
      return { result: { snapshot: { agents: [] } } };
    }
    if (method === "agent.start" && ++starts === 1 && attempt !== "first attempt") return { error: { code: attempt, message: attempt } };
    return { result: {} };
  });
  await expect(agents.open({}, { kind: "claude" })).rejects.toMatchObject({ code: "connect_failed" });
  expect(starts).toBe(attempt === "first attempt" ? 0 : 1);
  expect(reads).toBe(starts + 1);
});

it.each([true, false])("checks the launch reply before returning a pane without a first message (started %s)", async started => {
  let runtime = "one";
  const agents = new AgentController({}, new SessionManager(() => runtime));
  using _wire = serve(async method => {
    if (method === "tab.create") return { result: created };
    runtime = "two";
    return started ? { result: {} } : { error: { code: "agent_start_failed", message: "no agent" } };
  });
  const record = spyOn(launchedAgents, "launched");
  try {
    await expect(agents.open({ workspaceId: "w" }, { kind: "claude", name: "given" })).rejects.toMatchObject({ code: "connect_failed" });
    expect(record).not.toHaveBeenCalled();
  } finally { record.mockRestore(); }
});

it("does not type into the replacement shell after a slow executable lookup", async () => {
  let runtime = "one";
  const locator = new ShellAgentLocator({ probe: null });
  const found = spyOn(locator, "executable").mockImplementation(async () => { runtime = "two"; return "/fixture/omo"; });
  const agents = new AgentController({}, new SessionManager(() => runtime), locator);
  const writes: string[] = [];
  using _wire = serve(async method => {
    if (method === "workspace.create") return { result: created };
    if (method.startsWith("pane.send_")) writes.push(method);
    return { result: {} };
  });
  try {
    await expect(agents.open({}, { kind: "omo" })).rejects.toMatchObject({ code: "connect_failed" });
    expect(found).toHaveBeenCalledTimes(1);
    expect(writes).toEqual([]);
  } finally { found.mockRestore(); await locator.stop(); }
});

it.each(["launch", "cleanup", "stable"])("keeps a resume in its source runtime through queued cleanup (%s)", async step => {
  const home = mkdtempSync(join(tmpdir(), "ovis-resume-runtime-"));
  const session = "00000000-0000-4000-8000-000000000001";
  const cwd = join(home, "project");
  const folder = join(home, ".claude", "projects", claudeProjectDir(cwd));
  mkdirSync(folder, { recursive: true });
  const row = { type: "user", cwd, sessionId: session, timestamp: "2026-10-01T09:00:00.000Z", message: { role: "user", content: "fixture" } };
  writeFileSync(join(folder, `${session}.jsonl`), `${JSON.stringify(row)}\n`);
  let runtime = "one";
  const agents = new AgentController({}, new SessionManager(() => runtime));
  const release = Promise.withResolvers<void>();
  const writes: string[] = [];
  using _wire = serve(async method => {
    if (method === "pane.focus") { await release.promise; return { result: {} }; }
    if (method === "session.snapshot") {
      if (step === "launch" && writes.includes("tab.create")) runtime = "two";
      return { result: { snapshot: {
        agents: [], workspaces: [{ workspace_id: "w" }], tabs: [{ tab_id: "source", workspace_id: "w", number: 1 }],
        panes: [{ workspace_id: "w", tab_id: "source", pane_id: "source", cwd }],
      } } };
    }
    writes.push(method);
    return { result: method === "tab.create" ? created : {} };
  });
  const focus = herdr.paneFocus("source");
  const close = herdr.tabClose;
  const queued = spyOn(herdr, "tabClose").mockImplementation((...args) => {
    const pending = close(...args);
    if (step === "cleanup") runtime = "two";
    release.resolve();
    return pending;
  });
  try {
    const store = await claudeStoreOf(null, home, {});
    const resuming = agents.resume({ workspace_id: "w", pane_id: "source", agent: "claude", session_id: session, store_key: store!.key }, {
      stores: { home, env: {} }, platform: "darwin", launchCheckMs: 0,
      paneProcesses: async () => ({ foreground_processes: [{ pid: 1, name: "bash", argv: ["bash"] }] }),
      launchSource: async () => ({ state: "absent" }),
    }, () => false);
    if (step === "stable") {
      expect(await resuming).toMatchObject({ status: 409, error: { code: "launch_store_unknown" } });
      expect(writes).toEqual(["tab.create", "agent.start", "tab.close"]);
    } else {
      await expect(resuming).rejects.toMatchObject({ code: step === "launch" ? "connect_failed" : "cancelled" });
      expect(writes).toEqual(step === "launch" ? ["tab.create"] : ["tab.create", "agent.start"]);
    }
  } finally {
    queued.mockRestore();
    release.resolve();
    await focus;
    launchedAgents.forget("p");
    rmSync(home, { recursive: true, force: true });
  }
});
