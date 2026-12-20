import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";

import { exportPublicKey, generateKeyPair } from "../../../../packages/mux/relay-e2ee.ts";
import { encodeOffer } from "../../../../packages/mux/relay-offer.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { RelayPairing } from "./RelayPanel.tsx";

const SERVER_ID = "c".repeat(32);
const OFFER_ID = "a".repeat(32);

describe("the compact pairing window", () => {
  let page: Page;
  let fetch: { mockRestore(): void } | undefined;

  beforeEach(() => {
    page = openPage();
    // the pairing window announces codes with window.dispatchEvent(new CustomEvent(...)): the page's own event classes
    page.setGlobals({ Event: page.window.Event, CustomEvent: page.window.CustomEvent });
    Object.defineProperty(page.window.navigator, "platform", { configurable: true, value: "Linux" });
  });

  afterEach(async () => {
    fetch?.mockRestore();
    await page.close();
  });

  const keyIds = () => [...page.container.querySelectorAll('span.key-id[role="group"]')]
    .map((node) => [[...node.querySelectorAll(".key-id-group")].map((group) => group.textContent).join(""), node.getAttribute("aria-label")]);

  it("shows QR, Copy link, New code, and this PC's ID from POST /api/relay/offer", async () => {
    const expires_at = new Date(Date.now() + 600_000).toISOString();
    const url = encodeOffer({ v: 1, server_id: OFFER_ID, server_public_key: exportPublicKey(generateKeyPair().publicKey), relay: "wss://relay.ovis.example", code: "482913", name: "Workstation" }, "https://app.ovis.example");
    const calls: string[] = [];
    fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: Parameters<typeof globalThis.fetch>[0]) => {
      calls.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      return Response.json({ url, expires_at });
    }, { preconnect: globalThis.fetch.preconnect }));

    await page.render(createElement(SettingsProvider, null, createElement(RelayPairing, { compact: true })));

    expect(calls).toEqual(["/api/relay/offer"]);
    expect(keyIds()).toEqual([[OFFER_ID, "This PC's ID"]]);
    expect(page.one('[class="relay-pairing-id"]').querySelector("p")!.textContent).toBe("This PC's ID");
    const buttons = [...page.container.querySelectorAll("button")].map((b) => b.textContent);
    expect(buttons.some((label) => label?.includes("Copy link"))).toBe(true);
    expect(buttons.some((label) => label?.includes("New code"))).toBe(true);
  });

  it("renews the offer and updates this PC's ID when New code is clicked", async () => {
    const expires_at = new Date(Date.now() + 600_000).toISOString();
    const makeOffer = (server_id: string, code: string) => Response.json({
      url: encodeOffer({ v: 1, server_id, server_public_key: exportPublicKey(generateKeyPair().publicKey), relay: "wss://relay.ovis.example", code, name: "Workstation" }, "https://app.ovis.example"),
      expires_at,
    });
    let renewed = false;
    fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: Parameters<typeof globalThis.fetch>[0]) => {
      if (input === "/api/devices/pair/start") {
        renewed = true;
        return Response.json({ code: "999888", expires_at });
      }
      return renewed ? makeOffer(SERVER_ID, "999888") : makeOffer(OFFER_ID, "482913");
    }, { preconnect: globalThis.fetch.preconnect }));

    await page.render(createElement(SettingsProvider, null, createElement(RelayPairing, { compact: true })));
    expect(keyIds().map(([id]) => id)).toEqual([OFFER_ID]);
    const refresh = [...page.container.querySelectorAll("button")].find((button) => button.textContent?.includes("New code"));
    if (refresh === undefined) throw new Error("New code button did not render");

    await act(async () => {
      refresh.click();
      for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    });
    expect(keyIds().map(([id]) => id)).toEqual([SERVER_ID]);
  });
});
