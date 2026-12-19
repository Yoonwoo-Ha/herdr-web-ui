import { afterEach, beforeEach, expect, it, jest } from "bun:test";
import { act } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { displayPeer, type ViewCall } from "../lib/fap/live-views.ts";
import type { Transport } from "../lib/transport.ts";
import { FapLiveViews } from "./FapLiveViews.tsx";

const identity = { bootId: "boot", hostId: "host", thread: "01929384-bcdf-7888-8444-999999999999" };
let page: Page;
let prior: PropertyDescriptor | undefined;
beforeEach(() => {
  page = openPage("https://ovis.test/");
  prior = Object.getOwnPropertyDescriptor(globalThis, "RTCPeerConnection");
});
afterEach(async () => {
  jest.useRealTimers();
  if (prior) Object.defineProperty(globalThis, "RTCPeerConnection", prior);
  else Reflect.deleteProperty(globalThis, "RTCPeerConnection");
  await page.close();
});

it("recovers the same page after a failed frame read without sending any inputs", async () => {
  const calls: string[] = [];
  let fail = true;
  const transport = {
    kind: "native",
    async fetch(_path: string, init: RequestInit) {
      if (typeof init.body !== "string") throw new Error("Missing worker view request");
      const { action } = JSON.parse(init.body) as { action: string };
      calls.push(action);
      if (action === "connect") return Response.json({ hostId: identity.hostId });
      if (action === "read") return Response.json({
        local: false, terminal: { lifetime: "live" },
        browser_ref: { control_id: "control", panel_id: "panel", instance_id: "instance" },
      });
      if (fail) return new Response(null, { status: 503 });
      return Response.json({ state: { seq: 1, control: { holder: "agent", last_action: null }, frame: null } });
    },
  } as unknown as Transport;
  await page.render(<SettingsProvider><FapLiveViews bootId={identity.bootId} tabs={[{ id: identity.thread }]}
    transport={transport} onBack={() => {}} onThread={() => {}} /></SettingsProvider>);
  const retry = page.container.querySelector<HTMLButtonElement>('[role="alert"] button');
  expect(retry?.textContent).toBe("Check again");
  fail = false;
  await act(async () => { retry!.click(); });
  expect(page.container.querySelector('[data-holder="agent"]')).not.toBeNull();
  expect(calls).toEqual(["connect", "read", "frame", "frame"]);
});

class Connection {
  iceGatheringState = "complete";
  localDescription = { sdp: "video" };
  addTransceiver() {}
  close() {}
  async createOffer() { return {}; }
  async createAnswer() { return {}; }
  async setLocalDescription() {}
  getTransceivers() { return [{ receiver: { track: { kind: "video" } }, sender: { async replaceTrack() {} } }]; }
}

function source() {
  const track = { readyState: "live", addEventListener() {}, stop() { track.readyState = "ended"; } };
  return { track, stream: { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream };
}

for (const publishing of [true, false]) {
  it(`releases a late ${publishing ? "publisher" : "viewer"} registration after closing`, async () => {
    Object.defineProperty(globalThis, "RTCPeerConnection", { configurable: true, value: Connection });
    const opened = Promise.withResolvers<void>();
    const release = Promise.withResolvers<object>();
    const grant = Promise.withResolvers<object>();
    const call = (async (body: { action: string }, signal?: AbortSignal) => {
      if (body.action === "publish" || body.action === "offer") {
        opened.resolve();
        const result = await grant.promise;
        signal?.throwIfAborted();
        return result;
      }
      release.resolve(body);
      return {};
    }) as ViewCall;
    const { stream, track } = source();
    const viewer = displayPeer(call, identity, {} as HTMLVideoElement, publishing ? stream : "share", () => {});
    await opened.promise;
    viewer.close();
    if (publishing) expect(track.readyState).toBe("ended");
    grant.resolve(publishing ? { shareId: "share", publisher: "owner" } : { peer: "peer" });
    expect(await release.promise).toEqual({ ...identity, shareId: "share",
      ...(publishing ? { action: "stop", publisher: "owner" } : { action: "leave", peer: "peer" }) });
  });
}

it("keeps renewing while a peer is slow and retries only an unanswered negotiation", async () => {
  jest.useFakeTimers();
  const slow = Promise.withResolvers<void>();
  const first = Promise.withResolvers<void>();
  const retried = Promise.withResolvers<void>();
  let beats = 0;
  let fail = true;
  const seen: string[] = [];
  class Peer extends Connection {
    async setRemoteDescription({ sdp }: { sdp: string }) {
      seen.push(sdp);
      if (sdp === "slow") await slow.promise;
      if (sdp === "retry" && fail) { fail = false; throw new Error("negotiation failed"); }
    }
  }
  Object.defineProperty(globalThis, "RTCPeerConnection", { configurable: true, value: Peer });
  const call = (async ({ action, peer }: { action: string; peer?: string }) => {
    if (action === "publish") return { shareId: "share", publisher: "owner" };
    if (action === "heartbeat") {
      beats++;
      return { peers: ["slow", "retry", "ok"].map(id => ({ peer: id, sdp: id })) };
    }
    if (action === "answer" && peer === "ok") first.resolve();
    if (action === "answer" && peer === "retry") retried.resolve();
    return {};
  }) as ViewCall;
  const publisher = displayPeer(call, identity, {} as HTMLVideoElement, source().stream, () => {});
  try {
    await first.promise;
    jest.advanceTimersByTime(1800);
    await retried.promise;
    expect(beats).toBe(2);
    expect(seen).toEqual(["slow", "retry", "ok", "retry"]);
  } finally { publisher.close(); slow.resolve(); }
});
