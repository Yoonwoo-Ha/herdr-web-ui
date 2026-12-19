import { expect, spyOn, test } from "bun:test";
import { act } from "react";

import type { ProviderUsage } from "../../../../packages/protocol/protocol.ts";
import { openPage } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { SETTINGS_STORAGE_KEY } from "../lib/themeBoot.ts";
import { setUsageMachines } from "../lib/usage.ts";
import { UsagePage } from "./SettingsAgentTopics.tsx";

const HOUR = 3600_000;

test("Settings → Usage says an account's sign-in expired, and dashes a limit that started over since it was read", async () => {
  const now = Date.now();
  const expired: ProviderUsage = {
    id: "claude", key: "claude:a", account: "me@example.com", plan: "max", problem: "expired", checked_at: new Date(now - 30 * HOUR).toISOString(),
    windows: [
      { kind: "session", scope: null, used_percent: 87, resets_at: new Date(now - 25 * HOUR).toISOString(), starts_at: null },
      { kind: "week", scope: "Opus", used_percent: 40, resets_at: new Date(now + 50 * HOUR).toISOString(), starts_at: null },
    ],
  };
  let answered!: () => void;
  const answer = new Promise<void>((resolve) => { answered = resolve; });
  const page = openPage();
  page.window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ showUsage: true }));
  const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
    const url = new URL(String(input), "http://localhost");
    switch (url.pathname) {
      case "/api/usage": queueMicrotask(answered); return Response.json({ server_time: new Date(now).toISOString(), providers: [expired] });
      case "/api/usage/statusline": return Response.json({ supported: false, installed: false });
      case "/api/cliproxy": return Response.json({ configured: false });
      default: throw new Error(`Unexpected request: ${String(input)}`);
    }
  }, { preconnect: globalThis.fetch.preconnect }));
  const resizeObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: page.window.ResizeObserver });
  try {
    await page.render(<SettingsProvider><UsagePage watching={false} /></SettingsProvider>);
    await act(async () => { await answer; });
    const account = page.one(".usage-settings-account");
    expect(account.querySelector(".usage-note.is-problem")?.textContent).toBe("Sign-in expired. Open Claude to renew it.");
    const [session, opus] = [...account.querySelectorAll<HTMLElement>(".usage-row")];
    expect(session!.classList.contains("is-over")).toBe(true);
    expect(session!.querySelector(".usage-row-value")?.textContent).toBe("—");
    expect(session!.querySelector(".usage-row-reset")?.textContent).toBe("Reset since last read");
    expect(opus!.querySelector(".usage-row-label")?.textContent).toBe("Weekly · Opus");
    expect(opus!.querySelector(".usage-row-value")?.textContent).toBe("60% left");
    expect(opus!.querySelector(".usage-row-reset")?.getAttribute("title")).toBeTruthy();
  } finally {
    setUsageMachines([]);
    try { await page.close(); } finally {
      fetch.mockRestore();
      if (resizeObserver) Object.defineProperty(globalThis, "ResizeObserver", resizeObserver);
      else Reflect.deleteProperty(globalThis, "ResizeObserver");
    }
  }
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
  let answered!: () => void;
  const answer = new Promise<void>((resolve) => { answered = resolve; });
  const page = openPage();
  page.window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ showUsage: true, usageHidden: ["grok:hidden-1"] }));
  const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(rawUrl, "http://localhost");
    switch (url.pathname) {
      case "/api/usage": queueMicrotask(answered); return Response.json({ server_time: new Date(now).toISOString(), providers });
      case "/api/usage/statusline": return Response.json({ supported: false, installed: false });
      case "/api/cliproxy": return Response.json({ configured: true, ok: true });
      default: throw new Error(`Unexpected request: ${rawUrl}`);
    }
  }, { preconnect: globalThis.fetch.preconnect }));
  const resizeObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: page.window.ResizeObserver });
  try {
    await page.render(<SettingsProvider><UsagePage watching={false} /></SettingsProvider>);
    await act(async () => { await answer; });
    const accounts = [...page.container.querySelectorAll<HTMLElement>(".usage-settings-account")];
    expect(accounts).toHaveLength(2);
    expect(accounts[0]!.querySelector(".usage-account")?.textContent).toBe("me@example.com");
    expect(accounts[0]!.querySelector(".usage-read-on")?.textContent).toBe("this PC · Hub");
    expect(accounts[0]!.querySelector(".usage-note")?.textContent).toBe("This PC's sign-in expired. Showing limits from the hub.");
    expect(accounts[0]!.querySelector(".usage-row-value")?.textContent).toBe("75% left");
    expect(accounts[1]!.querySelector(".usage-account")?.textContent).toBe("hub@example.com");
    expect(accounts[1]!.querySelector(".usage-read-on")?.textContent).toBe("Hub");
  } finally {
    setUsageMachines([]);
    try { await page.close(); } finally {
      fetch.mockRestore();
      if (resizeObserver) Object.defineProperty(globalThis, "ResizeObserver", resizeObserver);
      else Reflect.deleteProperty(globalThis, "ResizeObserver");
    }
  }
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
  let answered!: () => void;
  const answer = new Promise<void>((resolve) => { answered = resolve; });
  const page = openPage();
  page.window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ showUsage: true }));
  const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(rawUrl, "http://localhost");
    switch (url.pathname) {
      case "/api/usage": queueMicrotask(answered); return Response.json({ server_time: new Date(now).toISOString(), providers });
      case "/api/usage/statusline": return Response.json({ supported: false, installed: false });
      case "/api/cliproxy": return Response.json({ configured: true, ok: true });
      default: throw new Error(`Unexpected request: ${rawUrl}`);
    }
  }, { preconnect: globalThis.fetch.preconnect }));
  const resizeObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: page.window.ResizeObserver });
  try {
    await page.render(<SettingsProvider><UsagePage watching={false} /></SettingsProvider>);
    await act(async () => { await answer; });
    const listedAccounts = () => [...page.container.querySelectorAll<HTMLElement>(".usage-settings-account .usage-account")].map((el) => el.textContent);
    const groupHeaders = () => [...page.container.querySelectorAll<HTMLElement>(".usage-group-head")].map((el) => el.textContent);
    expect(groupHeaders()).toEqual(["Codex2", "Claude3"]);
    expect(listedAccounts()).toEqual(["local@example.com", "spare@example.com", "failed@example.com", "high@example.com", "low@example.com"]);

    const sortButtons = [...page.container.querySelectorAll<HTMLButtonElement>('[aria-label="Sort accounts"] button')];
    const mostLeft = sortButtons.find((button) => button.textContent === "Most left")!;
    const mostUsed = sortButtons.find((button) => button.textContent === "Most used")!;
    await act(async () => { mostLeft.click(); });
    expect(listedAccounts()).toEqual(["spare@example.com", "local@example.com", "low@example.com", "high@example.com", "failed@example.com"]);

    await act(async () => { mostUsed.click(); });
    expect(listedAccounts()).toEqual(["local@example.com", "spare@example.com", "high@example.com", "low@example.com", "failed@example.com"]);
  } finally {
    setUsageMachines([]);
    try { await page.close(); } finally {
      fetch.mockRestore();
      if (resizeObserver) Object.defineProperty(globalThis, "ResizeObserver", resizeObserver);
      else Reflect.deleteProperty(globalThis, "ResizeObserver");
    }
  }
});

