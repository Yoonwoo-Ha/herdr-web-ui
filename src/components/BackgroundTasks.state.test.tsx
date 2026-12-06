import { afterEach, beforeEach, expect, it } from "bun:test";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { BackgroundTasks } from "./BackgroundTasks.tsx";

let page: Page;

beforeEach(() => {
  page = openPage("https://ovis.test/");
});

afterEach(async () => {
  await page.close();
});

it("color-codes the composer pill by foreground state: working, blocked, quiet background, and idle", async () => {
  await page.render(<SettingsProvider><BackgroundTasks paneId="p1" count={2} omo={false} agentStatus="working" /></SettingsProvider>);
  expect(page.one(".bg-tasks-toggle").getAttribute("data-state")).toBe("working");

  await page.render(<SettingsProvider><BackgroundTasks paneId="p1" count={2} omo={false} agentStatus="blocked" /></SettingsProvider>);
  expect(page.one(".bg-tasks-toggle").getAttribute("data-state")).toBe("blocked");

  await page.render(<SettingsProvider><BackgroundTasks paneId="p1" count={2} omo={false} agentStatus="done" backgroundWait /></SettingsProvider>);
  expect(page.one(".bg-tasks-toggle").getAttribute("data-state")).toBe("background");

  await page.render(<SettingsProvider><BackgroundTasks paneId="p1" count={0} omo={false} agentStatus="idle" backgroundWait /></SettingsProvider>);
  expect(page.one(".bg-tasks-toggle").getAttribute("data-state")).toBe("background");

  await page.render(<SettingsProvider><BackgroundTasks paneId="p1" count={0} omo={true} agentStatus="idle" /></SettingsProvider>);
  expect(page.one(".bg-tasks-toggle").getAttribute("data-state")).toBe("idle");
});

it("leaves a pill with nothing running and no plan idle, whatever the agent does: an agent that asks colors no empty chip", async () => {
  for (const agentStatus of ["blocked", "working"] as const) {
    await page.render(<SettingsProvider><BackgroundTasks paneId="p1" count={0} omo={true} agentStatus={agentStatus} /></SettingsProvider>);
    const pill = page.one(".bg-tasks-toggle");
    expect([agentStatus, pill.getAttribute("data-state"), pill.classList.contains("is-idle")]).toEqual([agentStatus, "idle", true]);
  }
});
