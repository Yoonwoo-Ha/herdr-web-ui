import type { PanePromptResponse, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { fromSdkCaller, SDK_CLIENT_HEADER } from "../../../../packages/protocol/delegation.ts";
import type { MachineManager } from "./machines.ts";
import type { MachineEventDocument } from "./machine-events.ts";
import { slowMachinePath, type ForwardKind } from "./machine-routing.ts";
import { FILE_POLICY, pagePolicy } from "../files/file-view.ts";
import { snapshotWithoutHiddenTokens } from "../../herdr-host/herdr-sidebar.ts";
import { isJsonObject, jsonResponse, scrubAbsolutePaths } from "../../platform/http.ts";
import { parseJson, readCapped, REMOTE_LIMITS, RemoteResponseInvalid, RemoteResponseTooLarge } from "../../platform/remote-json.ts";
import { answerCode, PC_UPDATE_REQUIRED, tooOldToMove } from "./remote-move.ts";

const fail = (code: string, message: string, status: number) => jsonResponse({ error: { code, message } }, status);
const WATCH_ROSTER_UPDATE = "Update Ovis on that PC to watch its panes from this device.";

/** Scrubs absolute paths from forwarded JSON error envelopes so legacy PC socket errors never leak across PCs. */
function scrubForwardedErrorBody(body: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(body));
    if (!isJsonObject(parsed) || !isJsonObject(parsed.error) || typeof parsed.error.message !== "string") return body;
    const scrubbed = scrubAbsolutePaths(parsed.error.message);
    if (scrubbed === parsed.error.message) return body;
    return new TextEncoder().encode(JSON.stringify({ ...parsed, error: { ...parsed.error, message: scrubbed } }));
  } catch {
    return body;
  }
}

function transportFailure(id: string, path: string, error: unknown): Response {
  const timedOut = error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError");
  console.error(`machine proxy ${id}${path}: ${timedOut ? "timed out" : "unreachable"}: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`);
  return timedOut
    ? fail("machine_timeout", "The PC did not answer in time; retry after reconnecting", 504)
    : fail("machine_unavailable", "The PC connection was interrupted; retry after reconnecting", 502);
}

/**
 * An answer this app will not pass on: too large to hold, or unreadable where it must be redacted.
 * Its fixed message names none of it; the browser shows it in the UI language by the code (apps/web/src/lib/api.ts).
 */
function unusableAnswer(id: string, path: string, error: RemoteResponseTooLarge | RemoteResponseInvalid): Response {
  const tooLarge = error instanceof RemoteResponseTooLarge;
  console.error(`machine proxy ${id}${path}: ${tooLarge ? "answer too large" : "answer unreadable"}`);
  return fail(tooLarge ? "remote_response_too_large" : "remote_response_invalid", error.message, 502);
}

interface ForwardRequest {
  readonly request: Request;
  readonly url: URL;
  readonly path: string;
  readonly id: string;
  readonly kind: ForwardKind;
  readonly readOnly: boolean;
  readonly owner: boolean;
  readonly herdrSidebar: MachineEventDocument["herdrSidebar"];
}