test("lets UsagePage pick a connected PC as the usage source and shows its limits and status note", async () => {
  const now = Date.now();
  const machines = [
    { id: "local", name: "MacBook", kind: "local" as const, state: "connected" as const, enabled: true, workspaces: 1, agents: 0, waiting: 0, unread: 0, working: 0 },
    { id: "home-server", name: "Home Server", kind: "ssh" as const, state: "connected" as const, enabled: true, workspaces: 2, agents: 1, waiting: 0, unread: 0, working: 0 },
  ];
  let resolveFetch: (() => void) | null = null;
  const nextFetch = () => new Promise<void>((resolve) => { resolveFetch = resolve; });
  const page = openPage();
  page.window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ showUsage: true, usageSource: "", usageHidden: ["antigravity@remote"] }));
  const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(rawUrl, "http://localhost");
    switch (url.pathname) {
      case "/api/usage":
        queueMicrotask(() => resolveFetch?.());
        return Response.json({
          server_time: new Date(now).toISOString(),
          providers: [{ id: "antigravity", key: "antigravity@local", account: null, plan: null, problem: null, checked_at: new Date(now).toISOString(), windows: [{ kind: "week", scope: null, used_percent: 15, resets_at: null, starts_at: null }] }],
        });
      case "/api/machines/home-server/usage/shared":
        queueMicrotask(() => resolveFetch?.());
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
  const resizeObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: page.window.ResizeObserver });
  try {
    setUsageMachines(machines);
    let done = nextFetch();
    await page.render(<SettingsProvider><UsagePage watching={false} machines={machines} /></SettingsProvider>);
    await act(async () => { await done; });
    const select = page.container.querySelector<HTMLSelectElement>("#settings-usage-source")!;
    expect(select).not.toBeNull();
    expect(select.value).toBe("");
    expect(page.container.textContent).toContain("85% left");

    done = nextFetch();
    await act(async () => {
      Reflect.set(page.window.HTMLSelectElement.prototype, "value", "home-server", select);
      select.dispatchEvent(new page.window.Event("change", { bubbles: true }) as unknown as Event);
      await done;
    });
    expect(page.container.querySelector(".usage-source-note")?.textContent).toBe("Reading from Home Server");
    // Remote Antigravity account shows 39% left even though its key was in local usageHidden
    expect(page.container.textContent).toContain("39% left");
    expect(page.container.querySelector(".usage-read-on")?.textContent).toBe("Home Server");

    // Switching to All PCs ("*") merges both local and remote accounts into one unified list
    let allDone = 0;
    const bothFetched = new Promise<void>((resolve) => {
      resolveFetch = () => { if (++allDone >= 2) resolve(); };
    });
    await act(async () => {
      Reflect.set(page.window.HTMLSelectElement.prototype, "value", "*", select);
      select.dispatchEvent(new page.window.Event("change", { bubbles: true }) as unknown as Event);
      await bothFetched;
    });
    expect(select.value).toBe("*");
    expect(page.container.textContent).toContain("85% left");
    expect(page.container.textContent).toContain("39% left");
  } finally {
    setUsageMachines([]);
    try { await page.close(); } finally {
      fetch.mockRestore();
      if (resizeObserver) Object.defineProperty(globalThis, "ResizeObserver", resizeObserver);
      else Reflect.deleteProperty(globalThis, "ResizeObserver");
    }
  }
});
