/**
 * The right panel's cards of the browser this PC runs for its agents (server/browser-host/host.ts): the agents' tabs,
 * and a still picture of each, which the page asks for again every few seconds while the card shows, and the files
 * their tabs downloaded. Read-only: a device that only watches sees them too, but for a download's own bytes
 * (server/dispatch.ts refuses it to a watching device, as every file of this PC).
 *
 * And the files a person holding a tab gives the file chooser its page opened (upload.ts), under the ticket only their
 * connection was told: each file in chunks, `PUT …/files/<index>?ticket=&name=&offset=`, then `POST …/files?ticket=`
 * with `{"sizes":[…]}`. A device that only watches never gets that far (dispatch.ts refuses its writes).
 */
import { jsonResponse } from "../http.ts";
import type { ChromeDownloadState } from "./download.ts";
import type { ServerBrowser } from "./host.ts";
import { UPLOAD_CHUNK_BYTES } from "../../shared/browser-input.ts";
import type { OwnBrowsersAnswer } from "../../shared/browser-own.ts";

export const SERVER_BROWSER_TABS = "/api/browser/tabs";
/** GET: how the download of Chrome for Testing goes; POST (the PC's owner, from this app's page): start it */
export const SERVER_BROWSER_CHROME = "/api/browser/chrome";

/** Chrome for Testing for a PC without Chrome or Edge (download.ts), as the server offers it */
export interface ChromeDownloadService {
  readonly state: ChromeDownloadState;
  start(): Promise<unknown>;
}
export const SERVER_BROWSER_RESULTS = "/api/browser/results";
/** GET: the person's own browsers on this PC and the one its agents use (own.ts), also while none is chosen */
export const SERVER_BROWSER_OWN = "/api/browser/own";
/** POST: an agent's window in the person's own browser comes to the front on this PC */
export const SERVER_BROWSER_FRONT = /^\/api\/browser\/tabs\/([A-Za-z0-9_-]{1,64})\/front$/;
/**
 * GET: what each pane's agent did in whichever browser Ovis drives for it (the desktop app's, this PC's own, or another
 * the agent tools reach), as the right panel tells it in a line (server/agent-tools/browser-calls.ts steps): asked of a
 * PC whether or not it runs a browser of its own, so it is answered in dispatch.ts, not here.
 */
export const BROWSER_STEPS = "/api/browser/steps";
/** a held tab's file chooser's files: chunks (`/<n>`, PUT) and the files given (POST) */
export const SERVER_BROWSER_FILES = /^\/api\/browser\/tabs\/([A-Za-z0-9_-]{1,64})\/files(?:\/(\d{1,2}))?$/;

const json = (body: unknown, status = 200) => jsonResponse(body, status, { "cache-control": "no-store" });
const refused = (code: string, message: string, status: number) => json({ error: { code, message } }, status);

