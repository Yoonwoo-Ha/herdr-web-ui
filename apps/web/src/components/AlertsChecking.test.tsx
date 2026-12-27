import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { act, createElement } from "react";
import { AGENT_CATALOG, catalogRow } from "../../../../packages/protocol/agent-catalog.ts";
import type { PairedDevice } from "../../../../packages/protocol/protocol.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { resetPushHealth } from "../../../../next/bridge/lib/pushHealth.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { CHECK_SETTLE_MS, REOPENED } from "../lib/setupGuideFlow.ts";
import { AlertsChecking, ALERTS_CHECK_GIVE_UP_MS, useLongerThan } from "./AlertsChecking.tsx";
import { SetupGuide } from "./SetupGuide.tsx";

const CLAUDE_INSTALLED = catalogRow(AGENT_CATALOG.find((entry) => entry.id === "claude")!, "linux", {
  installed: true, binary: "claude", on_path: true, version: "2.1.311", version_error: null, meets_min_version: true,
});

const flushMicrotasks = async (turns = 6): Promise<void> => {
  for (let i = 0; i < turns; i++) await Promise.resolve();
};

describe("AlertsChecking and useLongerThan", () => {
  let page: Page;

  beforeEach(() => {
    page = openPage();
    jest.useFakeTimers();
    Object.assign(page.window, { setTimeout, clearTimeout });
  });

  afterEach(async () => {
    jest.useRealTimers();
    await page.close();
  });

  it("says Checking…, then past the 15 s bound says it couldn't check and offers Try again", async () => {
    let retries = 0;
    function Probe() {
      const late = useLongerThan(true, ALERTS_CHECK_GIVE_UP_MS);
      return createElement(SettingsProvider, null,
        createElement(AlertsChecking, { uncheckable: late, onRetry: () => { retries += 1; } }));
    }
    await page.render(createElement(Probe));
    const text = (): string => [...page.container.querySelectorAll("p")].map((node) => node.textContent).join(" ");
    expect(text()).toBe("Checking…");
    expect(page.container.querySelectorAll("button")).toHaveLength(0);
    await act(async () => { jest.advanceTimersByTime(ALERTS_CHECK_GIVE_UP_MS - 1); });
    expect(text()).toBe("Checking…");
    await act(async () => { jest.advanceTimersByTime(1); });
    expect(text()).toBe("Couldn't check alerts.");
    const button = page.one<HTMLButtonElement>("button");
    expect(button.textContent).toBe("Try again");
    await act(async () => { button.click(); });
    expect(retries).toBe(1);
  });

  it("restarts the 15 s bound when checking stops and begins again", async () => {
    const seen: boolean[] = [];
    function Probe({ on }: { on: boolean }) {
      seen.push(useLongerThan(on, ALERTS_CHECK_GIVE_UP_MS));
      return null;
    }
    await page.render(createElement(Probe, { on: true }));
    await act(async () => { jest.advanceTimersByTime(ALERTS_CHECK_GIVE_UP_MS - 1); });
    await page.render(createElement(Probe, { on: false }));
    await page.render(createElement(Probe, { on: true }));
    await act(async () => { jest.advanceTimersByTime(ALERTS_CHECK_GIVE_UP_MS - 1); });
    expect(seen.at(-1)).toBe(false);
    await act(async () => { jest.advanceTimersByTime(1); });
    expect(seen.at(-1)).toBe(true);
  });
});

