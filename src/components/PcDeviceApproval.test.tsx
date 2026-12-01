import { expect, jest, spyOn, test } from "bun:test";
import { act } from "react";
import { openPage } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { AccountService, indexedAccountService } from "../lib/account/service.ts";
import { ACCOUNT_RING_EVENT } from "../lib/account/doorbell.ts";
import { ACCOUNT_SESSION_EVENT } from "../lib/account/store.ts";
import { AccountDeviceApproval, ARM_MS } from "./PcDeviceApproval.tsx";

test("the local card replaces only the account card for the same PC and request", async () => {
  const page = openPage();
  const session = spyOn(indexedAccountService, "session").mockResolvedValue({
    account: "account", sign_in_id: "older", service: "https://account.test", provider: "github",
    access_token: "fixture", refresh_token: "fixture", expires_at: Date.now()+60_000,
  });
  const card = { server_id: "a".repeat(32), request: "b".repeat(32), label: "Phone", pc: "Desk",
    key: "key", os: null, city: null, country: null, at: new Date().toISOString() };
  const listed = spyOn(AccountService.prototype, "listedApprovals").mockResolvedValue([card]);
  const render = (serverId: string, request: string) =>
    page.render(<SettingsProvider><AccountDeviceApproval own={{ serverId, request }} /></SettingsProvider>);
  try {
    await render("another-pc", card.request);
    expect(listed).toHaveBeenCalledTimes(1);
    await act(async () => { page.window.dispatchEvent(new page.window.Event("focus")); });
    expect(listed).toHaveBeenCalledTimes(1);
    const obsolete = Promise.withResolvers<never[]>();
    listed.mockImplementationOnce(() => obsolete.promise);
    await act(async () => { page.window.dispatchEvent(new page.window.Event("ovis-account-approval-waiting")); });
    await act(async () => { page.window.dispatchEvent(new page.window.Event(ACCOUNT_SESSION_EVENT)); });
    await act(async () => { obsolete.resolve([]); });
    expect(page.container.querySelector("button")?.textContent).toBe("Allow");
    await render(card.server_id, card.request);
    expect(page.container.querySelector("button")).toBeNull();
    await render(card.server_id, "another-request");
    expect(page.container.querySelector("button")?.textContent).toBe("Allow");
    listed.mockResolvedValue([]);
    await act(async () => { page.window.dispatchEvent(new page.window.Event(ACCOUNT_RING_EVENT)); });
    expect(page.container.querySelector("button")).toBeNull();
  } finally { listed.mockRestore(); session.mockRestore(); await page.close(); }
});

test("a double click on Allow approves only the device on the card, never the next one waiting", async () => {
  const page = openPage();
  const session = spyOn(indexedAccountService, "session").mockResolvedValue({
    account: "account", sign_in_id: "older", service: "https://account.test", provider: "github",
    access_token: "fixture", refresh_token: "fixture", expires_at: Date.now()+60_000,
  });
  const row = (label: string, request: string) => ({ server_id: "a".repeat(32), request, label, pc: "Desk", key: label, os: null, city: null, country: null, at: new Date().toISOString() });
  const listed = spyOn(AccountService.prototype, "listedApprovals").mockResolvedValue([row("PhoneA", "b".repeat(32)), row("PhoneB", "c".repeat(32))]);
  const allowed: string[] = [];
  const allow = spyOn(AccountService.prototype, "allowRequest").mockImplementation(async (shown) => { allowed.push(shown.label); });
  jest.useFakeTimers();
  try {
    await page.render(<SettingsProvider><AccountDeviceApproval /></SettingsProvider>);
    await act(async () => { jest.advanceTimersByTime(ARM_MS); });
    const button = () => page.container.querySelector("button") as HTMLButtonElement;
    expect(page.container.textContent).toContain("PhoneA");
    await act(async () => { button().click(); });
    // the second press of the double click lands on the next device's card before it is armed
    expect(page.container.textContent).toContain("PhoneB");
    await act(async () => { button().click(); });
    expect(allowed).toEqual(["PhoneA"]);
    await act(async () => { jest.advanceTimersByTime(ARM_MS); });
    await act(async () => { button().click(); });
    expect(allowed).toEqual(["PhoneA", "PhoneB"]);
  } finally { jest.useRealTimers(); allow.mockRestore(); listed.mockRestore(); session.mockRestore(); await page.close(); }
});
