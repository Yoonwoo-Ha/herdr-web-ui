import { expect, it } from "bun:test";
import { openRelayChannel, openRelayChannelWithFallback, orderDirectRoutes, RelayPcOfflineError, RelayUnreachableError, type RelayChannel, type RelayChannelOptions } from "./relay-channel.ts";
import { exportPublicKey, generateKeyPair, helloDigest, importPublicKey, openDaemonSecureChannel } from "./relay-e2ee.ts";
import { toBase64Url } from "../crypto/base64url.ts";
import { deriveServerId } from "../crypto/relay-server-proof.ts";
import { GLOBAL_RELAY, SEOUL_RELAY } from "../protocol/relay-regions.ts";
import { getDevice } from "./relay-device.ts";
import type { RelayDevice } from "./relay-device.ts";
import { ACCOUNT_FEATURE, ACCOUNT_OPENS_ALL_FEATURE, decodeFrame, E2EE_REKEY, E2EE_RESUME, E2EE_SUITE, encodeFrame, FrameType, KEY_PROOF_FEATURE, LIMITS_V1, MuxProtocolError, RELAY_PROTOCOL } from "./relay-mux.ts";
import { KEY_APPROVAL_CAUSES, pairChallenge, pairFingerprint, verifyPairProof } from "../protocol/pair-fingerprint.ts";
import type { RelayOffer } from "./relay-offer.ts";
import { memoryDeviceStore, relayCarrier, within } from "./relay-carrier.test-helpers.ts";

const lan = "ws://192.168.1.20:7319";
const lan2 = "ws://10.0.0.5:7319";
const tailnet = "ws://100.101.102.103:7319";

it.each([
  ["same-network addresses before Tailscale ones, whatever order the PC named them in", [tailnet, lan, lan2], undefined, [lan, lan2, tailnet]],
  ["the carrier that worked last first among its kind", [lan, lan2, tailnet], lan2, [lan2, lan, tailnet]],
  ["a Tailscale carrier that worked last still after the same network's", [lan, tailnet], tailnet, [lan, tailnet]],
] as const)("orders direct routes: %s", (_name, carriers, worked, expected) => {
  expect(orderDirectRoutes(carriers, worked)).toEqual([...expected]);
});

it("discovers Ovis relays in both directions on unreachable or PC offline, and never trades a self-hosted relay", async () => {
  const key = generateKeyPair().publicKey;
  const server_public_key = exportPublicKey(key);
  const server_id = deriveServerId(importPublicKey(server_public_key));
  const fakeChannel = { close() {} } as unknown as RelayChannel;

  // Regional -> Global fallback on RelayPcOfflineError
  const triedRegional: string[] = [];
  const leaveChecks: boolean[] = [];
  const regionalOpened = await openRelayChannelWithFallback<Pick<RelayChannelOptions, "carrier" | "leavePcOffline">>(
    { v: 1, server_id, server_public_key, relay: SEOUL_RELAY },
    {},
    async (offer, options) => {
      const target = options.carrier ?? offer.relay;
      triedRegional.push(target);
      leaveChecks.push(options.leavePcOffline?.() ?? false);
      if (target === SEOUL_RELAY) throw new RelayPcOfflineError();
      return fakeChannel;
    },
  );
  expect(triedRegional).toEqual([SEOUL_RELAY, GLOBAL_RELAY]);
  expect(leaveChecks).toEqual([true, false]);
  expect(regionalOpened).toEqual({ channel: fakeChannel, relay: GLOBAL_RELAY, candidates: [SEOUL_RELAY, GLOBAL_RELAY], missed: SEOUL_RELAY });

  // Regional -> Global fallback on RelayUnreachableError
  const triedUnreachable: string[] = [];
  const unreachableOpened = await openRelayChannelWithFallback<Pick<RelayChannelOptions, "carrier" | "leavePcOffline">>(
    { v: 1, server_id, server_public_key, relay: SEOUL_RELAY },
    {},
    async (offer, options) => {
      const target = options.carrier ?? offer.relay;
      triedUnreachable.push(target);
      if (target === SEOUL_RELAY) throw new RelayUnreachableError(1006);
      return fakeChannel;
    },
  );
  expect(triedUnreachable).toEqual([SEOUL_RELAY, GLOBAL_RELAY]);
  expect(unreachableOpened.relay).toBe(GLOBAL_RELAY);
  expect(unreachableOpened.missed).toBe(SEOUL_RELAY);

  // Global -> Regional fallback on RelayPcOfflineError (e.g. saved global pairing after PC moves to regional)
  const triedGlobal: string[] = [];
  const globalOpened = await openRelayChannelWithFallback<Pick<RelayChannelOptions, "carrier" | "leavePcOffline">>(
    { v: 1, server_id, server_public_key, relay: GLOBAL_RELAY },
    {},
    async (offer, options) => {
      const target = options.carrier ?? offer.relay;
      triedGlobal.push(target);
      if (target === GLOBAL_RELAY) throw new RelayPcOfflineError();
      return fakeChannel;
    },
  );
  expect(triedGlobal).toEqual([GLOBAL_RELAY, SEOUL_RELAY]);
  expect(globalOpened).toEqual({ channel: fakeChannel, relay: SEOUL_RELAY, candidates: [GLOBAL_RELAY, SEOUL_RELAY], missed: GLOBAL_RELAY });

  // Self-hosted relay has no fallback
  const triedSelf: string[] = [];
  await expect(openRelayChannelWithFallback<Pick<RelayChannelOptions, "carrier" | "leavePcOffline">>(
    { v: 1, server_id, server_public_key, relay: "wss://self-hosted.example" },
    {},
    async (offer, options) => {
      triedSelf.push(options.carrier ?? offer.relay);
      throw new RelayUnreachableError(1006);
    },
  )).rejects.toThrow(RelayUnreachableError);
  expect(triedSelf).toEqual(["wss://self-hosted.example"]);
});

