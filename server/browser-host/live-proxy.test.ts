import { describe, expect, it } from "bun:test";
import { LiveProxy, liveTarget } from "./live-proxy.ts";

describe("a live watch carried to another PC", () => {
  it("passes the other PC's pictures and words to the viewer, the viewer's words back, and ends with either side", async () => {
    const heard: string[] = [];
    let bearer = null as string | null;
    let upstreamClosed = Promise.withResolvers<void>();
    let upstreamOpened = Promise.withResolvers<void>();
    const ackHeard = Promise.withResolvers<void>();
    let speak: ((message: string | Uint8Array) => void) | null = null;
    let end: (() => void) | null = null;
    const other = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch(request, server) { bearer = request.headers.get("authorization"); return server.upgrade(request) ? undefined : new Response(null, { status: 400 }); },
      websocket: {
        open(ws) { speak = (message) => ws.send(message); end = () => ws.close(1000, "closed"); upstreamOpened.resolve(); },
        message(_ws, message) { heard.push(String(message)); ackHeard.resolve(); },
        close() { upstreamClosed.resolve(); },
      },
    });
    try {
      const told: (string | Uint8Array)[] = [];
      const viewerClosed = Promise.withResolvers<string>();
      const toViewer = Promise.withResolvers<void>();
      const proxy = new LiveProxy(`ws://127.0.0.1:${other.port}/api/browser/live?tab=T1`, "bridge-token");
      proxy.open({ send: (message) => { told.push(message); if (told.length === 2) toViewer.resolve(); }, close: (_code, reason) => viewerClosed.resolve(reason ?? ""), getBufferedAmount: () => 0 });
      // the viewer's ack before the other PC answered goes once it does
      proxy.message(new TextEncoder().encode(JSON.stringify({ type: "ack" })));
      await upstreamOpened.promise;
      speak!(new Uint8Array([0xff, 0xd8, 1]));
      speak!(JSON.stringify({ type: "paused", reason: "idle" }));
      await toViewer.promise;
      expect(told).toEqual([new Uint8Array([0xff, 0xd8, 1]), JSON.stringify({ type: "paused", reason: "idle" })]);
      expect(bearer).toBe("Bearer bridge-token");
      await ackHeard.promise;
      expect(heard).toEqual([JSON.stringify({ type: "ack" })]);
      end!();
      expect(await viewerClosed.promise).toBe("closed");

      const second = new LiveProxy(`ws://127.0.0.1:${other.port}/api/browser/live?tab=T1`, "bridge-token");
      upstreamClosed = Promise.withResolvers<void>();
      upstreamOpened = Promise.withResolvers<void>();
      second.open({ send: () => {}, close: () => {}, getBufferedAmount: () => 0 });
      await upstreamOpened.promise;
      second.close();
      await upstreamClosed.promise;
    } finally {
      other.stop(true);
    }
  });

  it("holds pictures back while the viewer's socket still has the one before, sending only the newest once it is free", async () => {
    let speak: ((message: Uint8Array | string) => void) | null = null;
    const opened = Promise.withResolvers<void>();
    const other = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch(request, server) { return server.upgrade(request) ? undefined : new Response(null, { status: 400 }); },
      websocket: { open(ws) { speak = (message) => ws.send(message); opened.resolve(); }, message() {} },
    });
    try {
      const sent: (number | string)[] = [];
      let buffered = 1;
      const delivered = Promise.withResolvers<void>();
      const worded = Promise.withResolvers<void>();
      const proxy = new LiveProxy(`ws://127.0.0.1:${other.port}/api/browser/live?tab=T1`, "bridge-token");
      proxy.open({ send: (message) => {
        if (typeof message === "string") { sent.push(message); worded.resolve(); }
        else { sent.push(message[0]!); delivered.resolve(); }
      }, close: () => {}, getBufferedAmount: () => buffered });
      await opened.promise;
      speak!(new Uint8Array([1]));
      speak!(new Uint8Array([2]));
      speak!(new Uint8Array([3]));
      // words pass at once, after the pictures before them reached the proxy: none of those went to the full socket
      speak!("paused");
      await worded.promise;
      expect(sent).toEqual(["paused"]);
      buffered = 0;
      await delivered.promise;
      expect(sent).toEqual(["paused", 3]);
      proxy.close();
    } finally {
      other.stop(true);
    }
  });

  it("acks each picture for a viewer on the relay as it reaches its socket, and tells that viewer not to", async () => {
    const heard: string[] = [];
    const opened = Promise.withResolvers<void>();
    let speak: ((message: Uint8Array | string) => void) | null = null;
    let ackHeard = Promise.withResolvers<void>();
    const other = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch(request, server) { return server.upgrade(request) ? undefined : new Response(null, { status: 400 }); },
      websocket: { open(ws) { speak = (message) => ws.send(message); opened.resolve(); }, message(_ws, message) { heard.push(String(message)); ackHeard.resolve(); } },
    });
    try {
      const told: (string | number)[] = [];
      const delivered = Promise.withResolvers<void>();
      const proxy = new LiveProxy(liveTarget(`http://127.0.0.1:${other.port}`, "?tab=T1", true), "bridge-token", true);
      proxy.open({ send: (message) => { told.push(typeof message === "string" ? message : message[0]!); if (typeof message !== "string") delivered.resolve(); }, close: () => {}, getBufferedAmount: () => 0 });
      await opened.promise;
      speak!(JSON.stringify({ type: "hello", ack: true }));
      speak!(new Uint8Array([9]));
      await delivered.promise;
      await ackHeard.promise;
      expect(told).toEqual([JSON.stringify({ type: "hello", ack: false }), 9]);
      expect(heard).toEqual([JSON.stringify({ type: "ack" })]);
      proxy.close();
    } finally {
      other.stop(true);
    }
  });
});
