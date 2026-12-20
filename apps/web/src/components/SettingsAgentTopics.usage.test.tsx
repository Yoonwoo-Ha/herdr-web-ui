import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";

import type { ProviderUsage } from "../../../../packages/protocol/protocol.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { SETTINGS_STORAGE_KEY } from "../lib/themeBoot.ts";
import { setUsageMachines } from "../lib/usage.ts";
import { UsagePage } from "./SettingsAgentTopics.tsx";

const HOUR = 3600_000;

let page: Page;

beforeEach(() => {
  page = openPage();
  page.setGlobals({ ResizeObserver: page.window.ResizeObserver });
});

afterEach(async () => {
  setUsageMachines([]);
  try { await page.close(); } finally { mock.restore(); }
});

async function show(now: number, providers: ProviderUsage[], hub: boolean, usageHidden?: string[]) {
  page.window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ showUsage: true, usageHidden }));
  const answer = Promise.withResolvers<void>();
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost");
    switch (url.pathname) {
      case "/api/usage":
        queueMicrotask(answer.resolve);
        return Response.json({ server_time: new Date(now).toISOString(), providers });
      case "/api/usage/statusline": return Response.json({ supported: false, installed: false });
      case "/api/cliproxy": return Response.json(hub ? { configured: true, ok: true } : { configured: false });
      default: throw new Error(`Unexpected request: ${url.href}`);
    }
  }, { preconnect: globalThis.fetch.preconnect }));
  await page.render(<SettingsProvider><UsagePage watching={false} /></SettingsProvider>);
  await act(async () => { await answer.promise; });
}

test("Settings → Usage says an account's sign-in expired, and dashes a limit that started over since it was read", async () => {
  const now = Date.now();
  const expired: ProviderUsage = {
    id: "claude", key: "claude:a", account: "me@example.com", plan: "max", problem: "expired", checked_at: new Date(now - 30 * HOUR).toISOString(),
    windows: [
      { kind: "session", scope: null, used_percent: 87, resets_at: new Date(now - 25 * HOUR).toISOString(), starts_at: null },
      { kind: "week", scope: "Opus", used_percent: 40, resets_at: new Date(now + 50 * HOUR).toISOString(), starts_at: null },
    ],
  };
  await show(now, [expired], false);
  const account = page.one(".usage-settings-account");
  expect(account.querySelector(".usage-note.is-problem")?.textContent).toBe("Sign-in expired. Open Claude to renew it.");
  const [session, opus] = [...account.querySelectorAll<HTMLElement>(".usage-row")];
  expect(session!.classList.contains("is-over")).toBe(true);
  expect(session!.querySelector(".usage-row-value")?.textContent).toBe("—");
  expect(session!.querySelector(".usage-row-reset")?.textContent).toBe("Reset since last read");
  expect(opus!.querySelector(".usage-row-label")?.textContent).toBe("Weekly · Opus");
  expect(opus!.querySelector(".usage-row-value")?.textContent).toBe("60% left");
  expect(opus!.querySelector(".usage-row-reset")?.getAttribute("title")).toBeTruthy();
});

test("Settings → Usage merges matching local and hub accounts, labels hub-only accounts as Hub, and omits hidden accounts", async () => {
  const now = Date.now();
  const providers: ProviderUsage[] = [
    {
      id: "codex", key: "codex:user-1__ws-1", account: "me@example.com", plan: "pro", problem: "expired", checked_at: null,
      windows: [], same_account: "shared-tag-1",
    },
    {
      id: "grok", key: "grok:hidden-1", account: "me@example.com", plan: null, problem: null, checked_at: null, windows: [],
    },
    {
      id: "codex", key: "codex:cliproxy:codex-me.json", account: "me@example.com", plan: "pro", problem: null,
      checked_at: new Date(now).toISOString(),
      windows: [{ kind: "week", scope: null, used_percent: 25, resets_at: new Date(now + 24 * HOUR).toISOString(), starts_at: null }],
      same_account: "shared-tag-1",
    },
    {
      id: "claude", key: "claude:cliproxy:claude-hub.json", account: "hub@example.com", plan: null, problem: null,
      checked_at: new Date(now).toISOString(),
      windows: [{ kind: "session", scope: null, used_percent: 10, resets_at: new Date(now + HOUR).toISOString(), starts_at: null }],
    },
  ];
  await show(now, providers, true, ["grok:hidden-1"]);
  const accounts = [...page.container.querySelectorAll<HTMLElement>(".usage-settings-account")];
  expect(accounts).toHaveLength(2);
  expect(accounts[0]!.querySelector(".usage-account")?.textContent).toBe("me@example.com");
  expect(accounts[0]!.querySelector(".usage-read-on")?.textContent).toBe("this PC · Hub");
  expect(accounts[0]!.querySelector(".usage-note")?.textContent).toBe("This PC's sign-in expired. Showing limits from the hub.");
  expect(accounts[0]!.querySelector(".usage-row-value")?.textContent).toBe("75% left");
  expect(accounts[1]!.querySelector(".usage-account")?.textContent).toBe("hub@example.com");
  expect(accounts[1]!.querySelector(".usage-read-on")?.textContent).toBe("Hub");
});

