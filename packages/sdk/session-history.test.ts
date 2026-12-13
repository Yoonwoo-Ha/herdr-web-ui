import { describe, expect, it, setSystemTime } from "bun:test";
import type { SessionHistoryAgent } from "../protocol/session-history.ts";
import { createSessionHistoryApi } from "./session-history.ts";
import type { SessionHistoryOptions } from "./session-requests.ts";
import type { OvisTransport } from "./transport.ts";

const id = "12345678-abcd-4000-8000-123456789abc";
const options = { workspaceId: "w", agent: "codex", sessionId: id } as const;
const source = { pane_id: "p", store_key: "a".repeat(24) };
const claude = { ...options, agent: "claude", paneId: source.pane_id, storeKey: source.store_key } as const;
const created = { workspace_id: "w", pane_id: "new", agent_started: true };
const listing = (agent: SessionHistoryAgent, resume: unknown) => ({
  workspace_id: "w", agent, cwd: "/work tree", sessions: [{ id, resume }],
});
const codex = listing("codex", { argv: ["codex", "resume", id] });

function host(history: unknown, result: unknown = created) {
  const requests: { path: string; init?: RequestInit | undefined }[] = [];
  const writes: { path: string; body: unknown }[] = [];
  const panes: unknown[] = [];
  const transport: OvisTransport = {
    async fetch(path, init) {
      requests.push({ path, init });
      if (init?.method === "POST") {
        writes.push({ path, body: JSON.parse(typeof init.body === "string" ? init.body : "") });
        return result instanceof Response ? result : Response.json(result);
      }
      if (path.endsWith("/session/passive")) return Response.json({ snapshot: { panes } });
      return Response.json(history);
    },
    openSocket() { throw new Error("Session history must use HTTP only."); },
  };
  return { transport, requests, writes, panes };
}

