import { expect, it, spyOn } from "bun:test";
import { AgentController, SessionManager } from "../core/index.ts";
import * as herdr from "../herdr/client.ts";
import { handleWorkspaceRequest } from "./workspace-routes.ts";

function fixture() {
  let runtime = "first";
  const replace = () => { runtime = "replacement"; };
  const sessions = new SessionManager(() => runtime);
  const agents = new AgentController({}, sessions);
  const unexpected = (): never => { throw new Error("Unexpected workspace operation"); };
  const post = async (path: string, body: object) => {
    const url = new URL(path, "http://test.invalid");
    const request = new Request(url, { method: "POST", body: JSON.stringify(body) });
    const response = await handleWorkspaceRequest(request, url, path, { timeout() {} }, {
      sessions, agents, broadcastAll: unexpected,
      askFirstMessage: () => ({ at() {}, end() {} }),
      queueFirstMessage: async (_pane, text) => {
        replace();
        return { id: "accepted", text, request_id: 1, state: "queued", created_at: "" };
      },
    }, unexpected);
    expect(response?.status).toBe(409);
    const result = await response!.json();
    expect(result).not.toHaveProperty("pane_id");
    expect(result).not.toHaveProperty("workspace_id");
    return result;
  };
  return { sessions, agents, post, replace };
}

it("returns the accepted first-message receipt without an obsolete pane after a runtime change", async () => {
  const { sessions, agents, post } = fixture();
  spyOn(sessions, "create").mockResolvedValue({ workspace_id: "old", pane_id: "old", terminal_id: "old" });
  spyOn(agents, "launch").mockResolvedValue({ agent_started: true });
  const result = await post("/api/workspace/create", { agent: { kind: "claude" }, first_message: "hello" });
  expect(result).toMatchObject({ error: { code: "first_message_interrupted" }, first_message: { id: "accepted" } });
});

it.each(["created", "launched"])("keeps the checkout details if the runtime changes after the worktree is %s", async step => {
  const { agents, post, replace } = fixture();
  const worktree = { path: "/example/checkout", branch: "new" };
  const create = spyOn(herdr, "worktreeCreate").mockImplementation(async () => {
    if (step === "created") replace();
    return { worktree, root_pane: { pane_id: "old" } } as Awaited<ReturnType<typeof herdr.worktreeCreate>>;
  });
  const launch = spyOn(agents, "launch").mockImplementation(async () => { replace(); return { agent_started: true }; });
  try {
    const result = await post("/api/worktree/create", { workspace_id: "old", branch: "new", agent: { kind: "claude" } });
    expect(result).toMatchObject({ error: { code: "worktree_created" }, ...worktree });
    expect(launch).toHaveBeenCalledTimes(step === "created" ? 0 : 1);
  } finally { create.mockRestore(); }
});

it("broadcasts session-changed immediately on POST /api/tab/close", async () => {
  const sessions = new SessionManager(() => "live");
  const agents = new AgentController({}, sessions);
  const sent: unknown[] = [];
  const closed: unknown[] = [];
  const closeSpy = spyOn(sessions, "close").mockImplementation(async (target) => { closed.push(target); });
  try {
    const url = new URL("/api/tab/close", "http://test.invalid");
    const response = await handleWorkspaceRequest(
      new Request(url, { method: "POST", body: JSON.stringify({ tab_id: "w1:t1" }) }),
      url, "/api/tab/close", { timeout() {} },
      {
        sessions, agents,
        broadcastAll: (message) => sent.push(message),
        askFirstMessage: () => ({ at() {}, end() {} }),
        queueFirstMessage: async () => { throw new Error("unused"); },
      },
      () => { throw new Error("unused"); },
    );
    expect(response?.status).toBe(200);
    expect(closed).toEqual([{ tabId: "w1:t1" }]);
    expect(sent).toEqual([{ type: "session-changed" }]);
  } finally { closeSpy.mockRestore(); }
});

it("runs GET /api/worktree/inventory with bounded concurrency and reuses listings for sibling workspaces of the same repo", async () => {
  const sessions = new SessionManager(() => "live");
  const agents = new AgentController({}, sessions);
  let active = 0;
  let peak = 0;
  const called: string[] = [];
  const gates = new Map<string, ReturnType<typeof Promise.withResolvers<Awaited<ReturnType<typeof herdr.worktreeList>>>>>();
  const sixStarted = Promise.withResolvers<void>();
  const listSpy = spyOn(herdr, "worktreeList").mockImplementation(async (workspaceId) => {
    called.push(workspaceId);
    active++;
    peak = Math.max(peak, active);
    const gate = Promise.withResolvers<Awaited<ReturnType<typeof herdr.worktreeList>>>();
    gates.set(workspaceId, gate);
    if (gates.size === 6) sixStarted.resolve();
    try { return await gate.promise; } finally { active--; }
  });
  const listingFor = (repo: string, mainWs: string, siblingWs?: string): Awaited<ReturnType<typeof herdr.worktreeList>> => ({
    source: { repo_key: `rk-${repo}`, repo_name: repo, repo_root: `/repos/${repo}`, source_checkout_path: `/repos/${repo}`, source_workspace_id: mainWs },
    worktrees: [
      { path: `/repos/${repo}`, branch: "main", label: repo, is_linked_worktree: false, is_bare: false, is_detached: false, is_prunable: false, open_workspace_id: mainWs },
      ...(siblingWs ? [{ path: `/repos/${repo}-wt`, branch: "feat", label: `${repo}-wt`, is_linked_worktree: true, is_bare: false, is_detached: false, is_prunable: false, open_workspace_id: siblingWs }] : []),
    ],
  });
  try {
    // 7 workspaces across 6 repos: w7 is a sibling worktree of w1's repo and sits past the initial 6-worker wave
    const ids = ["w1", "w2", "w3", "w4", "w5", "w6", "w7"];
    const url = new URL(`/api/worktree/inventory?${new URLSearchParams(ids.map((id) => ["workspace_id", id]))}`, "http://test.invalid");
    const pending = handleWorkspaceRequest(
      new Request(url), url, "/api/worktree/inventory", { timeout() {} },
      {
        sessions, agents, broadcastAll() {},
        askFirstMessage: () => ({ at() {}, end() {} }),
        queueFirstMessage: async () => { throw new Error("unused"); },
      },
      () => { throw new Error("unused"); },
    );
    await sixStarted.promise;
    expect(peak).toBe(6);
    gates.get("w1")!.resolve(listingFor("r1", "w1", "w7"));
    for (const id of ["w2", "w3", "w4", "w5", "w6"]) gates.get(id)!.resolve(listingFor(`r${id.slice(1)}`, id));
    const response = await pending;
    expect(response?.status).toBe(200);
    const body = await response!.json() as { entries: { workspace_id: string; listing?: { source: { source_checkout_path: string; repo_key: string } } }[] };
    expect(body.entries.map((entry) => entry.workspace_id)).toEqual(ids);
    expect(called).toEqual(["w1", "w2", "w3", "w4", "w5", "w6"]);
    expect(body.entries[6]!.listing?.source).toMatchObject({ repo_key: "rk-r1", source_checkout_path: "/repos/r1-wt" });
  } finally { listSpy.mockRestore(); }
});
