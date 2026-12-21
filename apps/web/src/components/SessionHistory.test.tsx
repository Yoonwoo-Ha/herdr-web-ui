import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { HerdrPane, WorkspaceInfo } from "../../../../packages/protocol/protocol.ts";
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

  async function show(agents: typeof pi[], sessions: Promise<Response>, select: (pane: string, view?: "terminal") => void = () => {}) {
    spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/tab/create")) return Response.json({ workspace_id: "w1", pane_id: "t2", agent_started: false, error: { code: "agent_start_failed", message: "Start timed out" } });
      return url.includes("/agents") ? Response.json({ agents }) : (await sessions).clone();
    }, { preconnect: globalThis.fetch.preconnect }));
    const workspace: WorkspaceInfo = { workspace_id: "w1", label: "release", active_tab_id: "w1:t1", number: 1, pane_count: 1, tab_count: 1, agent_status: "idle", focused: false };
    const roster = (panes: HerdrPane[]) => page.render(<SettingsProvider><MachineContext.Provider value="local"><SessionHistory workspace={workspace} panes={panes} agent="pi" onClose={() => undefined} onSelectPane={select} onResumed={() => undefined} /></MachineContext.Provider></SettingsProvider>);
    await roster([]);
    return roster;
  }

  it("renders the next action when the selected agent has no saved sessions", async () => {
    await show([pi, codex], Promise.resolve(Response.json({ workspace_id: "w1", agent: "pi", cwd: "/repo", sessions: [] })));
    expect(page.window.document.body.textContent).toContain("No earlier Pi sessions in this folder. Choose another agent.");
  });

  it("offers the new terminal in place of another resume when the launch is unconfirmed", async () => {
    const select = mock((_pane: string, _view?: "terminal") => {});
    await show([pi], Promise.resolve(Response.json({ workspace_id: "w1", agent: "pi", cwd: "/repo", sessions: [{
      id: "sess-1", title: "Review", firstMessage: null, updatedAt: null,
      store: "default", resume: { argv: ["pi", "--resume", "sess-1"], cwd: "/repo" },
    }] })), select);
    const button = () => document.querySelector<HTMLButtonElement>(".session-action")!;
    await act(async () => { button().click(); });
    expect(document.querySelector(".session-error")?.textContent).toContain("Start timed out");
    expect(button().textContent).toBe("Open Terminal");
    expect(select).not.toHaveBeenCalled();
    await act(async () => { button().click(); });
    expect(select).toHaveBeenCalledWith("t2", "terminal");
  });

  it.each(["closed", "replaced", "confirmed"])("keeps a resume across agent changes until its terminal is %s", async outcome => {
    const roster = await show([pi, codex], Promise.resolve(Response.json({ workspace_id: "w1", agent: "pi", cwd: "/repo", sessions: [{
      id: "sess-1", title: "Review", firstMessage: null, updatedAt: null,
      store: "default", resume: { argv: ["pi", "--resume", "sess-1"], cwd: "/repo" },
    }] })));
    const button = () => document.querySelector<HTMLButtonElement>(".session-action")!;
    await act(async () => { button().click(); });
    await roster([]);
    expect(button().textContent).toBe("Open Terminal");
    const picker = document.querySelector<HTMLButtonElement>(".agent-picker-trigger")!;
    Object.defineProperty(picker.parentElement!, "getBoundingClientRect", { value: () => new page.window.DOMRect(0, 100, 300, 40) });
    const pick = async (index: number) => {
      await act(async () => { picker.click(); });
      await act(async () => { document.querySelectorAll<HTMLButtonElement>('[role="option"]')[index]!.click(); });
    };
    await pick(1);
    expect(button().textContent).toBe("Resume");
    await pick(0);
    expect(button().textContent).toBe("Open Terminal");
    const pane = { pane_id: "t2", terminal_id: "original", tab_id: "w1:t2", workspace_id: "w1", agent: "pi", agent_status: "unknown", focused: false, revision: 1 } satisfies HerdrPane;
    await roster([pane]);
    expect(button().textContent).toBe("Open Terminal");
    if (outcome === "confirmed") {
      await roster([{ ...pane, agent_session: { agent: "pi", kind: "id", value: "sess-1", source: "herdr:pi" } }]);
      expect(button().textContent).toBe("Open");
      expect(document.querySelector(".session-error")).toBeNull();
    } else {
      await roster(outcome === "closed" ? [] : [{ ...pane, terminal_id: "new" }]);
      expect(button().textContent).toBe("Resume");
      expect(document.querySelector(".session-error")?.textContent).toContain("has closed");
    }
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
