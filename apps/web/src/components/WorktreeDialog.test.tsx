import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";

import type { WorkspaceInfo, WorktreeOpened } from "../../../../packages/protocol/protocol.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { SETTINGS_STORAGE_KEY } from "../lib/themeBoot.ts";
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
  let createdAgent: unknown;
  let modelList: Promise<Response>;
  const HTMLElementBefore = Object.getOwnPropertyDescriptor(globalThis, "HTMLElement");

  beforeEach(() => {
    page = openPage("http://ovis.test/");
    Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: page.window.HTMLElement });
    Object.defineProperty(page.window, "matchMedia", {
      configurable: true,
      writable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    });
    createdAgent = undefined;
    modelList = Promise.resolve(Response.json({ models: [{ id: "gpt-6-mini", label: "GPT-6 Mini" }], efforts: [] }));
    spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (input: string | URL | Request, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url.includes("/agents/models")) return (await modelList).clone();
          if (url.includes("/agents")) return Response.json({ agents: [{ kind: "codex", label: "Codex" }] });
          if (url.includes("/worktree/create")) {
            if (typeof init?.body !== "string") throw new Error("Expected a JSON launch request");
            createdAgent = JSON.parse(init.body).agent;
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

  it("starts the selected worktree agent on this launch's model", async () => {
    page.window.localStorage.setItem("ovis:new-session-agent", "codex");
    await page.render(<SettingsProvider>
      <WorktreeDialog mode="create" workspace={workspace} onClose={() => {}} onOpened={() => {}} />
    </SettingsProvider>);
    await act(async () => { document.querySelector<HTMLButtonElement>("button#worktree-model")!.click(); });
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-model-id="gpt-6-mini"]')!.click(); });
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-effort-id=""]')!.click(); });
    await act(async () => {
      document.querySelector("form.worktree-modal")!.dispatchEvent(new page.window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
    });
    expect(createdAgent).toEqual({ kind: "codex", args: ["--model", "gpt-6-mini"] });
  });

  it("holds the worktree launch until discovery settles and keeps valid CLI flags when no list is available", async () => {
    const waiting = Promise.withResolvers<Response>();
    modelList = waiting.promise;
    page.window.localStorage.setItem("ovis:new-session-agent", "codex");
    page.window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ codexLaunchModel: "custom", codexLaunchEffort: "high" }));
    await page.render(<SettingsProvider>
      <WorktreeDialog mode="create" workspace={workspace} onClose={() => {}} onOpened={() => {}} />
    </SettingsProvider>);
    const submit = () => act(async () => {
      document.querySelector("form.worktree-modal")!.dispatchEvent(new page.window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
    });
    await submit();
    expect(createdAgent).toBeUndefined();
    await act(async () => { waiting.resolve(Response.json({ error: { code: "no_model_list", message: "No list" } }, { status: 404 })); });
    await submit();
    expect(createdAgent).toEqual({ kind: "codex", args: ["--model", "custom", "-c", "model_reasoning_effort=high"] });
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
