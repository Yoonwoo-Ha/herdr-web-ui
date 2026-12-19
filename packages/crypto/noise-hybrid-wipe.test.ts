import { afterAll, afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as curves from "@noble/curves/ed25519.js";
import * as hmacModule from "@noble/hashes/hmac.js";
import * as mlKem from "@noble/post-quantum/ml-kem.js";
import * as legacyCrypto from "./vendor/paseo-e2ee/crypto.ts";

// Copied before mocking: Bun swaps a mocked module's exports in place, so these names would point at the wrappers.
const real = { curves: { ...curves }, hmac: { ...hmacModule }, kem: { ...mlKem }, legacy: { ...legacyCrypto } };
const realX = real.curves.x25519;
const realKem = real.kem.ml_kem768;

// Every secret the handshake code is handed, the same arrays it holds: each must read zero once it is done with them.
const seen = { ephemerals: [] as Uint8Array[], dh: [] as Uint8Array[], kemSecrets: [] as Uint8Array[], kemShared: [] as Uint8Array[],
  legacySecrets: [] as Uint8Array[], hmacOut: [] as Uint8Array[], hmacIn: [] as Uint8Array[] };
// What a test makes fail: a DH or KEM call or the hello's routing key, the HKDF call that mixes a DH or KEM output in, or
// the n-th HMAC from now (`hmacAt`).
const fail = { keygen: false, encapsulate: false, mixAfterDh: 0, mixAfterKem: false, armed: false, hmacAt: 0,
  routingKey: false };

const x25519 = {
  ...realX,
  utils: { ...realX.utils, randomSecretKey: () => { const key = realX.utils.randomSecretKey(); seen.ephemerals.push(key); return key; } },
  getSharedSecret: (secret: Uint8Array, pub: Uint8Array) => {
    const shared = realX.getSharedSecret(secret, pub);
    seen.dh.push(shared);
    if (fail.mixAfterDh === seen.dh.length) fail.armed = true;
    return shared;
  },
};
await mock.module("@noble/curves/ed25519.js", () => ({ ...real.curves, x25519 }));
await mock.module("@noble/post-quantum/ml-kem.js", () => ({
  ...real.kem,
  ml_kem768: {
    ...realKem,
    keygen: (seed?: Uint8Array) => {
      if (fail.keygen) throw new Error("keygen made to fail");
      const pair = realKem.keygen(seed);
      seen.kemSecrets.push(pair.secretKey);
      return pair;
    },
    encapsulate: (publicKey: Uint8Array, message?: Uint8Array) => {
      if (fail.encapsulate) throw new Error("encapsulation made to fail");
      const out = realKem.encapsulate(publicKey, message);
      seen.kemShared.push(out.sharedSecret);
      if (fail.mixAfterKem) fail.armed = true;
      return out;
    },
    decapsulate: (cipherText: Uint8Array, secretKey: Uint8Array) => {
      const shared = realKem.decapsulate(cipherText, secretKey);
      seen.kemShared.push(shared);
      if (fail.mixAfterKem) fail.armed = true;
      return shared;
    },
  },
}));
const hmac = Object.assign((...args: Parameters<typeof real.hmac.hmac>) => {
  if (fail.armed) { fail.armed = false; throw new Error("HKDF made to fail"); }
  if (fail.hmacAt > 0 && --fail.hmacAt === 0) throw new Error("HMAC made to fail");
  seen.hmacIn.push(args[2] as Uint8Array);
  const out = real.hmac.hmac(...args);
  seen.hmacOut.push(out);
  return out;
}, real.hmac.hmac);
await mock.module("@noble/hashes/hmac.js", () => ({ ...real.hmac, hmac }));
await mock.module("./vendor/paseo-e2ee/crypto.ts", () => ({
  ...real.legacy,
  generateKeyPair: () => {
    if (fail.routingKey) throw new Error("routing key made to fail");
    const pair = real.legacy.generateKeyPair();
    seen.legacySecrets.push(pair.secretKey);
    return pair;
  },
}));
const { openClientSecureChannel, openDaemonSecureChannel, exportPublicKey } = await import("./vendor/paseo-e2ee/e2ee.ts");
const { SymmetricState } = await import("./vendor/paseo-e2ee/noise/symmetric-state.ts");
type Transport = import("./vendor/paseo-e2ee/e2ee.ts").Transport;
// The test run shares one module registry: put the real modules back for every file that runs after this one.
afterAll(async () => {
  await mock.module("@noble/curves/ed25519.js", () => real.curves);
  await mock.module("@noble/post-quantum/ml-kem.js", () => real.kem);
  await mock.module("@noble/hashes/hmac.js", () => real.hmac);
  await mock.module("./vendor/paseo-e2ee/crypto.ts", () => real.legacy);
});

afterEach(() => {
  for (const list of Object.values(seen)) list.length = 0;
  Object.assign(fail, { keygen: false, encapsulate: false, mixAfterDh: 0, mixAfterKem: false, armed: false, hmacAt: 0,
    routingKey: false });
});

const zero = (bytes: Uint8Array): boolean => bytes.every((byte) => byte === 0);
/** Every secret array the handshake was handed, by kind, that does not read zero. */
const unwiped = (kinds: readonly (keyof typeof seen)[] = ["ephemerals", "dh", "kemSecrets", "kemShared", "legacySecrets"]) =>
  Object.fromEntries(kinds.map((kind) => [kind, seen[kind].filter((bytes) => !zero(bytes)).length]).filter(([, count]) => count !== 0));

/** The PC's static key pair, made apart from the recorded calls, and a copy to check it is never wiped. */
function pcKeys() {
  const secretKey = new Uint8Array(32).fill(0x33);
  return { keys: { secretKey, publicKey: realX.getPublicKey(secretKey) }, copy: secretKey.slice() };
}

/**
 * Two transports joined in memory; `toClient` may rewrite what the PC sends, `pcSend` replaces the PC's send. A close
 * from either end is heard by both, once, as a socket's is.
 */
function joined(toClient: (data: string | ArrayBuffer) => string | ArrayBuffer = (data) => data, pcSend?: () => never) {
  let closed = false;
  const close = (code = 1000, reason = ""): void => {
    if (closed) return;
    closed = true;
    client.onclose?.(code, reason);
    pc.onclose?.(code, reason);
  };
  const client: Transport = { onmessage: null, onclose: null, onerror: null,
    send: (data) => { pc.onmessage?.({ data, isBinary: typeof data !== "string" }); }, close };
  const pc: Transport = { onmessage: null, onclose: null, onerror: null,
    send: pcSend ?? ((data) => { const sent = toClient(data); client.onmessage?.({ data: sent, isBinary: typeof sent !== "string" }); }), close };
  return { client, pc };
}

const settle = (promise: Promise<unknown>): Promise<unknown> => promise.then(() => undefined, (error: unknown) => error);

/** The client's open, and whether its channel opened or closed; `throwing` makes its error and close reports throw. */
async function clientOf(transport: Transport, publicKey: Uint8Array, hybrid = true, throwing = false) {
  const done = Promise.withResolvers<"open" | "closed">();
  const report = (): void => { if (throwing) throw new Error("the report itself failed"); };
  const channel = await openClientSecureChannel(transport, { daemonPublicKeyB64: exportPublicKey(publicKey), hybrid,
    events: { onopen: () => done.resolve("open"), onclose: () => { done.resolve("closed"); report(); }, onerror: report } });
  channel.onClose(() => done.resolve("closed"));
  return { channel, ended: done.promise };
}

describe("hybrid handshake secrets are wiped on every path", () => {
  test.each([
    ["the NK message's es mix", { mixAfterDh: 1 }],
    ["the suite 2 KEM key generation", { keygen: true }],
    ["the suite 2 message's es mix", { mixAfterDh: 2 }],
  ] as const)("a throw at %s, while the client builds its offers, leaves no secret", async (_, step) => {
    Object.assign(fail, step);
    const { keys } = pcKeys();
    expect(await settle(clientOf(joined().client, keys.publicKey))).toBeInstanceOf(Error);
    expect(seen.ephemerals.length).toBeGreaterThan(0);
    expect(unwiped()).toEqual({});
  });

  test("a throw at the routing key, after both offers were written, leaves no secret", async () => {
    fail.routingKey = true;
    const { keys } = pcKeys();
    expect(await settle(clientOf(joined().client, keys.publicKey))).toBeInstanceOf(Error);
    expect([seen.ephemerals.length, seen.kemSecrets.length, seen.legacySecrets.length]).toEqual([2, 1, 0]);
    expect(unwiped()).toEqual({});
  });

  test("a throw while the hello is encoded leaves no secret", async () => {
    const stringify = JSON.stringify;
    const encode = spyOn(JSON, "stringify").mockImplementation(((value: unknown, ...rest: [never?, never?]) => {
      if ((value as { type?: unknown } | null)?.type === "e2ee_hello") throw new Error("encoding made to fail");
      return stringify(value, ...rest);
    }) as typeof JSON.stringify);
    try {
      const { keys } = pcKeys();
      expect(await settle(clientOf(joined().client, keys.publicKey))).toBeInstanceOf(Error);
    } finally { encode.mockRestore(); }
    expect([seen.ephemerals.length, seen.kemSecrets.length, seen.legacySecrets.length]).toEqual([2, 1, 1]);
    expect(unwiped()).toEqual({});
  });

  test("a client refusing a legacy-only ready wipes both handshakes and the routing secret", async () => {
    const { keys } = pcKeys();
    const { client, pc } = joined((data) => typeof data === "string" ? JSON.stringify({ type: "e2ee_ready" }) : data);
    void settle(openDaemonSecureChannel(pc, { daemonKeyPair: keys }));
    const { ended } = await clientOf(client, keys.publicKey);
    expect(await ended).toBe("closed");
    expect(seen.legacySecrets).toHaveLength(1);
    expect(unwiped(["legacySecrets", "kemSecrets"])).toEqual({});
    expect(seen.ephemerals.slice(0, 2).every(zero)).toBe(true);
  });

  test.each([
    ["a refused ready", (data: string | ArrayBuffer) => typeof data === "string" ? data.replace('"suite":2', '"suite":3') : data],
    ["a carrier that closes before the ready", undefined],
  ] as const)("a client whose error and close reports throw still wipes both handshakes on %s", async (_, edit) => {
    const { keys } = pcKeys();
    if (edit) {
      const { client, pc } = joined(edit);
      void settle(openDaemonSecureChannel(pc, { daemonKeyPair: keys, hybrid: true }));
      await settle(clientOf(client, keys.publicKey, true, true));
    } else {
      const { client } = joined();
      client.send = () => {};
      await clientOf(client, keys.publicKey, true, true);
      expect(() => client.close(1006, "gone")).toThrow();
    }
    expect(seen.ephemerals.slice(0, 2).every(zero)).toBe(true);
    expect(unwiped(["kemSecrets", "legacySecrets"])).toEqual({});
  });

  test("a PC that answers suite 1 leaves the client nothing of suite 2, nor the routing secret, and keeps its static key", async () => {
    const { keys, copy } = pcKeys();
    const { client, pc } = joined();
    const daemon = openDaemonSecureChannel(pc, { daemonKeyPair: keys });
    const { channel, ended } = await clientOf(client, keys.publicKey);
    expect(await ended).toBe("open");
    expect(channel.suite()).toBe(1);
    await daemon;
    expect(seen.kemSecrets).toHaveLength(1);
    expect(seen.legacySecrets).toHaveLength(1);
    expect(unwiped(["kemSecrets", "dh", "legacySecrets"])).toEqual({});
    // all three ephemerals, the client's suite 2 one among them, wiped with the state that was not chosen
    expect(seen.ephemerals).toHaveLength(3);
    expect(seen.ephemerals.filter(zero)).toHaveLength(3);
    expect(keys.secretKey).toEqual(copy);
  });

  test.each([
    ["a ready naming a suite it did not offer", (data: string | ArrayBuffer) => typeof data === "string" ? data.replace('"suite":2', '"suite":3') : data],
    ["a ready whose KEM ciphertext was changed", (data: string | ArrayBuffer) => {
      if (typeof data !== "string") return data;
      const ready = JSON.parse(data) as { ovis: { m2: string } };
      const m2 = Uint8Array.from(Buffer.from(ready.ovis.m2, "base64"));
      m2[40]! ^= 1;
      return JSON.stringify({ ...ready, ovis: { ...ready.ovis, m2: Buffer.from(m2).toString("base64") } });
    }],
  ] as const)("a client refusing %s wipes both handshakes", async (_, edit) => {
    const { keys, copy } = pcKeys();
    const { client, pc } = joined(edit);
    void settle(openDaemonSecureChannel(pc, { daemonKeyPair: keys, hybrid: true }));
    const { ended } = await clientOf(client, keys.publicKey);
    expect(await ended).toBe("closed");
    expect(unwiped(["kemSecrets", "legacySecrets", "dh"])).toEqual({});
    expect(seen.ephemerals.slice(0, 2).every(zero)).toBe(true);
    expect(keys.secretKey).toEqual(copy);
  });

  test("a client closed before any ready wipes both handshakes", async () => {
    const { keys } = pcKeys();
    const { channel } = await clientOf({ onmessage: null, onclose: null, onerror: null, send: () => {}, close: () => {} }, keys.publicKey);
    channel.close();
    expect(seen.ephemerals).toHaveLength(2);
    expect(unwiped()).toEqual({});
  });

  test("a client closed before any ready wipes both handshakes even when its transport's close throws", async () => {
    const { keys } = pcKeys();
    const { channel } = await clientOf({ onmessage: null, onclose: null, onerror: null, send: () => {}, close: () => { throw new Error("close failed"); } }, keys.publicKey);
    expect(() => channel.close()).toThrow("close failed");
    expect(seen.ephemerals).toHaveLength(2);
    expect(unwiped()).toEqual({});
  });

  test("the PC wipes the KEM output when mixing it in throws, and keeps its static key", async () => {
    const { keys, copy } = pcKeys();
    // the PC encapsulates before the client decapsulates anything: the armed failure is the PC's mix
    fail.mixAfterKem = true;
    const { client, pc } = joined();
    const daemon = settle(openDaemonSecureChannel(pc, { daemonKeyPair: keys, hybrid: true }));
    await clientOf(client, keys.publicKey);
    expect(await daemon).toBeInstanceOf(Error);
    expect(seen.kemShared).toHaveLength(1);
    expect(unwiped(["kemShared", "dh"])).toEqual({});
    expect(zero(seen.ephemerals[2]!)).toBe(true);
    expect(keys.secretKey).toEqual(copy);
  });

  test("the client wipes the KEM output and its KEM secret when mixing the output in throws", async () => {
    const { keys } = pcKeys();
    const { client, pc } = joined((data) => { fail.mixAfterKem = true; return data; });
    void settle(openDaemonSecureChannel(pc, { daemonKeyPair: keys, hybrid: true }));
    const { ended } = await clientOf(client, keys.publicKey);
    expect(await ended).toBe("closed");
    expect(seen.kemShared.length).toBeGreaterThanOrEqual(1);
    expect(unwiped(["kemShared", "kemSecrets"])).toEqual({});
  });

  test("a PC whose classical ready cannot be sent wipes its handshake and keeps its static key", async () => {
    const { keys, copy } = pcKeys();
    const { client, pc } = joined(undefined, () => { throw new Error("carrier gone"); });
    const daemon = settle(openDaemonSecureChannel(pc, { daemonKeyPair: keys }));
    await clientOf(client, keys.publicKey, false);
    expect(await daemon).toBeInstanceOf(Error);
    // the client's ephemeral and the PC's: the PC's is wiped although no keys were split
    expect(seen.ephemerals).toHaveLength(2);
    expect(zero(seen.ephemerals[1]!)).toBe(true);
    expect(keys.secretKey).toEqual(copy);
  });

  test.each([[2, 1], [3, 2]] as const)("a throw at the HKDF's HMAC number %i wipes the temporary key and every output made before it", (at, made) => {
    const state = new SymmetricState("Noise_NK_25519_ChaChaPoly_SHA256");
    fail.hmacAt = at;
    expect(() => state.mixKey(new Uint8Array(32).fill(7))).toThrow("HMAC made to fail");
    expect(seen.hmacOut).toHaveLength(made);
    expect(seen.hmacOut.every(zero)).toBe(true);
  });

  test("the HKDF wipes its temporary key and the scratch copy it hashes, and hands out its two outputs", () => {
    const state = new SymmetricState("Noise_NK_25519_ChaChaPoly_SHA256");
    state.mixKey(new Uint8Array(32).fill(7));
    expect(seen.hmacOut).toHaveLength(3);
    expect([zero(seen.hmacOut[0]!), zero(seen.hmacIn[2]!)]).toEqual([true, true]);
    expect(zero((state as unknown as { ck: Uint8Array }).ck)).toBe(false);
  });

  test("mixKey wipes the chaining key it replaces", () => {
    const state = new SymmetricState("Noise_NK_25519_ChaChaPoly_SHA256");
    const before = (state as unknown as { ck: Uint8Array }).ck;
    state.mixKey(new Uint8Array(32).fill(7));
    expect(zero(before)).toBe(true);
    expect(zero((state as unknown as { ck: Uint8Array }).ck)).toBe(false);
  });
});
