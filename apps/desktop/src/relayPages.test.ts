import { expect, it } from "bun:test";
import { CONTENT_SECURITY_POLICY } from "../../host/routes/static.ts";
import { desktopRelays, serverFrame, widenedHeaders, withRelays } from "./relayPages.ts";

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

const server = "http://127.0.0.1:4321";

it("admits IPC only from the server's own top page", () => {
  expect(serverFrame({ parent: null, origin: server, url: `${server}/?ws=a` }, server)).toBe(true);
  // a subframe of it, a file's HTML in an opaque origin, another site, no server yet, no frame
  expect(serverFrame({ parent: {}, origin: server, url: `${server}/x` }, server)).toBe(false);
  expect(serverFrame({ parent: null, origin: "null", url: `${server}/api/file?path=a.html` }, server)).toBe(false);
  expect(serverFrame({ parent: null, origin: "https://evil.example", url: "https://evil.example/" }, server)).toBe(false);
  expect(serverFrame({ parent: null, origin: server, url: "https://evil.example/" }, server)).toBe(false);
  expect(serverFrame({ parent: null, origin: server, url: `${server}/` }, null)).toBe(false);
  expect(serverFrame(null, server)).toBe(false);
});