describe("sessions.history and sessions.resume", () => {
  it("rejects invalid machine IDs before building a history request", () => {
    const { transport, requests } = host(codex);
    expect(() => createSessionHistoryApi(transport, "..")).toThrow();
    expect(requests).toHaveLength(0);
  });

  it("encodes the source, passes cancellation through and checks a fresh listing on resume", async () => {
    const answer = { ...codex, workspace_id: "w &", sessions: [...codex.sessions] };
    const { transport, requests, writes } = host(answer);
    const api = createSessionHistoryApi(transport, "pc");
    const signal = new AbortController().signal;
    const query = { workspaceId: "w &", agent: "codex", paneId: "p/1", signal } as const;
    expect(await api.history(query)).toMatchObject(answer);
    answer.sessions.length = 0;
    await expect(api.resume({ ...query, sessionId: id })).rejects.toMatchObject({ kind: "not_found" });
    expect(requests).toHaveLength(2);
    for (const { path, init } of requests) {
      expect(path).toBe("/api/machines/pc/sessions/history?workspace_id=w+%26&agent=codex&pane_id=p%2F1");
      expect(init?.cache).toBe("no-store");
      expect(init?.signal).toBe(signal);
    }
    expect(writes).toEqual([]);
  });

  it("launches only the exact listed arguments in the listed folder for each non-Claude agent", async () => {
    const flags = {
      codex: "resume", pi: "--session", omp: "--resume", gjc: "--resume", cmd: "--session", omo: "--session-id",
      opencode: "--session", hermes: "--resume", grok: "--resume", agy: "--conversation", devin: "--resume",
    } satisfies Record<Exclude<SessionHistoryAgent, "claude">, string>;
    for (const agent of Object.keys(flags) as (keyof typeof flags)[]) {
      const args = [flags[agent], id];
      const { transport, writes, requests } = host(listing(agent, { argv: [agent, ...args] }));
      const api = createSessionHistoryApi(transport, "pc");
      const signal = new AbortController().signal;
      expect(await api.resume({ ...options, agent, signal })).toEqual({ action: "created", ...created });
      expect(writes).toEqual([{
        path: "/api/machines/pc/tab/create",
        body: { workspace_id: "w", cwd: "/work tree", label: null, agent: { kind: agent, args } },
      }]);
      expect(requests.map((request) => request.path)).toContain("/api/machines/pc/session/passive");
      expect(requests.every((request) => request.init?.signal === signal)).toBe(true);
    }
  });

  it("opens a matching pane by ID or transcript path without changing focus", async () => {
    for (const [kind, value] of [["id", id], ["path", `C:\\rollouts\\rollout-2026-${id}.jsonl`]]) {
      const { transport, panes, writes } = host(codex);
      const match = { workspace_id: "w", pane_id: "existing", agent_session: { agent: "codex", kind, value } };
      panes.push({ ...match, workspace_id: "other", pane_id: "wrong" }, match);
      expect(await createSessionHistoryApi(transport).resume(options)).toEqual({ action: "opened", workspace_id: "w", pane_id: "existing" });
      expect(writes).toEqual([]);
    }
  });

  it("uses the Claude store-bound endpoint and accepts an existing pane in another workspace", async () => {
    const opened = { action: "opened", workspace_id: "other", pane_id: "live" } as const;
    const { transport, writes } = host(listing("claude", { argv: ["claude", "--resume", id], source }), opened);
    expect(await createSessionHistoryApi(transport, "pc").resume(claude)).toEqual(opened);
    expect(writes).toEqual([{
      path: "/api/machines/pc/sessions/resume",
      body: { workspace_id: "w", agent: "claude", session_id: id, ...source },
    }]);
  });

  it("refuses missing or changed Claude sources without falling back to tab creation", async () => {
    for (const changed of [undefined, { ...source, store_key: "different" }, { ...source, pane_id: "other" }]) {
      const { transport, writes } = host(listing("claude", { argv: ["claude", "--resume", id], source: changed }));
      await expect(createSessionHistoryApi(transport).resume(claude)).rejects.toMatchObject({ code: "stale_source" });
      expect(writes).toEqual([]);
    }
  });

  it("rejects unknown agents, caller argv and incomplete Claude options before contacting the host", async () => {
    const { transport, requests } = host(codex);
    const api = createSessionHistoryApi(transport);
    const forged = { ...options, argv: ["codex", "resume", id] };
    await expect(api.resume(forged)).rejects.toMatchObject({ code: "unknown_option" });
    await expect(api.history({ workspaceId: "w", agent: "unknown" } as unknown as SessionHistoryOptions)).rejects.toMatchObject({ kind: "usage" });
    await expect(api.resume({ ...claude, paneId: undefined })).rejects.toMatchObject({ kind: "usage" });
    await expect(api.resume({ ...claude, storeKey: undefined })).rejects.toMatchObject({ kind: "usage" });
    expect(requests).toEqual([]);
  });

  it("refuses ambiguous or mismatched listings, unverified rows and altered commands before any write", async () => {
    for (const answer of [
      { ...codex, agent: "pi" }, { ...codex, workspace_id: "other" }, { ...codex, sessions: [...codex.sessions, ...codex.sessions] },
      listing("codex", null), listing("codex", { argv: ["pi", "--session", id] }), listing("codex", { argv: ["codex", "resume", "other"] }),
      listing("codex", { argv: ["codex", "exec", id] }), listing("codex", { argv: ["codex", "resume", id, "--extra"] }),
    ]) {
      const { transport, writes } = host(answer);
      await expect(createSessionHistoryApi(transport).resume(options)).rejects.toMatchObject({ name: "OvisError" });
      expect(writes).toEqual([]);
    }
  });

  it("prevents a second launch across client views until the pane reports its session or closes", async () => {
    const { transport, panes, writes } = host(codex);
    const first = createSessionHistoryApi(transport).resume(options);
    const other = createSessionHistoryApi(transport, "local");
    await expect(other.resume(options)).rejects.toMatchObject({ code: "resume_in_progress" });
    await first;
    await expect(other.resume(options)).rejects.toMatchObject({ code: "resume_in_progress" });
    panes.push({ workspace_id: "w", pane_id: "new", agent_session: null });
    await expect(other.resume(options)).rejects.toMatchObject({ code: "resume_in_progress" });
    panes[0] = { workspace_id: "w", pane_id: "new", agent: "codex", agent_session: null };
    expect(await other.resume(options)).toEqual({ action: "opened", workspace_id: "w", pane_id: "new" });
    expect(writes).toHaveLength(1);
    panes[0] = { workspace_id: "w", pane_id: "new", agent: null, agent_session: null };
    expect(await other.resume(options)).toEqual({ action: "created", ...created });
    expect(writes).toHaveLength(2);
  });

  it("keeps blocking a second launch while the resumed pane is listed without a session, however long it takes", async () => {
    const { transport, panes, writes } = host(codex);
    const api = createSessionHistoryApi(transport);
    await api.resume(options);
    panes.push({ workspace_id: "w", pane_id: "new", agent: "other", agent_session: null });
    await expect(api.resume(options)).rejects.toMatchObject({ code: "resume_in_progress" });
    try {
      // past the recent-resume window: the pane is still listed, so the record must survive
      setSystemTime(new Date(Date.now() + 10 * 60_000));
      await expect(api.resume(options)).rejects.toMatchObject({ code: "resume_in_progress" });
    } finally {
      setSystemTime();
    }
    expect(writes).toHaveLength(1);
  });

  it("returns a failed launch and never retries a refused POST", async () => {
    const failure = { ...created, agent_started: false, error: { code: "session_in_use", message: "Already running" } };
    const failed = host(codex, failure);
    expect(await createSessionHistoryApi(failed.transport).resume(options)).toEqual({ ...failure, action: "created" });
    expect(failed.writes).toHaveLength(1);
    const refused = host(listing("claude", { argv: ["claude", "--resume", id], source }), Response.json({}, { status: 409 }));
    await expect(createSessionHistoryApi(refused.transport).resume(claude)).rejects.toMatchObject({ kind: "conflict" });
    expect(refused.writes).toHaveLength(1);
  });
});