describe("SetupGuide AlertsChecking wiring and device kind display", () => {
  const SAVED_GLOBALS = ["fetch", "PushManager", "Notification", "HTMLElement", "Element", "Node", "Event", "CustomEvent", "ResizeObserver", "localStorage", "sessionStorage"] as const;
  let savedDescriptors: Map<string, PropertyDescriptor | undefined>;
  let page: Page;
  let pushStatusCalls = 0;
  let devices: PairedDevice[] = [];

  beforeEach(() => {
    pushStatusCalls = 0;
    devices = [];
    resetPushHealth();
    savedDescriptors = new Map(SAVED_GLOBALS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    page = openPage("https://ovis.example/");
    for (const key of ["HTMLElement", "Element", "Node", "Event", "CustomEvent", "ResizeObserver", "localStorage", "sessionStorage"] as const) {
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: page.window[key] });
    }
    page.window.localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", alertsOn: true }));
    jest.useFakeTimers();
    Object.assign(page.window, { setTimeout, clearTimeout });

    class StubNotification { static permission: NotificationPermission = "granted"; }
    Object.defineProperty(globalThis, "Notification", { configurable: true, writable: true, value: StubNotification });
    Object.defineProperty(page.window, "Notification", { configurable: true, writable: true, value: StubNotification });
    Object.defineProperty(globalThis, "PushManager", { configurable: true, writable: true, value: class PushManager {} });
    const subscription = {
      endpoint: "https://push.example.test/sub",
      options: { applicationServerKey: null },
      toJSON: () => ({ endpoint: "https://push.example.test/sub", keys: { p256dh: "p256dh", auth: "auth" } }),
    };
    const registration = { pushManager: { getSubscription: async () => subscription } };
    Object.defineProperty(page.window.navigator, "serviceWorker", {
      configurable: true,
      value: { getRegistration: async () => registration, ready: Promise.resolve(registration) },
    });

    const stubFetch = async (input: RequestInfo | URL) => {
      const path = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "https://ovis.example/").pathname;
      if (path === "/api/agent-catalog") return Response.json({ platform: "linux", agents: [CLAUDE_INSTALLED] });
      if (path === "/api/devices") return Response.json({ devices });
      if (path === "/api/relay") return Response.json({ phase: "off", relay: "wss://relay.ovis.sh", app: "https://app.ovis.sh", sessions: 0, blocked: null, error: null });
      if (path === "/api/telemetry") return Response.json({ error: { code: "not_found", message: "none" } }, { status: 404 });
      if (path === "/api/push") return Response.json({ public_key: "BAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ" });
      if (path === "/api/push/status") {
        pushStatusCalls += 1;
        return Response.json({ registered: true, last_success_at: "2026-11-15T00:00:00.000Z", last_failure_at: null, last_failure: null });
      }
      return Response.json({});
    };
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: stubFetch });
  });

  afterEach(async () => {
    resetPushHealth();
    jest.useRealTimers();
    await page.close();
    for (const [key, descriptor] of savedDescriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  async function renderPhoneStep(): Promise<void> {
    await page.render(createElement(SettingsProvider, null, createElement(SetupGuide, {
      state: { ...REOPENED, at: "phone" },
      dispatch: () => {},
      onClose: () => {},
      onOpenTerminal: () => {},
      onOpenSettings: () => {},
      onOpenTelemetry: () => {},
      auth: { required: false, authenticated: true, via: "device", role: "drive" },
      security: { state: "known", summary: { token_configured: false, pairing_gate: "closed", bind_scope: "loopback", observed_ingress: "direct", public_exposure: "unknown" } },
      onPaired: () => {},
      onEnableAlerts: async () => "sent" as const,
      pushOn: true,
      notifications: "granted",
      onOpened: () => {},
    })));
    await act(async () => {
      await flushMicrotasks();
      jest.advanceTimersByTime(CHECK_SETTLE_MS);
      await flushMicrotasks(12);
    });
    await act(async () => { await flushMicrotasks(12); });
  }

  it("wires AlertsChecking's 15 s bound, Try again refresh, and timer restart inside SetupGuide", async () => {
    await renderPhoneStep();
    const alertsArea = (): HTMLElement => {
      const found = document.querySelectorAll<HTMLElement>(".setup-alerts");
      expect(found).toHaveLength(1);
      return found[0]!;
    };
    expect(alertsArea().textContent).toContain("Checking…");
    expect(alertsArea().textContent).not.toContain("Try again");

    await act(async () => { jest.advanceTimersByTime(ALERTS_CHECK_GIVE_UP_MS - 1); });
    expect(alertsArea().textContent).toContain("Checking…");
    await act(async () => { jest.advanceTimersByTime(1); });
    expect(alertsArea().textContent).toContain("Couldn't check alerts.");

    const retry = [...alertsArea().querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Try again"));
    expect(retry).toBeDefined();
    await act(async () => {
      retry!.click();
      await flushMicrotasks(12);
    });
    expect(pushStatusCalls).toBe(1);
    expect(alertsArea().textContent).toContain("Send test");
    expect(alertsArea().textContent).not.toContain("Couldn't check alerts.");

    // Checking again after an answer came in between restarts the 15 s timer from zero.
    await act(async () => { resetPushHealth(); });
    expect(alertsArea().textContent).toContain("Checking…");
    await act(async () => { jest.advanceTimersByTime(ALERTS_CHECK_GIVE_UP_MS - 1); });
    expect(alertsArea().textContent).toContain("Checking…");
    await act(async () => { jest.advanceTimersByTime(1); });
    expect(alertsArea().textContent).toContain("Couldn't check alerts.");
  });

  it("does not report a paired computer as a connected phone, and names a paired phone", async () => {
    devices = [
      { id: "self", label: "Chrome (Linux)", role: "drive", kind: "computer", created_at: "2026-11-15T00:00:00Z", last_seen_at: null, current: true },
      { id: "win", label: "Chrome on Windows", role: "drive", kind: "computer", created_at: "2026-11-15T00:00:00Z", last_seen_at: null, current: false },
    ];
    await renderPhoneStep();
    expect(document.querySelector(".setup-paired")).toBeNull();

    await page.render(null);
    devices = [
      ...devices,
      { id: "pixel", label: "Pixel 9", role: "drive", kind: "phone", created_at: "2026-11-15T00:00:00Z", last_seen_at: null, current: false },
    ];
    await renderPhoneStep();
    expect(document.querySelector(".setup-paired")?.textContent).toBe("Pixel 9 is connected.");
  });
});
