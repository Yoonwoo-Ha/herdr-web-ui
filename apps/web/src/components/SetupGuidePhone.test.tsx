import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act } from "react";

import { exportPublicKey, generateKeyPair } from "../../../../packages/mux/relay-e2ee.ts";
import { encodeOffer } from "../../../../packages/mux/relay-offer.ts";
import { STORE_PAGES } from "../../../../next/bridge/lib/appShell.ts";
import { actUntil, openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { AlertsPicture, ThemeStep } from "./SetupGuide.tsx";
import { PhonePanel } from "./SetupGuidePhone.tsx";

const PHONE = "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const COMPUTER = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

describe("the setup guide's phone step", () => {
  let page: Page;
  let fetch: { mockRestore(): void } | undefined;

  beforeEach(() => {
    page = openPage("http://192.168.0.2/");
    page.setGlobals({ Event: page.window.Event, CustomEvent: page.window.CustomEvent, ResizeObserver: page.window.ResizeObserver, MutationObserver: page.window.MutationObserver, location: page.window.location });
    Object.defineProperty(page.window, "matchMedia", { configurable: true, writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
    const expires_at = new Date(Date.now() + 600_000).toISOString();
    const url = encodeOffer({ v: 1, server_id: "a".repeat(32), server_public_key: exportPublicKey(generateKeyPair().publicKey), relay: "wss://relay.ovis.example", code: "482913", name: "Workstation" }, "https://app.ovis.example");
    fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: Parameters<typeof globalThis.fetch>[0]) => {
      const path = new URL(input instanceof Request ? input.url : String(input), "http://192.168.0.2/").pathname;
      if (path === "/api/relay/offer") return Response.json({ url, expires_at });
      if (path === "/api/relay") return Response.json({ phase: "online", relay: "wss://relay.ovis.example", app: "https://app.ovis.example", sessions: 0, blocked: null, error: null });
      if (path === "/api/devices/pair/start") return Response.json({ code: "482913", expires_at });
      if (path === "/api/devices") return Response.json({ devices: [] });
      return Response.json({ error: { code: "not_found", message: path } }, { status: 404 });
    }, { preconnect: globalThis.fetch.preconnect }));
  });

  afterEach(async () => {
    fetch?.mockRestore();
    await page.close();
  });

  const open = async (userAgent: string): Promise<void> => {
    Object.defineProperty(page.window.navigator, "userAgent", { configurable: true, value: userAgent });
    await page.render(<SettingsProvider><PhonePanel auth={{ required: true, authenticated: true, via: "device" }} security={{ state: "absent" }} onOpenSettings={() => {}} onPaired={() => {}} onPhonePaired={() => {}} opensAll={false} /></SettingsProvider>);
    await actUntil(() => page.container.querySelector("#setup-path-panel .settings-label") !== null);
  };
  const step = (): string | undefined => [...page.container.querySelectorAll(".setup-path-head")].at(-1)?.textContent;
  const area = (): string => page.one("#setup-path-panel").textContent ?? "";
  const wifi = async (): Promise<void> => {
    await act(async () => { page.one<HTMLButtonElement>("#setup-path-tab-wifi").click(); });
    await actUntil(() => page.container.querySelector(".setup-qr-scan") !== null);
  };

  it("speaks of the other device on a phone, which cannot scan its own screen, and opens its store", async () => {
    await open(PHONE);
    expect(step()).toBe("3On the other device");
    expect(area()).toContain("Send it this link, or show it the QR code.");
    expect(area()).not.toContain("the phone's camera");
    expect([...page.container.querySelectorAll<HTMLAnchorElement>("a.setup-store")].map((link) => link.href)).toEqual([STORE_PAGES.ios, STORE_PAGES.android]);
    await wifi();
    expect(page.one(".setup-qr-scan").textContent).toBe("Scan it with the camera of the other device.");
  });

  it("calls the device it is open on a computer on a computer, and this device on a phone", async () => {
    for (const [userAgent, words, others] of [[COMPUTER, "computer", "device"], [PHONE, "device", "computer"]] as const) {
      Object.defineProperty(page.window.navigator, "userAgent", { configurable: true, value: userAgent });
      await page.render(<SettingsProvider><ThemeStep firstFocus={{ current: null }}>{null}</ThemeStep><AlertsPicture alerts="off" phoneName={null} /></SettingsProvider>);
      const text = page.container.textContent ?? "";
      expect(text).toContain(`Follows this ${words}. It is `);
      expect(text).toContain(`This ${words}Alerts are off.`);
      expect(text).not.toContain(`his ${others}`);
    }
  });

  it("asks for the phone's camera on a computer, and shows a store as a code to scan", async () => {
    await open(COMPUTER);
    expect(step()).toBe("3Scan with your phone");
    expect(area()).toContain("Scan it with the phone's camera");
    expect(page.container.querySelectorAll("button.setup-store")).toHaveLength(2);
    await wifi();
    expect(page.one(".setup-qr-scan").textContent).toBe("Scan with your phone's camera.");
  });
});
