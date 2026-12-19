import { expect, it } from "bun:test";
import { act, createElement } from "react";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { openPage } from "../lib/page.fixture.ts";
import { RosterContext, RosterStore } from "../lib/rosterStore.ts";
import { SettingsProvider } from "../lib/settings.ts";
import type { Transport } from "../lib/transport.ts";
import { WorkspaceAgents } from "./WorkspaceAgents.tsx";

const snapshot = {
  herdr_lifetime: "boot", agents: [], tabs: [], workspaces: [{ workspace_id: "w" }, { workspace_id: "other" }],
  panes: ["source", "worker", "outside"].map((id, index) => ({
    pane_id: id, terminal_id: "t" + index, tab_id: id, workspace_id: index === 2 ? "other" : "w",
    agent: index ? "agy" : "claude", display_agent: id, agent_status: "idle",
  })),
} as unknown as SessionSnapshot;

it("enables assignment after a status-only change without selecting the worker", async () => {
  const page = openPage();
  const store = new RosterStore();
  const publish = (agent_status: string) => store.setMachines([{ id: "local", snapshot: {
    ...snapshot, panes: snapshot.panes.map(pane => pane.pane_id === "worker" ? { ...pane, agent_status } : pane),
  } } as never]);
  try {
    publish("working");
    await page.render(createElement(RosterContext.Provider, { value: store, children: createElement(SettingsProvider, {
      children: createElement(WorkspaceAgents, { snapshot, workspace: "w", from: "source", owner: true,
        onOpen: () => true, onAssigned: () => {} }),
    }) }));
    const button = () => [...page.container.querySelectorAll("button")].find(el => el.textContent === "Assign task");
    expect(button()?.disabled).toBe(true);
    await act(async () => { publish("done"); });
    expect(button()?.disabled).toBe(false);
  } finally { await page.close(); }
});

for (const track of [false, true]) {
  it("selects one workspace worker and " + (track ? "opts into FAP tracking" : "keeps the native default"), async () => {
    const page = openPage();
    const requests: unknown[] = [];
    let completed = false;
    const transport: Transport = {
      kind: "native",
      async fetch(path, init) {
        const url = new URL(String(path instanceof Request ? path.url : path), "http://localhost");
        if (url.searchParams.get("borrow")) return Response.json({ available: true });
        if (url.searchParams.get("targets")) return Response.json({ snapshot, targets: { worker: "verified" } });
        if (url.pathname.endsWith("/assign")) {
          if (typeof init?.body !== "string") throw new Error("Missing assignment");
          requests.push(JSON.parse(init.body));
          return Response.json({ id: "one" });
        }
        throw new Error("Unexpected request");
      },
      openSocket() { throw new Error("No active link needed"); },
      openEventSource() { throw new Error("Unexpected event source"); },
      resourceUrl: path => path,
    };
    const render = (owner: boolean) => page.render(createElement(SettingsProvider, {
      children: createElement(WorkspaceAgents, { snapshot, workspace: "w", from: "source", transport, owner,
        onOpen: () => true, onAssigned: () => { completed = true; } }),
    }));
    try {
      await render(false);
      expect(page.container.textContent).not.toContain("outside");
      expect(page.container.textContent).not.toContain("Assign task");
      await render(true);
      const click = async (label: string) => {
        const button = Array.from(page.container.querySelectorAll("button")).find(el => el.textContent === label);
        if (!button) throw new Error("Missing " + label);
        await act(async () => { button.click(); });
      };
      await click("Assign task");
      const check = page.one<HTMLInputElement>("input[type=checkbox]");
      expect(check.checked).toBe(false);
      const text = page.one<HTMLTextAreaElement>("textarea");
      await act(async () => {
        if (track) check.click();
        Object.getOwnPropertyDescriptor(page.window.HTMLTextAreaElement.prototype, "value")!.set!.call(text, "Review");
        text.dispatchEvent(new page.window.Event("input", { bubbles: true }) as unknown as Event);
      });
      await click("Send task");
      expect(completed).toBe(true);
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({ from: "source", to: "worker", agent: "agy", target: "verified", prompt: "Review" });
      expect(Object.hasOwn(requests[0] as object, "borrow")).toBe(track);
    } finally { await page.close(); }
  });
}