export async function handleServerBrowserRequest(request: Request, pathname: string, browser: ServerBrowser | null, download: ChromeDownloadService | null = null, owner = false, own: (() => OwnBrowsersAnswer) | null = null): Promise<Response> {
  if (pathname === SERVER_BROWSER_OWN) {
    if (request.method !== "GET") return refused("method_not_allowed", "Use GET", 405);
    return own === null ? refused("not_found", "This PC does not look for browsers", 404) : json(own());
  }
  if (pathname === SERVER_BROWSER_CHROME) {
    if (download === null) return json({ error: { code: "no_download", message: "This PC has a browser of its own, or none Ovis can download" } }, 404);
    if (request.method === "GET") return json(download.state);
    if (request.method !== "POST") return json({ error: { code: "method_not_allowed", message: "Use GET or POST" } }, 405);
    if (!owner) return json({ error: { code: "forbidden", message: "Only this PC's owner can download its browser" } }, 403);
    // how it ends is read again through GET
    download.start().catch(() => {});
    return json(download.state, 202);
  }
  if (browser === null || !browser.enabled) return refused("no_server_browser", "This PC runs no browser of its own", 404);
  const files = SERVER_BROWSER_FILES.exec(pathname);
  if (files !== null) return handleFiles(request, browser, files[1]!, files[2]);
  const front = SERVER_BROWSER_FRONT.exec(pathname)?.[1];
  if (front !== undefined) {
    if (request.method !== "POST") return refused("method_not_allowed", "Use POST", 405);
    return await browser.front(front) ? new Response(null, { status: 204 }) : refused("not_found", "No such window of an agent in your browser", 404);
  }
  if (request.method !== "GET") return refused("method_not_allowed", "Use GET", 405);
  // `browser`: the name of the person's own browser the tabs are in, null for the Ovis one
  if (pathname === SERVER_BROWSER_TABS) return json({ tabs: await browser.tabs(), browser: browser.attached?.name ?? null });
  if (pathname === SERVER_BROWSER_RESULTS) return json({ results: await browser.results() });
  const result = /^\/api\/browser\/results\/([A-Za-z0-9_-]{1,64})$/.exec(pathname)?.[1];
  if (result !== undefined) {
    const file = await browser.resultFile(result);
    if (file === null) return json({ error: { code: "not_found", message: "No such download" } }, 404);
    // a download, never shown in the page: an agent's file is not this app's page. Its length is said here, as Bun says
    // it only on its own socket: the relay carries these headers, and a device refuses one too large for it at once
    const body = Bun.file(file.path);
    return new Response(body, { headers: {
      "content-type": "application/octet-stream", "cache-control": "no-store", "x-content-type-options": "nosniff",
      "content-length": String(body.size),
      "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    } });
  }
  const id = /^\/api\/browser\/tabs\/([A-Za-z0-9_-]{1,64})\/picture$/.exec(pathname)?.[1];
  if (id === undefined) return refused("not_found", "Unknown browser endpoint", 404);
  const picture = await browser.picture(id);
  return picture === null
    ? refused("no_picture", "No picture of that tab", 404)
    : new Response(picture, { headers: { "content-type": "image/jpeg", "cache-control": "no-store" } });
}

async function handleFiles(request: Request, browser: ServerBrowser, tab: string, index: string | undefined): Promise<Response> {
  const url = new URL(request.url);
  const ticket = url.searchParams.get("ticket") ?? "";
  if (index !== undefined) {
    if (request.method !== "PUT") return refused("method_not_allowed", "Use PUT", 405);
    const offset = Number(url.searchParams.get("offset"));
    if (!Number.isSafeInteger(offset) || offset < 0) return refused("invalid_offset", "offset must be where the file's last chunk ended", 400);
    if (Number(request.headers.get("content-length") ?? 0) > UPLOAD_CHUNK_BYTES) return refused("chunk_too_large", `Send at most ${UPLOAD_CHUNK_BYTES} bytes a chunk`, 413);
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.length > UPLOAD_CHUNK_BYTES) return refused("chunk_too_large", `Send at most ${UPLOAD_CHUNK_BYTES} bytes a chunk`, 413);
    const refusal = await browser.upload(tab, ticket, { index: Number(index), name: url.searchParams.get("name") ?? "", offset, bytes });
    switch (refusal) {
      case null: return new Response(null, { status: 204 });
      case "no_chooser": return refused("no_chooser", "That file chooser is closed, or the tab is no longer yours", 409);
      case "out_of_order": return refused("out_of_order", "That chunk does not follow the one before", 409);
      case "too_many": return refused("too_many_files", "That chooser takes no more files", 409);
      case "too_large": return refused("upload_too_large", "At most 200 MB of files may be given", 413);
    }
  }
  if (request.method !== "POST") return refused("method_not_allowed", "Use POST", 405);
  const body = await request.json().catch(() => null) as { sizes?: unknown } | null;
  const sizes = body?.sizes;
  if (!Array.isArray(sizes) || !sizes.every((size) => Number.isSafeInteger(size) && size >= 0)) return refused("invalid_sizes", "sizes must name each file's size", 400);
  const refusal = await browser.choose(tab, ticket, sizes as number[]);
  switch (refusal) {
    case null: return new Response(null, { status: 204 });
    case "no_chooser": return refused("no_chooser", "That file chooser is closed, or the tab is no longer yours", 409);
    case "incomplete": return refused("upload_incomplete", "Not every file came whole", 409);
  }
}
