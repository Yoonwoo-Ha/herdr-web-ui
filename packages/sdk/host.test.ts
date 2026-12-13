import { describe, expect, it } from "bun:test";
import { createHostClient, type HostHttpOptions } from "@ovis/sdk/host";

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
    expect(urls[1]!.searchParams.get("actions")).toBeTruthy();
    expect(urls[2]!.searchParams.get("actions")).toEqual(urls[1]!.searchParams.get("actions"));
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
