import { afterEach, describe, expect, it } from "bun:test";
import { within } from "../../../../packages/mux/relay-carrier.test-helpers.ts";
import { isRelayResourceTarget, relayResourcePath, relayResourceTarget } from "../../../../packages/mux/relay-mux.ts";
import { relayResourceBlob, RELAY_BLOB_LIMIT, RelayResourceTooLargeError, relayResourceUrl, serveRelayResources } from "./resources.ts";
import { nativeTransport } from "../transport.ts";

const id = "ab".repeat(16);
const scope = `/s/${id}/`;

describe("resource paths through the per-PC scope", () => {
  it("carries nothing of the built-in browser it no longer has, here or on another PC", () => {
    for (const path of ["/api/browser/results/G1-a_b", "/api/machines/p620/browser/results/G1", "/api/browser/results", "/api/browser/tabs"]) expect(isRelayResourceTarget(path)).toBe(false);
  });

  it("carries a file of the new screens, of this PC or of one behind it", () => {
    for (const path of ["/v1/files?path=a.png&pane=p&v=%221%22", "/pc/p620/v1/files?path=a.png"]) expect(relayResourceTarget(scope, relayResourcePath(id, path))).toBe(path);
    for (const path of ["/v1/files/x", "/v1/events", "/pc/../v1/files", "/pc/v1/files", "/pc/a/b/v1/files"]) expect(isRelayResourceTarget(path)).toBe(false);
  });

  it("carries a picture out of a conversation of the new screens, and nothing else of a pane", () => {
    const picture = `/v1/panes/${encodeURIComponent("w1:p 1")}/chat/1234.0/0?conversation=x%2Fy`;
    for (const path of [picture, `/pc/p620${picture}`]) expect(relayResourceTarget(scope, relayResourcePath(id, path))).toBe(path);
    for (const path of ["/v1/panes/p/chat", "/v1/panes/p/chat/e", "/v1/panes/p/chat/e/x", "/v1/panes/p/chat/e/0/1", "/v1/panes/p/chat/../0", "/v1/panes/%2e%2e/chat/e/0", "/v1/panes/p/terminal", "/v1/panes/p/changes/e/0"]) expect(isRelayResourceTarget(path)).toBe(false);
  });

  it("refuses mutations and encoded route or scope tricks without normalizing them", () => {
    for (const target of ["/api/devices", "/api/fs/stat", "/api/fs/file/../file", "/api/fs/%66ile",
      "/api//fs/file", "/api/fs/file#x", "/api/machines/../fs/file", "/api/machines/%2e%2E/fs/file", "//api/fs/file", "/api/fs/file\n"]) {
      expect(isRelayResourceTarget(target)).toBe(false);
      expect(() => relayResourcePath(id, target)).toThrow(TypeError);
    }
    for (const path of [`/s/${"cd".repeat(16)}/~/api/fs/file`, `${scope}%7e/api/fs/file`,
      `${scope}~/../~/api/fs/file`, `${scope}~//api/fs/file`]) expect(relayResourceTarget(scope, path)).toBeNull();
  });
});

