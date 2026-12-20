import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";

import type { HerdrCoreFacts, HerdrRuntimeFacts } from "../../../../packages/protocol/machines.ts";
import type { MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { RuntimeFacts } from "./SettingsAboutPage.tsx";

let page: Page;
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
beforeEach(() => {
  page = openPage();
  // no bridge health and no move plan: the rows come from the facts given
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => new Response(null, { status: 503 }), { preconnect: () => {} }));
});
afterEach(async () => {
  try { await page.close(); }
  finally { fetchSpy.mockRestore(); }
});

const facts = (change: Partial<HerdrRuntimeFacts>): HerdrRuntimeFacts => ({ serving: "herdr", source: "detected", tui: { installed: true, running: true }, app_installed: false, switch_to: "herdr-core", locked: null, ...change });

function showRuntime(version: string, given: HerdrRuntimeFacts, core: HerdrCoreFacts) {
  return page.render(<SettingsProvider>
    <RuntimeFacts version={version} runtime={given.serving} core={core} facts={given} bootId={null} onOpenPane={() => {}} />
  </SettingsProvider>);
}

for (const [flag, version, selector, message] of [
  ["newer_waiting", "0.1.18", "[data-newer-hc]", "A newer terminal engine is installed; it will be used the next time the engine starts."],
  ["login_env_missing", "0.1.23", "[data-login-env]", "Terminals pick up your login environment the next time the engine starts."],
] as const) {
  test(`${flag} shows the next-start notice without adding an action`, async () => {
    const desktop = facts({ serving: "herdr-core", tui: { installed: false, running: false }, app_installed: true, switch_to: null, locked: "desktop" });
    const core = { version: "0.1.23", session: "ovis", running: true };
    const buttons = () => page.container.querySelectorAll("button").length;
    await showRuntime(version, desktop, core);
    expect(page.container.querySelector("[data-newer-hc], [data-login-env]")).toBeNull();
    const before = buttons();
    await showRuntime(version, desktop, { ...core, [flag]: true });
    expect(page.one(selector).textContent).toBe(message);
    expect(buttons()).toBe(before);
  });
}

async function defaultsShown(given: HerdrRuntimeFacts): Promise<(string | null)[]> {
  await showRuntime("0.5.16", given, { version: "0.1.23", session: "test", running: false });
  // a marked tag that shows nothing counts as no tag
  return [...page.container.querySelectorAll("[data-default-runtime]")].map((element) => element.textContent === "" ? null : element.getAttribute("data-default-runtime"));
}

test("tags as the default the runtime the server says it picks by itself on this PC", async () => {
  expect(await defaultsShown(facts({ default_runtime: "herdr" }))).toEqual(["herdr"]);
  expect(await defaultsShown(facts({ serving: "herdr-core", switch_to: "herdr", default_runtime: "herdr-core" }))).toEqual(["herdr-core"]);
  // a saved choice serves herdr-core on a PC whose facts pick herdr
  expect(await defaultsShown(facts({ serving: "herdr-core", source: "saved", switch_to: "herdr", default_runtime: "herdr" }))).toEqual(["herdr"]);
});

test("tags no runtime as the default for an older server that does not say which it picks", async () => {
  expect(await defaultsShown(facts({}))).toEqual([]);
});

const renderOlderCore = () => showRuntime("0.9.3", facts({ switch_to: null }), { version: "0.1.22", session: "test", running: true });

test("an older installed core shows the required version without a switch action", async () => {
  await renderOlderCore();
  expect(page.container.textContent).toContain("Update herdr-core to 0.1.23 or newer before switching.");
  expect(page.container.textContent).not.toContain("Use this");
  expect(page.container.textContent).not.toContain("Move…");
});

for (const offer of ["move", "switch"] as const) {
  test(`a fresh ${offer} offer after an update supersedes the page's old hc version`, async () => {
    const plan: MovePlanResponse = { available: true, plan: { workspaces: [], panes: [], ready: true, revision: "r" }, status: { state: "idle" } };
    fetchSpy.mockImplementation(Object.assign(async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : input, "http://localhost");
      if (offer === "move" && url.pathname === "/api/runtime/move") return Response.json(plan);
      if (offer === "switch" && url.pathname === "/api/health") return Response.json({ herdr_runtime: facts({}) });
      return new Response(null, { status: 503 });
    }, { preconnect: () => {} }));
    await renderOlderCore();
    const label = offer === "move" ? "Move…" : "Use this";
    const action = [...page.container.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === label);
    expect(action?.disabled).toBe(false);
    expect(page.container.textContent).not.toContain("Update herdr-core");
    expect(page.container.textContent).not.toContain("0.1.22");
  });
}
