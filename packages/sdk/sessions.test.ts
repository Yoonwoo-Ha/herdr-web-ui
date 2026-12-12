import { describe, expect, it } from "bun:test";
import { createNativeClient } from "./core.ts";
import { createOvisClient } from "./index.ts";
import type { OvisTransport } from "./transport.ts";

const model = { via: "codex", models: [], efforts: [], current: { model: "old", effort: null } } as const;

const snapshot = {
  workspaces: [{ workspace_id: "w" }],
  tabs: [{ tab_id: "t", workspace_id: "w" }],
  agents: [{ pane_id: "p", agent: "codex" }],
  panes: [
    { pane_id: "shell", workspace_id: "w", tab_id: "t", agent_status: "working" },
    { pane_id: "p", workspace_id: "w", tab_id: "t", terminal_id: "term", agent_status: "idle" },
  ],
};

function nativeHost() {
  const calls: string[] = [];
  const changes: unknown[] = [];
  const transport: OvisTransport = {
    openSocket(path) { throw new Error(`Unexpected socket ${path}`); },
    async fetch(path, init) {
      calls.push(`${init?.method ?? "GET"} ${path}`);
      const route = new URL(path, "http://ovis.test").pathname.replace(/^\/api\/machines\/worker\//, "/api/");
      switch (route) {
        case "/api/session/passive": return Response.json({ snapshot });
        case "/api/pane/read": return Response.json({ read: { text: "terminal" } });
        case "/api/pane/conversation": return Response.json({ source: "codex-transcript", turns: [] });
        case "/api/pane/commands": return Response.json({ commands: [{ name: "review", trigger: "$", source: "skill" }] });
        case "/api/pane/model":
          if (!init?.body) return Response.json(model);
          changes.push(JSON.parse(typeof init.body === "string" ? init.body : ""));
          return Response.json({ ...model, applied: false });
        default: throw new Error(`Unexpected route ${path}`);
      }
    },
  };
  return { transport, calls, changes };
}

describe("native Ovis sessions", () => {
  it("joins agents to panes like the sidebar and keeps the chat and terminal on the same machine", async () => {
    const { transport, calls } = nativeHost();
    await using client = createOvisClient({ transport });
    const machine = client.machine("worker");
    const sessions = await machine.sessions.list();
    expect(sessions.map(s => [s.paneId, s.agent, s.workspaceId, s.terminalId])).toEqual([["p", "codex", "w", "term"]]);
    const live = machine.sessions.get(sessions[0]!.paneId);
    expect((await live.read({ before: "a/b", prompts: 2 })).source).toBe("codex-transcript");
    expect((await live.terminal.read()).text).toBe("terminal");
    expect((await live.commands())[0]).toMatchObject({ name: "review", trigger: "$" });
    expect(calls).toEqual([
      "GET /api/machines/worker/session/passive",
      "GET /api/machines/worker/pane/conversation?pane_id=p&before=a%2Fb&prompts=2",
      "GET /api/machines/worker/pane/read?pane_id=p",
      "GET /api/machines/worker/pane/commands?pane_id=p",
    ]);
  });

  it("preserves the host's confirmation for model and effort changes, including an unapplied choice", async () => {
    const { transport, calls, changes } = nativeHost();
    const live = createNativeClient({ transport }).sessions.get("p");
    expect(await live.model()).toMatchObject(model);
    expect(await live.setModel("small")).toMatchObject({ ...model, applied: false });
    expect(await live.setReasoning("high")).toMatchObject({ ...model, applied: false });
    expect(changes).toEqual([{ pane_id: "p", model: "small" }, { pane_id: "p", effort: "high" }]);
    expect(calls).toEqual(["GET /api/pane/model?pane_id=p", "POST /api/pane/model", "POST /api/pane/model"]);
  });

  it("refuses empty ids, invalid pages and blank choices before dispatch", async () => {
    const { transport, calls } = nativeHost();
    await using client = createOvisClient({ transport });
    expect(() => client.sessions.get(" ")).toThrow();
    const live = client.sessions.get("p");
    await expect(live.read({ prompts: 0 })).rejects.toMatchObject({ kind: "usage" });
    await expect(live.setModel("")).rejects.toMatchObject({ kind: "usage" });
    expect(calls).toEqual([]);
  });

  it("never treats an unanswered model change as safe to retry", async () => {
    const { transport } = nativeHost();
    transport.fetch = async () => { throw new Error("lost reply"); };
    await expect(createNativeClient({ transport }).sessions.get("p").setModel("small"))
      .rejects.toMatchObject({ kind: "outcome_unknown", retryable: false });
  });

  it("treats a host failure after a model change was asked as an unknown outcome, never a retryable one", async () => {
    const { transport } = nativeHost();
    // the host answers 500 for an error thrown after the change may already have applied
    transport.fetch = async () => new Response(JSON.stringify({ error: { code: "internal_error", message: "boom" } }), { status: 500, headers: { "content-type": "application/json" } });
    await expect(createNativeClient({ transport }).sessions.get("p").setModel("small"))
      .rejects.toMatchObject({ kind: "outcome_unknown", retryable: false });
  });
});
