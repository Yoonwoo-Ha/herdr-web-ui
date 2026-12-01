import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as herdr from "./herdr/client.ts";
import { HerdrError } from "./herdr/client.ts";
import { createServer } from "./index.ts";
import { handleTasksRequest } from "./tasks-routes.ts";

function paneNow(pane_id: string, agent: string) {
  return spyOn(herdr, "paneGet").mockResolvedValue({ pane_id, agent, agent_status: "idle", focused: false, revision: 1, terminal_id: "term", tab_id: "t", workspace_id: "w" });
}

describe("GET /api/pane/omo-tasks", () => {
  let server: ReturnType<typeof createServer>;
  let stateDir: string;
  const url = (path: string) => `http://127.0.0.1:${server.port}${path}`;
  const error = async (response: Response) => [response.status, ((await response.json()) as { error: { code: string } }).error.code];

  beforeAll(() => {
    stateDir = mkdtempSync(join(tmpdir(), "ovis-tasks-route-"));
    server = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "", machines: false, sidecar: false });
  });
  afterAll(() => {
    server.stop();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it("wants GET and a pane", async () => {
    expect(await error(await fetch(url("/api/pane/omo-tasks?pane_id=w1:p1"), { method: "POST", headers: { origin: url("") } }))).toEqual([400, "method_not_allowed"]);
    expect(await error(await fetch(url("/api/pane/omo-tasks")))).toEqual([400, "missing_pane_id"]);
  });

  it("answers no tasks and no runs, on this PC's clock, for a pane that runs neither OmO nor Claude Code", async () => {
    const get = spyOn(herdr, "paneGet").mockImplementation(async (paneId) => { throw new HerdrError("pane_not_found", `pane ${paneId} not found`); });
    try {
      const response = await fetch(url("/api/pane/omo-tasks?pane_id=w9:p9"));
      expect(response.status).toBe(200);
      const body = await response.json() as { tasks: unknown[]; runs: unknown[]; server_time: string };
      expect(body.tasks).toEqual([]);
      expect(body.runs).toEqual([]);
      expect(Number.isFinite(Date.parse(body.server_time))).toBe(true);
      expect(get).toHaveBeenCalledWith("w9:p9");
    } finally {
      get.mockRestore();
    }
  });

  it("answers what is known when herdr does not answer the pane lookup", async () => {
    let answer: () => void = () => undefined;
    const get = spyOn(herdr, "paneGet").mockImplementation(() => new Promise((_resolve, reject) => { answer = () => reject(new HerdrError("timeout", "herdr did not answer")); }));
    try {
      const response = await fetch(url("/api/pane/omo-tasks?pane_id=w9:p8"));
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ tasks: [], runs: [] });
    } finally {
      answer();
      get.mockRestore();
    }
  });
});

