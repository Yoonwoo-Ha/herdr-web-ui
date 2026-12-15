import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, useState } from "react";

import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { UiDialog, UiDialogBody, UiDialogHeader, UiDialogTitle } from "./ui/Dialog.tsx";
import { UsageAccountDialog } from "./UsageAccountDialog.tsx";
import { UsageSignInDialog } from "./UsageSignInDialog.tsx";

describe("UsageAccountDialog and UsageSignInDialog keyboard focus over Settings", () => {
  let page: Page;
  let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;

  beforeEach(() => {
    page = openPage("http://localhost:7317/");
    Object.defineProperty(page.window, "matchMedia", {
      configurable: true,
      writable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    });
  });

  afterEach(async () => {
    fetchSpy?.mockRestore();
    await page.close();
  });

  const dispatchEscape = async (): Promise<void> => {
    const target = document.activeElement ?? document.body;
    await act(async () => {
      target.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
  };

  it("moves focus into UsageAccountDialog immediately during pending and rejected provider fetches over a parent dialog, and Escape closes only the foreground dialog", async () => {
    const pending = Promise.withResolvers<Response>();
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(() => pending.promise, { preconnect: () => {} }),
    );

    let bgCloses = 0;
    function Harness() {
      const [childOpen, setChildOpen] = useState(false);
      return (
        <SettingsProvider>
          <UiDialog open onClose={() => { bgCloses += 1; }} className="settings-dialog">
            <UiDialogHeader><UiDialogTitle>Settings</UiDialogTitle></UiDialogHeader>
            <UiDialogBody>
              <button type="button" onClick={() => setChildOpen(true)}>Add account</button>
              {childOpen && (
                <UsageAccountDialog
                  editHub={false}
                  hub={null}
                  onHubChanged={() => {}}
                  onAccountsChanged={() => {}}
                  onLocalLogin={() => {}}
                  onClose={() => setChildOpen(false)}
                />
              )}
            </UiDialogBody>
          </UiDialog>
        </SettingsProvider>
      );
    }

    await page.render(<Harness />);
    const addButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Add account")!;
    await act(async () => { addButton.focus(); addButton.click(); });

    // While fetchUsageLoginProviders is pending, focus must already be inside the foreground dialog.
    const fg = document.querySelector<HTMLElement>(".usage-account-dialog")!;
    expect(fg).not.toBeNull();
    expect(fg.contains(document.activeElement)).toBe(true);

    // Rejecting the fetch must keep focus inside the foreground dialog and show the alert error.
    await act(async () => {
      pending.reject(new Error("providers unavailable"));
      await Promise.resolve();
    });
    expect(fg.querySelector('[role="alert"]')?.textContent).toBe("providers unavailable");
    expect(fg.contains(document.activeElement)).toBe(true);

    // Escape closes only UsageAccountDialog, leaving the parent Settings dialog open.
    await dispatchEscape();
    expect(document.querySelector(".usage-account-dialog")).toBeNull();
    expect(document.querySelector(".settings-dialog")).not.toBeNull();
    expect(bgCloses).toBe(0);
  });

  it("skips disabled controls when advancing steps in UsageAccountDialog", async () => {
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(async () => Response.json({
        providers: [{ id: "claude", cli: "claude", installed: false, local: false, separate_home: true }],
      }), { preconnect: () => {} }),
    );

    await page.render(
      <SettingsProvider>
        <UsageAccountDialog
          editHub={false}
          hub={null}
          onHubChanged={() => {}}
          onAccountsChanged={() => {}}
          onLocalLogin={() => {}}
          onClose={() => {}}
        />
      </SettingsProvider>,
    );
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    const claude = document.querySelector<HTMLButtonElement>('button[aria-label="Claude"]')!;
    expect(claude).not.toBeNull();
    // Once providers finish loading on the provider step, focus moves to the first provider choice ("Claude").
    expect(document.activeElement).toBe(claude);
    await act(async () => { claude.click(); });

    // In the choose step with CLI uninstalled and no hub, "Through the hub" is disabled; focus must land on the enabled "Connect a hub first" button.
    const active = document.activeElement as HTMLButtonElement | null;
    expect(active?.disabled).toBe(false);
    expect(active?.textContent).toBe("Connect a hub first");
  });

  it("keeps focus on an active input inside editHub when background provider loading fails", async () => {
    const pending = Promise.withResolvers<Response>();
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(() => pending.promise, { preconnect: () => {} }),
    );

    await page.render(
      <SettingsProvider>
        <UsageAccountDialog
          editHub
          hub={{ configured: true, url: "http://localhost:8317", ok: true, problem: null }}
          onHubChanged={() => {}}
          onAccountsChanged={() => {}}
          onLocalLogin={() => {}}
          onClose={() => {}}
        />
      </SettingsProvider>,
    );

    const keyInput = document.querySelector<HTMLInputElement>("#usage-hub-key")!;
    expect(keyInput).not.toBeNull();
    await act(async () => { keyInput.focus(); });
    expect(document.activeElement).toBe(keyInput);

    await act(async () => {
      pending.reject(new Error("providers unavailable"));
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(keyInput);
  });

  it("moves focus into UsageSignInDialog immediately while startup request is pending over a parent dialog, and Escape closes only UsageSignInDialog", async () => {
    const pending = Promise.withResolvers<Response>();
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(() => pending.promise, { preconnect: () => {} }),
    );

    let bgCloses = 0;
    function Harness() {
      const [signInOpen, setSignInOpen] = useState(false);
      return (
        <SettingsProvider>
          <UiDialog open onClose={() => { bgCloses += 1; }} className="settings-dialog">
            <UiDialogHeader><UiDialogTitle>Settings</UiDialogTitle></UiDialogHeader>
            <UiDialogBody>
              <button type="button" onClick={() => setSignInOpen(true)}>Sign in</button>
              {signInOpen && (
                <UsageSignInDialog
                  request={{ provider: "claude", default: true }}
                  onOpenTerminal={() => {}}
                  onClose={() => setSignInOpen(false)}
                />
              )}
            </UiDialogBody>
          </UiDialog>
        </SettingsProvider>
      );
    }

    await page.render(<Harness />);
    const trigger = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Sign in")!;
    await act(async () => { trigger.focus(); trigger.click(); });

    const fg = document.querySelector<HTMLElement>(".usage-sign-in-dialog")!;
    expect(fg).not.toBeNull();
    expect(fg.contains(document.activeElement)).toBe(true);

    await dispatchEscape();
    expect(document.querySelector(".usage-sign-in-dialog")).toBeNull();
    expect(document.querySelector(".settings-dialog")).not.toBeNull();
    expect(bgCloses).toBe(0);
  });
});
