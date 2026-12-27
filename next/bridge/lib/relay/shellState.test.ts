import { describe, expect, it } from "bun:test";
import { exportPublicKey, generateKeyPair } from "../../../../packages/mux/relay-e2ee.ts";
import { MuxProtocolError } from "../../../../packages/mux/relay-mux.ts";
import { deriveServerId } from "../../../../packages/crypto/relay-server-proof.ts";
import { encodeOffer } from "../../../../packages/mux/relay-offer.ts";
import { serverIdOfPath, serverScopePath, shellModeOf, shellServiceWorker } from "../shellMode.ts";
import { RelayAdmissionTimeoutError, RelayUnreachableError, UnsafeRelayDestinationError } from "./channel.ts";
import { AccountOpenUnsupportedError, withServer } from "../../../../packages/mux/relay-channel.ts";
import { ServerIdentityChangedError } from "./device.ts";
import { testOffer } from "./device.fixture.ts";
import { failureOf, forgedOffer, forgetsDevice, iosBrowserTab, keyMismatch, offerOf, shellEntry, openWayOf } from "./shellState.ts";

const APP = "https://app.example";

describe("the shell's entry", () => {
  it("reads the PC from the path and the offer from the fragment", () => {
    const offer = { ...testOffer(), code: "123456", name: "Desk" };
    const entry = shellEntry(encodeOffer(offer, APP));
    expect(entry).toEqual({ serverId: offer.server_id, offer, damaged: false });
  });

  it("is a saved PC's page without a fragment, and the front page at the root", () => {
    expect(shellEntry(`${APP}/s/${"12".repeat(16)}/`)).toEqual({ serverId: "12".repeat(16), offer: null, damaged: false });
    expect(shellEntry(`${APP}/`)).toEqual({ serverId: null, offer: null, damaged: false });
    expect(shellEntry(`${APP}/?pane=abc`)).toEqual({ serverId: null, offer: null, damaged: false });
  });

  it("calls a fragment that does not decode, or names another PC, damaged without throwing", () => {
    expect(shellEntry(`${APP}/s/${"12".repeat(16)}/#offer=abc`)).toEqual({ serverId: "12".repeat(16), offer: null, damaged: true });
    const other = encodeOffer(testOffer(), APP).replace(`/s/${"12".repeat(16)}/`, `/s/${"34".repeat(16)}/`);
    expect(shellEntry(other)).toMatchObject({ serverId: "34".repeat(16), offer: null, damaged: true });
    expect(shellEntry(`${APP}/s/not-an-id/#offer=abc`)).toEqual({ serverId: null, offer: null, damaged: true });
  });

  // the mark of a code its PC pins keeps its one value, and no other
  it("keeps the mark admission: 1 of an offer, and calls any other value of it damaged", () => {
    const offer = { ...testOffer(), code: "123456" };
    expect(shellEntry(encodeOffer({ ...offer, admission: 1 }, APP)).offer?.admission).toBe(1);
    expect(shellEntry(encodeOffer(offer, APP)).offer).not.toHaveProperty("admission");
    // an offer is written by hand here: encodeOffer would refuse these too
    for (const value of [2, true, "1", 0]) {
      const fragment = Buffer.from(JSON.stringify({ ...offer, admission: value })).toString("base64url");
      expect(shellEntry(`${APP}/s/${offer.server_id}/#offer=${fragment}`)).toMatchObject({ offer: null, damaged: true });
    }
  });

  it("calls an offer forged when its key is not the one its PC's id is derived from", () => {
    const own = generateKeyPair().publicKey;
    const genuine = { ...testOffer(), server_id: deriveServerId(own), server_public_key: exportPublicKey(own) };
    // Then only the PC's own key passes; another key under its id, or no key at all, is forged.
    expect(forgedOffer(genuine)).toBe(false);
    expect(forgedOffer({ ...genuine, server_public_key: exportPublicKey(generateKeyPair().publicKey) })).toBe(true);
    expect(forgedOffer({ ...genuine, server_public_key: "not-a-key" })).toBe(true);
  });

  it("names the key that is not the one the id names, and where that key came from", () => {
    const own = generateKeyPair().publicKey;
    const other = generateKeyPair().publicKey;
    const serverId = deriveServerId(own);
    const link = (key: Uint8Array) => ({ key: exportPublicKey(key), from: "link" as const });
    const saved = (key: Uint8Array) => ({ key: exportPublicKey(key), from: "saved" as const });
    expect(keyMismatch(serverId, [link(own)])).toBeNull();
    expect(keyMismatch(serverId, [saved(own), link(other)])).toEqual({ expected: serverId, received: deriveServerId(other), from: "link" });
    expect(keyMismatch(serverId, [saved(other), link(own)])).toEqual({ expected: serverId, received: deriveServerId(other), from: "saved" });
    expect(keyMismatch(serverId, [{ key: "not-a-key", from: "link" }])).toEqual({ expected: serverId, received: null, from: "link" });
  });

  it("rebuilds a saved PC's offer without a code", () => {
    const offer = { ...testOffer(), name: "Desk" };
    const device = { ...offer, device_id: "d1", private_key: {} as CryptoKey, public_spki: "spki", label: "Phone" };
    expect(offerOf(device)).toEqual({ v: 1, server_id: offer.server_id, server_public_key: offer.server_public_key, relay: offer.relay, name: "Desk" });
    const { name: _name, ...unnamed } = device;
    expect("name" in offerOf(unnamed)).toBe(false);
  });
});

