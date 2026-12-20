import { afterEach, expect, it } from "bun:test";
import { join } from "node:path";
import { memoryDeviceStore, pingOverWs, relayCarrier, relayPc, runCleanups } from "../../../packages/mux/relay-carrier.test-helpers.ts";
import { openRelayChannel } from "../../../packages/mux/relay-channel.ts";
import type { RelayChannel, RelayChannelOptions } from "../../../packages/mux/relay-channel.ts";
import { exportPublicKey, generateKeyPair, openDaemonCarrier, openDaemonSecureChannel } from "../../../packages/mux/relay-e2ee.ts";
import type { SecureChannel } from "../../../packages/mux/relay-e2ee.ts";
import { nextResumeStep } from "../../../packages/mux/relay-resume.ts";
import type { SuspensionUse } from "../../../packages/mux/relay-resume.ts";
import { decodeFrame, FrameType } from "../../../packages/mux/relay-mux.ts";
import type { RelayOffer } from "../../../packages/mux/relay-offer.ts";
import { RELAY_COMPAT_TAGS, tagTree } from "../../../scripts/tag-tree.ts";
import { ResumeTable } from "./resume.ts";
import { RelaySession } from "./session.ts";
import { bounded, relayFixture, TestClock } from "./test-helpers.ts";

/** What these tests use of a tag's shared/relay-channel.ts: its client, as an app of that release opens a PC. */
interface TagClient {
  openRelayChannel(offer: RelayOffer, options: Pick<RelayChannelOptions, "store" | "socket">): Promise<Pick<RelayChannel, "mux" | "close">>;
}

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(() => runCleanups(cleanups));

/** The payload keys of a WELCOME this PC sent, to see that an old app is sent none of the newer ones. */
function welcomeKeys(data: string | ArrayBuffer): string[][] {
  if (typeof data === "string") return [];
  const frame = decodeFrame(new Uint8Array(data));
  return frame.type === FrameType.WELCOME ? [Object.keys(frame.payload)] : [];
}

function features(data: string | ArrayBuffer, type: typeof FrameType.HELLO | typeof FrameType.WELCOME): string[][] {
  if (typeof data === "string") return [];
  const frame = decodeFrame(new Uint8Array(data));
  return (frame.type === FrameType.HELLO || frame.type === FrameType.WELCOME) && frame.type === type ? [[...frame.payload.features]] : [];
}

for (const [tag, commit] of RELAY_COMPAT_TAGS) {
  it(`an app from ${tag} pairs, signs in and echoes on a WS stream through this PC, on the classical protected handshake`, async () => {
    const tree = await tagTree(tag, commit, ["shared/relay-channel.ts"]);
    cleanups.push(() => tree.remove());
    const client: TagClient = await import(join(tree.root, "shared/relay-channel.ts"));
    const fixture = relayFixture();
    cleanups.push(() => fixture.close());
    const services = fixture.app.context.services;
    const keys = generateKeyPair();
    const offer: RelayOffer = { v: 1, server_id: "cd".repeat(16), server_public_key: exportPublicKey(keys.publicKey), relay: "wss://relay.example" };
    const store = memoryDeviceStore();
    const resumes = new ResumeTable({ clock: new TestClock() });

    const connect = async (through: RelayOffer) => {
      const carrier = relayCarrier();
      cleanups.push(() => carrier.close());
      const offered: string[][] = [];
      const selected: string[][] = [];
      const sentKeys: string[][] = [];
      // this PC with everything on, suite 2 and resume among it, as a PC of this release has: an app that never offered
      // suite 2 is never answered with it, and an old app still gets none of resume
      let resumeKey: Uint8Array | undefined;
      const pc = relayPc((deliver) => openDaemonSecureChannel(carrier.pc, {
        daemonKeyPair: keys, suites: () => [2, 1], onResumeKey: (key) => { resumeKey = key; },
        events: { onmessage: (data) => { offered.push(...features(data, FrameType.HELLO)); deliver(data); } },
      }), (channel) => {
        const send = channel.send.bind(channel);
        channel.send = (data) => { selected.push(...features(data, FrameType.WELCOME)); sentKeys.push(...welcomeKeys(data)); return send(data); };
        return new RelaySession({
          channel, services, port: fixture.app.port, serverId: through.server_id, serverVersion: "0.5.17", minSupportedClient: "0.4.20",
          routingOverhead: 0, maxWireMessageBytes: 64 * 1024, websocket: services.core.socketHandlers,
          resumeTable: resumes, ...resumeKey ? { resumeKey } : {},
        });
      });
      // both ends at once, so a PC that fails is seen while the app still waits for admission
      const [channel, { channel: secure }] = await bounded(Promise.all([client.openRelayChannel(through, { store, socket: () => carrier.socket }), pc]),
        10_000, `${tag}'s admission and the PC's channel`);
      cleanups.push(() => channel.close());
      expect(offered).toHaveLength(1);
      // The PC sends a single negotiated WELCOME, selecting only features offered by the old app.
      expect(selected).toHaveLength(1);
      expect(selected.flat().filter((name) => !offered[0]!.includes(name))).toEqual([]);
      // nor any WELCOME key that only a feature it did not offer brings: no rekey interval, no strip check, no record
      expect(sentKeys.flat().filter((key) => ["rekey_every", "hello_sha256", "suite_record", "resume_window_ms"].includes(key))).toEqual([]);
      // the classical hello and ready; protected mode, with no legacy box (Q6)
      expect(carrier.hello).toMatchObject({ type: "e2ee_hello", protected: { v: 1 } });
      expect(carrier.hello).not.toHaveProperty("ovis");
      expect(carrier.ready).toMatchObject({ type: "e2ee_ready", protected: { v: 1 } });
      expect(carrier.ready).not.toHaveProperty("ovis");
      expect(secure.securityMode()).toBe("protected");
      return channel;
    };

    const paired = await connect({ ...offer, code: services.devices.startPairing().code });
    paired.close();
    const signedIn = await connect(offer);
    expect(await pingOverWs(signedIn.mux, (promise, what) => bounded(promise, 10_000, what))).toEqual({ type: "pong", id: 7 });
    // the stream opened, and still the session holds no place in the resume table
    expect(resumes.size).toBe(0);
  }, 30_000);
}

