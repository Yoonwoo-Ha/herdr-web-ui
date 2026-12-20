import { expect, spyOn, test } from "bun:test";
import { act } from "react";

import { AGENT_CATALOG, catalogRow } from "../../../../packages/protocol/agent-catalog.ts";
import type { AgentModels } from "../../../../packages/protocol/agent-models.ts";
import type { AgentSkillsResponse } from "../../../../packages/protocol/agent-skills.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { SETTINGS_STORAGE_KEY } from "../lib/themeBoot.ts";
import { AgentsSettings } from "./AgentsSettings.tsx";
import { ModelsPage } from "./SettingsAgentTopics.tsx";

const SKILLS: AgentSkillsResponse = {
  app_version: "0.5.17", removed: false, outdated: true,
  skills: [
    { name: "ovis-workspace", copies: [
      { place: "agents", path: "/home/u/.agents/skills/ovis-workspace/SKILL.md", state: "installed", version: "0.5.16" },
      { place: "claude", path: "/home/u/.claude/skills/ovis-workspace/SKILL.md", state: "customized", version: null },
    ] },
    { name: "ovis-setup", copies: [
      { place: "agents", path: "/home/u/.agents/skills/ovis-setup/SKILL.md", state: "installed", version: "0.5.16" },
      { place: "claude", path: "/home/u/.claude/skills/ovis-setup/SKILL.md", state: "installed", version: "0.5.16" },
    ] },
  ],
};

async function withAgentsPage({ installed, pathProblem, recheck, antigravity, models = false, codexModels, refusals = {}, skills = SKILLS, onSkills, failSkills }: {
  installed: boolean | null;
  /** what GET /api/agent-skills answers */
  skills?: AgentSkillsResponse;
  /** answers POST /api/agent-skills with what it is sent */
  onSkills?: (action: string) => AgentSkillsResponse;
  /** answers POST /api/agent-skills with a failure, after which GET answers what it gives (a change that went partly through) */
  failSkills?: (action: string) => AgentSkillsResponse;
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
  const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    switch (url.pathname) {
      case "/api/agent-catalog": return url.searchParams.get("recheck") === "1"
        ? recheck?.() ?? new Response(null, { status: 503 })
        : Response.json({ platform: "linux", agents, path_problem: pathProblem });
      case "/api/agents/models": return codexModels && url.searchParams.get("agent") === "codex"
        ? Response.json(codexModels)
        : Response.json({ error: { code: refusals[url.searchParams.get("agent") ?? ""] ?? "no_model_list", message: "none" } }, { status: 404 });
      case "/api/integrations": return Response.json({ integrations: [] });
      case "/api/agent-skills": {
        const action = init?.method === "POST" ? (JSON.parse(init.body as string) as { action: string }).action : null;
        if (action !== null && failSkills) {
          skills = failSkills(action);
          return Response.json({ error: { code: "agent_skills_unwritable", message: "Some agent skills could not be changed" } }, { status: 500 });
        }
        return Response.json(action !== null && onSkills ? onSkills(action) : skills);
      }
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

test("shows each agent skill's version beside this Ovis's, leaves a customized copy alone, and updates or removes them", () => {
  const sent: string[] = [];
  return withAgentsPage({ installed: true, onSkills: (action) => {
    sent.push(action);
    return action === "remove"
      ? { ...SKILLS, removed: true, outdated: false, skills: SKILLS.skills.map((skill) => ({ ...skill, copies: skill.copies.map((copy) => copy.state === "installed" ? { ...copy, state: "missing" as const, version: null } : copy) })) }
      : SKILLS;
  } }, async (page) => {
    await act(async () => {});
    const group = page.one('[data-section="agent-skills"]');
    expect(group.textContent).toContain("Installed 0.5.16 · this Ovis 0.5.17");
    expect(group.textContent).toContain("/home/u/.claude/skills/ovis-workspace/SKILL.md");
    const buttons = () => [...group.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons().map((button) => button.textContent)).toEqual(["Update to 0.5.17", "Remove"]);
    await act(async () => { buttons()[1]!.click(); });
    await act(async () => {});
    expect(sent).toEqual(["remove"]);
    expect(buttons().map((button) => button.textContent)).toEqual(["Install"]);
  });
});

test("reads the agent skills again after a change that failed part way, and offers what fits what is there", () => withAgentsPage({ installed: true, skills: { ...SKILLS, outdated: false },
  failSkills: () => ({ ...SKILLS, removed: true, outdated: false, skills: SKILLS.skills.map((skill) => ({ ...skill, copies: skill.copies.map((copy, index) => index === 0 && copy.state === "installed" ? { ...copy, state: "missing" as const, version: null } : copy) })) }),
}, async (page) => {
  await act(async () => {});
  const group = page.one('[data-section="agent-skills"]');
  const buttons = () => [...group.querySelectorAll<HTMLButtonElement>("button")].map((button) => button.textContent);
  expect(buttons()).toEqual(["Remove"]);
  await act(async () => { group.querySelector<HTMLButtonElement>("button")!.click(); });
  await act(async () => {});
  expect(group.textContent).toContain("Some agent skills could not be changed");
  expect(buttons()).toEqual(["Install", "Remove"]);
}));

test("offers no update over agent skills a later Ovis on this PC wrote", () => withAgentsPage({ installed: true, skills: {
  ...SKILLS, app_version: "0.5.16", outdated: false,
  skills: SKILLS.skills.map((skill) => ({ ...skill, copies: skill.copies.map((copy) => copy.state === "installed" ? { ...copy, version: "0.5.17" } : copy) })),
} }, async (page) => {
  await act(async () => {});
  const group = page.one('[data-section="agent-skills"]');
  expect(group.textContent).toContain("Installed 0.5.17 · this Ovis 0.5.16");
  expect([...group.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["Remove"]);
}));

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
  const ids = () => [...document.querySelectorAll<HTMLElement>(".composer-model-menu [data-model-id]")].map((row) => row.dataset.modelId);
  await act(async () => { page.one("button#settings-codex-launch-model").click(); });
  expect(ids()).toEqual(["gpt-6", "gpt-6-mini"]);
  expect(document.querySelector("[data-model-default]")?.getAttribute("aria-checked")).toBe("true");
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-model-id="gpt-6-mini"]')!.click(); });
  expect(JSON.parse(page.window.localStorage.getItem(SETTINGS_STORAGE_KEY) ?? "{}").codexLaunchModel).toBe("gpt-6-mini");
  await act(async () => { document.querySelector<HTMLButtonElement>(".picker-custom")!.click(); });
  expect(page.one("#settings-codex-launch-model")).toBeInstanceOf(page.window.HTMLInputElement);
  expect(page.window.document.activeElement?.id).toBe("settings-codex-launch-model");
  const manual = page.one<HTMLInputElement>("input#settings-codex-launch-model");
  await page.type(manual, "my/local-model");
  await act(async () => { manual.blur(); });
  await act(async () => { page.one("button#settings-codex-launch-model").click(); });
  expect(document.querySelector('[data-model-id="my/local-model"]')?.getAttribute("aria-checked")).toBe("true");
  await act(async () => { document.querySelector<HTMLButtonElement>("[data-model-default]")!.click(); });
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-effort-id=""]')!.click(); });
  expect(JSON.parse(page.window.localStorage.getItem(SETTINGS_STORAGE_KEY) ?? "{}").codexLaunchModel).toBe("");
  // Claude lists none here: its row offers the aliases its launch is known to take.
  await act(async () => { page.one("button#settings-claude-launch-model").click(); });
  expect(ids()).toEqual(["sonnet", "opus", "haiku"]);
  expect(document.querySelectorAll(".picker-custom")).toHaveLength(1);
}));