describe("bounded blob resources", () => {
  it("refuses an announced 70 MiB file before pulling any body", async () => {
    let cancelled = false;
    let pulled = false;
    const response = new Response(new ReadableStream({
      pull() { pulled = true; }, cancel() { cancelled = true; },
    }, { highWaterMark: 0 }), { headers: { "content-length": String(70 * 1024 * 1024) } });
    await expect(relayResourceBlob(response)).rejects.toBeInstanceOf(RelayResourceTooLargeError);
    expect(cancelled).toBe(true);
    expect(pulled).toBe(false);
  });

  it("caps an unannounced stream and cancels it at the first excess byte", async () => {
    let pulls = 0;
    let cancelled = false;
    const response = new Response(new ReadableStream({
      pull(controller) { pulls++; controller.enqueue(new Uint8Array(pulls === 1 ? RELAY_BLOB_LIMIT : 1)); },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 }));
    await expect(relayResourceBlob(response)).rejects.toBeInstanceOf(RelayResourceTooLargeError);
    expect(pulls).toBe(2);
    expect(cancelled).toBe(true);
  });

  it("keeps the MIME and bytes of an allowed image", async () => {
    const blob = await relayResourceBlob(new Response("image", { headers: { "content-type": "image/png" } }));
    expect(blob.type).toBe("image/png");
    expect(await blob.text()).toBe("image");
  });

  for (const [mime, expected] of [
    [" IMAGE/PNG ; charset=binary ", "image/png"], ["Video/MP4; codecs=avc1", "video/mp4"],
    [" audio/ogg ", "audio/ogg"], [" APPLICATION/PDF ; version=1.7", "application/pdf"],
    ["IMAGE/SVG+XML ; charset=utf-8", "application/octet-stream"], ["text/html", "application/octet-stream"],
    ["application/xhtml+xml", "application/octet-stream"], ["image/", "application/octet-stream"],
    ["image/png garbage", "application/octet-stream"], ["application/pdfx", "application/octet-stream"],
    ["", "application/octet-stream"],
  ] as const) it(`opens only inert media or PDF for MIME ${mime}`, async () => {
    const transport = { ...nativeTransport, fetch: async () => new Response("bytes", { headers: { "content-type": mime ?? "" } }) };
    const url = await relayResourceUrl(transport, id, "/api/fs/file?path=untrusted.pdf");
    try {
      const response = await fetch(url);
      expect(response.headers.get("content-type")).toBe(expected);
      expect(await response.text()).toBe("bytes");
    } finally { URL.revokeObjectURL(url); }
  });

  it("makes downloads inert even if a WebView opens them in place", async () => {
    const transport = { ...nativeTransport, fetch: async () => new Response("<script>bad()</script>", { headers: { "content-type": "text/html" } }) };
    const url = await relayResourceUrl(transport, id, "/api/fs/file?path=a.html&download=1");
    try { expect((await fetch(url)).headers.get("content-type")).toBe("application/octet-stream"); }
    finally { URL.revokeObjectURL(url); }
  });
});

function controlledBy(worker: object, workers: object = { controller: worker }): void {
  Object.defineProperty(navigator, "serviceWorker", { value: workers, configurable: true });
  Object.defineProperty(globalThis, "location", { value: new URL(`https://shell.example/s/${id}/`), configurable: true });
}
afterEach(() => {
  Reflect.deleteProperty(navigator, "serviceWorker");
  Reflect.deleteProperty(globalThis, "location");
});

function streamTransfers(): boolean {
  const stream = new ReadableStream();
  const { port1, port2 } = new MessageChannel();
  try { port1.postMessage(stream, [stream]); return true; }
  catch (error) { if (error instanceof DOMException && error.name === "DataCloneError") return false; throw error; }
  finally { port1.close(); port2.close(); }
}

describe("the service worker resource path", () => {
  it("falls back to a blob where this window cannot transfer a stream to the worker", async () => {
    // Given a runtime that cannot transfer a ReadableStream (Bun, as Safari before 27), under a worker that speaks the resource protocol
    expect(streamTransfers()).toBe(false);
    controlledBy({
      scriptURL: `https://shell.example/s/${id}/sw.js`,
      postMessage(message: { type: string }, [port]: MessagePort[]) { port?.postMessage({ type: message.type }); },
    });
    const transport = { ...nativeTransport, fetch: async () => new Response("image", { headers: { "content-type": "image/png" } }) };
    const url = await relayResourceUrl(transport, id, "/api/fs/file?path=a.png");
    try { expect(url).toStartWith("blob:"); }
    finally { URL.revokeObjectURL(url); }
  });

  it("aborts the relay request when its body cannot be handed to the worker", async () => {
    const worker = {};
    let receive: (event: MessageEvent) => void = () => {};
    controlledBy(worker, { controller: worker, addEventListener: (_: string, listener: typeof receive) => { receive = listener; }, removeEventListener() {} });
    const requested = Promise.withResolvers<AbortSignal>();
    const transport = { ...nativeTransport, fetch: async (_: RequestInfo | URL, init?: RequestInit) => {
      requested.resolve(init!.signal!);
      return new Response(new ReadableStream({ pull() {} }), { headers: { "content-type": "image/png" } });
    } };
    const stop = serveRelayResources(transport, id, () => true);
    const aborted = Promise.withResolvers<void>();
    const { port1, port2 } = new MessageChannel();
    receive({ data: { type: "ovis-relay-resource", serverId: id, target: "/api/fs/file?path=a.png", headers: [] }, ports: [port1], source: worker } as unknown as MessageEvent);
    const signal = await within(requested.promise, "the relay request");
    signal.addEventListener("abort", () => aborted.resolve(), { once: true });
    if (signal.aborted) aborted.resolve();
    await within(aborted.promise, "the relay request to abort");
    port2.close();
    stop();
  });
});
