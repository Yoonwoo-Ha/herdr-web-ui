import { FAP_VIEWS_PATH, VIEW_LEASE_MS, type DisplayMessage, type ViewIdentity } from "../../../../../packages/protocol/fap-views.ts";
import type { OvisTransport } from "./link.ts";

export type ViewCall = <T>(body: object, signal?: AbortSignal) => Promise<T>;

export function viewClient(transport: OvisTransport): ViewCall {
  return async <T>(body: object, signal?: AbortSignal) => {
    const deadline = AbortSignal.timeout(7_000);
    const result = await transport.fetch(FAP_VIEWS_PATH, {
      method: "POST", cache: "no-store", headers: { "content-type": "application/json" },
      body: JSON.stringify(body), signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
    });
    if (!result.ok) throw new Error("View unavailable");
    return await result.json() as T;
  };
}

/** Keep candidates in the authenticated exchange. No public STUN server or media relay. */
async function gather(connection: RTCPeerConnection, local: RTCSessionDescriptionInit): Promise<string> {
  await connection.setLocalDescription(local);
  if (connection.iceGatheringState !== "complete") {
    await new Promise<void>(resolve => {
      const finish = () => { clearTimeout(timer); connection.removeEventListener("icegatheringstatechange", check); resolve(); };
      const check = () => { if (connection.iceGatheringState === "complete") finish(); };
      const timer = setTimeout(finish, 2500);
      connection.addEventListener("icegatheringstatechange", check);
      check();
    });
  }
  const sdp = connection.localDescription?.sdp;
  if (!sdp) throw new Error("Missing local description");
  return sdp;
}

export type Display = { close(): void };

