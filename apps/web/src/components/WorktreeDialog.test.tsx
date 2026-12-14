import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";

import type { WorkspaceInfo, WorktreeOpened } from "../../../../packages/protocol/protocol.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { MachineContext } from "../lib/machineContext.tsx";
import { WorktreeDialog } from "./WorktreeDialog.tsx";

const workspace: WorkspaceInfo = {
  workspace_id: "w1",
  label: "ovis",
  active_tab_id: "w1:t1",
  number: 1,
  pane_count: 1,
  tab_count: 1,
  agent_status: "idle",
  focused: false,
};

describe("WorktreeDialog", () => {
  let page: Page;
  const HTMLElementBefore = Object.getOwnPropertyDescriptor(globalThis, "HTMLElement");

  beforeEach(() => {
    page = openPage("http://ovis.test/");
    Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: page.window.HTMLElement });
    Object.defineProperty(page.window, "matchMedia", {
      configurable: true,
      writable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    });
    spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (input: string | URL | Request) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url.includes("/agents")) return Response.json({ agents: [{ kind: "codex", label: "Codex" }] });
          if (url.includes("/worktree/create")) {
            return Response.json({ workspace_id: "w2", pane_id: "p2", path: "/wt/feat", branch: "feat", agent_started: true });
          }
          if (url.includes("/worktree/list")) {
            return Response.json({
              worktrees: [
                { path: "/home/dev/wt/feat", branch: "feat/ui", label: "feat", is_detached: false, is_prunable: false, open_workspace_id: null },
              ],
            });
          }
          if (url.includes("/directories")) return Response.json({ path: "/home/dev", home: "/home/dev", entries: [] });
          return Response.json({});
        },
        { preconnect: globalThis.fetch.preconnect },
      ),
    );
  });

  afterEach(async () => {
    await page.close();
    mock.restore();
    if (HTMLElementBefore) Object.defineProperty(globalThis, "HTMLElement", HTMLElementBefore);
    else Reflect.deleteProperty(globalThis, "HTMLElement");
  });

  const dispatchEscape = async (target: EventTarget = document.activeElement ?? document.body): Promise<void> => {
    await act(async () => {
      target.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }) as unknown as Event);
    });
  };

  it("renders UiDialog form markers in create mode, protects AgentPicker Escape, and submits", async () => {
    let closed = 0;
    const opened: WorktreeOpened[] = [];
    await page.render(
      <SettingsProvider>
        <MachineContext.Provider value="local">
          <WorktreeDialog
            mode="create"
            workspace={workspace}
            machineName="devbox"
            onClose={() => { closed += 1; }}
            onOpened={(result) => { opened.push(result); }}
          />
        </MachineContext.Provider>
      </SettingsProvider>,
    );
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    const form = document.querySelector<HTMLFormElement>("form.modal.worktree-modal");
    expect(form).not.toBeNull();
    expect(form?.getAttribute("role")).toBe("dialog");
    expect(form?.getAttribute("aria-modal")).toBe("true");
    expect(document.querySelector(".modal-title")?.textContent).toBe("New worktree · ovis · devbox");

    // Escape closes AgentPicker without closing WorktreeDialog
    const trigger = document.querySelector<HTMLButtonElement>(".agent-picker-trigger")!;
    Object.defineProperty(trigger.parentElement!, "getBoundingClientRect", {
      value: () => new page.window.DOMRect(0, 100, 300, 40),
    });
    await act(async () => { trigger.click(); });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await dispatchEscape(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(closed).toBe(0);

    // Escape with picker closed dismisses dialog
    await dispatchEscape(trigger);
    expect(closed).toBe(1);

    // Submitting creates the worktree and holds busy until unmounted
    await act(async () => {
      form!.dispatchEvent(new page.window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(opened).toHaveLength(1);
    expect(opened[0]?.workspace_id).toBe("w2");
    await dispatchEscape(trigger);
    expect(closed).toBe(1);
  });

  it("lists worktree rows in open mode with preserved markers", async () => {
    await page.render(
      <SettingsProvider>
        <MachineContext.Provider value="local">
          <WorktreeDialog
            mode="open"
            workspace={workspace}
            machineName="devbox"
            onClose={() => undefined}
            onOpened={() => undefined}
          />
        </MachineContext.Provider>
      </SettingsProvider>,
    );
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    const row = document.querySelector<HTMLButtonElement>(".worktree-row");
    expect(row).not.toBeNull();
    expect(row?.querySelector(".worktree-branch.is-literal")?.textContent).toBe("feat/ui");
    expect(row?.querySelector(".worktree-path")?.textContent).toBe("~/wt/feat");
  });
});
