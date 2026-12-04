/**
 * gzip for the text this server answers with, when the browser takes it. A conversation page is
 * JSON of up to a few megabytes, polled every 2 s while it changes; over a Tailscale relay or a
 * phone's link those bytes were most of a session switch (2026-10-08: 2.1 MB → about a fifth).
 *
 * Only finished bodies of a text type: the event stream (SSE) and a WebSocket upgrade pass
 * untouched, and so do files a user downloads, a range answer and anything already encoded.
 * Every answer whose form depends on Accept-Encoding says so in `Vary`, the plain one and a 304
 * too, so a cache never hands one form to a client that asked for the other.
 */
import { promisify } from "node:util";
import { gzip as gzipCallback } from "node:zlib";
import { errorResponse } from "./http.ts";

const gzipAsync = promisify(gzipCallback);

const COMPRESSIBLE = /^(?:application\/(?:json|javascript|manifest\+json)|text\/(?:html|css|javascript|plain)|image\/svg\+xml)\b/i;
const MIN_BYTES = 1024;
const KEPT_BYTES = 8 * 1024 * 1024;
const KEPT_ENTRY_BYTES = 2 * 1024 * 1024;
const kept = new Map<string, Uint8Array<ArrayBuffer>>();
const keptInFlight = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();
let keptBytes = 0;

/** Bound concurrent large async gzip jobs so slow compressions or disconnected clients cannot queue unbounded bodies. */
const MAX_ASYNC_GZIP_CONCURRENT = 4;
const MAX_ASYNC_GZIP_WAITERS = 16;
let activeAsyncGzip = 0;
interface AsyncWaiter { grant: () => void; cancel: () => void }
const asyncWaiters: AsyncWaiter[] = [];

