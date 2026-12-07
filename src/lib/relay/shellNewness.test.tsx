import { expect, it } from "bun:test";
import { act } from "react";
import { desktopSignedIn } from "../account/desktopSignedIn.test-helpers.ts";
import { readKeyPcs } from "../account/desktopPcs.ts";
import { exportPublicKey, generateKeyPair } from "../../../shared/relay-e2ee.ts";
import { deriveServerId } from "../../../shared/relay-server-proof.ts";
import { RELAY_PROTOCOL } from "../../../shared/relay-mux.ts";
import { getTransport, setTransport } from "../transport.ts";
import type { ShellDeviceStore } from "./device.ts";
import { pcHeld, setPcNewness } from "./newPcHere.ts";
import { createShellTestPage } from "./shell.test.tsx";
import { mountRelayShell } from "./shell.tsx";
import { RelayTransport } from "./transport.ts";

it("does not restore the old PC's hold after its app has closed", async () => {
  const previous = getTransport();
  const fixture = await desktopSignedIn("hold-owner", "fresh", () => []);
  await readKeyPcs(fixture.deps, "Test"); // Keep account registration out of the hold read.
  await fixture.store.key();
  const session = await fixture.deps.service.session();
  if (session === undefined) throw new Error("expected a signed-in fixture");
  const browser = createShellTestPage();
  browser.setVisibility("hidden");
  const pair = generateKeyPair();
  const serverId = deriveServerId(pair.publicKey);
  const signing = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const saved = {
    server_id: serverId, server_public_key: exportPublicKey(pair.publicKey), relay: "wss://relay.example",
    name: "Desk", label: "Phone", device_id: "fixture", private_key: signing.privateKey, public_spki: "fixture",
  };
  const store: ShellDeviceStore = {
    get: async () => saved, list: async () => [saved], remove: async () => {},
    removeRow: async () => false, update: async (_id, change) => change(saved),
  };
  const requested = Promise.withResolvers<void>();
  const directory = Promise.withResolvers<Response>();
  const listed = Promise.withResolvers<void>();
  const write = localStorage.setItem.bind(localStorage);
  localStorage.setItem = (key, value) => {
    write(key, value);
    if (key === "ovis-account-pcs") listed.resolve();
  };
  const tornDown = Promise.withResolvers<void>();
  const fatal = Promise.withResolvers<(error: Error) => void>();
  class Admitted extends RelayTransport {
    override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL }; }
  }
  try {
    await mountRelayShell({
      container: Object.create(null), store, accountStore: fixture.store, accountService: session.service,
      accountFetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.pathname === "/v1/pcs") { requested.resolve(); return directory.promise; }
        return Response.json({}, { status: 404 });
      },
      entryUrl: `https://app.ovis.sh/s/${serverId}/`, shellVersion: "1.0.0",
      createRoot: () => ({ render() {}, unmount() {} }),
      renderApp: () => ({ render() {}, unmount: () => tornDown.resolve() }),
      pendingPush: { get: async () => undefined, clear: async () => {} },
      open: async (offer, options) => {
        if (options?.onFatal === undefined) throw new Error("expected the app's fatal callback");
        fatal.resolve(options.onFatal);
        return new Admitted(offer);
      },
    });
    await requested.promise;
    expect(pcHeld()).toBe(true);
    (await fatal.promise)(new RangeError("session ended"));
    await tornDown.promise;
    expect(pcHeld()).toBe(false);
    await act(async () => {
      directory.resolve(Response.json({ pcs: [{
        server_id: serverId, public_key: Buffer.from(pair.publicKey).toString("hex"), relay: saved.relay,
        label: "Desk", added_at: new Date().toISOString(), last_seen_at: null,
        new_until: new Date(Date.now() + 3_600_000).toISOString(),
      }] }));
      await listed.promise;
    });
    expect(pcHeld()).toBe(false);
  } finally {
    localStorage.setItem = write;
    setPcNewness(null);
    setTransport(previous);
    browser.dispose();
  }
});