describe("handleTasksRequest with an OmO session", () => {
  it("answers the session's tasks and workflows from its records on this PC's clock, and asks the subagent trackers nothing", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "ovis-tasks-omo-"));
    try {
      const dir = join(cwd, ".omo", "senpi-task", "tasks");
      mkdirSync(dir, { recursive: true });
      const started = new Date(Date.now() - 60_000).toISOString();
      writeFileSync(join(dir, "st_1.json"), JSON.stringify({ task_id: "st_1", parent_session_id: "session-1", host_pid: process.pid, status: "running", task_summary: "index the repo", started_at: started }));
      const runs = join(cwd, ".omo", "senpi-task", "dag", "runs");
      mkdirSync(runs, { recursive: true });
      writeFileSync(join(runs, "dag_1.json"), JSON.stringify({ runId: "dag_1", parentSessionId: "session-1", name: "Bug-fix round", status: "running", nodes: [] }));
      const claudeAgents = { sessionOf: () => { throw new Error("not asked"); }, ensure: async () => { throw new Error("not asked"); } };
      const opencodeAgents = { sessionOf: () => { throw new Error("not asked"); }, ensure: () => { throw new Error("not asked"); }, tasksOf: () => { throw new Error("not asked"); }, beginRead: () => { throw new Error("not asked"); } };
      const response = await handleTasksRequest(new Request("http://localhost/api/pane/omo-tasks?pane_id=w1:p1"), new URL("http://localhost/api/pane/omo-tasks?pane_id=w1:p1"), "/api/pane/omo-tasks", { omo: { sessionOf: (paneId) => paneId === "w1:p1" ? { cwd, sessionId: "session-1" } : null }, claudeAgents, opencodeAgents });
      expect(response?.status).toBe(200);
      const body = await response!.json() as { tasks: { id: string; title: string; status: string }[]; runs: { id: string; name: string; status: string }[]; server_time: string };
      expect(body.tasks.map((task) => [task.id, task.title, task.status])).toEqual([["st_1", "index the repo", "running"]]);
      expect(body.runs.map((run) => [run.id, run.name, run.status])).toEqual([["dag_1", "Bug-fix round", "running"]]);
      expect(Number.isFinite(Date.parse(body.server_time))).toBe(true);
      expect(await handleTasksRequest(new Request("http://localhost/api/pane/plan"), new URL("http://localhost/api/pane/plan"), "/api/pane/plan", { omo: { sessionOf: () => null }, claudeAgents, opencodeAgents })).toBeNull();
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe("handleTasksRequest with an agy session", () => {
  it("lists agy background tasks and subagents from taskAgents", async () => {
    using _pane = paneNow("w1:p2", "agy");
    const claudeAgents = { sessionOf: () => null, ensure: async () => undefined };
    const opencodeAgents = { sessionOf: () => null, ensure: () => false, tasksOf: async () => null, beginRead: () => 0 };
    const taskAgents = {
      tasksOf: (paneId: string) => paneId === "w1:p2" ? [{
        id: "11111111-1111-4111-8111-111111111111", title: "Codebase Researcher", category: "research", model: "flash_lite",
        status: "running" as const, started_at: "2026-11-30T10:00:00.000Z", ended_at: null, turns: null, tool_calls: null, tokens: null, detail_kind: null,
      }] : null,
      track: async () => undefined,
    };
    const response = await handleTasksRequest(
      new Request("http://localhost/api/pane/omo-tasks?pane_id=w1:p2"),
      new URL("http://localhost/api/pane/omo-tasks?pane_id=w1:p2"),
      "/api/pane/omo-tasks",
      { omo: { sessionOf: () => null }, claudeAgents, opencodeAgents, taskAgents },
    );
    expect(response?.status).toBe(200);
    const body = await response!.json() as { tasks: { id: string; title: string; status: string }[]; runs: unknown[] };
    expect(body.tasks).toMatchObject([{ id: "11111111-1111-4111-8111-111111111111", title: "Codebase Researcher", status: "running" }]);
    expect(body.runs).toEqual([]);
  });
});

describe("handleTasksRequest with a GJC session", () => {
  const task = (id: string, category: string) => ({ id, title: id, category, model: null, status: "running" as const, started_at: "2026-12-01T00:00:00.000Z", ended_at: null, turns: null, tool_calls: null, tokens: null, detail_kind: null });
  const gjc = { runs: (paneId: string) => paneId === "w1:p3", detachedOf: () => [task("bg_3", "bash")] };
  const ask = (trackers: Omit<Parameters<typeof handleTasksRequest>[3], "gjc">) => handleTasksRequest(
    new Request("http://localhost/api/pane/omo-tasks?pane_id=w1:p3"),
    new URL("http://localhost/api/pane/omo-tasks?pane_id=w1:p3"),
    "/api/pane/omo-tasks",
    { ...trackers, gjc },
  );
  const claudeAgents = { sessionOf: () => null, ensure: async () => undefined };
  const opencodeAgents = { sessionOf: () => null, ensure: () => false, tasksOf: async () => null, beginRead: () => 0 };

  it("lists the pane's open background jobs and subagents", async () => {
    using _pane = paneNow("w1:p3", "gjc");
    const response = await ask({ omo: { sessionOf: () => null }, claudeAgents, opencodeAgents });
    expect(response?.status).toBe(200);
    expect(await response!.json()).toMatchObject({ tasks: [{ id: "bg_3", category: "bash", status: "running" }], runs: [] });
  });

  it("answers from the trackers when herdr fails or does not answer the pane lookup", async () => {
    {
      using _pane = spyOn(herdr, "paneGet").mockRejectedValue(new HerdrError("timeout", "herdr did not answer"));
      expect(await (await ask({ omo: { sessionOf: () => null }, claudeAgents, opencodeAgents }))!.json()).toMatchObject({ tasks: [{ id: "bg_3" }] });
      const url = new URL("http://localhost/api/pane/omo-tasks?pane_id=w1:p2");
      const agy = await handleTasksRequest(new Request(url), url, url.pathname, {
        omo: { sessionOf: () => null }, claudeAgents, opencodeAgents,
        taskAgents: { track: async () => {}, tasksOf: (paneId: string) => paneId === "w1:p2" ? [task("agy-job", "bash")] : null },
      });
      expect(await agy!.json()).toMatchObject({ tasks: [{ id: "agy-job" }] });
    }
    using _silent = spyOn(herdr, "paneGet").mockImplementation(() => new Promise(() => {}));
    expect(await (await ask({ omo: { sessionOf: () => null }, claudeAgents, opencodeAgents }))!.json()).toMatchObject({ tasks: [{ id: "bg_3" }] });
  });

  it("serves Kimi, not a stale GJC binding, after a pane changes hands", async () => {
    using _pane = paneNow("w1:p3", "kimi");
    const taskAgents = { track: async () => {}, tasksOf: () => [task("kimi-process", "bash")] };
    const response = await ask({ omo: { sessionOf: () => null }, claudeAgents, opencodeAgents, taskAgents });
    expect(await response?.json()).toMatchObject({ tasks: [{ id: "kimi-process" }] });
  });

  it("discovers the new OpenCode session before serving a cached Grok list", async () => {
    using _pane = paneNow("w1:p3", "opencode");
    const session = { path: "/s/opencode.db", session: "ses_new", live: true };
    let bound = false;
    const url = new URL("http://localhost/api/pane/omo-tasks?pane_id=w1:p3");
    const response = await handleTasksRequest(new Request(url), url, url.pathname, {
      omo: { sessionOf: () => null }, claudeAgents,
      opencodeAgents: { ...opencodeAgents, ensure: (pane) => bound = pane.agent === "opencode", sessionOf: () => bound ? session : null,
        tasksOf: async () => ({ tasks: [task("ses_child", "explore")], read: session, unlisted: 0 }) },
      taskAgents: { track: async () => {}, tasksOf: () => [task("old-grok-job", "bash")] },
    });
    expect(await response?.json()).toMatchObject({ tasks: [{ id: "ses_child" }] });
  });

  it("answers for the OmO or OpenCode the pane runs now, not the GJC session GJC has yet to let go", async () => {
    const omo = { sessionOf: () => ({ cwd: "/nonexistent-ovis-omo", sessionId: "session-1" }), jobsOf: () => [task("bash_42", "bash")] };
    expect(await (await ask({ omo, claudeAgents, opencodeAgents }))!.json()).toMatchObject({ tasks: [{ id: "bash_42" }] });
    const live = { path: "/s/opencode.db", session: "ses_1", live: true };
    const opencode = { ...opencodeAgents, sessionOf: () => live, tasksOf: async () => ({ tasks: [task("ses_2", "explore")], read: live, unlisted: 0 }) } as unknown as typeof opencodeAgents;
    expect(await (await ask({ omo: { sessionOf: () => null }, claudeAgents, opencodeAgents: opencode }))!.json()).toMatchObject({ tasks: [{ id: "ses_2" }] });
  });
});