it("completes saved-device and account authentication against a v0.5.17 host sending a provisional WELCOME before HELLO", async () => {
  const keys = generateKeyPair();
  const server_public_key = exportPublicKey(keys.publicKey);
  const server_id = deriveServerId(importPublicKey(server_public_key));
  const base: RelayOffer = { v: 1, server_id, server_public_key, relay: GLOBAL_RELAY };
  const nonce = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));

  const runHandshake = async (options: { accountOpensAll: boolean; carrier?: string; tamperNonce?: boolean; duplicateProvisional?: boolean }) => {
    const store = memoryDeviceStore();
    const paired: RelayDevice = { ...await getDevice(base, store), device_id: "ab".repeat(8) };
    await store.update(server_id, () => paired);
    const carrier = relayCarrier();
    const seen: FrameType[] = [];
    const daemon = openDaemonSecureChannel(carrier.pc, {
      daemonKeyPair: keys,
      events: {
        onopen: () => {
          void daemon.then((ch) => {
            const prov = encodeFrame({
              type: FrameType.WELCOME, flags: 0, stream_id: 0,
              payload: { protocol: "ovis-mux", version: 1, features: [], limits: LIMITS_V1, nonce, server_version: "0.5.17", relay_protocol: RELAY_PROTOCOL, min_supported_client: "0.5.0", provisional: true },
            });
            void ch.send(prov.slice().buffer);
            if (options.duplicateProvisional) void ch.send(prov.slice().buffer);
          });
        },
        onmessage: (data) => {
          if (typeof data === "string") return;
          const frame = decodeFrame(new Uint8Array(data));
          seen.push(frame.type);
          void daemon.then((ch) => {
            if (frame.type === FrameType.HELLO) {
              const selected = [
                E2EE_REKEY,
                E2EE_SUITE,
                ACCOUNT_FEATURE,
                ...(frame.payload.features.includes(E2EE_RESUME) ? [E2EE_RESUME] : []),
                ...(frame.payload.features.includes(ACCOUNT_OPENS_ALL_FEATURE) ? [ACCOUNT_OPENS_ALL_FEATURE] : []),
              ];
              ch.enableRekey(64);
              const digest = helloDigest(ch);
              const finalWelcome = encodeFrame({
                type: FrameType.WELCOME, flags: 0, stream_id: 0,
                payload: {
                  protocol: "ovis-mux", version: 1, features: selected, limits: LIMITS_V1,
                  nonce: options.tamperNonce ? toBase64Url(crypto.getRandomValues(new Uint8Array(32))) : nonce,
                  server_version: "0.5.17", relay_protocol: RELAY_PROTOCOL, min_supported_client: "0.5.0",
                  rekey_every: 64, ...(digest === undefined ? {} : { hello_sha256: digest }), resume_window_ms: 60_000,
                },
              });
              void ch.send(finalWelcome.slice().buffer);
            } else if (frame.type === FrameType.AUTH) {
              const ok = encodeFrame({
                type: FrameType.AUTH_OK, flags: 0, stream_id: 0,
                payload: { session_id: "12".repeat(16), device_id: paired.device_id!, role: "drive" },
              });
              void ch.send(ok.slice().buffer);
            }
          });
        },
      },
    });
    const opening = openRelayChannel(base, {
      store, socket: () => carrier.socket, resumable: true,
      accountOpensAll: options.accountOpensAll,
      ...(options.carrier === undefined ? {} : { carrier: options.carrier }),
    });
    return { opening, store, seen, close: () => carrier.close() };
  };

  // Saved-device AUTH + fallback Ovis relay persistence + E2EE_RESUME + E2EE_REKEY
  const saved = await runHandshake({ accountOpensAll: false, carrier: SEOUL_RELAY });
  try {
    const channel = await within(saved.opening, "v0.5.17 saved-device auth");
    expect(channel.server.version).toBe("0.5.17");
    expect(channel.server.features).toContain(E2EE_REKEY);
    expect(channel.server.features).toContain(E2EE_RESUME);
    expect(channel.resumable).toBe(true);
    expect(channel.device.relay).toBe(SEOUL_RELAY);
    expect((await saved.store.get(server_id))?.relay).toBe(SEOUL_RELAY);
    channel.close();
  } finally { saved.close(); }

  // Account AUTH waits for final negotiated WELCOME before sending AUTH
  const account = await runHandshake({ accountOpensAll: true });
  try {
    const channel = await within(account.opening, "v0.5.17 account auth");
    expect(account.seen.filter((type) => type !== FrameType.RECEIVED)).toEqual([FrameType.HELLO, FrameType.AUTH]);
    expect(channel.server.features).toContain(ACCOUNT_OPENS_ALL_FEATURE);
    expect(channel.resumable).toBe(true);
    channel.close();
  } finally { account.close(); }

  // Final WELCOME changing nonce is rejected as protocol_error
  const tampered = await runHandshake({ accountOpensAll: false, tamperNonce: true });
  try {
    await expect(within(tampered.opening, "tampered nonce")).rejects.toThrow(MuxProtocolError);
  } finally { tampered.close(); }

  // Duplicate provisional WELCOME during account auth is rejected as protocol_error
  const dup = await runHandshake({ accountOpensAll: true, duplicateProvisional: true });
  try {
    await expect(within(dup.opening, "duplicate provisional")).rejects.toThrow(MuxProtocolError);
  } finally { dup.close(); }
});

