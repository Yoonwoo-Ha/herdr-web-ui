import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { WorkspaceInfo } from "../../../../packages/protocol/protocol.ts";
import { MachineContext } from "../lib/machineContext.tsx";
import { SettingsProvider } from "../lib/settings.ts";
import { SessionHistory } from "./SessionHistory.tsx";

describe("SessionHistory", () => {
  let page: Page;
  const pi = { kind: "pi", label: "Pi" };
  const codex = { kind: "codex", label: "Codex" };

  beforeEach(() => { page = openPage("http://ovis.test/"); });
  afterEach(async () => {
    try { await page.close(); } finally { mock.restore(); }
  });

  async function show(agents: typeof pi[], sessions: Promise<Response>) {
    spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      return url.includes("/agents") ? Response.json({ agents }) : sessions;
    }, { preconnect: globalThis.fetch.preconnect }));
    const workspace: WorkspaceInfo = { workspace_id: "w1", label: "release", active_tab_id: "w1:t1", number: 1, pane_count: 1, tab_count: 1, agent_status: "idle", focused: false };
    await page.render(<SettingsProvider><MachineContext.Provider value="local"><SessionHistory workspace={workspace} panes={[]} agent="pi" onClose={() => undefined} onSelectPane={() => undefined} onResumed={() => undefined} /></MachineContext.Provider></SettingsProvider>);
  }

  it("renders the next action when the selected agent has no saved sessions", async () => {
    await show([pi, codex], Promise.resolve(Response.json({ workspace_id: "w1", agent: "pi", cwd: "/repo", sessions: [] })));
    expect(page.window.document.body.textContent).toContain("No earlier Pi sessions in this folder. Choose another agent.");
  });

  it.each(["picker", "close"])("hands focus to the first session only from the agent picker (focus on %s)", async (focus) => {
    const frames: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (cb) => frames.push(cb);
    window.cancelAnimationFrame = () => {};
    const sessions = Promise.withResolvers<Response>();
    await show(focus === "picker" ? [pi, codex] : [pi], sessions.promise);
    const picker = document.querySelector<HTMLButtonElement>(".agent-picker-trigger")!;
    const close = document.querySelector<HTMLButtonElement>('[aria-label="Close session list"]')!;
    if (focus === "close") await act(async () => { close.focus(); });
    expect(document.activeElement).toBe(focus === "close" ? close : picker);

    await act(async () => {
      sessions.resolve(Response.json({
        workspace_id: "w1", agent: "pi", cwd: "/repo",
        sessions: [{
          id: "sess-1", title: "Fix focus handoff", firstMessage: null, updatedAt: new Date().toISOString(),
          store: "default", resume: { argv: ["pi", "--resume", "sess-1"], cwd: "/repo" },
        }],
      }));
    });
    await act(async () => { for (const run of frames.splice(0)) run(0); });
    const first = document.querySelector<HTMLButtonElement>(".session-action");
    expect(first).not.toBeNull();
    expect(document.activeElement).toBe(focus === "close" ? close : first);
  });
});
