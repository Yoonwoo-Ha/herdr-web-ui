import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";

import { openPage, type Page } from "../lib/page.fixture.ts";
import { SETTINGS_STORAGE_KEY } from "../lib/themeBoot.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { MachineContext } from "../lib/machineContext.tsx";
import { composerDrafts } from "../lib/composerDraft.ts";
import { BACK_QUERY } from "../lib/sheetHistory.ts";
import { clearNewSessionDrafts, NewSessionDialog } from "./NewSessionDialog.tsx";

describe("NewSessionDialog", () => {
  let page: Page;
  let createdAgent: unknown;
  let launchFailure: boolean;
  let rejectPrompt = false;
  let sentPrompt: string | null;
  let models: () => Promise<Response>;
  let asked: string[];
  let pullRequest: boolean;
  let gitResolved: ReturnType<typeof Promise.withResolvers<void>>;
  let launchedVia: string[];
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
    createdAgent = undefined;
    launchFailure = false;
    rejectPrompt = false;
    sentPrompt = null;
    asked = [];
    pullRequest = false;
    gitResolved = Promise.withResolvers<void>();
    launchedVia = [];
    models = async () => Response.json({ models: [
      { id: "gpt-6", label: "GPT-6" },
      { id: "gpt-6-mini", label: "GPT-6 Mini", efforts: [{ id: "low", label: "low" }] },
    ], efforts: [] });
    spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (input: string | URL | Request, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url.includes("/agents/models")) {
            asked.push(new URL(url, "http://ovis.test").searchParams.get("agent")!);
            return models();
          }
          if (url.includes("/agent/commands")) return Response.json({ commands: [] });
          if (url.includes("/agents/catalog")) return Response.json({ agents: [] });
          if (url.includes("/agents")) return Response.json({ agents: [
            { kind: "codex", label: "Codex" }, { kind: "dsh-tui", label: "DeepSeek Harness" }, { kind: "pi", label: "pi" },
          ] });
          if (url.includes("/workspace/git-resolve")) {
            gitResolved.resolve();
            return Response.json({
              kind: pullRequest ? "pr" : "repo", repo: "demo/app", repo_name: "app", suggested_dir: "/work",
              existing: { workspace_id: "w1", cwd: "/work", label: "app" },
              ...(pullRequest && { number: 123, branch: "demo-branch", fetch_ref: "pull/123/head" }),
            });
          }
          if (url.includes("/workspace/create") || url.includes("/tab/create") || url.includes("/worktree/create")) {
            launchedVia.push(url.includes("/worktree/create") ? "worktree" : "workspace");
            if (typeof init?.body !== "string") throw new Error("Expected a JSON launch request");
            createdAgent = JSON.parse(init.body).agent;
            sentPrompt = JSON.parse(init.body).first_message;
            if (rejectPrompt) return Response.json({ workspace_id: "w2", pane_id: "p2", agent_started: true, first_message: { error: { code: "first_message_not_queued", message: "No receipt" } } });
            if (launchFailure) return Response.json({ workspace_id: "w2", pane_id: "p2", agent_started: false, error: { code: "agent_start_failed", message: "Still starting" } });
            return Response.json({ workspace_id: "w2", pane_id: "p2", agent_started: true });
          }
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

  it.each(["folder", "git", "pr", "ask"])("keeps the first message from a %s launch after queue refusal and opens without resending", async via => {
    rejectPrompt = true;
    pullRequest = via === "pr" || via === "ask";
    const created = mock((_id: string, _started: boolean, _kept?: boolean) => {});
    const kept = spyOn(composerDrafts, "set");
    await page.render(<SettingsProvider>
      <NewSessionDialog open defaultCwd="/work" prefill={{ cwd: "/work", name: null, agent: "pi", gitUrl: pullRequest ? "https://github.com/demo/app/pull/123" : via === "git" ? "https://github.com/demo/app" : null }}
        onClose={() => {}} onCreated={created} />
    </SettingsProvider>);
    if (via !== "folder") {
      await act(async () => { await gitResolved.promise; });
      expect(document.body.textContent).toContain("Already on PC");
      if (via === "ask") await act(async () => {
        [...document.querySelectorAll("button")].find(b => b.textContent?.includes("Just ask"))!.click();
      });
    }
    await page.type(document.querySelector<HTMLTextAreaElement>("#new-session-prompt")!, "Keep me");
    const submit = document.querySelector<HTMLButtonElement>(".new-session-submit")!;
    await act(async () => { submit.click(); });
    expect(sentPrompt).toBe("Keep me");
    expect(launchedVia).toEqual([via === "pr" ? "worktree" : "workspace"]);
    expect(kept.mock.calls.some(([, value]) => value === "Keep me")).toBeTrue();
    expect(document.querySelector(".new-session-error")?.textContent).toContain("No receipt");
    expect(created).not.toHaveBeenCalled();
    sentPrompt = null;
    await act(async () => { submit.click(); });
    expect(sentPrompt).toBeNull();
    expect(created).toHaveBeenCalledWith("p2", true, true);
  });

  it("retains a pending first message in the launch form when the agent never confirmed", async () => {
    launchFailure = true;
    const open = mock((_pane: string) => {});
    const form = <SettingsProvider>
      <NewSessionDialog open defaultCwd="/work" prefill={{ cwd: null, name: null, agent: "pi" }}
        onClose={() => {}} onCreated={() => {}} onOpenPane={open} />
    </SettingsProvider>;
    await page.render(form);
    const field = () => document.querySelector<HTMLTextAreaElement>("#new-session-prompt")!;
    await page.type(field(), "Still unsent");
    const start = document.querySelector<HTMLButtonElement>(".new-session-submit")!;
    await act(async () => { start.click(); });
    expect(document.querySelector(".new-session-error")?.textContent).toContain("still in this form");
    await act(async () => { start.click(); });
    expect(open).toHaveBeenCalledWith("p2");
    await page.render(null);
    await page.render(form);
    expect(field().value).toBe("Still unsent");
    expect(launchedVia).toEqual(["workspace"]);
  });

  it.each(["workspace", "tab"])("opens the created %s in Terminal after an unconfirmed launch without starting another", async (kind) => {
    launchFailure = true;
    const open = mock((_pane: string) => {});
    const created = mock(() => {});
    const tab = kind === "tab" ? { workspaceId: "w1", workspaceLabel: "Test", cwd: "/work", number: 2 } : null;
    await page.render(<SettingsProvider>
      <NewSessionDialog open defaultCwd="/work" tab={tab} prefill={{ cwd: null, name: null, agent: "codex" }}
        onClose={() => {}} onCreated={created} onOpenPane={open} />
    </SettingsProvider>);
    const start = document.querySelector<HTMLButtonElement>(".new-session-submit")!;
    await act(async () => { start.click(); });
    expect(createdAgent).toMatchObject({ kind: "codex" });
    expect(start.textContent).toBe("Open Terminal");
    expect(document.querySelector(".new-session-error")?.textContent).toContain("Still starting");
    createdAgent = undefined;
    await act(async () => { start.click(); });
    expect(createdAgent).toBeUndefined();
    expect(created).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith("p2");
  });

  it.each(["workspace", "tab"])("starts a %s with the exact selected ID, leaving the saved model alone", async (kind) => {
    page.window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ codexLaunchModel: "gpt-6", codexLaunchEffort: "high" }));
    const tab = kind === "tab" ? { workspaceId: "w1", workspaceLabel: "Test", cwd: "/work", number: 2 } : null;
    await page.render(<SettingsProvider>
      <NewSessionDialog open defaultCwd="/work" tab={tab} prefill={{ cwd: null, name: null, agent: "codex" }}
        onClose={() => {}} onCreated={() => {}} />
    </SettingsProvider>);
    const model = document.querySelector<HTMLButtonElement>("button#new-session-model")!;
    expect(model.value).toBe("gpt-6");
    expect(asked).toEqual(["codex"]);
    await act(async () => { model.click(); });
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-model-id="gpt-6-mini"]')!.click(); });
    expect(document.querySelector<HTMLButtonElement>("#new-session-effort")!.value).toBe("");
    expect([...document.querySelectorAll<HTMLElement>("[data-effort-id]")].map((row) => row.dataset.effortId)).toEqual(["", "low"]);
    expect(document.activeElement?.getAttribute("data-effort-id")).toBe("");
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-effort-id="low"]')!.click(); });
    expect(document.querySelectorAll(".composer-model-menu")).toHaveLength(0);
    await act(async () => {
      document.querySelector("form.new-session-modal")!.dispatchEvent(new page.window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
    });
    expect(createdAgent).toEqual({ kind: "codex", args: ["--model", "gpt-6-mini", "-c", "model_reasoning_effort=low"] });
    const saved = JSON.parse(page.window.localStorage.getItem(SETTINGS_STORAGE_KEY) ?? "{}");
    expect([saved.codexLaunchModel, saved.codexLaunchEffort]).toEqual(["gpt-6", "high"]);
  });

  it.each(["workspace", "tab"])("checks a saved effort before the %s can submit, even from the keyboard", async (kind) => {
    const waiting = Promise.withResolvers<Response>();
    models = () => waiting.promise;
    page.window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ codexLaunchModel: "mini", codexLaunchEffort: "high" }));
    const tab = kind === "tab" ? { workspaceId: "w1", workspaceLabel: "Test", cwd: "/work", number: 2 } : null;
    await page.render(<SettingsProvider>
      <NewSessionDialog open defaultCwd="/work" tab={tab} prefill={{ cwd: null, name: null, agent: "codex" }}
        onClose={() => {}} onCreated={() => {}} />
    </SettingsProvider>);
    const start = document.querySelector<HTMLButtonElement>(".new-session-submit")!;
    const submit = () => act(async () => {
      document.querySelector("form.new-session-modal")!.dispatchEvent(new page.window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
    });
    expect(start.disabled).toBe(true);
    await submit();
    expect(createdAgent).toBeUndefined();
    await act(async () => { waiting.resolve(Response.json({ models: [{ id: "mini", label: "Mini", efforts: [{ id: "low", label: "low" }] }], efforts: [] })); });
    expect(start.disabled).toBe(false);
    expect(document.querySelector<HTMLButtonElement>("#new-session-effort")?.value).toBe("");
    await submit();
    expect(createdAgent).toEqual({ kind: "codex", args: ["--model", "mini"] });
    expect(JSON.parse(page.window.localStorage.getItem(SETTINGS_STORAGE_KEY) ?? "{}").codexLaunchEffort).toBe("high");
  });

  it("keeps focus and a manual ID when a model list arrives late, and refuses malformed launches", async () => {
    const waiting = Promise.withResolvers<Response>();
    models = () => waiting.promise;
    await page.render(<SettingsProvider>
      <NewSessionDialog open defaultCwd="/work" prefill={{ cwd: null, name: null, agent: "codex" }}
        onClose={() => {}} onCreated={() => {}} />
    </SettingsProvider>);
    const input = document.querySelector<HTMLInputElement>("input#new-session-model")!;
    await act(async () => { input.focus(); });
    await page.type(input, "my/local-model");
    expect(document.querySelector<HTMLButtonElement>(".new-session-submit")?.disabled).toBe(false);
    await act(async () => { waiting.resolve(Response.json({ models: [{ id: "gpt-6", label: "GPT-6" }], efforts: [] })); });
    expect(document.activeElement === input).toBe(true);
    expect(input.value).toBe("my/local-model");
    await page.type(input, "bad --flag");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(document.querySelector<HTMLButtonElement>(".new-session-submit")?.disabled).toBe(true);
    await act(async () => {
      document.querySelector("form.new-session-modal")!.dispatchEvent(new page.window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
    });
    expect(createdAgent).toBeUndefined();
  });

  it("does not carry a launch edit into DeepSeek's persistent effort or apply a stale list to another agent", async () => {
    const slow = Promise.withResolvers<Response>();
    models = () => slow.promise;
    await page.render(<SettingsProvider>
      <NewSessionDialog open defaultCwd="/work" prefill={{ cwd: null, name: null, agent: "codex" }}
        onClose={() => {}} onCreated={() => {}} />
    </SettingsProvider>);
    const pickAgent = async (name: string) => {
      const trigger = document.querySelector<HTMLButtonElement>(".agent-picker-trigger")!;
      await act(async () => { trigger.click(); });
      const row = [...document.querySelectorAll<HTMLElement>(".agent-picker-menu [role=option]")].find((node) =>
        node.querySelector(".menu-item-main")?.textContent === name)!;
      await act(async () => { row.click(); });
    };
    const effort = () => document.querySelector<HTMLButtonElement>("#new-session-effort")!;
    await act(async () => { effort().click(); });
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-effort-id="high"]')!.click(); });
    expect(effort().value).toBe("high");
    await pickAgent("DeepSeek Harness");
    expect(effort().value).toBe("");
    expect(document.querySelector("#new-session-model")).toBeNull();
    models = async () => Response.json({ models: [{ id: "pi/own", label: "Own" }], efforts: [] });
    await pickAgent("pi");
    await act(async () => { slow.resolve(Response.json({ models: [{ id: "stale", label: "Stale" }], efforts: [] })); });
    await act(async () => { document.querySelector<HTMLButtonElement>("#new-session-model")!.click(); });
    expect([...document.querySelectorAll<HTMLElement>("[data-model-id]")].map((row) => row.dataset.modelId)).toEqual(["pi/own"]);
    expect(asked).toEqual(["codex", "pi"]);
  });

  it("shows the Antigravity icon for a Gemini model and keeps the selected pi harness and route", async () => {
    const id = "google/gemini-4-neon";
    models = async () => Response.json({ models: [{ id, label: "Gemini 4 Neon" }], efforts: [] });
    await page.render(<SettingsProvider>
      <NewSessionDialog open defaultCwd="/work" prefill={{ cwd: null, name: null, agent: "pi" }}
        onClose={() => {}} onCreated={() => {}} />
    </SettingsProvider>);
    await act(async () => { document.querySelector<HTMLButtonElement>("#new-session-model")!.click(); });
    await act(async () => { document.querySelector<HTMLButtonElement>("[data-model-id]")!.click(); });
    expect(document.querySelectorAll("#new-session-model .agent-mark.agy")).toHaveLength(1);
    expect(document.querySelector<HTMLButtonElement>("#new-session-model")?.value).toBe(id);
    expect(document.querySelectorAll(".agent-picker-trigger .agent-mark.pi")).toHaveLength(1);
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