it("redeems ordinary QR offers from account-bound v0.5.17 Linux hosts requiring key-proof-1", async () => {
  const keys = generateKeyPair();
  const server_id = "ab".repeat(16);
  const qrOffer: RelayOffer = { v: 1, server_id, server_public_key: exportPublicKey(keys.publicKey), relay: GLOBAL_RELAY, code: "123456" };

  const runQr = async (outcome: "approve" | "decline" | "expire") => {
    const store = memoryDeviceStore();
    const carrier = relayCarrier();
    const challenge = pairChallenge();
    const fingerprints: string[] = [];
    let offeredKeyProof = false;
    let proofVerified = false;
    let pairedPublicKey = "";
    const nonce = toBase64Url(new Uint8Array(32).fill(7));
    const daemon = openDaemonSecureChannel(carrier.pc, {
      daemonKeyPair: keys,
      events: {
        onopen: () => {
          void daemon.then((ch) => {
            // Send v0.5.17 provisional WELCOME immediately after Noise handshake completes
            const provisional = encodeFrame({
              type: FrameType.WELCOME, flags: 0, stream_id: 0,
              payload: {
                protocol: "ovis-mux", version: 1, features: [], limits: LIMITS_V1,
                nonce, server_version: "0.5.17", relay_protocol: RELAY_PROTOCOL,
                min_supported_client: "0.1.0", provisional: true,
              },
            });
            void ch.send(provisional.slice().buffer);
          });
        },
        onmessage: (data) => {
          if (typeof data === "string") return;
          const frame = decodeFrame(new Uint8Array(data));
          void daemon.then((ch) => {
            if (frame.type === FrameType.HELLO) {
              offeredKeyProof = frame.payload.features.includes(KEY_PROOF_FEATURE);
              const digest = helloDigest(ch);
              const finalWelcome = encodeFrame({
                type: FrameType.WELCOME, flags: 0, stream_id: 0,
                payload: {
                  protocol: "ovis-mux", version: 1,
                  features: [KEY_PROOF_FEATURE, E2EE_SUITE],
                  limits: LIMITS_V1, nonce, server_version: "0.5.17",
                  relay_protocol: RELAY_PROTOCOL, min_supported_client: "0.1.0",
                  ...(digest === undefined ? {} : { hello_sha256: digest }),
                },
              });
              void ch.send(finalWelcome.slice().buffer);
            } else if (frame.type === FrameType.PAIR) {
              pairedPublicKey = frame.payload.public_key;
              if (!offeredKeyProof) {
                void ch.send(encodeFrame({ type: FrameType.SESSION_ERROR, flags: 0, stream_id: 0, payload: { code: "unsupported_version", message: "key-proof-1 required" } }).slice().buffer);
                return;
              }
              void ch.send(encodeFrame({ type: FrameType.KEY_CHALLENGE, flags: 0, stream_id: 0, payload: { challenge } }).slice().buffer);
            } else if (frame.type === FrameType.KEY_PROVE) {
              void verifyPairProof(server_id, challenge, pairedPublicKey, frame.payload.signature).then((valid) => {
                proofVerified = valid;
                if (!valid) {
                  void ch.send(encodeFrame({ type: FrameType.SESSION_ERROR, flags: 0, stream_id: 0, payload: { code: "auth_failed", message: "bad proof" } }).slice().buffer);
                  return;
                }
                void ch.send(encodeFrame({ type: FrameType.KEY_PENDING, flags: 0, stream_id: 0, payload: {} }).slice().buffer);
                if (outcome === "approve") {
                  void ch.send(encodeFrame({ type: FrameType.AUTH_OK, flags: 0, stream_id: 0, payload: { session_id: "34".repeat(16), device_id: "56".repeat(8), role: "drive" } }).slice().buffer);
                } else {
                  const message = outcome === "decline" ? KEY_APPROVAL_CAUSES.declined : KEY_APPROVAL_CAUSES.expired;
                  void ch.send(encodeFrame({ type: FrameType.SESSION_ERROR, flags: 0, stream_id: 0, payload: { code: "auth_failed", message } }).slice().buffer);
                }
              });
            }
          });
        },
      },
    });

    const opening = openRelayChannel(qrOffer, {
      store, socket: () => carrier.socket,
      keyProof: (fp) => { fingerprints.push(fp); },
    });
    return { opening, challenge, fingerprints, get offeredKeyProof() { return offeredKeyProof; }, get proofVerified() { return proofVerified; }, get pairedPublicKey() { return pairedPublicKey; }, close: () => carrier.close() };
  };

  const approved = await runQr("approve");
  try {
    const channel = await within(approved.opening, "v0.5.17 QR key-proof approval");
    expect(approved.offeredKeyProof).toBe(true);
    expect(approved.proofVerified).toBe(true);
    expect(approved.fingerprints).toEqual([await pairFingerprint(server_id, approved.challenge, approved.pairedPublicKey)]);
    expect(channel.device.device_id).toBe("56".repeat(8));
    channel.close();
  } finally { approved.close(); }

  const declined = await runQr("decline");
  try {
    const err = await within(declined.opening.then(() => null, (e: unknown) => e), "v0.5.17 QR key-proof decline");
    expect(err).toBeInstanceOf(MuxProtocolError);
    expect((err as MuxProtocolError).code).toBe("auth_failed");
    expect((err as MuxProtocolError).message).toBe(KEY_APPROVAL_CAUSES.declined);
    expect(declined.fingerprints).toHaveLength(1);
  } finally { declined.close(); }

  const expired = await runQr("expire");
  try {
    const err = await within(expired.opening.then(() => null, (e: unknown) => e), "v0.5.17 QR key-proof expire");
    expect(err).toBeInstanceOf(MuxProtocolError);
    expect((err as MuxProtocolError).code).toBe("auth_failed");
    expect((err as MuxProtocolError).message).toBe(KEY_APPROVAL_CAUSES.expired);
  } finally { expired.close(); }
});

