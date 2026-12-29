import { describe, expect, it } from "bun:test";
import { createHostClient, type HostHttpOptions } from "@ovis/sdk/host";
import { createNativeClient } from "./core.ts";

function fixture(...answers: Response[]) {
  const calls: { path: string; body: unknown; method: string }[] = [];
  const transport: HostHttpOptions = {
    async fetch(path, init) {
      calls.push({ path, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined, method: init?.method ?? "GET" });
      const response = answers.shift();
      if (!response) throw new Error(`Unexpected request ${path}`);
      return response;
    },
  };
  return { calls, transport, client: createHostClient(transport) };
}

describe("one host over an injected transport", () => {
  it("reports pending and stopped merge operations and recovers on the same PC", async () => {
    const operation_id = "mr-1798539475904-42-aaaaaaaaaaaa-71";
    const target = { paneId: null, directory: "/src", prRepo: "me/app" };
    const merge = { number: 42, base_ref: "main", head_oid: "a".repeat(40), method: "squash" as const };
    const waiting = { state: "waiting" as const, operation_id };
    const { client, calls } = fixture(
      Response.json(waiting), Response.json({ state: "blocked", detail: "conflict", operation_id }),
      Response.json({ state: "removed", operation_id }), Response.json({ ok: true }),
      Response.json({ state: "merged", operation_id }), Response.json(waiting),
    );
    expect(await client.files.mergePullRequest(target, merge, "desk")).toEqual(waiting);
    expect(await client.files.fetchMergeRequestStatus(operation_id, "desk")).toMatchObject({ state: "blocked", detail: "conflict" });
    expect(calls[1]?.path).toBe(`/api/machines/desk/workspace/pr/merge?operation_id=${operation_id}`);
    expect(await client.files.mergePullRequest(target, { ...merge, retry: true }, "desk")).toMatchObject({ state: "removed" });
    expect(calls[2]?.body).toMatchObject({ repo: "me/app", retry: true });
    expect(await client.files.mergePullRequest(target, merge)).toEqual({ state: "merged" });
    await expect(client.files.fetchMergeRequestStatus(operation_id)).rejects.toThrow("verify");
    await expect(client.files.fetchMergeRequestStatus(operation_id + "1")).rejects.toThrow("verify");
  });

  it("addresses the chosen PC when both have workspace w and pane t1", async () => {
    const { client, transport, calls } = fixture(
      Response.json({ pane: { pane_id: "t2" } }), Response.json({ pane: { pane_id: "t3" } }),
      Response.json({ pane_id: "t4" }), Response.json({ pane_id: "t5" }),
    );
    const sdk = createNativeClient({ transport: { ...transport, openSocket() { throw new Error("HTTP only"); } } }, "desk");
    await client.panes.splitPane("t1", "right", false, "phone");
    await sdk.workspaces.split("t1", "down");
    await client.workspaces.createTab({ workspace_id: "w" }, "phone");
    await sdk.workspaces.createTab("w");
    expect(calls).toEqual([
      { path: "/api/machines/phone/pane/split", body: { pane_id: "t1", direction: "right" }, method: "POST" },
      { path: "/api/machines/desk/pane/split", body: { pane_id: "t1", direction: "down" }, method: "POST" },
      { path: "/api/machines/phone/tab/create", body: { workspace_id: "w" }, method: "POST" },
      { path: "/api/machines/desk/tab/create", body: { workspace_id: "w" }, method: "POST" },
    ]);
  });

  it("expands a compact roster and retries an unreadable one with the full fields", async () => {
    const compact = { id: "pc", snapshot: { panes: [], agent_refs: [] } };
    const broken = { id: "pc", snapshot: { panes: [], agent_refs: [{ pane_id: "unknown" }] } };
    const full = { id: "pc", snapshot: { panes: [], agents: [] } };
    const { client, calls } = fixture(Response.json({ machines: [compact] }), Response.json({ machines: [broken] }), Response.json({ machines: [full] }));
    expect(await client.machines.fetchMachines()).toMatchObject([full]);
    expect(calls).toHaveLength(1);
    expect(await client.machines.fetchMachines()).toMatchObject([full]);
    const urls = calls.map(call => new URL(call.path, "http://localhost"));
    expect(urls.map(url => url.searchParams.get("compact_agents"))).toEqual(["1", "1", null]);
  });

  it("keeps host clients, translations and machine IDs separate", async () => {
    const first = fixture(Response.json({ error: { code: "read_only" } }, { status: 403 }));
    const second = fixture(Response.json({ commands: [] }));
    const one = createHostClient({ ...first.transport, describeError: code => code === "read_only" ? "Watching" : undefined });
    await expect(one.panes.closePane("p", "a")).rejects.toMatchObject({ status: 403, detail: "Watching" });
    await second.client.panes.fetchPaneCommands("p", "b");
    expect(first.calls).toEqual([{ path: "/api/machines/a/pane/close", body: { pane_id: "p" }, method: "POST" }]);
    expect(second.calls[0]!.path).toBe("/api/machines/b/pane/commands?pane_id=p");
  });
});
