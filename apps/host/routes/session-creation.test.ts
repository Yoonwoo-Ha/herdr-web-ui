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
  spyOn(sessions, "create").mockResolvedValue({ workspace_id: "old", pane_id: "old" });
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