test("closes a launch picker when the new model has no levels and lets it use the agent's own model again", () => withAgentsPage({
  installed: true, models: true,
  codexModels: { models: [{ id: "fixed", label: "Fixed", efforts: [] }], efforts: [] },
}, async (page) => {
  await act(async () => { page.one("#settings-codex-launch-model").click(); });
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-model-id="fixed"]')!.click(); });
  expect(document.querySelectorAll(".composer-model-menu")).toHaveLength(0);
  expect(page.one<HTMLButtonElement>("#settings-codex-launch-effort").disabled).toBe(true);
  await act(async () => { page.one("#settings-codex-launch-model").click(); });
  await act(async () => { document.querySelector<HTMLButtonElement>("[data-model-default]")!.click(); });
  expect(page.one<HTMLButtonElement>("#settings-codex-launch-effort").disabled).toBe(false);
  expect(document.activeElement?.getAttribute("data-effort-id")).toBe("");
}));

test("changes model and clears an incompatible effort in one saved update", () => withAgentsPage({
  installed: true, models: true,
  codexModels: { models: [
    { id: "large", label: "Large", efforts: [{ id: "high", label: "high" }] },
    { id: "small", label: "Small", efforts: [{ id: "low", label: "low", default: true }] },
  ], efforts: [] },
}, async (page) => {
  const click = (selector: string) => act(async () => { document.querySelector<HTMLButtonElement>(selector)!.click(); });
  await click("#settings-codex-launch-model");
  await click('[data-model-id="large"]');
  await click('[data-effort-id="high"]');
  expect(document.querySelectorAll(".composer-model-menu")).toHaveLength(0);
  expect(JSON.parse(page.window.localStorage.getItem(SETTINGS_STORAGE_KEY) ?? "{}").codexLaunchEffort).toBe("high");
  await click("#settings-codex-launch-model");
  await click('[data-model-id="small"]');
  const saved = JSON.parse(page.window.localStorage.getItem(SETTINGS_STORAGE_KEY) ?? "{}");
  expect([saved.codexLaunchModel, saved.codexLaunchEffort]).toEqual(["small", ""]);
  expect([...document.querySelectorAll<HTMLElement>("[data-effort-id]")].map((row) => row.dataset.effortId)).toEqual(["", "low"]);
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
