import { describe, expect, it } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { HealthAuth } from "../../shared/protocol.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { DevicesPanel, olderSignIns } from "./DevicesPanel.tsx";
import type { PairedDevice } from "../../shared/protocol.ts";

function render(auth: HealthAuth): string {
  const languages = Object.getOwnPropertyDescriptor(navigator, "languages");
  Object.defineProperty(navigator, "languages", { configurable: true, value: ["en"] });
  try {
    return renderToStaticMarkup(createElement(SettingsProvider, { children: createElement(DevicesPanel, { auth }) }));
  } finally {
    if (languages) Object.defineProperty(navigator, "languages", languages);
    else Reflect.deleteProperty(navigator, "languages");
  }
}

describe("a device's older sign-ins", () => {
  const row = (id: string, label: string, created_at: string, over: Partial<PairedDevice> = {}): PairedDevice => ({ id, label, role: "drive", created_at, last_seen_at: null, current: false, via_relay: true, through_account: true, ...over });
  const phones = [
    row("a1", "Ovis app (Android)", "2026-11-01T00:00:00.000Z"), row("a2", "Ovis app (Android)", "2026-12-01T00:00:00.000Z"),
    row("a3", "Ovis app (Android)", "2026-11-15T00:00:00.000Z"), row("mac", "Ovis Desktop (macOS)", "2026-11-02T00:00:00.000Z"),
    // paired with a code on this PC: its own, never folded with the account's
    row("code", "Ovis app (Android)", "2026-12-02T00:00:00.000Z", { through_account: undefined }),
  ];

  it("folds the older sign-ins of one name under the newest the account numbered, and leaves a lone device and a code pairing alone", () => {
    const nos: Record<string, { no: number; os: "android" | "macos" }> = { a1: { no: 3, os: "android" }, a2: { no: 5, os: "android" }, a3: { no: 9, os: "android" }, mac: { no: 4, os: "macos" } };
    const folds = olderSignIns(phones, (d) => nos[d.id] ?? null);
    expect([...folds].map(([newest, older]) => [newest, older.map((d) => d.id)])).toEqual([["a3", ["a2", "a1"]]]);
  });

  it("keeps this device's own row as the newest, and orders by when they joined here when the account's numbers are not known", () => {
    const current = phones.map((d) => d.id === "a1" ? { ...d, current: true } : d);
    expect([...olderSignIns(current, () => null)].map(([newest, older]) => [newest, older.map((d) => d.id)])).toEqual([["a1", ["a2", "a3"]]]);
  });

  it("never folds away a row connected to this PC now: two phones of one model may both be in use", () => {
    const connection = { route: "relay" as const, rtt_ms: 40, since: "2026-12-06T00:00:00.000Z" };
    const live = phones.map((d) => d.id === "a1" ? { ...d, connection } : d);
    expect([...olderSignIns(live, () => null)].map(([newest, older]) => [newest, older.map((d) => d.id)])).toEqual([["a2", ["a3"]]]);
    const both = live.map((d) => d.id === "a3" ? { ...d, connection } : d);
    expect(olderSignIns(both, () => null).size).toBe(0);
  });

  it("does not fold two names, nor one name on two systems", () => {
    const two = [row("x", "Chrome (Linux)", "2026-12-01T00:00:00.000Z"), row("y", "Chrome (Linux)", "2026-12-02T00:00:00.000Z")];
    expect(olderSignIns(two, (d) => ({ no: d.id === "x" ? 1 : 2, os: d.id === "x" ? "linux" : "windows" })).size).toBe(0);
  });
});

describe("how this browser got in", () => {
  it("says who Portal's sign-in let in, and how", () => {
    const wallet = "0x52908400098527886E0F7030069857D2E4169EE7";
    const html = render({ required: false, authenticated: true, via: "portal", role: "drive", portal: { user: wallet, method: "siwe" } });
    expect(html).toContain(`Signed in as ${wallet} with Ethereum wallet.`);
    expect(render({ required: false, authenticated: true, via: "portal", role: "drive", portal: { user: "me@example.com", method: "oidc" } })).toContain("Signed in as me@example.com with Google or company login.");
  });

  it("tells a visitor Portal signed in that pairing and revoking are for the token or a paired device", () => {
    const visitor = render({ required: false, authenticated: true, via: "portal", role: "drive", portal: { user: "alice", method: "credential" } });
    expect(visitor).toContain("Pairing and revoking devices are for the access token or a paired device.");
    const owner = render({ required: false, authenticated: true, via: "token", role: "drive" });
    expect(owner).not.toContain("Pairing and revoking devices are for the access token");
  });

  it("says nothing of Portal to a browser that got in another way", () => {
    const html = render({ required: false, authenticated: true, via: "token", role: "drive" });
    expect(html).not.toContain("Signed in as");
  });
});
