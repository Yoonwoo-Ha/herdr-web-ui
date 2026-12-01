import { expect, it } from "bun:test";
import { CONTENT_SECURITY_POLICY } from "../../../server/static.ts";
import { desktopRelays, onPcPage, widenedHeaders, withRelays } from "./relayPages.ts";

const ID = "0123456789abcdef0123456789abcdef";

it("admits Ovis's relays, and a staging app's own wss relay, never another address", () => {
  expect(desktopRelays({})).toEqual(["wss://relay.ovis.sh", "wss://relay-ap.ovis.sh"]);
  expect(desktopRelays({ OVIS_RELAY_URL: "wss://ovis-relay-staging.devswha.workers.dev" })).toContain("wss://ovis-relay-staging.devswha.workers.dev");
  expect(desktopRelays({ OVIS_RELAY_URL: "https://relay.example" })).toEqual(["wss://relay.ovis.sh", "wss://relay-ap.ovis.sh"]);
  expect(desktopRelays({ OVIS_RELAY_URL: "wss://relay.ovis.sh" })).toEqual(["wss://relay.ovis.sh", "wss://relay-ap.ovis.sh"]);
});

it("widens only connect-src, media-src and frame-src of the server's policy", () => {
  const policy = `${CONTENT_SECURITY_POLICY.replace("connect-src 'self'", "connect-src 'self' https://account.ovis.sh")}`;
  const widened = withRelays(policy, ["wss://relay.ovis.sh"]).split("; ");
  expect(widened).toContain("connect-src 'self' https://account.ovis.sh wss://relay.ovis.sh");
  expect(widened).toContain("media-src 'self' blob:");
  expect(widened).toContain("frame-src 'self' blob:");
  expect(widened.filter((directive) => !/^(connect|media|frame)-src /.test(directive))).toEqual(policy.split("; ").filter((directive) => !/^(connect|media|frame)-src /.test(directive)));
  // widened twice (a cached answer) says each source once
  expect(withRelays(withRelays(policy, ["wss://relay.ovis.sh"]), ["wss://relay.ovis.sh"])).toBe(widened.join("; "));
});

it("widens each of several policies a header joins with commas on its own", () => {
  expect(withRelays("connect-src 'self', sandbox allow-scripts; default-src 'none'", ["wss://relay.ovis.sh"]))
    .toBe("connect-src 'self' wss://relay.ovis.sh, sandbox allow-scripts; default-src 'none'");
});

it("rewrites the policy header in whatever case it came, and nothing else", () => {
  const headers = { "Content-Security-Policy": ["connect-src 'self'"], "Content-Type": ["text/html"] };
  expect(widenedHeaders(headers, ["wss://relay.ovis.sh"])).toEqual({ "Content-Security-Policy": ["connect-src 'self' wss://relay.ovis.sh"], "Content-Type": ["text/html"] });
});

it("knows a PC's page of the app's own server, and nothing else", () => {
  const origin = "http://127.0.0.1:7421";
  expect(onPcPage(`${origin}/s/${ID}/`, origin)).toBe(true);
  expect(onPcPage(`${origin}/s/${ID}`, origin)).toBe(true);
  expect(onPcPage(`${origin}/`, origin)).toBe(false);
  expect(onPcPage(`${origin}/s/not-an-id/`, origin)).toBe(false);
  expect(onPcPage(`http://127.0.0.1:9999/s/${ID}/`, origin)).toBe(false);
  expect(onPcPage(`${origin}/s/${ID}/`, null)).toBe(false);
  expect(onPcPage("file:///connect.html", origin)).toBe(false);
});
