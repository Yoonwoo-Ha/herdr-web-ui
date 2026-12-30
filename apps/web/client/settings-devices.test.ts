import { expect, it } from "bun:test";
import type { Access, RelayStatus } from "./settings-connect.tsx";

// they belong to a browser: what they read of one while they load
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), window: globalThis });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { codeOf, isStep, passProblem, phoneAddress, relayText } = await import("./settings-connect.tsx"), { dw } = await import("./settings-devices-words.ts"), { formatBytes, formatCountdown, pcApi } = await import("./settings-parts.tsx");

it("formats byte counts, countdowns, and local/remote API paths", () => {
  expect(formatBytes(0)).toBe("0 B");
  expect(formatBytes(1536)).toBe("2 KB");
  expect(formatBytes(5.4 * 1024 * 1024)).toBe("5.4 MB");
  expect(formatBytes(2.5 * 1024 ** 3)).toBe("2.5 GB");
  expect(formatCountdown(new Date(1000 + 125_000).toISOString(), 1000)).toBe("2:05");
  expect(formatCountdown(new Date(1000).toISOString(), 1000)).toBeNull();
  expect(pcApi({ id: null, address: "" }, "workspace/github/status")).toBe("/api/workspace/github/status");
  expect(pcApi({ id: "mini", address: "/pc/mini" }, "workspace/github/status")).toBe("/api/machines/mini/workspace/github/status");
});

const at = (href: string): URL => new URL(href);
const tailscale = (it: NonNullable<Access["tailscale"]>): Access => ({ tailscale: it });
const SERVING = tailscale({ state: "running", serving_url: "https://pc.tail1234.ts.net", serve_command: null });

it("knows the address by which a phone finds this PC", () => {
  // this page's own, where a phone can open it, with nobody asked
  expect(phoneAddress(undefined, at("https://ovis.example.com/next/"), true)).toBe("https://ovis.example.com");
  // on the PC itself what Tailscale has, and until that is told nobody knows
  for (const own of ["http://127.0.0.1:7317/next/", "http://localhost:7317/", "http://[::1]:7317/", "http://127.0.0.2:7317/", "http://ovis.localhost:7317/"]) {
    expect(phoneAddress(undefined, at(own), true)).toBeUndefined();
    expect(phoneAddress(SERVING, at(own), true)).toBe("https://pc.tail1234.ts.net");
    expect(phoneAddress(tailscale({ state: "missing" }), at(own), true)).toBeNull();
    expect(phoneAddress(null, at(own), true)).toBeNull();
  }
  // an address of the same network alone gives way to one that leads here from anywhere
  expect(phoneAddress(undefined, at("http://192.168.0.7:7317/"), true)).toBeUndefined();
  expect(phoneAddress(SERVING, at("http://192.168.0.7:7317/"), true)).toBe("https://pc.tail1234.ts.net");
  expect(phoneAddress(tailscale({ state: "running", serving_url: null }), at("http://192.168.0.7:7317/"), true)).toBe("http://192.168.0.7:7317");
  // a page that the PC did not serve is no address of it
  expect(phoneAddress(tailscale({ state: "missing" }), at("https://app.ovis.sh/"), false)).toBeNull();
});

it("knows whether Tailscale is a step away from giving one", () => {
  expect(isStep(tailscale({ state: "missing" }))).toBe(true);
  expect(isStep(tailscale({ state: "stopped" }))).toBe(true);
  expect(isStep(tailscale({ state: "running", serve_command: "tailscale serve --bg" }))).toBe(true);
  for (const none of [tailscale({ state: "running", serve_command: null }), SERVING, null, undefined]) expect(isStep(none)).toBe(false);
});

it("says what the relay does, and why it does not let this PC in", () => {
  const relay = (it: Partial<RelayStatus>): RelayStatus => ({ phase: "off", blocked: null, error: null, sessions: 0, ...it });
  const pass = (state: NonNullable<RelayStatus["pass"]>["state"], refused: boolean, told: string | null = "missing", enforce_at: string | null = null): Pick<RelayStatus, "pass"> => ({ pass: { state, relay: told, enforce_at, refused } });
  expect(relayText(relay({}))).toBe(dw.devices.relayOff);
  expect(relayText(relay({ blocked: "serve_only", phase: "error" }))).toBe(dw.devices.relayServeOnly);
  expect(relayText(relay({ phase: "error", error: "no route" }))).toContain("no route");
  for (const state of ["no_account", "not_listed", "limit", "unavailable"] as const) expect(relayText(relay({ phase: "error", error: "refused", ...pass(state, true) }))).toBe(dw.devices.relayPass[state]);
  for (const state of ["no_account", "not_listed", "limit"] as const) expect(passProblem(relay({ phase: "error", ...pass(state, true) }))).toBe(state);
  // the relay lets it in, and yet nobody comes in by an account that does not list it
  expect(passProblem(relay({ phase: "online", ...pass("not_listed", false, "ok") }))).toBe("not_listed");
  expect(relayText(relay({ phase: "online", sessions: 2, ...pass("not_listed", false, "ok") }))).toBe(dw.devices.relayPass.not_listed);
  for (const it of [relay({ phase: "online", ...pass("no_account", false) }), relay({ phase: "connecting", ...pass("not_listed", false) }), relay({ phase: "online", ...pass("ok", false, "ok") }), relay({ phase: "online" })]) expect(passProblem(it)).toBeNull();
  // it was let in, for now: until when stands there, and nothing where the relay asks for no account
  expect(relayText(relay({ phase: "online", sessions: 2, ...pass("no_account", false, "missing", "2027-03-01T00:00:00Z") }))).toMatch(/2027/);
  expect(relayText(relay({ phase: "online", sessions: 2, ...pass("no_account", false, null) }))).toBe(dw.devices.relayOnline(2));
  expect(relayText(relay({ phase: "online", sessions: 2, ...pass("ok", false, "ok", "2027-03-01T00:00:00Z") }))).toBe(dw.devices.relayOnline(2));
});

it("reads the six digits of a link through the relay, and nothing out of any other", () => {
  const link = (text: string): string => `https://app.ovis.sh/s/${"0".repeat(32)}/#offer=${Buffer.from(text).toString("base64url")}`;
  // with signs that base64url writes in its own way
  expect(codeOf(link(JSON.stringify({ v: 1, name: "??>>~~ÿ", code: "482910" })))).toBe("482910");
  for (const none of [link(JSON.stringify({ v: 1 })), link(JSON.stringify({ code: "48291" })), link(JSON.stringify({ code: 482910 })), link("no such thing"), link("null"), "https://app.ovis.sh/s/x/#offer=%", "https://pc.example.com/?pair=482910", ""]) expect(codeOf(none)).toBeNull();
});