/** A one-way, video-only share. A viewer can never send a key or a mouse event to the desktop. */
export function displayPeer(call: ViewCall, identity: ViewIdentity, video: HTMLVideoElement,
  source: MediaStream | string, onEnd: (failed: boolean) => void, preview?: (frame: string | null) => void): Display {
  const stop = new AbortController();
  const { signal } = stop;
  const connections = new Map<string, RTCPeerConnection>();
  let registration: { shareId: string; publisher?: string; peer?: string } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let connected: ReturnType<typeof setTimeout> | undefined;
  const request = <T>(action: string, fields: object = {}) =>
    call<T>({ ...identity, ...registration, action, ...fields }, signal);
  const release = () => {
    if (!registration) return;
    const action = registration.publisher ? "stop" : "leave";
    void call({ ...identity, ...registration, action }).catch(() => undefined);
    registration = undefined;
  };
  const finish = (failed: boolean) => {
    if (signal.aborted) return;
    stop.abort();
    clearTimeout(timer);
    clearTimeout(expiry);
    clearTimeout(connected);
    for (const item of connections.values()) item.close();
    connections.clear();
    if (typeof source !== "string") for (const track of source.getTracks()) track.stop();
    video.srcObject = null;
    window.removeEventListener("pagehide", close);
    release();
    onEnd(failed);
  };
  const close = () => finish(false);
  window.addEventListener("pagehide", close);
  const next = (poll: () => Promise<void>, ms: number) => {
    if (signal.aborted) return;
    clearTimeout(expiry);
    expiry = setTimeout(() => finish(true), VIEW_LEASE_MS);
    timer = setTimeout(() => void poll().catch(() => finish(true)), ms);
  };
  const start = async () => {
    if (typeof source !== "string") {
      const track = source.getVideoTracks()[0];
      if (!track || track.readyState !== "live") throw new Error("No screen selected");
      track.addEventListener("ended", close, { once: true });
      video.srcObject = source;
      // Leave the bounded registration request alive so a late grant can be released on close.
      const { shareId, publisher } = await call<{ shareId: string; publisher: string }>({ ...identity, action: "publish", preview: !!preview });
      registration = { shareId, publisher };
      if (signal.aborted) { release(); return; }
      if (preview) {
        const canvas = document.createElement("canvas");
        const context = canvas.getContext("2d", { alpha: false });
        if (!context) throw new Error("Canvas unavailable");
        const picture = async () => {
          if (signal.aborted) return;
          if (video.videoWidth && video.videoHeight && video.readyState >= 2) {
            const scale = Math.min(1, 1152 / video.videoWidth, 800 / video.videoHeight);
            let frame = "";
            for (const step of [1, 0.75, 0.5, 0.25]) {
              canvas.width = Math.max(1, Math.round(video.videoWidth * scale * step));
              canvas.height = Math.max(1, Math.round(video.videoHeight * scale * step));
              context.drawImage(video, 0, 0, canvas.width, canvas.height);
              frame = canvas.toDataURL("image/jpeg", 0.68);
              if (frame.length <= 192_000) break;
            }
            await request("picture", { frame });
          }
          next(picture, 750);
        };
        await picture();
        return;
      }
      // One in-flight negotiation per peer. Never hold lease renewal behind ICE or an answer.
      const negotiate = async (peer: string, sdp: string) => {
        const conn = new RTCPeerConnection({ iceServers: [] });
        connections.set(peer, conn);
        try {
          await conn.setRemoteDescription({ type: "offer", sdp });
          const transceiver = conn.getTransceivers()[0];
          if (!transceiver || conn.getTransceivers().length !== 1 || transceiver.receiver.track.kind !== "video") throw new Error("Invalid offer");
          transceiver.direction = "sendonly";
          await transceiver.sender.replaceTrack(track);
          const answer = await gather(conn, await conn.createAnswer());
          if (!signal.aborted && connections.get(peer) === conn) await request("answer", { peer, sdp: answer });
        } catch {
          conn.close();
          if (connections.get(peer) === conn) connections.delete(peer);
        }
      };
      const poll = async () => {
        const { peers } = await request<{ peers: Partial<DisplayMessage>[] }>("heartbeat");
        if (signal.aborted) return;
        for (const [id, conn] of connections) {
          if (!peers.some(p => p.peer === id)) { conn.close(); connections.delete(id); }
        }
        for (const { peer, sdp } of peers) {
          if (!peer || !sdp || connections.has(peer) || signal.aborted) continue;
          void negotiate(peer, sdp).catch(() => finish(true));
        }
        next(poll, 1800);
      };
      await poll();
    } else {
      if (preview) {
        const poll = async () => {
          const { frame } = await request<{ frame: string | null }>("preview", { shareId: source });
          if (signal.aborted) return;
          preview(frame);
          next(poll, 900);
        };
        await poll();
        return;
      }
      const conn = new RTCPeerConnection({ iceServers: [] });
      connections.set("screen", conn);
      conn.addTransceiver("video", { direction: "recvonly" });
      connected = setTimeout(() => finish(true), 20_000);
      conn.ontrack = event => {
        if (signal.aborted) return;
        event.track.onunmute = () => clearTimeout(connected);
        event.track.onended = close;
        video.srcObject = new MediaStream([event.track]);
      };
      conn.onconnectionstatechange = () => {
        if (conn.connectionState === "connected") clearTimeout(connected);
        if (conn.connectionState === "failed") finish(true);
      };
      const offer = await gather(conn, await conn.createOffer());
      if (signal.aborted) return;
      const { peer } = await call<{ peer: string }>({ ...identity, action: "offer", shareId: source, sdp: offer });
      registration = { peer, shareId: source };
      if (signal.aborted) { release(); return; }
      const poll = async () => {
        const { sdp } = await request<{ sdp?: string }>("receive");
        if (sdp && !conn.remoteDescription) await conn.setRemoteDescription({ sdp, type: "answer" });
        next(poll, conn.remoteDescription ? 3800 : 850);
      };
      await poll();
    }
  };
  void start().catch(() => finish(true));
  return { close };
}
