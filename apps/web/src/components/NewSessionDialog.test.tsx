import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";

import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { MachineContext } from "../lib/machineContext.tsx";
import { BACK_QUERY } from "../lib/sheetHistory.ts";
import { clearNewSessionDrafts, NewSessionDialog } from "./NewSessionDialog.tsx";

describe("NewSessionDialog", () => {
  let page: Page;
  const HTMLElementBefore = Object.getOwnPropertyDescriptor(globalThis, "HTMLElement");
  const ResizeObserverBefore = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");

  beforeEach(() => {
    page = openPage("http://ovis.test/");
    Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: page.window.HTMLElement });
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      value: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    });
    Object.defineProperty(page.window, "matchMedia", {
      configurable: true,
      writable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    });
    clearNewSessionDrafts();
    spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (input: string | URL | Request) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url.includes("/agents/catalog")) return Response.json({ agents: [] });
          if (url.includes("/agents")) return Response.json({ agents: [{ kind: "codex", label: "Codex" }] });
          if (url.includes("/workspace/create")) return Response.json({ workspace_id: "w2", pane_id: "p2", agent_started: true });
          if (url.includes("/directories")) return Response.json({ path: "/work", home: "/home/dev", entries: [] });
          return Response.json({});
        },
        { preconnect: globalThis.fetch.preconnect },
      ),
    );
  });

  afterEach(async () => {
    clearNewSessionDrafts();
    await page.close();
    mock.restore();
    if (HTMLElementBefore) Object.defineProperty(globalThis, "HTMLElement", HTMLElementBefore);
    else Reflect.deleteProperty(globalThis, "HTMLElement");
    if (ResizeObserverBefore) Object.defineProperty(globalThis, "ResizeObserver", ResizeObserverBefore);
    else Reflect.deleteProperty(globalThis, "ResizeObserver");
  });

  const dispatchEscape = async (target: EventTarget = document.activeElement ?? document.body): Promise<void> => {
    await act(async () => {
      target.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }) as unknown as Event);
    });
  };

  it("renders UiDialog form markers, submits workspace creation, and closes only AgentPicker on Escape when picker is open", async () => {
    let closed = 0;
    const created: Array<[string, boolean]> = [];
    await page.render(
      <SettingsProvider>
        <MachineContext.Provider value="local">
          <NewSessionDialog
            open
            machineName="devbox"
            defaultCwd="/work/repo"
            onClose={() => { closed += 1; }}
            onCreated={(paneId, started) => { created.push([paneId, started]); }}
          />
        </MachineContext.Provider>
      </SettingsProvider>,
    );
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    const scrim = document.querySelector<HTMLElement>(".modal-scrim.new-session-scrim");
    const form = document.querySelector<HTMLFormElement>("form.modal.new-session-modal");
    expect(scrim).not.toBeNull();
    expect(form).not.toBeNull();
    expect(form?.getAttribute("role")).toBe("dialog");
    expect(form?.getAttribute("aria-modal")).toBe("true");
    expect(document.querySelector("#new-session-title")?.textContent).toBe("New workspace · devbox");

    // Opening AgentPicker and pressing Escape closes only the picker, not the dialog
    const trigger = document.querySelector<HTMLButtonElement>(".agent-picker-trigger")!;
    Object.defineProperty(trigger.parentElement!, "getBoundingClientRect", {
      value: () => new page.window.DOMRect(0, 100, 300, 40),
    });
    await act(async () => { trigger.click(); });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await dispatchEscape(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(closed).toBe(0);

    // Submitting the form calls createWorkspace and delivers onCreated
    await act(async () => {
      form!.dispatchEvent(new page.window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(created).toEqual([["p2", false]]);

    // Pressing Escape when picker is closed closes the dialog
    await dispatchEscape(trigger);
    expect(closed).toBe(1);
  });

  it("keeps 3-level nested phone Back handling without double-registering via UiDialog", async () => {
    Object.defineProperty(page.window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: query === BACK_QUERY,
        addEventListener() {},
        removeEventListener() {},
      }),
    });
    const pushed: unknown[] = [];
    const origPush = window.history.pushState.bind(window.history);
    window.history.pushState = ((state: unknown, ...rest: [string, (string | URL | null)?]) => {
      pushed.push(state);
      return origPush(state, ...rest);
    }) as History["pushState"];

    try {
      await page.render(
        <SettingsProvider>
          <MachineContext.Provider value="local">
            <NewSessionDialog open defaultCwd="/work" onClose={() => undefined} onCreated={() => undefined} />
          </MachineContext.Provider>
        </SettingsProvider>,
      );
      // Only NewSessionDialog's own top-level usePhoneSheetBack pushes (manageBack={false} on UiDialog)
      expect(pushed).toHaveLength(1);
    } finally {
      window.history.pushState = origPush;
    }
  });
});
