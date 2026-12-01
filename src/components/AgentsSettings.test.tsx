import { expect, spyOn, test } from "bun:test";
import { act } from "react";

import { AGENT_CATALOG, catalogRow } from "../../shared/agent-catalog.ts";
import type { AgentModels } from "../../shared/agent-models.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { SETTINGS_STORAGE_KEY } from "../lib/themeBoot.ts";
import { AgentsSettings } from "./AgentsSettings.tsx";
import { ModelsPage } from "./SettingsAgentTopics.tsx";

async function withAgentsPage({ installed, pathProblem, recheck, antigravity, models = false, codexModels, refusals = {} }: {
  installed: boolean | null;
  /** Settings → Models instead of Agents */
  models?: boolean;
  /** what GET /api/agents/models answers for Codex; every agent answers 404 without it */
  codexModels?: AgentModels;
  /** the 404 code GET /api/agents/models answers for an agent, `no_model_list` where none is given */
  refusals?: Record<string, string>;
  pathProblem?: string;
  recheck?: () => Promise<Response>;
  antigravity?: "missing-keyring-tool" | "no-account";
}, check: (page: Page) => Promise<void> | void) {
  const page = openPage();
  if (antigravity) page.window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ showUsage: true }));
  const agents = AGENT_CATALOG.filter(({ id }) => id === "claude" || id === "codex" || (id === "agy" && antigravity)).map((entry) => {
    const present = entry.id === "codex" ? installed : true;
    return catalogRow(entry, "linux", {
      installed: present, binary: present ? entry.detect.binaries[0] ?? null : null, on_path: present,
      version: null, version_error: null, meets_min_version: null,
      ...(entry.id === "agy" ? { auth_mode: "gemini-api-key" } : {}),
    });
  });
  const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
    const url = new URL(String(input), "http://localhost");
    switch (url.pathname) {
      case "/api/agent-catalog": return url.searchParams.get("recheck") === "1"
        ? recheck?.() ?? new Response(null, { status: 503 })
        : Response.json({ platform: "linux", agents, path_problem: pathProblem });
      case "/api/agents/models": return codexModels && url.searchParams.get("agent") === "codex"
        ? Response.json(codexModels)
        : Response.json({ error: { code: refusals[url.searchParams.get("agent") ?? ""] ?? "no_model_list", message: "none" } }, { status: 404 });
      case "/api/integrations": return Response.json({ integrations: [] });
      case "/api/cliproxy": return Response.json({ configured: false });
      case "/api/usage": return Response.json({
        server_time: new Date().toISOString(), providers: [],
        ...(antigravity === "missing-keyring-tool" ? { missing_commands: [{ provider: "antigravity", command: "secret-tool" }] } : {}),
      });
      case "/api/usage/statusline": return Response.json({ supported: false, installed: false });
      default: throw new Error(`Unexpected request: ${String(input)}`);
    }
  }, { preconnect: globalThis.fetch.preconnect }));
  const resizeObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: page.window.ResizeObserver });
  try {
    const noop = () => {};
    await page.render(<SettingsProvider>
      {models ? <ModelsPage /> : <AgentsSettings watching={false} onLocalLogin={noop} onOpenPane={noop} onOpenGuide={noop} />}
    </SettingsProvider>);
    await check(page);
  } finally {
    try {
      await page.close();
    } finally {
      fetch.mockRestore();
      if (resizeObserver) Object.defineProperty(globalThis, "ResizeObserver", resizeObserver);
      else Reflect.deleteProperty(globalThis, "ResizeObserver");
    }
  }
}

test.each(["missing-keyring-tool", "no-account"] as const)("shows API-key mode instead of Antigravity OAuth controls (%s)", (antigravity) =>
  withAgentsPage({ installed: false, antigravity }, async (page) => {
    const row = page.one('[data-agent="agy"]');
    expect(row.textContent).toContain("Using a Gemini API key");
    expect(row.querySelector(".agents-row-action")).toBeNull();
    await act(async () => { page.one<HTMLButtonElement>('[data-agent="agy"] .agents-toggle').click(); });
    expect(row.textContent).not.toContain("secret-tool");
    expect(row.textContent).not.toContain("Add account");
  }));

