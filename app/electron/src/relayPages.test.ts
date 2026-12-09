import { expect, it } from "bun:test";
import { CONTENT_SECURITY_POLICY } from "../../../server/static.ts";
import { desktopRelays, onPcPage, serverFrame, serverRequest, widenedHeaders, withRelays } from "./relayPages.ts";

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

const server = "http://127.0.0.1:4321";

it("answers the window secret to the server's own top page only", () => {
  expect(serverFrame({ parent: null, origin: server, url: `${server}/?ws=a` }, server)).toBe(true);
  // a subframe of it, a file's HTML in an opaque origin, another site, no server yet, no frame
  expect(serverFrame({ parent: {}, origin: server, url: `${server}/x` }, server)).toBe(false);
  expect(serverFrame({ parent: null, origin: "null", url: `${server}/api/file?path=a.html` }, server)).toBe(false);
  expect(serverFrame({ parent: null, origin: "https://evil.example", url: "https://evil.example/" }, server)).toBe(false);
  expect(serverFrame({ parent: null, origin: server, url: "https://evil.example/" }, server)).toBe(false);
  expect(serverFrame({ parent: null, origin: server, url: `${server}/` }, null)).toBe(false);
  expect(serverFrame(null, server)).toBe(false);
});

it("marks the window's requests to its own server, its WebSocket included, and nothing else", () => {
  expect(serverRequest(`${server}/api/machines`, server)).toBe(true);
  expect(serverRequest("ws://127.0.0.1:4321/ws", server)).toBe(true);
  expect(serverRequest("wss://127.0.0.1:4321/ws", "https://127.0.0.1:4321")).toBe(true);
  expect(serverRequest("ws://127.0.0.1:4322/ws", server)).toBe(false);
  expect(serverRequest("wss://127.0.0.1:4321/ws", server)).toBe(false);
  expect(serverRequest("https://evil.example/", server)).toBe(false);
  expect(serverRequest(`${server}/`, null)).toBe(false);
  expect(serverRequest("not a url", server)).toBe(false);
});
