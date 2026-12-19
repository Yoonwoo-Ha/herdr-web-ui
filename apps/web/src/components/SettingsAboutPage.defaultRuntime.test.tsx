import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";

import type { HerdrRuntimeFacts } from "../../../../packages/protocol/machines.ts";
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
  await page.close();
  fetchSpy.mockRestore();
});

const facts = (change: Partial<HerdrRuntimeFacts>): HerdrRuntimeFacts => ({ serving: "herdr", source: "detected", tui: { installed: true, running: true }, app_installed: false, switch_to: "herdr-core", locked: null, ...change });

async function defaultsShown(given: HerdrRuntimeFacts): Promise<(string | null)[]> {
  await page.render(
    <SettingsProvider>
      <RuntimeFacts version="0.5.16" runtime={given.serving} core={{ version: "0.1.23", session: "test", running: false }} facts={given} bootId={null} onOpenPane={() => {}} />
    </SettingsProvider>,
  );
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

async function renderOlderCore(): Promise<void> {
  await page.render(
    <SettingsProvider>
      <RuntimeFacts version="0.9.3" runtime="herdr" core={{ version: "0.1.22", session: "test", running: true }} facts={facts({ switch_to: null })} bootId={null} onOpenPane={() => {}} />
    </SettingsProvider>,
  );
}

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