/** What these tests use of a tag's shared/relay-e2ee.ts: its PC's end of a carrier. */
type TagE2ee = Pick<typeof import("../../../packages/mux/relay-e2ee.ts"), "openDaemonSecureChannel">;

for (const [tag, commit] of RELAY_COMPAT_TAGS) {
  it(`Rolled-back PC (M3): a resumable session whose PC went back to ${tag} meets two quick misses, then the hello, with no time passing`, async () => {
    const tree = await tagTree(tag, commit, ["shared/relay-e2ee.ts"]);
    cleanups.push(() => tree.remove());
    const old: TagE2ee = await import(join(tree.root, "shared/relay-e2ee.ts"));
    const fixture = relayFixture();
    cleanups.push(() => fixture.close());
    const services = fixture.app.context.services;
    const keys = generateKeyPair();
    const offer: RelayOffer = { v: 1, server_id: "cd".repeat(16), server_public_key: exportPublicKey(keys.publicKey), relay: "wss://relay.example" };
    const store = memoryDeviceStore();
    const clock = new TestClock();
    const table = new ResumeTable({ clock });
    /** This PC's end of `carrier`, as its link serves one. */
    const thisPc = (carrier: ReturnType<typeof relayCarrier>) => {
      let ask: Uint8Array | undefined;
      return relayPc(async (deliver) => {
        const channel = await openDaemonCarrier(carrier.pc, { daemonKeyPair: keys, onResumeKey: (key) => { ask = key; }, events: { onmessage: deliver } });
        if (!channel) throw new Error("A hello was expected");
        return channel;
      }, (channel: SecureChannel) => new RelaySession({ channel, services, port: fixture.app.port, serverId: offer.server_id, serverVersion: "0.5.17",
        minSupportedClient: "0.4.20", routingOverhead: 0, maxWireMessageBytes: 64 * 1024, websocket: services.core.socketHandlers, clock,
        resumeTable: table, ...ask ? { resumeKey: ask } : {} }));
    };
    const pairing = relayCarrier();
    cleanups.push(() => pairing.close());
    const [paired] = await bounded(Promise.all([openRelayChannel({ ...offer, code: services.devices.startPairing().code }, { store, socket: () => pairing.socket }), thisPc(pairing)]), 10_000, "the pairing");
    paired.close();
    const first = relayCarrier();
    let lost = 0;
    const [channel] = await bounded(Promise.all([openRelayChannel(offer, { store, socket: () => first.socket, resumable: true, clock, onCarrierLost: () => { lost++; } }), thisPc(first)]), 10_000, "the sign-in");
    cleanups.push(() => channel.close());
    expect(channel.resumable).toBe(true);
    expect(await pingOverWs(channel.mux, (promise, what) => bounded(promise, 10_000, what))).toEqual({ type: "pong", id: 7 });
    first.close();
    expect(lost).toBe(1);
    // the PC is the tag's now: it reads e2ee_resume as a broken hello and closes without a word
    const carriers: ReturnType<typeof relayCarrier>[] = [];
    let used: SuspensionUse = { misses: 0, recovery: false };
    let step = nextResumeStep({ used, windowOver: false, genLeft: true, mayResume: true }).step;
    while (step !== "hello" && carriers.length < 3) {
      const carrier = relayCarrier("ef".repeat(16), true);
      carriers.push(carrier);
      void old.openDaemonSecureChannel(carrier.pc, { daemonKeyPair: keys, events: {} }).catch(() => carrier.close());
      const attempt = channel.resume!.attempt(clock.now())!;
      await bounded(openRelayChannel(offer, { store, socket: () => carrier.socket, resume: attempt }).then(() => "resumed", () => "ended"), 10_000, "the lane's end");
      const next = nextResumeStep({ last: await attempt.report, used, windowOver: channel.resume!.windowOver(clock.now()), genLeft: true, mayResume: true });
      used = next.used;
      step = next.step;
    }
    expect(step).toBe("hello");
    expect(carriers).toHaveLength(2);
    for (const carrier of carriers) {
      expect(carrier.hello).toMatchObject({ type: "e2ee_resume" });
      expect(carrier.ready).toBeUndefined();
    }
    expect(clock.now()).toBe(0);
  }, 30_000);
}
