import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { SecurityNotice } from "./SecurityNotice.tsx";

let browser: Page;
beforeEach(() => { browser = openPage(); });
afterEach(async () => { await browser.close(); });

const shown = (): string => browser.container.querySelector(".security-notice-text")?.textContent ?? "";
const draw = (pc: string | undefined, machineId = "local", row?: { id: string; bridge_fallback?: true; leftover_bridge?: { command: string | null } }): Promise<void> =>
  browser.render(createElement(SettingsProvider, null, createElement(SecurityNotice, { machineId, pc, ...(row ? { row } : {}) })));
const ok = (): Promise<void> => act(async () => { browser.one<HTMLButtonElement>("button").click(); });

describe("SSH bridge security notices", () => {
  it("asks quietly to update Ovis on an SSH PC its server reaches without the protected channel, until OK", async () => {
    const id = `ssh-desk-${crypto.randomUUID()}`;
    await draw("Desk", id, { id, bridge_fallback: true });
    expect(shown()).toBe("Update Ovis on Desk for a safer connection.");
    expect(browser.container.querySelector("[data-security-notice]")?.getAttribute("role")).toBe("status");
    expect(browser.container.querySelector("[data-security-notice]")?.getAttribute("data-security-notice")).toBe("bridge_fallback");
    await ok();
    expect(shown()).toBe("");
    await browser.render(null);
    await draw("Desk", id, { id, bridge_fallback: true });
    expect(shown()).toBe("");
  });

  it("warns about a leftover older Ovis helper with or without a stop command, until OK", async () => {
    const withCmd = `ssh-old-cmd-${crypto.randomUUID()}`;
    await draw("Lab", withCmd, { id: withCmd, leftover_bridge: { command: "kill 1234" } });
    expect(shown()).toContain("An older Ovis helper is still running on Lab.");
    expect(shown()).toContain("kill 1234");
    expect(browser.container.querySelector("[data-security-notice]")?.getAttribute("data-security-notice")).toBe("leftover_bridge");
    await ok();
    expect(shown()).toBe("");

    const noCmd = `ssh-old-nocmd-${crypto.randomUUID()}`;
    await draw("Office", noCmd, { id: noCmd, leftover_bridge: { command: null } });
    expect(shown()).toContain("An older Ovis helper is still running on Office.");
    expect(shown()).not.toContain("or run");
    await ok();
    expect(shown()).toBe("");
  });

  it("renders nothing when the row has no bridge notice", async () => {
    await draw("Desk", "local", { id: "local" });
    expect(shown()).toBe("");
    await draw(undefined);
    expect(shown()).toBe("");
  });
});