it.each([
  { kind: "QR", code: "123456" as string | undefined, fallbackFailure: "offline" as const, fallbackLeave: true },
  { kind: "QR", code: "123456" as string | undefined, fallbackFailure: "unreachable" as const, fallbackLeave: true },
  { kind: "saved/account", code: undefined, fallbackFailure: "unreachable" as const, fallbackLeave: false },
])("rechecks the advertised $kind relay once when fallback reports $fallbackFailure (startup race)", async ({ code, fallbackFailure, fallbackLeave }) => {
  const keys = generateKeyPair();
  const offer: RelayOffer = { v: 1, server_id: "ef".repeat(16), server_public_key: exportPublicKey(keys.publicKey), relay: GLOBAL_RELAY, ...(code === undefined ? {} : { code }) };
  const calls: Array<{ relay: string; leaveOffline: boolean }> = [];
  const fakeChannel = { close: () => {} } as unknown as RelayChannel;
  const result = await openRelayChannelWithFallback<RelayChannelOptions>(offer, { store: memoryDeviceStore() }, async (candidate, options) => {
    const leaveOffline = options.leavePcOffline?.() === true;
    calls.push({ relay: options.carrier ?? candidate.relay, leaveOffline });
    if (calls.length === 1) throw new RelayPcOfflineError();
    if (calls.length === 2) throw fallbackFailure === "offline" ? new RelayPcOfflineError() : new RelayUnreachableError(null);
    return fakeChannel;
  }, GLOBAL_RELAY);
  expect(result).toMatchObject({ channel: fakeChannel, relay: GLOBAL_RELAY });
  expect(calls).toEqual([
    { relay: GLOBAL_RELAY, leaveOffline: true },
    { relay: SEOUL_RELAY, leaveOffline: fallbackLeave },
    { relay: GLOBAL_RELAY, leaveOffline: false },
  ]);
});

