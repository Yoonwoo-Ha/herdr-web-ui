import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, StrictMode, useState } from "react";

import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { AppActions } from "../lib/actions.ts";
import { translate } from "../lib/i18n.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import type { SecurityFacts } from "../lib/useAccess.ts";
import type { UpdatesModel } from "../lib/updates.ts";
import { RelayOrbitDialog, RelayOrbitStage } from "./RelayOrbitMap.tsx";
import { settingsQueryWords } from "./SettingsControls.tsx";
import { matchedGroups, SettingsDialog } from "./SettingsDialog.tsx";

describe("a link to a group that comes late (#3459)", () => {
  const globals = ["ResizeObserver", "MutationObserver", "CSS", "Element", "HTMLElement", "__HERDR_TEST_HOOKS__", "__APP_VERSION__"] as const;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  let page: Page;
  let fetch: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
  const held: (() => void)[] = [];

  beforeEach(async () => {
    page = openPage();
    for (const name of globals) {
      saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      Object.defineProperty(globalThis, name, {
        configurable: true,
        writable: true,
        value: name === "__HERDR_TEST_HOOKS__" ? false : name === "__APP_VERSION__" ? "0.5.9" : page.window[name],
      });
    }
    // the agents' catalog is held, then answers: Agents' Install another agent fold is drawn only then
    fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
      if (new URL(input instanceof Request ? input.url : String(input), "http://localhost").pathname.endsWith("/agent-catalog")) {
        return new Promise<Response>((resolve) => held.push(() => resolve(Response.json({ platform: "linux", agents: [{ id: "letta", name: "Letta Code", vendor: "Letta", kind: "harness", description: "", detect: { binaries: ["letta"] },
          state: { installed: false, binary: null, on_path: null, version: null, version_error: null, meets_min_version: null },
          install: { primary: { shell: "posix", command: "npm install -g @letta-ai/letta-code", requires: [] }, alternatives: [] } }] }))));
      }
      return new Response(null, { status: 404 });
    }, { preconnect: globalThis.fetch.preconnect }));
    const noop = () => {};
    await page.render(<SettingsProvider>
      <SettingsDialog open linkPage="agents" linkSection="install" onClose={noop} onUsageLogin={noop} onOpenPane={noop}
        actions={{} as AppActions} updates={{} as UpdatesModel} auth={null} herdrVersion={null} security={{} as SecurityFacts}
        onEnableNotifications={async () => ({ ok: true }) as never} saveError={null} savePaused={false} saveRetrying={false} onRetrySave={noop} />
    </SettingsProvider>);
  });

  afterEach(async () => {
    try {
      await page.close();
    } finally {
      fetch.mockRestore();
      held.length = 0;
      for (const [name, was] of saved) {
        if (was) Object.defineProperty(globalThis, name, was);
        else Reflect.deleteProperty(globalThis, name);
      }
      saved.clear();
    }
  });

  const search = () => document.querySelector<HTMLInputElement>("input[type='search']")!;
  const focused = () => document.activeElement?.getAttribute("data-section") ?? document.activeElement?.getAttribute("aria-label");
  const groupComes = async (): Promise<boolean> => {
    await act(async () => { for (const fail of held.splice(0)) fail(); });
    return document.querySelector(".settings-body:not([hidden]) [data-section='install']") !== null;
  };

  it("focuses the group once it is drawn, while the reader has done nothing", async () => {
    expect(document.querySelector("[data-section='install']") === null).toBe(true);
    expect(await groupComes()).toBe(true);
    expect(focused()).toBe("install");
  });

  it("leaves the focus in the search box the reader moved it to", async () => {
    await act(async () => search().focus());
    expect(await groupComes()).toBe(true);
    expect(focused()).toBe("Search settings");
  });

  it("leaves focus on a body control reached by Tab from the tab list when the late group arrives", async () => {
    const agentsTab = document.querySelector<HTMLButtonElement>('[data-settings-page="agents"]')!;
    expect(document.activeElement === agentsTab).toBe(true);
    const setupGuide = [...document.querySelectorAll<HTMLButtonElement>(".settings-body button")]
      .find((button) => button.textContent?.includes("Setup guide"))!;
    expect(setupGuide).toBeDefined();
    await act(async () => {
      agentsTab.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }) as unknown as Event);
      setupGuide.focus();
    });
    expect(document.activeElement === setupGuide).toBe(true);
    expect(await groupComes()).toBe(true);
    expect(focused()).toBe("guide");
    expect(document.activeElement === setupGuide).toBe(true);
  });
});