test.each([
  { label: "known missing", installed: false },
  { label: "unknown", installed: null },
  { label: "PATH unreadable", installed: false, pathProblem: "Could not read PATH" },
  { label: "installed", installed: true },
] as const)("lists Codex among the installed agents only once it is found ($label)", (scenario) => withAgentsPage(scenario, (page) => {
  const installedList = page.one('[data-section="agents-installed"]');
  expect(installedList.querySelector('[data-agent="claude"]')).not.toBeNull();
  expect(installedList.querySelector('[data-agent="codex"]') !== null).toBe(scenario.installed === true);
}));

test.each([false, null, true] as const)("keeps Codex's launch model and effort on Models whether it is installed or not (%p)", (installed) => withAgentsPage({ installed, models: true }, (page) => {
  expect(page.one('[data-section="agent-models"]').querySelector("#settings-codex-launch-model")).toBeInstanceOf(page.window.HTMLInputElement);
}));

test("picks Codex's launch model from the list Codex gives, and takes a typed one through Other model", () => withAgentsPage({
  installed: true, models: true,
  codexModels: { models: [{ id: "gpt-6", label: "GPT-6" }, { id: "gpt-6-mini", label: "GPT-6 Mini" }], efforts: [] },
}, async (page) => {
  await act(async () => {});
  const picker = page.one<HTMLSelectElement>("select#settings-codex-launch-model");
  expect([...picker.options].map((option) => option.textContent)).toEqual(["Model: Default", "GPT-6", "GPT-6 Mini", "Other model…"]);
  await act(async () => {
    picker.value = "gpt-6-mini";
    picker.dispatchEvent(new page.window.Event("change", { bubbles: true }) as unknown as Event);
  });
  expect(JSON.parse(page.window.localStorage.getItem(SETTINGS_STORAGE_KEY) ?? "{}").codexLaunchModel).toBe("gpt-6-mini");
  await act(async () => {
    const shown = page.one<HTMLSelectElement>("select#settings-codex-launch-model");
    shown.value = " other";
    shown.dispatchEvent(new page.window.Event("change", { bubbles: true }) as unknown as Event);
  });
  expect(page.one("#settings-codex-launch-model")).toBeInstanceOf(page.window.HTMLInputElement);
  expect(page.window.document.activeElement?.id).toBe("settings-codex-launch-model");
  // Claude lists none here: its row offers the aliases its launch is known to take
  expect([...page.one<HTMLSelectElement>("select#settings-claude-launch-model").options].map((option) => option.value)).toEqual(["", "sonnet", "opus", "haiku", " other"]);
}));

test("says under a model box when the agent is not installed or asks for a sign-in before it lists its models", () => withAgentsPage({
  installed: true, models: true, refusals: { claude: "agent_signed_out", codex: "agent_not_installed" },
}, async (page) => {
  await act(async () => {});
  const row = (id: string) => page.one(`#settings-${id}-launch-model`).closest(".settings-row");
  expect(row("claude")?.querySelector(".models-missing")?.textContent).toBe("Sign in to Claude Code to see its models");
  expect(row("codex")?.querySelector(".models-missing")?.textContent).toBe("Not installed");
  // the box stays: a name can still be typed
  expect(page.one("#settings-codex-launch-model")).toBeInstanceOf(page.window.HTMLInputElement);
}));

test("adds no line when the agent only has no list to give", () => withAgentsPage({ installed: true, models: true }, async (page) => {
  await act(async () => {});
  expect(page.one('[data-section="agent-models"]').querySelector(".models-missing")).toBeNull();
}));

test("says so when Check again fails", () => withAgentsPage({ installed: false }, async (page) => {
  await act(async () => { page.one<HTMLButtonElement>(".agents-check-again").click(); });
  expect(page.one('[data-section="agents-installed"] [role="alert"]').textContent).not.toBe("");
}));
