import { expect, it, onTestFinished } from "bun:test";
import { createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { relayPc } from "../../../../../packages/mux/relay-carrier.test-helpers.ts";
import { exportPublicKey, generateKeyPair, openDaemonSecureChannel } from "../../../../../packages/mux/relay-e2ee.ts";
import { encodeOffer } from "../../../../../packages/mux/relay-offer.ts";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import { pairChallenge, pairFingerprint, verifyPairProof } from "../../../../../packages/protocol/pair-fingerprint.ts";
import { encodeFrame, FrameType, KEY_PROOF_FEATURE } from "../../../../../packages/mux/relay-mux.ts";
import { WAKE_CHECK_MS, WAKE_JUMP_MS } from "../../../../../packages/mux/relay-wake.ts";
import { unitHerdrOnly } from "../../../../../scripts/test-herdr.ts";
import { keyProofPc } from "../../../../host/account/key-proof.test-helpers.ts";
import { RelaySession } from "../../../../host/relay/session.ts";
import { bounded, relayTap, TestClock } from "../../../../host/relay/test-helpers.ts";
import { RelayShell, type RelayShellProps } from "../../components/RelayShell.tsx";
import { memoryAccountStore } from "../../../../../packages/account/store.ts";
import { SettingsProvider } from "../settings.ts";
import { nativeTransport, setTransport } from "../transport.ts";
import type { ShellDeviceStore } from "./device.ts";
import { createShellTestPage } from "./shell.fixture.ts";
import { mountRelayShell } from "./shell.tsx";
import type { RelayShellMount } from "./shellState.ts";
import { accountOpenPeer } from "./accountOpenPeer.fixture.ts";
import { openRelayTransport } from "./transport.ts";

async function mountPairing(open: NonNullable<RelayShellMount["open"]>, pc = generateKeyPair(), onRender?: (props: RelayShellProps) => void, code = "123456") {
  const browser = createShellTestPage();
  browser.setVisibility("hidden");
  const app = "https://app.ovis.sh";
  const entryUrl = encodeOffer({
    v: 1, server_id: deriveServerId(pc.publicKey), server_public_key: exportPublicKey(pc.publicKey),
    relay: "wss://relay.ovis.sh", code, name: "Desk",
  }, app);
  const store: ShellDeviceStore = {
    get: async () => undefined, list: async () => [], remove: async () => {}, removeRow: async () => false,
    update: async (_id, change) => change(undefined),
  };
  let props: RelayShellProps | undefined;
  const render = (node: ReactNode): void => {
    if (!isValidElement<{ readonly children?: ReactNode }>(node)) throw new TypeError("Missing shell");
    if (node.type === RelayShell && isValidElement<RelayShellProps>(node)) { props = node.props; onRender?.(node.props); return; }
    render(node.props.children);
  };
  const current = (): RelayShellProps => {
    if (props === undefined) throw new TypeError("Missing shell props");
    return props;
  };
  const markup = () => renderToStaticMarkup(createElement(SettingsProvider, null, createElement(RelayShell, current())));
  const destinations: string[] = [];
  const mount: RelayShellMount = {
    entryUrl, container: Object.create(null), store, shellVersion: "1.0.0", label: "Phone",
    accountStore: memoryAccountStore(), accountProviders: [],
    createRoot: () => ({ render, unmount() {} }),
    renderApp: () => { throw new TypeError("The PC has not approved the key"); },
    pendingPush: { get: async () => undefined, clear: async () => {} },
    navigate: (path) => { destinations.push(path); },
    open,
  };
  const dispose = () => { setTransport(nativeTransport); browser.dispose(); };
  try {
    await mountRelayShell(mount);
    return { current, markup, mount, destinations, dispose, browser };
  } catch (error) {
    dispose();
    throw error;
  }
}

it("T71, P11: a code pairing shows the pending fingerprint until the attempt is cancelled", async () => {
  const opening = Promise.withResolvers<Parameters<NonNullable<RelayShellMount["open"]>>[1]>();
  const { current, markup, mount, destinations, dispose } = await mountPairing(async (_offer, options) => {
      opening.resolve(options);
      await new Promise<void>((resolve) => options?.signal?.addEventListener("abort", () => resolve(), { once: true }));
      throw new DOMException("Pairing cancelled", "AbortError");
  });
  let cancel: (() => void) | undefined;
  try {
    current().onPair();
    const options = await opening.promise;
    cancel = current().onCancel;
    const fingerprint = "7RJ5-P9C2";
    expect(markup()).not.toContain(fingerprint);
    options?.keyProof?.(fingerprint);
    expect(markup()).toContain(fingerprint);
    cancel();
    cancel = undefined;
    expect(options?.signal?.aborted).toBe(true);
    const [destination] = destinations;
    if (destination !== "/") throw new TypeError("Cancel did not return to the front page");
    await mountRelayShell({ ...mount, entryUrl: new URL(destination, mount.entryUrl).href });
    options?.keyProof?.(fingerprint);
    expect(markup()).not.toContain(fingerprint);
  } finally {
    cancel?.();
    dispose();
  }
});

it.each(["waiting", "return from another app", "Back", "unanswered", "expired", "declined"] as const)("T71: code pairing after the encrypted PC reply (%s)", async (outcome) => {
  const pc = generateKeyPair();
  const serverId = deriveServerId(pc.publicKey);
  const challenge = pairChallenge();
  let offered = false;
  let publicKey: string | undefined;
  const pendingRender = Promise.withResolvers<void>();
  const failureRender = Promise.withResolvers<void>();
  const socket = Promise.withResolvers<ReturnType<typeof accountOpenPeer>>();
  const proved = Promise.withResolvers<string>();
  const { current, markup, dispose, browser, destinations } = await mountPairing((offer, options) => openRelayTransport(offer, {
    ...options,
    socket: () => {
      const peer = accountOpenPeer(pc, {
        features: [],
        auth: () => { throw new Error("Fresh Pair unexpectedly sent AUTH"); },
        hello: (frame) => { offered = frame.payload.features.includes(KEY_PROOF_FEATURE); },
        pair: async (frame) => {
          if (frame.type === FrameType.PAIR) {
            publicKey = frame.payload.public_key;
            if (!offered) {
              proved.reject(new Error("Pair did not offer key-proof-1"));
              throw new Error("Pair did not offer key-proof-1");
            }
            return encodeFrame({ type: FrameType.KEY_CHALLENGE, flags: 0, stream_id: 0, payload: { challenge } });
          }
          if (publicKey === undefined || !await verifyPairProof(serverId, challenge, publicKey, frame.payload.signature)) {
            proved.reject(new Error("The PC did not receive a valid proof"));
            throw new Error("The PC did not receive a valid proof");
          }
          proved.resolve(await pairFingerprint(serverId, challenge, publicKey));
          return encodeFrame({ type: FrameType.KEY_PENDING, flags: 0, stream_id: 0, payload: {} });
        },
      });
      socket.resolve(peer);
      return peer;
    },
  }), pc, ({ state }) => {
    if (state.kind === "connecting" && state.keyFingerprint !== undefined) pendingRender.resolve();
    if (state.kind === "failed") failureRender.resolve();
  });
  try {
    if (outcome === "return from another app" || outcome === "Back") browser.setVisibility("visible");
    current().onPair();
    const expected = await proved.promise;
    await pendingRender.promise;
    expect(markup()).toContain(expected);
    if (outcome === "waiting") return;
    const peer = await socket.promise;
    if (outcome === "Back") {
      window.dispatchEvent(new Event("pagehide"));
      expect(peer.readyState).toBe(WebSocket.CLOSED);
      return;
    }
    if (outcome === "return from another app") {
      browser.setVisibility("hidden");
      browser.page.dispatchEvent(new Event("visibilitychange"));
      browser.setVisibility("visible");
      browser.page.dispatchEvent(new Event("visibilitychange"));
      expect(peer.readyState).toBe(WebSocket.OPEN);
      expect(markup()).toContain(expected);
      current().onCancel();
      expect(peer.readyState).toBe(WebSocket.CLOSED);
      expect(destinations).toEqual(["/"]);
      return;
    }
    if (outcome === "unanswered") peer.close(4000);
    else await peer.sendFrame({
      type: FrameType.SESSION_ERROR, flags: 0, stream_id: 0,
      payload: { code: "auth_failed", message: outcome === "expired" ? "key_approval_expired" : "key_approval_declined" },
    });
    await failureRender.promise;
    if (outcome === "declined") {
      expect(markup()).toContain(">Desk did not approve this device</h1>");
    } else {
      expect(markup()).toContain(">No answer from Desk</h1>");
      expect(markup()).not.toContain(">Off</h1>");
      expect(markup()).toContain(">Try again</button>");
    }
  } finally {
    current().onCancel();
    dispose();
  }
}, 5_000);

it.each(["Back before KEY_PENDING", "clock gap after KEY_PENDING"] as const)("T71: PC approval on %s", async (event) => {
  onTestFinished(unitHerdrOnly());
  const host = await keyProofPc(true);
  const keys = generateKeyPair();
  const services = host.app.context.services;
  const pending = services.pendingRedemptions!;
  const heldPendingReply = Promise.withResolvers<() => void>();
  const shown = Promise.withResolvers<string>();
  const wakeClock = new TestClock();
  let wall = Date.now();
  const taps: ReturnType<typeof relayTap>[] = [];
  onTestFinished(async () => {
    for (const tap of taps) tap.relayCloses();
    await host.close();
  });
  const socket = () => {
    const tap = relayTap();
    taps.push(tap);
    const forward = tap.pc.send.bind(tap.pc);
    tap.pc.send = (data) => {
      if (pending.view().length === 0) return forward(data);
      tap.pc.send = forward;
      heldPendingReply.resolve(() => { void forward(data); });
    };
    void relayPc(
      (deliver) => openDaemonSecureChannel(tap.pc, { daemonKeyPair: keys, events: { onmessage: deliver } }),
      (channel) => new RelaySession({
        channel, services, port: host.app.port, serverId: deriveServerId(keys.publicKey),
        serverVersion: "1.0.0", minSupportedClient: "0.4.20", routingOverhead: 0, maxWireMessageBytes: 64 * 1024,
      }),
    ).catch(heldPendingReply.reject);
    return tap.phone;
  };
  const { browser, current, markup, dispose } = await mountPairing((offer, options) => openRelayTransport(offer, {
    ...options, socket, wakeClock, now: () => wall,
  }), keys, ({ state }) => {
    if (state.kind === "connecting" && state.keyFingerprint) shown.resolve(state.keyFingerprint);
  }, await host.offerCode());
  onTestFinished(() => { current().onCancel(); dispose(); });
  browser.setVisibility("visible");
  current().onPair();
  const deliver = await bounded(heldPendingReply.promise, 3_000, "encrypted KEY_PENDING");
  const original = pending.view();
  expect(original).toHaveLength(1);
  const { id, fingerprint } = original[0]!;
  expect(host.screen.keyConfirm()?.action).toMatchObject({ pending: id, fingerprint });
  expect(markup()).not.toContain(fingerprint);
  const first = taps[0]!;
  if (event === "Back before KEY_PENDING") {
    browser.setVisibility("hidden");
    browser.page.dispatchEvent(new Event("visibilitychange"));
    expect(first.phone.readyState).toBe(WebSocket.OPEN);
    window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true }));
  } else {
    deliver();
    expect(await bounded(shown.promise, 3_000, "phone fingerprint")).toBe(fingerprint);
    wall += WAKE_CHECK_MS + WAKE_JUMP_MS + 1;
    wakeClock.advance(WAKE_CHECK_MS);
    expect(first.phone.readyState).toBe(WebSocket.OPEN);
    expect(taps).toHaveLength(1);
    expect(pending.view()).toEqual(original);
    expect(host.screen.keyConfirm()?.action.pending).toBe(id);
    expect(markup()).toContain(fingerprint);
    current().onCancel();
  }
  expect(pending.view()).toEqual([]);
  expect(host.screen.keyConfirm()).toBeUndefined();
  expect(first.ended?.by).toBe("phone");
}, 10_000);