test("Settings → Usage groups accounts by provider and re-sorts within each provider when Sort accounts changes", async () => {
  const now = Date.now();
  const providers: ProviderUsage[] = [
    {
      id: "codex", key: "codex:local", account: "local@example.com", plan: "pro", problem: null,
      checked_at: new Date(now).toISOString(),
      windows: [{ kind: "week", scope: null, used_percent: 40, resets_at: new Date(now + 24 * HOUR).toISOString(), starts_at: null }],
    },
    {
      id: "claude", key: "claude:cliproxy:failed.json", account: "failed@example.com", plan: null, problem: "failed", failure: "hub",
      checked_at: null, windows: [],
    },
    {
      id: "claude", key: "claude:cliproxy:high.json", account: "high@example.com", plan: null, problem: null,
      checked_at: new Date(now).toISOString(),
      windows: [{ kind: "session", scope: null, used_percent: 80, resets_at: new Date(now + HOUR).toISOString(), starts_at: null }],
    },
    {
      id: "claude", key: "claude:cliproxy:low.json", account: "low@example.com", plan: null, problem: null,
      checked_at: new Date(now).toISOString(),
      windows: [{ kind: "session", scope: null, used_percent: 10, resets_at: new Date(now + HOUR).toISOString(), starts_at: null }],
    },
    {
      id: "codex", key: "codex:cliproxy:spare.json", account: "spare@example.com", plan: "pro", problem: null,
      checked_at: new Date(now).toISOString(),
      windows: [{ kind: "week", scope: null, used_percent: 5, resets_at: new Date(now + 24 * HOUR).toISOString(), starts_at: null }],
    },
  ];
  await show(now, providers, true);
  const listedAccounts = () => [...page.container.querySelectorAll<HTMLElement>(".usage-settings-account .usage-account")].map((el) => el.textContent);
  const groupHeaders = () => [...page.container.querySelectorAll<HTMLElement>(".usage-group-head")].map((el) => el.textContent);
  expect(groupHeaders()).toEqual(["Codex", "Claude"]);
  expect(listedAccounts()).toEqual(["local@example.com", "spare@example.com", "failed@example.com", "high@example.com", "low@example.com"]);

  const sortButtons = [...page.container.querySelectorAll<HTMLButtonElement>('[aria-label="Sort accounts"] button')];
  const mostLeft = sortButtons.find((button) => button.textContent === "Most left")!;
  const mostUsed = sortButtons.find((button) => button.textContent === "Most used")!;
  await act(async () => { mostLeft.click(); });
  expect(listedAccounts()).toEqual(["spare@example.com", "local@example.com", "low@example.com", "high@example.com", "failed@example.com"]);

  await act(async () => { mostUsed.click(); });
  expect(listedAccounts()).toEqual(["local@example.com", "spare@example.com", "high@example.com", "low@example.com", "failed@example.com"]);
});

test("lets UsagePage pick a connected PC as the usage source and shows its limits and status note", async () => {
  const now = Date.now();
  const machines = [
    { id: "local", name: "MacBook", kind: "local" as const, state: "connected" as const, enabled: true, workspaces: 1, agents: 0, waiting: 0, unread: 0, working: 0 },
    { id: "home-server", name: "Home Server", kind: "ssh" as const, state: "connected" as const, enabled: true, workspaces: 2, agents: 1, waiting: 0, unread: 0, working: 0 },
  ];
  let waiting = new Set<string>();
  let fetched = Promise.withResolvers<void>();
  const requested = (path: string) => {
    if (waiting.delete(path) && !waiting.size) queueMicrotask(fetched.resolve);
  };
  page.window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ showUsage: true, usageSource: "", usageHidden: ["antigravity@remote"] }));
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(rawUrl, "http://localhost");
    switch (url.pathname) {
      case "/api/usage":
        requested(url.pathname);
        return Response.json({
          server_time: new Date(now).toISOString(),
          providers: [{ id: "antigravity", key: "antigravity@local", account: null, plan: null, problem: null, checked_at: new Date(now).toISOString(), windows: [{ kind: "week", scope: null, used_percent: 15, resets_at: null, starts_at: null }] }],
        });
      case "/api/machines/home-server/usage/shared":
        requested(url.pathname);
        return Response.json({
          server_time: new Date(now).toISOString(),
          providers: [{ id: "antigravity", key: "antigravity@remote", account: null, plan: null, problem: null, checked_at: new Date(now).toISOString(), windows: [{ kind: "week", scope: null, used_percent: 61, resets_at: null, starts_at: null }] }],
        });
      case "/api/usage/statusline":
        return Response.json({ supported: false, installed: false });
      default:
        throw new Error(`Unexpected request: ${rawUrl}`);
    }
  }, { preconnect: globalThis.fetch.preconnect }));
  setUsageMachines(machines);
  waiting.add("/api/usage");
  await page.render(<SettingsProvider><UsagePage watching={false} machines={machines} /></SettingsProvider>);
  await act(async () => { await fetched.promise; });
  const select = page.container.querySelector<HTMLSelectElement>("#settings-usage-source")!;
  expect(select).not.toBeNull();
  expect(select.value).toBe("");
  expect(page.container.textContent).toContain("85% left");

  async function choose(value: string, ...paths: string[]) {
    fetched = Promise.withResolvers<void>();
    waiting = new Set(paths);
    await act(async () => {
      Reflect.set(page.window.HTMLSelectElement.prototype, "value", value, select);
      select.dispatchEvent(new page.window.Event("change", { bubbles: true }) as unknown as Event);
      await fetched.promise;
    });
  }
  await choose("home-server", "/api/machines/home-server/usage/shared");
  expect(page.container.querySelector(".usage-source-note")?.textContent).toBe("Reading from Home Server");
  // Remote Antigravity account shows 39% left even though its key was in local usageHidden
  expect(page.container.textContent).toContain("39% left");
  expect(page.container.querySelector(".usage-read-on")?.textContent).toBe("Home Server");

  // Switching to All PCs ("*") merges both local and remote accounts into one unified list
  await choose("*", "/api/usage", "/api/machines/home-server/usage/shared");
  expect(select.value).toBe("*");
  expect(page.container.textContent).toContain("85% left");
  expect(page.container.textContent).toContain("39% left");
});