/** Forward a registered machine endpoint. Only an active request can hurry a disconnected PC's reconnect. */
export async function forwardMachineRequest(manager: Pick<MachineManager, "endpoint" | "retryNow" | "trackTerminal" | "refreshAfterMove" | "moveOfferSoon" | "list">, input: ForwardRequest): Promise<Response> {
  const { request, url, path, id, kind, readOnly, owner, herdrSidebar } = input;
  const movePath = kind === "move";
  const accountPc = kind === "account-pc";
  const accountRecords = kind === "account-records";
  const windowLinks = kind === "window-links";
  // A passive roster read (a watching device's, the passive route, or `?passive=1`) is asked of the PC's passive
  // route, which reads it without delivering queued input there. A PC without that route (0.5.16) answers it 404 and
  // gives no roster, never an active read; nor does a passive read or any read of a watcher hurry a disconnected
  // PC's reconnect, which reads its session actively.
  const passiveRoster = path === "session/passive" || (path === "session" && (readOnly || url.searchParams.get("passive") === "1"));
  const endpoint = manager.endpoint(id);
  if (!endpoint) {
    // nor does a read of its browser panels, which a shown panel's control asks again every few seconds
    const panelRead = request.method === "GET" && path.startsWith("browser-panels");
    if (!windowLinks && !readOnly && !passiveRoster && !panelRead) manager.retryNow(id);
    return fail("machine_offline", "This PC is disconnected", 503);
  }
  // Explicit header allowlist: cookies, browser Authorization, forwarded headers
  // and remote Set-Cookie never cross this boundary. No arbitrary target URLs.
  const headers = new Headers({ authorization: `Bearer ${endpoint.token}` });
  const contentType = request.headers.get("content-type");
  if (contentType) headers.set("content-type", contentType);
  const ifNoneMatch = request.headers.get("if-none-match");
  if (ifNoneMatch) headers.set("if-none-match", ifNoneMatch);
  // an SDK caller stays one on the receiving PC: a delegated pane's approvals there stay with its person
  if (fromSdkCaller(request.headers)) headers.set(SDK_CLIENT_HEADER, request.headers.get(SDK_CLIENT_HEADER)!);
  // The receiver's app mutation markers; this server has already checked the caller.
  if (movePath || accountPc) headers.set("x-herdr-update", "1");
  if (accountRecords || accountPc) headers.set("x-herdr-machine", "1");
  const abort = new AbortController();
  if (path === "fs/file") {
    // a file (a video, say) streams through, with its ranges, never held here; it can play for longer than any
    // request timeout
    const range = request.headers.get("range");
    if (range) headers.set("range", range);
    try {
      const response = await fetch(`${endpoint.url}/api/${path}${url.search}`, { method: request.method, headers, redirect: "error", signal: request.signal });
      const passed = new Headers({ "cache-control": "private, no-store", "x-content-type-options": "nosniff" });
      for (const name of ["content-type", "content-length", "content-range", "accept-ranges", "content-disposition"]) {
        const value = response.headers.get(name);
        if (value) passed.set(name, value);
      }
      // That PC's answer opens as this app's origin, so its own policy is never what holds here.
      // A PDF is drawn by the browser's viewer (which refuses a sandbox), as the local route does;
      // only an HTML answer asked to render is a page, named as HTML and nothing else: whatever
      // policy that PC names, the page policy this server gives its own pages (as that PC's bridge
      // answers, with no media address) is added after it, and of two policies the stricter holds;
      // anything else, an SVG asked to render too, gets the local route's policy.
      const type = passed.get("content-type")?.split(";")[0]?.trim().toLowerCase();
      if (type === "application/pdf") passed.set("content-type", "application/pdf");
      else if (type === "text/html" && url.searchParams.get("render") === "1") {
        const theirs = response.headers.get("content-security-policy");
        passed.set("content-type", "text/html; charset=utf-8");
        passed.set("content-security-policy", theirs ? `${theirs}, ${pagePolicy(null)}` : pagePolicy(null));
      } else passed.set("content-security-policy", FILE_POLICY);
      if (!response.ok && type === "application/json") {
        const raw = await readCapped(response, REMOTE_LIMITS.proxy);
        const scrubbed = scrubForwardedErrorBody(raw);
        passed.delete("content-length");
        return new Response(scrubbed, { status: response.status, headers: passed });
      }
      return new Response(response.body, { status: response.status, headers: passed });
    } catch (error) { return transportFailure(id, path, error); }
  }
  if (accountPc) {
    // passed on as it comes, never held: `pair` is a stream of lines whose first, `waiting`, tells the person to approve
    // on another device while that PC waits for a member's approval, up to 180 s there (machine-routing.ts machineRoute timeoutSeconds); held 200 s here
    try {
      const response = await fetch(`${endpoint.url}/api/${path}`, { method: "POST", headers, body: request.body, redirect: "error",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(path.endsWith("/pair") ? 200_000 : 75_000)]) });
      return new Response(response.body, { status: response.status, headers: {
        "content-type": response.headers.get("content-type") ?? "application/json", "cache-control": "no-store", "x-accel-buffering": "no",
        "x-content-type-options": "nosniff", "content-security-policy": "sandbox; default-src 'none'",
      } });
    } catch (error) { return transportFailure(id, path, error); }
  }
  // A watching device gets a plan card as the PC's screen shows it, never Claude's plan file:
  // the PC is asked for that (`plan=0`), and a PC that ignores the ask loses the file here.
  const watchedPrompt = readOnly && path === "pane/prompt";
  const target = new URL(`${endpoint.url}/api/${passiveRoster ? "session/passive" : path}${url.search}`);
  if (watchedPrompt) target.searchParams.set("plan", "0");
  // nor a browser panel's page: only who holds it and what was done there (packages/protocol/browser-control.ts)
  if (readOnly && /^browser-panels\/[^/]+\/control$/.test(path)) target.searchParams.set("frame", "0");
  // nor has it the PC run its shell profile again: the PC sees this server's full token, not the watch
  if (readOnly && (path === "agent-catalog" || path === "agents")) {
    target.searchParams.delete("recheck");
    target.searchParams.set("profile-recheck", "0");
  }
  if (readOnly && path === "usage/shared") target.searchParams.delete("refresh");
  // a read of that PC's account now only for a Disconnect, which waits for that PC's gap between reads; any other
  // fresh read would have it ask the account service at once, as often as asked (account/mailbox.ts freshen)
  if (path === "account/status" && target.searchParams.get("reason") !== "disconnect") target.searchParams.delete("fresh");
  let sent: ReadableStream | string | null = ["GET", "HEAD"].includes(request.method) ? null : request.body;
  // an older PC (0.5.16) still raises `fap-on.` cards (an agent's start on another PC) and takes this PC's own
  // credential as its owner's: only this PC's owner answers one through here, never a visitor who may drive its panes
  if (path === "pane/prompt/answer" && request.method === "POST" && !owner) {
    const text = await request.text();
    let answer: unknown = null;
    try { answer = JSON.parse(text); } catch { /* passed on: that PC answers a body it cannot read */ }
    if (isJsonObject(answer) && typeof answer.prompt_id === "string" && answer.prompt_id.startsWith("fap-on.")) return fail("owner_only", "Only the owner may answer this card.", 403);
    sent = text;
  }
  const untrack = manager.trackTerminal(id, () => abort.abort());
  const moved = path === "workspace/move" && request.method === "POST" ? manager.refreshAfterMove(id) : null;
  try {
    const response = await fetch(target, { method: request.method, headers, body: sent, redirect: "error", signal: AbortSignal.any([request.signal, abort.signal, AbortSignal.timeout(path === "runtime/move/install" ? 200_000 : slowMachinePath(path) ? 165_000 : 75_000)]) });
    if (passiveRoster && response.status >= 400 && response.status < 500) {
      await response.body?.cancel();
      return fail("watch_roster_unsupported", WATCH_ROSTER_UPDATE, 409);
    }
    if (moved && response.ok) moved();
    if (movePath && request.method !== "GET" && response.ok) manager.moveOfferSoon(id);
    const etag = response.headers.get("etag");
    const serverTime = response.headers.get("x-server-time");
    const retryAfter = response.status === 503 ? response.headers.get("retry-after") : null;
    // held whole before it is passed on (and parsed, for a watcher's prompt), so only up to a size
    let body: Uint8Array<ArrayBuffer> | null = response.status === 304 ? null : await readCapped(response, watchedPrompt ? REMOTE_LIMITS.watchedPrompt : REMOTE_LIMITS.proxy);
    if (movePath && tooOldToMove(manager.list().find((machine) => machine.id === id)?.kind, response.status, answerCode(body))) return fail("pc_update_required", PC_UPDATE_REQUIRED, 409);
    if (watchedPrompt && response.ok && body) {
      const answer = parseJson<PanePromptResponse>(body);
      if (answer.prompt?.plan_file !== undefined) {
        // the body is the plan file's text and the screen's is not in the answer: the card keeps
        // its question and options, without a body
        const { plan_file: _planFile, ...card } = answer.prompt;
        answer.prompt = { ...card, body: null };
      }
      if (answer.outcomes) answer.outcomes = answer.outcomes.map(({ preview: _preview, result_text: _resultText, ...outcome }) => outcome);
      body = new TextEncoder().encode(JSON.stringify(answer));
    }
    // a PC's session as the roster tells it, without the token values this server's rows hide (#2160)
    // any method the PC answers with a body (its route takes them all); a HEAD's is empty
    if ((path === "session" || path === "session/passive") && response.ok && body && body.byteLength > 0) {
      const answer = parseJson<{ snapshot?: SessionSnapshot }>(body);
      const shown = answer.snapshot && snapshotWithoutHiddenTokens(herdrSidebar?.get() ?? null, answer.snapshot);
      if (shown && shown !== answer.snapshot) body = new TextEncoder().encode(JSON.stringify({ ...answer, snapshot: shown }));
    }
    if (!response.ok && body && body.byteLength > 0) {
      body = scrubForwardedErrorBody(body);
    }
    return new Response(body, { status: response.status, headers: {
      "content-type": response.headers.get("content-type") ?? "application/json", "cache-control": "no-store", ...(etag ? { etag } : {}),
      // whatever type that PC names, its answer never runs as this app's origin
      "x-content-type-options": "nosniff", "content-security-policy": "sandbox; default-src 'none'",
      ...(retryAfter ? { "retry-after": retryAfter } : {}), ...(serverTime ? { "x-server-time": serverTime } : {}),
    } });
  } catch (error) {
    if (error instanceof RemoteResponseTooLarge || error instanceof RemoteResponseInvalid) return unusableAnswer(id, path, error);
    return transportFailure(id, path, error);
  }
  finally { untrack(); }
}