function acquireAsyncGzip(signal?: AbortSignal): Promise<(() => void) | null> {
  if (signal?.aborted) return Promise.resolve(null);
  const release = (): void => {
    activeAsyncGzip -= 1;
    const next = asyncWaiters.shift();
    if (next !== undefined) {
      activeAsyncGzip += 1;
      next.grant();
    }
  };
  if (activeAsyncGzip < MAX_ASYNC_GZIP_CONCURRENT) {
    activeAsyncGzip += 1;
    return Promise.resolve(release);
  }
  if (asyncWaiters.length >= MAX_ASYNC_GZIP_WAITERS) return Promise.resolve(null);
  return new Promise((resolve) => {
    const onAbort = (): void => {
      const idx = asyncWaiters.indexOf(waiter);
      if (idx >= 0) asyncWaiters.splice(idx, 1);
      resolve(null);
    };
    const waiter: AsyncWaiter = {
      grant: () => {
        signal?.removeEventListener("abort", onAbort);
        if (signal?.aborted) { release(); resolve(null); return; }
        resolve(release);
      },
      cancel: onAbort,
    };
    asyncWaiters.push(waiter);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Whether Accept-Encoding takes gzip: named (or `*`) with a quality above 0, a named gzip outranking `*`. */
function acceptsGzip(request: Request): boolean {
  let gzip: number | null = null;
  let any: number | null = null;
  for (const part of (request.headers.get("accept-encoding") ?? "").split(",")) {
    const [name, ...params] = part.split(";").map((piece) => piece.trim().toLowerCase());
    const q = params.find((param) => /^q\s*=/.test(param));
    const quality = q === undefined ? 1 : Number(q.replace(/^q\s*=\s*/, ""));
    if (name === "gzip" || name === "x-gzip") gzip = quality;
    else if (name === "*") any = quality;
  }
  const quality = gzip ?? any ?? 0;
  return Number.isFinite(quality) && quality > 0;
}

function negotiable(pathname: string, response: Response): boolean {
  // Immutable static variants have already selected br/gzip/identity by quality.
  // Recompressing their identity choice would override the browser's preference.
  if (pathname.startsWith("/assets/") && /\bimmutable\b/i.test(response.headers.get("cache-control") ?? "") && /\baccept-encoding\b/i.test(response.headers.get("vary") ?? "")) return false;
  if (/\/fs\/file$/.test(pathname)) return false;
  if (response.status === 304) return true;
  if (response.status !== 200 || response.headers.has("content-encoding") || response.headers.has("content-range")) return false;
  const type = response.headers.get("content-type") ?? "";
  return COMPRESSIBLE.test(type) && !/^text\/event-stream/i.test(type) && !/attachment/i.test(response.headers.get("content-disposition") ?? "");
}

const ASYNC_THRESHOLD_BYTES = 64 * 1024;

async function gzipOf(body: Uint8Array<ArrayBuffer>, keep: boolean, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer> | null> {
  // Small bodies (< 64 KiB) use Bun's native libdeflate gzipSync (<0.3 ms, no thread-pool hop);
  // large bodies (>= 64 KiB) run on libuv's thread pool under a bounded slot limit so multi-MB snapshots
  // never stall terminals/WS or pile up unbounded memory under disconnects.
  // One level for every path: level 2 grew /api JSON 15-19% for no time gain, and relay and phone clients pay for those bytes.
  const level = 6;
  const compress = async (respectSignal: boolean): Promise<Uint8Array<ArrayBuffer> | null> => {
    if (body.byteLength < ASYNC_THRESHOLD_BYTES) {
      if (respectSignal && signal?.aborted) return null;
      return Bun.gzipSync(body, { level }) as Uint8Array<ArrayBuffer>;
    }
    const release = await acquireAsyncGzip(respectSignal ? signal : undefined);
    if (release === null) return null;
    try {
      const out = await gzipAsync(body, { level });
      return new Uint8Array(out.buffer as ArrayBuffer, out.byteOffset, out.byteLength);
    } finally {
      release();
    }
  };
  if (!keep) return compress(true);
  const key = new Bun.CryptoHasher("sha256").update(body).digest("hex");
  const hit = kept.get(key);
  if (hit !== undefined) {
    kept.delete(key);
    kept.set(key, hit);
    return hit;
  }
  let inFlight = keptInFlight.get(key);
  if (inFlight === undefined) {
    inFlight = (async (): Promise<Uint8Array<ArrayBuffer>> => {
      const gzipped = await compress(false);
      if (gzipped === null) return Bun.gzipSync(body, { level }) as Uint8Array<ArrayBuffer>;
      if (gzipped.byteLength <= KEPT_ENTRY_BYTES && !kept.has(key)) {
        kept.set(key, gzipped);
        keptBytes += gzipped.byteLength;
        for (const [oldest, value] of kept) {
          if (keptBytes <= KEPT_BYTES) break;
          kept.delete(oldest);
          keptBytes -= value.byteLength;
        }
      }
      return gzipped;
    })().finally(() => {
      if (keptInFlight.get(key) === inFlight) keptInFlight.delete(key);
    });
    keptInFlight.set(key, inFlight);
  }
  return inFlight;
}

export async function compressResponse(request: Request, response: Response | undefined): Promise<Response | undefined> {
  if (response === undefined) return response;
  const { pathname } = new URL(request.url);
  if (!negotiable(pathname, response)) return response;
  const headers = new Headers(response.headers);
  if (!/\baccept-encoding\b/i.test(headers.get("vary") ?? "")) headers.append("vary", "accept-encoding");
  const init = { status: response.status, statusText: response.statusText, headers };
  if (response.status !== 200 || request.method === "HEAD" || !acceptsGzip(request) || request.signal.aborted) return new Response(response.body, init);
  let body: Uint8Array<ArrayBuffer>;
  try { body = new Uint8Array(await response.arrayBuffer()); } catch (error) { return errorResponse(error); }
  if (body.byteLength < MIN_BYTES || request.signal.aborted) return new Response(body, init);
  const gzipped = await gzipOf(body, !pathname.startsWith("/api/"), request.signal);
  if (gzipped === null) return new Response(body, init);
  headers.set("content-encoding", "gzip");
  headers.delete("content-length");
  // the gzipped bytes are not the plain ones: a strong tag must not claim they are
  const etag = headers.get("etag");
  if (etag !== null && !etag.startsWith("W/")) headers.set("etag", `W/${etag}`);
  return new Response(gzipped, init);
}
