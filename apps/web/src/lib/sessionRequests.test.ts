import { afterEach, describe, expect, it } from "bun:test";
import { ApiError } from "@ovis/sdk/host";
import { changePaneModel, fetchPaneCommands, fetchPaneConversation, fetchPaneModel } from "./api.ts";
import { host } from "../../../../next/bridge/lib/host.ts";
import { getTransport, setTransport } from "../../../../next/bridge/lib/transport.ts";

const original = getTransport();
afterEach(() => setTransport(original));

function relay(...answers: Response[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  setTransport({
    ...original,
    kind: "relay",
    async fetch(input, init = {}) {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push({ url, init });
      const answer = answers.shift();
      if (!answer) throw new Error(`Unexpected request ${url}`);
      return answer;
    },
  });
  return calls;
}

describe("session requests through the page's active transport", () => {
  it("reads an explicit Codex ID separately from live pages and rejects a different or missing selection", async () => {
    const thread = "01a278c8-ab7a-70b0-8228-8bcdb00ec42c";
    const page = { thread_id: thread, conversation: { source: "codex-transcript" as const, turns: [] } };
    const calls = relay(Response.json(page), Response.json({ ...page, thread_id: "other" }), Response.json({ sessions: [] }));
    const request = () => host.workspaces.fetchCodexHistoryView("t/1", thread.toUpperCase(), "pc", "end:123");
    expect(await request()).toEqual(page);
    expect(calls[0]?.url).toBe(`/api/machines/pc/sessions/history?agent=codex&pane_id=t%2F1&view_thread=${thread}&before=end%3A123`);
    expect(calls[0]?.init.cache).toBe("no-store");
    for (let i = 0; i < 2; i++) await expect(request()).rejects.toMatchObject({ status: 409, code: "history_changed" });
  });

  it("keeps paging, command deadlines and model requests scoped to the remote pane", async () => {
    const model = { via: "codex" as const, binding: "control", models: [], efforts: [], current: { model: "small", effort: "high" } };
    const change = { pane_id: "p/1", binding: model.binding, effort: "high" };
    const commands = [{ name: "review", trigger: "$" as const, source: "skill" as const, description: "Review" }];
    const calls = relay(Response.json({ source: "codex-transcript", turns: [] }), Response.json({ commands }),
      Response.json(model), Response.json({ ...model, applied: true }));
    const signal = new AbortController().signal;
    await fetchPaneConversation("p/1", "pc", { before: "a/b", prompts: 2, history_id: "x & y" });
    expect(await fetchPaneCommands("p/1", "pc")).toEqual(commands);
    expect(await fetchPaneModel("p/1", "pc", signal)).toEqual(model);
    expect(await changePaneModel(change, "pc")).toEqual({ ...model, applied: true });
    expect(calls.map(({ url }) => url)).toEqual([
      "/api/machines/pc/pane/conversation?pane_id=p%2F1&before=a%2Fb&prompts=2&history_id=x%20%26%20y",
      "/api/machines/pc/pane/commands?pane_id=p%2F1",
      "/api/machines/pc/pane/model?pane_id=p%2F1",
      "/api/machines/pc/pane/model",
    ]);
    expect(calls[0]!.init.cache).toBe("no-store");
    expect(calls[1]!.init.signal).toBeInstanceOf(AbortSignal);
    expect(calls[2]!.init.signal).toBe(signal);
    expect(calls[2]!.init.cache).toBe("no-store");
    expect(calls[3]!.init.method).toBe("POST");
    expect(JSON.parse(typeof calls[3]!.init.body === "string" ? calls[3]!.init.body : "")).toEqual(change);
    expect(new Headers(calls[3]!.init.headers).get("x-herdr-machine")).toBe("1");
    for (const { init } of calls) expect(new Headers(init.headers).has("x-request-id")).toBe(true);
  });

  it("distinguishes a route probe from a listing and keeps both resume paths and host errors intact", async () => {
    const request = { workspace_id: "w &", agent: "claude", pane_id: "p/1", session_id: "s", store_key: "store" } as const;
    const tab = { workspace_id: "w &", agent: { kind: "codex", args: ["resume", "s"] } };
    const opened = { action: "opened" as const, workspace_id: "w &", pane_id: "p/1" };
    const history = { workspace_id: "w &", agent: "claude" as const, cwd: "/repo", sessions: [] };
    const created = { workspace_id: "w &", pane_id: "p/2", agent_started: true };
    const calls = relay(Response.json({}, { status: 400 }), Response.json(history), Response.json(opened),
      Response.json(created), Response.json({ error: { code: "stale_source" } }, { status: 409 }));
    expect(await host.workspaces.sessionHistoryOffered("pc")).toBe(true);
    expect(await host.workspaces.fetchSessionHistory("w &", "claude", "pc", "p/1")).toEqual(history);
    expect(await host.workspaces.resumeSession(request, "pc")).toEqual(opened);
    expect(await host.workspaces.createTab(tab, "pc")).toEqual(created);
    const rejected = host.workspaces.resumeSession(request);
    await expect(rejected).rejects.toBeInstanceOf(ApiError);
    await expect(rejected).rejects.toMatchObject({ status: 409, code: "stale_source" });
    expect(calls.map(({ url }) => url)).toEqual([
      "/api/machines/pc/sessions/history",
      "/api/machines/pc/sessions/history?workspace_id=w+%26&agent=claude&pane_id=p%2F1",
      "/api/machines/pc/sessions/resume", "/api/machines/pc/tab/create", "/api/sessions/resume",
    ]);
    expect(calls[1]!.init.cache).toBe("no-store");
    expect(calls.slice(2).map(({ init }) => [init.method, JSON.parse(typeof init.body === "string" ? init.body : "")])).toEqual([
      ["POST", request], ["POST", tab], ["POST", request],
    ]);
  });
});

it("uses the active page transport for a usage handoff, even when the page connected after startup", async () => {
  const { cancelUsageLogin } = await import("./api.ts");
  const calls = relay(new Response(null, { status: 204 }));
  await cancelUsageLogin("fixture");
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    url: "/api/usage/login/cancel", init: { method: "POST", body: JSON.stringify({ login: "fixture" }), keepalive: true },
  });
  expect(new Headers(calls[0]!.init.headers).has("x-request-id")).toBe(true);
});