describe("the screen a failure lands on", () => {
  const paired = { code: false, paired: true };
  const pairing = { code: true, paired: false };
  const mux = (code: ConstructorParameters<typeof MuxProtocolError>[0]) => new MuxProtocolError(code, code);

  it("tells the relay from the PC by who stalled: the relay before assigning, the PC before answering, the PC's admission after", () => {
    expect(failureOf(new RelayUnreachableError(null), paired)).toBe("relay-unreachable");
    expect(failureOf(new RelayUnreachableError(null, true), paired)).toBe("relay-unreachable");
    expect(failureOf(new RelayUnreachableError(1013), pairing)).toBe("relay-unreachable");
    expect(failureOf(new TypeError("Failed to fetch"), paired)).toBe("relay-unreachable");
    expect(failureOf(mux("timeout"), paired)).toBe("pc-offline");
    expect(failureOf(mux("internal_error"), paired)).toBe("pc-offline");
    expect(failureOf(new RelayAdmissionTimeoutError("welcome"), paired)).toBe("pc-unresponsive");
    expect(failureOf(new RelayAdmissionTimeoutError("auth"), pairing)).toBe("pc-unresponsive");
  });

  it("names a used code, a revoked phone and a changed identity", () => {
    expect(failureOf(mux("auth_failed"), pairing)).toBe("code-expired");
    expect(failureOf(mux("auth_failed"), { code: false, paired: false })).toBe("code-expired");
    expect(failureOf(mux("auth_failed"), paired)).toBe("revoked");
    expect(failureOf(mux("auth_revoked"), paired)).toBe("revoked");
    expect(failureOf(new ServerIdentityChangedError("12".repeat(16)), paired)).toBe("identity-changed");
    expect(failureOf(mux("auth_changed"), paired)).toBe("pc-offline");
    expect(forgetsDevice(failureOf(mux("auth_changed"), paired))).toBe(false);
  });

  it("keeps the saved key when the PC could not check its account, or must be added to it again", () => {
    for (const [code, failure] of [["account_unreachable", "account-unreachable"], ["account_readd_required", "account-readd"]]) {
      const refusal = Object.assign(new MuxProtocolError("protocol_error", "PC refused"), { code });
      expect<string>(failureOf(refusal, paired)).toBe(failure!);
      expect(forgetsDevice(failureOf(refusal, paired))).toBe(false);
    }
  });

  it("asks for an update on a protocol the two sides do not share, and calls an unsafe offer damaged", () => {
    expect(failureOf(mux("unsupported_version"), paired)).toBe("needs-update");
    expect(failureOf(mux("unsupported_extension"), pairing)).toBe("needs-update");
    expect(failureOf(new UnsafeRelayDestinationError("relay"), pairing)).toBe("bad-offer");
    expect(failureOf(mux("protocol_error"), paired)).toBe("relay-unreachable");
    // the PC's own places are taken (admissions.ts): the relay turned nobody away
    expect(failureOf(mux("resource_exhausted"), paired)).toBe("pc-full");
    expect(forgetsDevice(failureOf(mux("resource_exhausted"), paired))).toBe(false);
  });

  it("names the old side of two versions that do not fit, and neither when it is not known", () => {
    const from = (version: string) => withServer(mux("unsupported_extension"), { version, relayProtocol: 1 });
    expect(["0.5.17", "0.5.18", "0.5.19", "main"].map((version) => failureOf(from(version), paired, "0.5.18"))).toEqual(["pc-older", "needs-update", "app-older", "needs-update"]);
    // a page with no version of its own (a development build) blames neither
    expect(failureOf(from("0.5.17"), paired, "")).toBe("needs-update");
  });

  it("says a PC that takes no account sign-in is in no account only when its version could take one", () => {
    const refusal = (version?: string) => version === undefined ? new AccountOpenUnsupportedError() : withServer(new AccountOpenUnsupportedError(), { version, relayProtocol: 1 });
    expect([refusal("0.5.18"), refusal("0.5.6"), refusal()].map((error) => failureOf(error, paired, "0.5.19"))).toEqual(["not-in-account", "pc-older", "account-refused"]);
  });

  it("forgets the saved key only when the PC removed the phone", () => {
    expect(forgetsDevice("revoked")).toBe(true);
    for (const failure of ["pc-offline", "pc-unresponsive", "relay-unreachable", "needs-update", "identity-changed", "code-expired", "bad-offer"] as const) expect(forgetsDevice(failure)).toBe(false);
  });
});

