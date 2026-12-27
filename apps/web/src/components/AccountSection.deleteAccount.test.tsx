import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import { FakeAccountService } from "../../../../packages/mux/account-service-fake.ts";
import { fakeIndexedDB } from "../lib/indexedDB.fake.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { nativeTransport, setTransport } from "../../../../next/bridge/lib/transport.ts";

import { AccountSection } from "./AccountSection.tsx";

// On a PC's own page, whose sign-in is a device code or the link page, the service refuses any delete
// (web_sign_in_required): the section says where to delete instead.
const SERVICE = "https://account.ovis.example";
const ACCOUNT = "acct_one";
/** the changes to the account's ways in the account service lists, newest first, when a test sets some */
let methodChanges: unknown[] = [];

describe("Manage account on a PC's own page", () => {
  let page: Page;
  let fake: FakeAccountService;
  let userCode: string | null;

  beforeEach(() => {
    userCode = null;
    methodChanges = [];
    fake = new FakeAccountService();
    fake.offerLinkPage(["github", "google"]);
    page = openPage("https://workstation.example.ts.net/");
    Object.defineProperty(page.window, "isSecureContext", { configurable: true, value: true });
    page.setGlobals({
      indexedDB: fakeIndexedDB().factory, location: page.window.location,
      Event: page.window.Event, CustomEvent: page.window.CustomEvent,
    });
    Object.defineProperty(page.window.navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36" });
    const meta = page.window.document.createElement("meta");
    meta.name = "ovis-pc-account-service";
    meta.content = SERVICE;
    page.window.document.head.append(meta);
    const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = new URL(String(input instanceof Request ? input.url : input), "https://workstation.example.ts.net");
      if (url.origin !== SERVICE) {
        if (url.pathname === "/api/devices") return Response.json({ devices: [] });
        if (url.pathname === "/api/relay") return Response.json({ phase: "online", relay: "wss://relay.ovis.example", app: "https://app.ovis.example", sessions: 0, blocked: null, error: null });
        if (url.pathname === "/api/health") return Response.json({ ok: true, bridge_protocol: 1, auth: { required: false, authenticated: true, via: "loopback", role: "drive" }, security: { pairing_gate: "closed", token_configured: false } });
        if (url.pathname === "/api/account/status") return Response.json({ account: ACCOUNT, unlinked: [], removals: [], adds: [], blocked: [] });
        return Response.json({ error: { code: "not_found", message: "no such route" } }, { status: 404 });
      }
      if (url.pathname === "/v1/token" && userCode !== null) { fake.approveOnLinkPage(userCode, ACCOUNT, "github"); fake.approveDevice(userCode, ACCOUNT); userCode = null; }
      const answer = await fake.fetch(input, init);
      if (url.pathname === "/v1/identities" && answer.ok && methodChanges.length > 0) return Response.json({ ...await answer.json() as object, history: methodChanges });
      if (!url.pathname.startsWith("/v1/signin/") || !answer.ok) return answer;
      const started = await answer.json() as Record<string, unknown>;
      userCode = String(started["user_code"]);
      return Response.json({ ...started, interval: 0.001 });
    };
    setTransport({ ...nativeTransport, fetch: fetch as typeof nativeTransport.fetch });
    spyOn(globalThis, "fetch").mockImplementation(Object.assign(fetch, { preconnect: globalThis.fetch.preconnect }));
    spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(async () => {
    await page.close();
    setTransport(nativeTransport);
    mock.restore();
  });

  const text = (node: { textContent: string | null }): string => node.textContent ?? "";
  const shown = (): string => text(document.body);
  const buttons = (): string[] => [...document.body.querySelectorAll<HTMLButtonElement>("button")].map(text);
  const until = async (holds: () => boolean): Promise<void> => {
    for (let turn = 0; turn < 400 && !holds(); turn++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(holds()).toBe(true);
  };
  const press = async (label: string): Promise<void> => {
    const found = [...document.body.querySelectorAll<HTMLButtonElement>("button")].filter((node) => text(node) === label);
    expect(found).toHaveLength(1);
    await act(async () => { found[0]?.click(); });
  };
  const sheet = (): string => text(document.body.querySelector('[data-testid="manage-account"]')!);
  const signIn = async (): Promise<void> => {
    await page.render(<SettingsProvider><AccountSection /></SettingsProvider>);
    await until(() => buttons().includes("Sign in"));
    await press("Sign in");
    await until(() => buttons().includes("Sign out"));
  };

  it("says where to delete, and offers no delete the service would refuse", async () => {
    await signIn();
    expect(shown()).not.toContain("To delete your account");
    await press("Manage account");
    expect(sheet()).toContain("To delete your account, use the Ovis phone app or app.ovis.sh.");
    expect(document.body.querySelectorAll('button[data-action="delete-account"]')).toHaveLength(0);
    expect(fake.requests).not.toContain("DELETE /v1/account");
  });

  it("shows the latest changes to the ways in under the chips in Manage account's sheet", async () => {
    methodChanges = [{ kind: "add", provider: "google", at: new Date(2026, 10, 27, 12).toISOString(), device_no: 3 }];
    await signIn();
    await press("Manage account");
    const changes = (): string[] => [...document.body.querySelectorAll('[data-testid="manage-account"] .account-methods [data-testid="account-method-history"] li')].map(text);
    await until(() => changes().length > 0);
    expect(changes()).toEqual(["Nov 27 · Google added · Device 3"]);
  });
});