describe("settings search landing and copy (#3459)", () => {
  const globals = ["ResizeObserver", "MutationObserver", "CSS", "Element", "HTMLElement", "__HERDR_TEST_HOOKS__", "__APP_VERSION__"] as const;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  let page: Page;
  let fetch: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;

  const mount = async (updates: UpdatesModel = {
    status: {
      managed: false, auto_update: false, phase: "idle", current_revision: "aaaa111", latest_revision: "aaaa111",
      current_version: "0.5.9", latest_version: "0.5.9", available: false, checked_at: null,
      blocked_reason: "Switch the source checkout to main to update.", error: null,
    },
    error: null, busy: false, needsReload: false, reload: null, notes: null, installed: null,
    request: async () => undefined, failure: null, offered: null,
  } as unknown as UpdatesModel, machines: readonly Machine[] = []) => {
    const noop = () => {};
    await page.render(<SettingsProvider>
      <SettingsDialog open onClose={noop} onUsageLogin={noop} onOpenPane={noop}
        actions={{} as AppActions} updates={updates} auth={null} herdrVersion={null} security={{} as SecurityFacts} machines={machines}
        onEnableNotifications={async () => ({ ok: true }) as never} saveError={null} savePaused={false} saveRetrying={false} onRetrySave={noop} />
    </SettingsProvider>);
  };

  beforeEach(() => {
    page = openPage();
    for (const name of globals) {
      saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      Object.defineProperty(globalThis, name, {
        configurable: true,
        writable: true,
        value: name === "__HERDR_TEST_HOOKS__" ? false : name === "__APP_VERSION__" ? "0.5.9" : page.window[name],
      });
    }
    fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
      const path = new URL(input instanceof Request ? input.url : String(input), "http://localhost").pathname;
      if (path.endsWith("/plugins/actions")) {
        return Response.json({ plugins: [{ plugin_id: "demo", name: "Demo Plugin", version: "1.0.0", enabled: true, actions: [] }] });
      }
      if (path.endsWith("/alerts/webhook")) {
        return Response.json({ configured: false, preset: null, target: null, alerts: { input: true, done: "long" }, link: true, last_error: null });
      }
      if (path.endsWith("/agent-catalog")) {
        return Response.json({ platform: "linux", agents: [] });
      }
      if (path.endsWith("/api/devices")) return Response.json({ devices: [] });
      return new Response(null, { status: 404 });
    }, { preconnect: globalThis.fetch.preconnect }));
  });

  afterEach(async () => {
    try {
      await page.close();
    } finally {
      fetch.mockRestore();
      for (const [name, was] of saved) {
        if (was) Object.defineProperty(globalThis, name, was);
        else Reflect.deleteProperty(globalThis, name);
      }
      saved.clear();
    }
  });

  const searchAndOpen = async (query: string, openButtonLabel: string): Promise<HTMLElement | null> => {
    const input = document.querySelector<HTMLInputElement>("input[type='search']")!;
    await page.type(input, query);
    // flush async effects such as /plugins/actions or /alert-webhook
    await act(async () => { await Promise.resolve(); });
    const button = document.querySelector<HTMLButtonElement>(`button.settings-search-page-title[aria-label="${openButtonLabel}"]`);
    expect(button).not.toBeNull();
    await act(async () => { button!.click(); });
    await act(async () => { await Promise.resolve(); });
    return document.activeElement as HTMLElement | null;
  };

  for (const source of ["card", "fullscreen", "search"] as const) {
    it(`lands on the full PCs and devices list from the folded map in ${source}`, async () => {
      const machines = Array.from({ length: 45 }, (_, index): Machine => ({
        id: `pc-${index}`, name: `PC ${index}`, kind: "ssh", enabled: true, state: "disconnected", snapshot: null, error: null,
      }));
      await RelayOrbitStage.preload();
      await mount(undefined, machines);
      const oneInDoc = <E extends Element = HTMLElement>(selector: string): E => {
        const found = document.querySelectorAll<E>(selector);
        if (found.length !== 1) throw new Error(`Expected 1 element matching ${selector}, found ${found.length}`);
        return found[0]!;
      };
      if (source === "search") {
        await page.type(oneInDoc<HTMLInputElement>('input[type="search"]'), "connection map");
        expect(oneInDoc('#settings-search-results [data-testid="relay-orbit-open"]').textContent?.trim()).toBe("Open map");
      } else {
        const tab = oneInDoc<HTMLButtonElement>('button[data-settings-page="environments"]');
        await act(async () => { tab.click(); });
      }
      if (source !== "card") {
        const openMap = oneInDoc<HTMLButtonElement>('[data-testid="relay-orbit-open"]');
        await act(async () => { openMap.click(); await RelayOrbitDialog.preload(); });
      }

      const scrolled: HTMLElement[] = [];
      page.window.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
        expect(document.querySelector('[data-testid="relay-orbit-fullscreen"]')).toBeNull();
        scrolled.push(this);
      };
      const folded = document.querySelector<HTMLButtonElement>("button.relay-orbit-folded");
      if (folded === null) throw new Error(`No folded map button in ${source}`);
      await act(async () => { folded.click(); });

      const list = oneInDoc('#settings-panel[aria-label="PCs & devices"] [data-section="devices"]');
      expect(document.activeElement).toBe(list);
      expect(scrolled.at(-1)).toBe(list);
      expect(list.querySelector('[data-machine="pc-44"]')).not.toBeNull();
      expect(document.querySelector("#settings-search-results")).toBeNull();
      expect(document.querySelector('[data-testid="relay-orbit-fullscreen"]')).toBeNull();
    });
  }

  it("lands on the matching group rather than the page tab for previously unnamed groups", async () => {
    await mount();
    expect((await searchAndOpen("Terminal input mode", "Open Terminal"))?.dataset["section"]).toBe("terminal");
    expect((await searchAndOpen("Terminal display mode", "Open Terminal"))?.dataset["section"]).toBe("terminal");
    expect((await searchAndOpen("Alert sound", "Open Alerts"))?.dataset["section"]).toBe("alerts");
    expect((await searchAndOpen("webhook", "Open Alerts"))?.dataset["section"]).toBe("alert-webhook");
    expect((await searchAndOpen("Language", "Open Appearance"))?.dataset["section"]).toBe("interface");
    expect((await searchAndOpen("Theme", "Open Appearance"))?.dataset["section"]).toBe("theme");
    expect((await searchAndOpen("Named agent groups", "Open Experimental"))?.dataset["section"]).toBe("experimental");
  });

  it("lets the user switch Terminal display mode in Settings -> Terminal", async () => {
    await mount();
    await searchAndOpen("Terminal display mode", "Open Terminal");
    const group = document.querySelector<HTMLElement>('[role="group"][aria-label="Terminal display mode"]');
    expect(group).not.toBeNull();
    const option = (label: string) => [...group!.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === label);
    expect(option("Fit to screen")?.getAttribute("aria-pressed")).toBe("true");
    await act(async () => { option("Original width")?.click(); });
    expect(option("Original width")?.getAttribute("aria-pressed")).toBe("true");
    await act(async () => { option("Wrap to screen")?.click(); });
    expect(option("Wrap to screen")?.getAttribute("aria-pressed")).toBe("true");
  });

  it("lands on the matched About section instead of unrelated hidden Updates", async () => {
    await mount();
    const input = document.querySelector<HTMLInputElement>("input[type='search']")!;
    await page.type(input, "herdr plugins");
    await act(async () => { await Promise.resolve(); });
    const aboutSearchPage = document.querySelector<HTMLElement>('.settings-search-page[aria-label="About"]')!;
    // plugins section is a direct child of .settings-search-page during search so CSS does not hide it under .settings-joined
    expect(aboutSearchPage.querySelector(":scope > .settings-section[data-section='plugins'] > .settings-card > [data-setting]")).not.toBeNull();
    const openAbout = aboutSearchPage.querySelector<HTMLButtonElement>('button.settings-search-page-title[aria-label="Open About"]')!;
    await act(async () => { openAbout.click(); });
    await act(async () => { await Promise.resolve(); });
    expect((document.activeElement as HTMLElement | null)?.dataset["section"]).toBe("plugins");

    expect((await searchAndOpen("This device's speed", "Open About"))?.dataset["section"]).toBe("about");
  });

  it("explains Auto's agent and touch-screen rule in Panes open in across all 4 languages", async () => {
    await mount();
    const chatTab = document.querySelector<HTMLButtonElement>('[data-settings-page="chat"]')!;
    await act(async () => { chatTab.click(); });
    const row = [...document.querySelectorAll<HTMLElement>(".settings-row")]
      .find((candidate) => candidate.querySelector(".settings-label")?.textContent === "Panes open in")!;
    expect(row).toBeDefined();
    const en = row.querySelector(".settings-description, .visually-hidden")?.textContent ?? "";
    expect(en).toContain("Auto");
    expect(en).toContain("agent");
    expect(en).toContain("touch screen");
    expect(en).toContain("shell");
    expect(translate("ko", en)).toContain("에이전트");
    expect(translate("ja", en)).toContain("エージェント");
    expect(translate("zh", en)).toContain("Agent");
  });

  it("keeps Models effort/model search hits working without matching arbitrary children", async () => {
    await mount();
    const input = document.querySelector<HTMLInputElement>("input[type='search']")!;
    await page.type(input, "effort");
    await act(async () => { await Promise.resolve(); });
    const models = document.querySelector<HTMLElement>('.settings-search-page[aria-label="Models"]')!;
    const labels = [...models.querySelectorAll<HTMLElement>('[data-section="agent-models"] [data-setting] .settings-label')].map((el) => el.textContent);
    expect(labels).toEqual(["Claude Code", "Codex"]);
    const openModels = models.querySelector<HTMLButtonElement>('button.settings-search-page-title[aria-label="Open Models"]')!;
    await act(async () => { openModels.click(); });
    expect((document.activeElement as HTMLElement | null)?.dataset["section"]).toBe("agent-models");
  });

  it("finds a setting by the names of its choices", async () => {
    await mount();
    const input = document.querySelector<HTMLInputElement>("input[type='search']")!;
    const found = (name: string) => [...document.querySelectorAll<HTMLElement>(`.settings-search-page[aria-label="${name}"] [data-setting] .settings-label`)].map((label) => label.textContent);
    await page.type(input, "한국어");
    expect(found("Appearance")).toEqual(["Language"]);
    await page.type(input, "english");
    expect(found("Appearance")).toEqual(["Language"]);
    await page.type(input, "full access");
    expect(found("Permissions")).toEqual(["Codex"]);
  });

  it("folds group text with NFKC in matchedGroups and skips hidden non-matched sections", () => {
    const result = document.createElement("section");
    result.className = "settings-search-page";
    result.innerHTML = [
      `<section class="settings-section" data-section="hidden-item"><div class="settings-card"><div class="settings-item">Skip…</div></div></section>`,
      `<section class="settings-section" data-section="held-nested"><div class="settings-card"><div class="settings-item"><div class="settings-row" data-setting="">Held…</div></div></div></section>`,
      `<section class="settings-section" data-section="keyword-hit"><div class="settings-card"><div class="settings-row" data-setting="">Matched by keyword</div></div></section>`,
      `<section class="settings-section" data-section="ellipsis-hit"><div class="settings-card"><div class="settings-row" data-setting="">Skip confirmations…</div></div></section>`,
      `<section class="settings-section" data-section="titled-hit" data-found=""><div class="settings-card"><div class="settings-item">OpenAI API key</div></div></section>`,
    ].join("");
    expect(matchedGroups(result, settingsQueryWords("..."))).toEqual(["ellipsis-hit", "keyword-hit", "titled-hit"]);
    expect(matchedGroups(result, settingsQueryWords("ＦＯＮＴ"))).toEqual(["keyword-hit", "ellipsis-hit", "titled-hit"]);
  });

  it("keeps Settings tab stops reachable across an external .relay-pairing-prompt after FloatingPortal focusout", async () => {
    const rect = [new page.window.DOMRect(0, 0, 100, 30)] as unknown as DOMRectList;
    Object.defineProperty(page.window.HTMLElement.prototype, "getClientRects", {
      configurable: true,
      value: () => rect,
    });

    const prompt = document.body.appendChild(document.createElement("div"));
    prompt.className = "relay-pairing-prompt";
    prompt.tabIndex = -1;
    prompt.scrollIntoView = () => {};
    const approve = prompt.appendChild(document.createElement("button"));
    approve.textContent = "Approve";
    approve.scrollIntoView = () => {};
    const deny = prompt.appendChild(document.createElement("button"));
    deny.textContent = "Deny";
    deny.scrollIntoView = () => {};

    try {
      await mount();
      const dialog = document.querySelector<HTMLElement>(".settings-dialog")!;
      const closeBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="Close settings"]')!;
      const tab = async (shiftKey = false) => {
        await act(async () => {
          (document.activeElement ?? document.body).dispatchEvent(
            new page.window.KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true }) as unknown as Event,
          );
        });
      };

      // Move focus from inside SettingsDialog to the external .relay-pairing-prompt and fire
      // focusout with relatedTarget so Base UI FloatingPortal's disableFocusInside runs.
      await act(async () => {
        closeBtn.focus();
        closeBtn.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true, relatedTarget: prompt }));
        prompt.focus();
      });

      expect(dialog.querySelectorAll("[data-tabindex]").length).toBe(0);
      expect(closeBtn.tabIndex).toBeGreaterThanOrEqual(0);

      // Tab forward through prompt -> Approve -> Deny -> back into SettingsDialog's first stop
      expect(document.activeElement).toBe(prompt);
      await tab(false);
      expect(document.activeElement).toBe(approve);
      await tab(false);
      expect(document.activeElement).toBe(deny);
      await tab(false);
      expect(dialog.contains(document.activeElement)).toBe(true);

      // Shift+Tab from first Settings stop lands on the prompt container, then back into SettingsDialog
      await tab(true);
      expect(document.activeElement).toBe(prompt);
      await tab(true);
      expect(dialog.contains(document.activeElement)).toBe(true);
    } finally {
      prompt.remove();
    }
  });

  for (const strict of [false, true]) {
    it(`restores focus to the external opener when Settings closes (strict=${strict})`, async () => {
      const noop = () => {};
      const updates = {
        status: null, error: null, busy: false, needsReload: false, reload: null, notes: null, installed: null,
        request: async () => undefined, failure: null, offered: null,
      } as unknown as UpdatesModel;
      function Harness() {
        const [open, setOpen] = useState(false);
        return (
          <SettingsProvider>
            <button type="button" data-id="external-opener" onClick={() => setOpen(true)}>Open settings</button>
            <SettingsDialog
              open={open}
              onClose={() => setOpen(false)}
              onUsageLogin={noop}
              onOpenPane={noop}
              actions={{} as AppActions}
              updates={updates}
              auth={null}
              herdrVersion={null}
              security={{} as SecurityFacts}
              onEnableNotifications={async () => ({ ok: true }) as never}
              saveError={null}
              savePaused={false}
              saveRetrying={false}
              onRetrySave={noop}
            />
          </SettingsProvider>
        );
      }

      await page.render(strict ? <StrictMode><Harness /></StrictMode> : <Harness />);
      const opener = document.querySelector<HTMLButtonElement>('[data-id="external-opener"]')!;
      await act(async () => { opener.focus(); });
      expect(document.activeElement).toBe(opener);

      await act(async () => { opener.click(); });
      const dialog = document.querySelector<HTMLElement>(".settings-dialog")!;
      expect(dialog).not.toBeNull();
      // Portal stays inside SettingsDialog's mount container (in DOM order, below later sibling modals like FilesDialog)
      expect(page.container.contains(dialog)).toBe(true);
      expect(document.activeElement).not.toBe(opener);
      expect(dialog.contains(document.activeElement)).toBe(true);

      await act(async () => {
        (document.activeElement as HTMLElement).dispatchEvent(
          new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }) as unknown as Event,
        );
      });
      expect(document.querySelector(".settings-dialog")).toBeNull();
      expect(document.activeElement).toBe(opener);
    });
  }
});