describe("the iPhone browser tab", () => {
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
  const ipad = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
  it("is an iPhone or iPad that is not installed", () => {
    expect(iosBrowserTab({ userAgent: iphone, maxTouchPoints: 5, standalone: false })).toBe(true);
    expect(iosBrowserTab({ userAgent: iphone, maxTouchPoints: 5, standalone: undefined })).toBe(true);
    expect(iosBrowserTab({ userAgent: iphone, maxTouchPoints: 5, standalone: true })).toBe(false);
    expect(iosBrowserTab({ userAgent: ipad, maxTouchPoints: 5, standalone: false })).toBe(true);
    expect(iosBrowserTab({ userAgent: ipad, maxTouchPoints: 0, standalone: undefined })).toBe(false);
    expect(iosBrowserTab({ userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/120", maxTouchPoints: 5, standalone: undefined })).toBe(false);
  });

  for (const platform of ["ios", "android"]) {
    it(`does not show the home-screen hint inside the ${platform} app`, () => {
      const original = Object.getOwnPropertyDescriptor(globalThis, "Capacitor");
      Object.defineProperty(globalThis, "Capacitor", { configurable: true, value: {
        isNativePlatform: () => true, getPlatform: () => platform,
      } });
      try {
        expect(iosBrowserTab({ userAgent: iphone, maxTouchPoints: 5, standalone: undefined })).toBe(false);
        expect(iosBrowserTab({ userAgent: ipad, maxTouchPoints: 5, standalone: false })).toBe(false);
      } finally {
        if (original) Object.defineProperty(globalThis, "Capacitor", original);
        else Reflect.deleteProperty(globalThis, "Capacitor");
      }
    });
  }
});

describe("shell mode", () => {
  const document = (content: string | null) => ({ querySelector: (selector: string) => selector === 'meta[name="ovis-shell"]' && content !== null ? { getAttribute: () => content } : null });

  it("is the meta the shell build writes and nothing else", () => {
    expect(shellModeOf(document("relay"))).toBe("relay");
    expect(shellModeOf(document(null))).toBeNull();
    expect(shellModeOf(document("other"))).toBeNull();
  });

  it("knows a PC's scope, its worker and the front page", () => {
    const id = "ab".repeat(16);
    expect(serverScopePath(id)).toBe(`/s/${id}/`);
    expect(serverIdOfPath(`/s/${id}/`)).toBe(id);
    expect(serverIdOfPath(`/s/${id}`)).toBe(id);
    expect(serverIdOfPath(`/s/${id}/index.html`)).toBe(id);
    expect(serverIdOfPath("/")).toBeNull();
    expect(serverIdOfPath("/s/")).toBeNull();
    expect(serverIdOfPath(`/s/${id}x/`)).toBeNull();
    expect(serverIdOfPath(`/s/${id.toUpperCase()}/`)).toBeNull();
    expect(shellServiceWorker(`/s/${id}/`)).toEqual({ script: `/s/${id}/sw.js`, scope: `/s/${id}/` });
    expect(shellServiceWorker("/")).toBeNull();
  });
});

describe("auth_failed failure screens", () => {
  const refused = new MuxProtocolError("auth_failed", "auth_failed");
  it("keeps the code and saved-key screens for the attempts that have them", () => {
    expect(failureOf(refused, { code: true, paired: false })).toBe("code-expired");
    expect(failureOf(refused, { code: false, paired: false })).toBe("code-expired");
    expect(failureOf(refused, { code: false, paired: true })).toBe("revoked");
  });
});

// PR 16: the way an open is counted under (usageCounters.countOpenWay), decided when the PC let the attempt in
describe("openWayOf", () => {
  const signInKey = { account: "acct", sign_in_id: "s1", no: 1 } as unknown as NonNullable<Parameters<typeof openWayOf>[0]["accountOpen"]>;
  it.each([
    ["the account's key", { accountOpen: signInKey, paired: true }, "account_key"],
    ["the account's key, even on a page that paired just now", { accountOpen: signInKey, paired: true, fresh: true }, "account_key"],
    ["a pairing here that took over from a key the PC turned down", { fellBack: true as const, paired: false }, "saved_fallback"],
    ["a pairing saved here, at once", { paired: true }, "saved_pairing"],
    ["a new pairing", { paired: false }, "join"],
    ["a pairing made just now, opened again", { paired: true, fresh: true }, "join"],
  ] as const)("counts an open by %s as its way", (_case, attempt, way) => {
    expect(openWayOf(attempt)).toBe(way);
  });
});