// relay-mux.ts refuses a HELLO with more than 16 feature names, or one requiring a feature it does not offer:
// no set of options may make this client send either, or refuse its own HELLO
it("offers at most 16 features in HELLO with every combination of options", async () => {
  const keys = generateKeyPair();
  const base: RelayOffer = { v: 1, server_id: "cd".repeat(16), server_public_key: exportPublicKey(keys.publicKey), relay: "wss://relay.example" };
  const paired: RelayDevice = { ...await getDevice(base, memoryDeviceStore()), device_id: "ab".repeat(8) };
  const options = ["code", "paired", "accountOpensAll", "resumable", "offerDirect", "offerTailnet"] as const;
  const wrong: string[] = [];
  for (let set = 0; set < 1 << options.length; set++) {
    const on = (option: typeof options[number]): boolean => (set & 1 << options.indexOf(option)) !== 0;
    const named = options.filter(on).join(", ") || "no option";
    const store = memoryDeviceStore();
    if (on("paired")) await store.update(base.server_id, () => paired);
    const carrier = relayCarrier();
    const hello = Promise.withResolvers<readonly string[]>();
    void openDaemonSecureChannel(carrier.pc, { daemonKeyPair: keys, events: { onmessage: (data) => {
      if (typeof data === "string") return;
      try {
        const frame = decodeFrame(new Uint8Array(data));
        if (frame.type === FrameType.HELLO) hello.resolve(frame.payload.features);
      } catch (error) { hello.reject(error); }
    } } }).catch(() => {});
    const opening = openRelayChannel(on("code") ? { ...base, code: "123456" } : base, {
      store, socket: () => carrier.socket,
      accountOpensAll: on("accountOpensAll"), resumable: on("resumable"),
      offerDirect: on("offerDirect"), offerTailnet: on("offerTailnet"),
    });
    const ended = opening.then(() => { throw new Error(`Opened with ${named} and no PC behind the carrier`); }, (error: unknown) => error);
    let sent: readonly string[] | undefined;
    let end: unknown;
    try {
      const first = await within(Promise.race([hello.promise, ended.then((error) => ({ error }))]), `HELLO with ${named}`);
      if (Array.isArray(first)) sent = first;
    } finally {
      carrier.close();
      end = await within(ended, `the channel's end with ${named}`);
    }
    if (sent === undefined) wrong.push(`${named}: no HELLO, ended with ${String(end)}`);
    else if (sent.length > 16) wrong.push(`${named}: ${sent.length} features`);
  }
  expect(wrong).toEqual([]);
}, 30_000);
