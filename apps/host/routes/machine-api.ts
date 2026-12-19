import { forwardKind, machineRoute, nonCanonicalPath, type MachineRoute } from "../services/machines/machine-routing.ts";
import { forwardMachineRequest } from "../services/machines/machine-proxy.ts";
import { pcPanelRefusal, pcPanelRequest } from "../services/machines/pc-browser-panels.ts";
import { DELEGATION_REFUSALS } from "../../../packages/protocol/delegation.ts";
import { ACCOUNT_OWNER_ONLY, ACCOUNT_PC_OWNER_ONLY, mutatingMethod, proxyReadNeedsDrive } from "../services/access/permission-manager.ts";
import { machineVisibility, shownPairings, subscribeMachineEvents, type MachineEventDocument } from "../services/machines/machine-events.ts";
import { postedWire, rosterWire, wireMachine, wireMachineEvent, type WireMachine } from "../../../packages/protocol/compact-agents.ts";
import { isForwardBind, type MachineForwardRequest, type MachineForwardResponse, type MachineRoster, type PcInstallJob, type PcInstallRequest, type PcUpdateAll, type PcUpdateStarted, type SetupAction, type SetupRequest } from "../../../packages/protocol/machines.ts";
import type { DeviceStore } from "../services/access/devices.ts";
import { MachineManager, PcUpdateRefused, WindowPcError } from "../services/machines/machines.ts";
import { MachineActionRequired } from "../services/machines/machine-setup.ts";
import { MachineForwardError } from "../services/machines/port-forward.ts";
import { AccountPcError, type AccountPcFailure } from "../services/machines/account-pc-offer.ts";
import { TypedCodeError, type TypedCodeFailure } from "../../../packages/mux/relay-code-offer.ts";
import { SERVER_ID_PATTERN } from "../../../packages/protocol/relay-id.ts";
import { TargetAccountPcError } from "../../../packages/mux/relay-channel.ts";
import { TailnetPcError } from "../services/machines/tailnet-pcs.ts";
import { canSendSecret, sameOrigin } from "../services/access/machine-security.ts";
import { isJsonObject, jsonResponse, requestIdContext, setRequestRoute } from "../platform/http.ts";
import { logAccess } from "../platform/connection-diagnostics.ts";
import { updateRequestAllowed } from "../services/updates/update-api.ts";
import { crossSiteFileRead } from "../services/files/file-view.ts";
import { withoutHiddenTokens } from "../herdr-host/herdr-sidebar.ts";
import { moveAll, moveAllPlans } from "../services/machines/remote-move.ts";
import { ADDRESS_PC_WORDS, AddressPcError } from "../services/machines/address-pc.ts";

const fail = (code: string, message: string, status: number) => jsonResponse({ error: { code, message } }, status);

/**
 * Updating this PC's PCs, as switching its own runtime (dispatch.ts): only its owner, from this app's own page (the
 * update header, same origin, no query).
 */
const OWNER_ONLY = "Only the owner's own signed-in or paired devices can change this PC's PCs, from this app's own page.";
const MOVE_OWNER_ONLY = "Only the owner, from a device signed in or paired to drive this PC, can move another PC";
const MOVE_FROM_PAGE = "A move must come from this app's own page";
const WINDOW_PUBLIC_KEY = /^[A-Za-z0-9_-]{122}$/;
export const windowPcOnly = (): Response => fail("own_window_only", "Use account PCs from this PC's own window.", 403);

async function handleWindowPc(request: Request, action: string, manager: MachineManager, onRevoke?: (close: () => void) => () => void): Promise<Response> {
  if (action === "signs") {
    if (request.method !== "GET") return fail("method_not_allowed", "Use GET", 405);
    // the stream is the window's current sign-in key's: another key ends what the previous one opened
    const publicKey = new URL(request.url).searchParams.get("public_key");
    if (publicKey === null || !WINDOW_PUBLIC_KEY.test(publicKey)) return fail("invalid_body", "Expected the window's public sign-in key.", 400);
    const encoder = new TextEncoder();
    let cancel = (): void => {};
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        let unwatch: (() => void) | undefined;
        let unwatchRevoke: (() => void) | undefined;
        const finish = (closeBody: boolean): void => {
          if (closed) return;
          closed = true;
          request.signal.removeEventListener("abort", close);
          unwatch?.();
          unwatchRevoke?.();
          if (closeBody) controller.close();
        };
        const close = (): void => finish(true);
        cancel = () => finish(false);
        if (request.signal.aborted) { close(); return; }
        request.signal.addEventListener("abort", close, { once: true });
        const line = (value: unknown): void => {
          if (closed) return;
          if ((controller.desiredSize ?? 0) <= 0) { close(); return; }
          controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
        };
        unwatch = manager.watchWindowSigns({ send: line, close }, publicKey);
        unwatchRevoke = closed ? undefined : onRevoke?.(close);
        if (closed) { unwatch(); unwatchRevoke?.(); }
      },
      cancel() { cancel(); },
    }, { highWaterMark: 64 });
    return new Response(stream, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-accel-buffering": "no" } });
  }
  if (request.method !== "POST") return fail("method_not_allowed", "Use POST", 405);
  const body: unknown = await request.json().catch(() => null);
  if (!isJsonObject(body)) return fail("invalid_body", "Expected a JSON object", 400);
  if (action === "sign") {
    if (typeof body.id !== "string" || typeof body.signature !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(body.signature)) {
      return fail("invalid_body", "Expected a challenge id and signature", 400);
    }
    if (!await manager.answerWindowSign(body.id, body.signature)) return fail("unknown_challenge", "That challenge is no longer pending.", 404);
    return new Response(null, { status: 204 });
  }
  if (action === "close") {
    if (typeof body.server_id !== "string" || !SERVER_ID_PATTERN.test(body.server_id)) {
      return fail("invalid_body", "Expected a PC server_id", 400);
    }
    manager.closeAccountPc(body.server_id);
    return jsonResponse({ ok: true });
  }
  try {
    return jsonResponse({ machine: wireMachine(await manager.openAccountPc(body.pc, body.public_key,
      typeof body.refused_pairing === "string" ? body.refused_pairing : undefined, body.pressed === true), postedWire(body)) });
  } catch (error) {
    if (error instanceof AccountPcError && error.failure === "invalid") return fail("invalid_body", error.message, 400);
    if (!(error instanceof WindowPcError)) throw error;
    const status = { invalid_body: 400, already_listed: 409, machine_unavailable: 502, offer_changed: 502 }[error.code];
    return fail(error.code, error.message, status);
  }
}

/** POST /api/machines/relay/account/*: the status each refusal answers, as `account_pc_<failure>`. */
const ACCOUNT_PC_STATUS: Record<AccountPcFailure, number> = {
  invalid: 400, added: 409, self: 409, outdated: 409, offline: 502, throttled: 429, gone: 410, busy: 409, refused: 403, declined: 403, unanswered: 504, cancelled: 499,
};

/** POST /api/machines/relay/code: why a typed code found no PC, as `typed_code_<failure>` (the app words each one). */
const CODE_FAILURES: Record<TypedCodeFailure, [string, number]> = {
  "not-a-code": ["A code has ten letters and digits", 400],
  "no-pc": ["No PC shows this code", 404],
  wrong: ["That code did not work", 400],
  expired: ["That code ran out", 410],
  busy: ["Another device is trying this code", 409],
  unreachable: ["The relay could not be reached", 502],
  forged: ["The answer did not come from a PC this app can pair with", 502],
};

/**
 * How far one browser's machine events may fall behind before its stream is ended (it reconnects and
 * reads the roster afresh). Counted in bytes, not frames: a burst of status changes from 20 or more
 * agents queues more small frames than a frame count allowed before the browser has read any.
 * A frame larger than this (the roster of thousands of panes) is let through on top of it while it
 * is still queued, never afterwards, so a stream opening with one does not end at its next frame.
 */
export const MACHINE_EVENTS_QUEUE_BYTES = 4 * 1024 * 1024;
export const MACHINE_EVENTS_TOTAL_BYTES = 32 * 1024 * 1024;
export const MACHINE_EVENTS_STALL_MS = 30_000;
export const MACHINE_EVENTS_CEILING_BYTES = 64 * 1024 * 1024;
export const machineEventsClock = {
  now: (): number => performance.now(),
  heartbeat: (send: () => void): ReturnType<typeof setInterval> => setInterval(send, 15_000),
};

export interface EventStreamBudget {
  reserve(bytes: number): boolean;
  release(bytes: number): void;
}

interface EventsQueue { queued: () => number; taken: () => number; drop: () => void; told: number; seenTaken: number; movedAt: number }
const observe = (queue: EventsQueue, now: number): void => {
  const taken = queue.taken();
  if (taken !== queue.seenTaken || queue.queued() === 0) { queue.seenTaken = taken; queue.movedAt = now; }
};
const eventsQueues = new Set<EventsQueue>();
let toldTotal = 0;
const forgetQueue = (queue: EventsQueue): void => {
  if (!eventsQueues.delete(queue)) return;
  toldTotal -= queue.told;
  queue.told = 0;
};
export const machineEventsQueuedBytes = (): number => {
  let total = 0;
  for (const queue of eventsQueues) total += queue.queued();
  return total;
};

interface MachineRequestOptions extends Pick<MachineEventDocument, "preferences" | "herdrSidebar" | "seen" | "browserPanels" | "pairings"> {
  readonly onRevoke?: ((close: () => void) => () => void) | undefined;
  readonly relayBudget?: EventStreamBudget | undefined;
  readonly readOnly?: boolean;
  readonly owner?: boolean;
  readonly accountOpensAll?: boolean;
  readonly source?: Pick<DeviceStore, "accountPolicyActive" | "accountError">;
  readonly ovisPort?: number | undefined;
  readonly ownWindow?: boolean;
  readonly target?: MachineRoute;
  /** the caller may be the person's side of a browser panel's control (browser-routes.ts personCaller) */
  readonly person?: boolean;
}

export async function handleMachineRequest(request: Request, manager: MachineManager, options: MachineRequestOptions = {}): Promise<Response> {
  const { onRevoke, preferences, herdrSidebar, seen, browserPanels, pairings, relayBudget, readOnly = false, owner = false,
    accountOpensAll = false, source, ovisPort, ownWindow = false } = options;
  const url = new URL(request.url);
  const route = options.target?.pathname === url.pathname ? options.target : machineRoute(url.pathname);
  const { windowAction: windowPc, parts, path } = route;
  if (windowPc && !ownWindow) return windowPcOnly();
  // A PC's file opens as this PC's /api/fs/file does, from any navigation: reading it changes
  // nothing, and Chrome on Android shows a PDF in the viewer's frame as an "Open" button whose
  // navigation is cross-site. Every other PC route still answers only this app.
  const fileRead = ["GET", "HEAD"].includes(request.method) && route.id !== undefined && path === "fs/file";
  if (!fileRead && !sameOrigin(request)) return fail("invalid_origin", "Use PC controls from this app", 403);
  // a navigation may open a PC's file from anywhere; another page loading it as a picture may not
  if (fileRead && crossSiteFileRead(request)) return fail("cross_site", "A file is read from this app or opened in a tab, not loaded by another page", 403);
  if (!["GET", "HEAD"].includes(request.method) && request.headers.get("x-herdr-machine") !== "1") return fail("invalid_machine_request", "Use PC controls from this app", 403);
  // A standalone machine request observes the same canonical path rule as the host.
  if (nonCanonicalPath(url.pathname)) return fail("not_found", "not found", 404);
  if (windowPc) {
    setRequestRoute(url.pathname);
    return handleWindowPc(request, windowPc, manager, onRevoke);
  }
  // one rule for every change to this PC's PCs (adding, setting up, approving, updating, turning on or off, removing,
  // its settings): the owner from any device he signed in or paired himself, from this app's own page. A PC's own
  // routes (its panes, workspaces and files, MACHINE_PROXY_PATH) are driven as this PC's are, and keep their rules
  const visibility = machineVisibility(manager, ownWindow);
  const forwarding = forwardKind(route, request.method, manager, accountOpensAll, ownWindow);
  // a task is made and cancelled on the PC both panes run on: through this one, the asker's device would not go along
  if (!route.localAlias && (route.path === "delegations/create" || route.path === "delegations/cancel")) {
    return fail("delegation_remote_unsupported", DELEGATION_REFUSALS.remote_unsupported, 409);
  }
  // Permission to drive a screen as a guest does not grant execution under a peer PC's credential.
  if ((route.path === "commands/exec" || route.path === "commands/jobs" || route.path === "commands/worker" || route.path === "commands/artifact") && (!owner || readOnly)) return fail("owner_only", OWNER_ONLY, 403);
  // a paired PC's own panels: read, closed and the person's side passed on, to that PC alone (pc-browser-panels.ts)
  const panels = forwarding === "api" ? pcPanelRequest(route.path, request.method) : null;
  if (panels !== null) {
    const kind = route.id === undefined ? undefined : manager.kindOf(route.id);
    const refused = pcPanelRefusal(panels, kind === undefined ? undefined : { kind }, options.person === true);
    if (refused) return fail(refused.code, refused.message, refused.status);
  }
  if (forwarding === "account-records" && !owner) return fail("owner_only", ACCOUNT_OWNER_ONLY, 403);
  if (forwarding === "account-pc" && !owner) return fail("owner_only", ACCOUNT_PC_OWNER_ONLY, 403);
  const managing = mutatingMethod(request.method) && (forwarding === null || forwarding === "move");
  if (managing && !(owner && updateRequestAllowed(request))) return fail("forbidden", OWNER_ONLY, 403);
  if (request.method === "POST" && (parts.join("/") === "relay" || parts.join("/") === "relay/code" || parts.join("/") === "tailnet") && source?.accountPolicyActive()) {
    if (source.accountError !== null) return fail("pc_add_account_unavailable", "Can't add a PC right now. Try again in a moment.", 409);
    return fail("pc_add_source_bound", "This PC is in an account. Add PCs from your account.", 409);
  }
  try {
    if (!parts.length && request.method === "GET") {
      setRequestRoute("/api/machines");
      const asked = url.searchParams.getAll("verify_source_boot");
      // as the machine events tell it, for every answer below: without the token values herdr's rows hide
      // (withoutHiddenTokens), and without a PC's own agent_refs (wireMachine)
      // the PCs the own window opened are that window's alone (machine-events.ts `hidden`)
      const listed = () => ownWindow ? shownPairings(manager.list()) : manager.list().filter((machine) => !visibility.hidden?.(machine.id));
      const wire = rosterWire(url.searchParams);
      const shown = () => withoutHiddenTokens(herdrSidebar?.get() ?? null, listed()).map((machine) => wireMachine(machine, { ...wire, compact: false }));
      if (asked.length === 0) {
        if (!wire.compact) return jsonResponse({ machines: shown() } satisfies MachineRoster);
        return jsonResponse({ machines: shown().map((machine) => wireMachine(machine, wire)) } satisfies { machines: WireMachine[] });
      }
      if (asked.length > 1 || asked[0] === "") return fail("invalid_query", "verify_source_boot names one PC", 400);
      // a proof can start an active read of that PC's session (MachineManager.proved), which a watcher never causes;
      // its client takes a refusal as a server that proves nothing (apps/web/src/lib/api.ts verifySourceBoot)
      if (readOnly) return fail("read_only", "this device can only watch", 403);
      const machineId = asked[0]!;
      const proof = await manager.verifySourceBoot(machineId, request.signal);
      if ("refused" in proof) {
        if (proof.refused === "unknown") return fail("machine_not_found", "PC not found", 404);
        const response = fail("source_unverified", proof.refused === "interval" ? "This PC's server was asked a moment ago; ask again shortly" : "This PC's server could not be verified now", 503);
        response.headers.set("cache-control", "no-store");
        if (proof.refused === "interval") response.headers.set("retry-after", "1");
        return response;
      }
      return jsonResponse({ machines: shown(), verified_source_boot: { machine_id: machineId, boot_id: proof.boot_id } } satisfies MachineRoster, 200, { "cache-control": "no-store" });
    }
    if (parts[0] === "events" && parts.length === 1 && request.method === "GET") {
      setRequestRoute("/api/machines/events");
      let stop: (() => void) | undefined;
      let unwatchDevice: (() => void) | undefined;
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      let close = () => {};
      let drop = () => {};
      let queue: EventsQueue | undefined;
      let charged = 0;
      let accountTaken = () => {};
      const aborted = () => drop();
      const cleanup = () => {
        stop?.(); unwatchDevice?.(); clearInterval(heartbeat);
        request.signal.removeEventListener("abort", aborted);
        if (queue) forgetQueue(queue);
        relayBudget?.release(charged);
        charged = 0;
      };
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          let closed = false;
          close = () => { if (closed) return; closed = true; cleanup(); try { controller.close(); } catch {} };
          // fallen behind, refused or gone: an error, not a close, so what waits is dropped instead of still delivered
          drop = () => { if (closed) return; closed = true; cleanup(); try { controller.error(new Error("machine events: stream ended")); } catch {} };
          // a revoked device that keeps up gets a clean end; one with a backlog waiting is not reading it, so that is dropped
          unwatchDevice = onRevoke?.(() => { if ((queue?.queued() ?? 0) > 0) drop(); else close(); });
          // Registration itself can end the stream before its unsubscribe function is returned.
          if (closed) { unwatchDevice?.(); return; }
          const queued = () => MACHINE_EVENTS_QUEUE_BYTES - (controller.desiredSize ?? MACHINE_EVENTS_QUEUE_BYTES);
          accountTaken = () => {
            if (!relayBudget || closed) return;
            const remaining = Math.max(0, queued());
            relayBudget.release(charged - remaining);
            charged = remaining;
          };
          let written = 0;
          const large: { end: number; bytes: number }[] = [];
          const largeQueued = (): number => {
            const left = written - queued();
            while (large.length > 0 && large[0]!.end <= left) large.shift();
            return large.reduce((most, frame) => Math.max(most, frame.bytes), 0);
          };
          const own: EventsQueue = { queued, taken: () => written - queued(), drop, told: 0, seenTaken: 0, movedAt: machineEventsClock.now() };
          queue = own;
          eventsQueues.add(own);
          const retell = (): void => { const now = queued(); toldTotal += now - own.told; own.told = now; };
          const stalled = (other: EventsQueue, now: number): boolean => other.told > 0 && now - other.movedAt >= MACHINE_EVENTS_STALL_MS;
          const send = (text: string) => {
            if (closed) return;
            accountTaken();
            if (relayBudget) {
              const size = Buffer.byteLength(text);
              if (!relayBudget.reserve(size)) { drop(); return; }
              charged += size;
            }
            const bytes = encoder.encode(text);
            const now = machineEventsClock.now();
            retell();
            observe(own, now);
            const counted = bytes.byteLength > MACHINE_EVENTS_QUEUE_BYTES ? Math.min(bytes.byteLength, largeQueued()) : bytes.byteLength;
            if (own.told - largeQueued() + counted > MACHINE_EVENTS_QUEUE_BYTES) { drop(); return; }
            if (toldTotal + bytes.byteLength > MACHINE_EVENTS_TOTAL_BYTES) {
              toldTotal = 0;
              for (const other of eventsQueues) { other.told = other.queued(); toldTotal += other.told; observe(other, now); }
              while (toldTotal + bytes.byteLength > MACHINE_EVENTS_TOTAL_BYTES) {
                let most: EventsQueue | undefined;
                for (const other of eventsQueues) if (stalled(other, now) && (most === undefined || other.told > most.told)) most = other;
                if (most === undefined) break;
                most.drop();
                if (most === own) return;
              }
              if (toldTotal + bytes.byteLength > MACHINE_EVENTS_CEILING_BYTES && toldTotal - own.told > 0) { drop(); return; }
            }
            try { controller.enqueue(bytes); } catch { drop(); return; }
            written += bytes.byteLength;
            if (bytes.byteLength > MACHINE_EVENTS_QUEUE_BYTES) large.push({ end: written, bytes: bytes.byteLength });
            retell();
          };
          const wire = rosterWire(url.searchParams);
          // `browser-panels` only to a stream that asked for it (browser_panels=1): an older client would not know it
          stop = subscribeMachineEvents({ manager, preferences, herdrSidebar, seen, browserPanels: wire.browserPanels ? browserPanels : undefined, pairings, ...visibility },
            (event) => send(`data: ${JSON.stringify(wireMachineEvent(event, wire))}\n\n`));
          if (closed) { stop(); return; }
          // Named SSE event so EventSource clients can observe liveness via addEventListener("heartbeat")
          // without triggering onmessage or breaking existing data-only event parsers.
          heartbeat = machineEventsClock.heartbeat(() => send("event: heartbeat\ndata: {}\n\n"));
          request.signal.addEventListener("abort", aborted, { once: true });
          if (request.signal.aborted) aborted();
        },
        pull() { accountTaken(); },
        cancel() { close(); },
      }, new ByteLengthQueuingStrategy({ highWaterMark: MACHINE_EVENTS_QUEUE_BYTES }));
      return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" } });
    }
    if (parts[0] === "relay" && parts.length === 1 && request.method === "POST") {
      setRequestRoute("/api/machines/relay");
      // the link holds a one-time pairing code, a secret like an SSH password
      if (!canSendSecret(request)) return fail("https_required", "A pairing link requires HTTPS or localhost", 403);
      const body: unknown = await request.json().catch(() => null);
      if (!isJsonObject(body)) return fail("invalid_body", "Expected a pairing link", 400);
      return jsonResponse({ machine: wireMachine(await manager.addRelay(body.link, body.name, body.found), postedWire(body)) }, 201);
    }
    // Add a connection → Direct, an https address: only a window direct to this PC that drives it gets here (dispatch.ts)
    if (parts[0] === "address" && parts.length === 1 && request.method === "POST") {
      setRequestRoute("/api/machines/address");
      // the code that PC shows is a secret, like an SSH password
      if (!canSendSecret(request)) return fail("https_required", "A pairing code requires HTTPS or localhost", 403);
      const body: unknown = await request.json().catch(() => null);
      if (!isJsonObject(body)) return fail("invalid_body", "Expected an address and a code", 400);
      try { return jsonResponse({ machine: wireMachine(await manager.addAddress(body.address, body.code, body.name), postedWire(body)) }, 201); }
      catch (error) {
        if (!(error instanceof AddressPcError)) throw error;
        const [message, status] = ADDRESS_PC_WORDS[error.failure];
        return fail(`address_pc_${error.failure}`, message, status);
      }
    }
    if (parts[0] === "relay" && parts[1] === "code" && parts.length === 2 && request.method === "POST") {
      setRequestRoute("/api/machines/relay/code");
      // the code is a secret, and what it finds holds the other PC's one-time pairing code, which stays on this server
      if (!canSendSecret(request)) return fail("https_required", "A pairing code requires HTTPS or localhost", 403);
      const body: unknown = await request.json().catch(() => null);
      if (!isJsonObject(body)) return fail("invalid_body", "Expected a pairing code", 400);
      try { return jsonResponse(await manager.relayFoundByCode(body.code, request.signal)); }
      catch (error) {
        if (!(error instanceof TypedCodeError)) throw error;
        const [message, status] = CODE_FAILURES[error.failure];
        return fail(`typed_code_${error.failure}`, message, status);
      }
    }
    // Add a connection → Ovis relay: another PC of the account, vouched for by this window's admission (docs/remote-pcs.md,
    // "Through the relay"). Only a device that drives this PC, directly or over the relay, gets here (dispatch.ts)
    if (parts[0] === "relay" && parts[1] === "account" && parts.length === 3) {
      setRequestRoute(`/api/machines/relay/account/${parts[2]}`);
      if (readOnly) return fail("read_only", "this device can only watch", 403);
      if (request.method !== "POST") return fail("method_not_allowed", "Use POST", 405);
      const body: unknown = await request.json().catch(() => null);
      if (!isJsonObject(body)) return fail("invalid_body", "Expected a PC of the account", 400);
      const refused = (error: unknown): Response => {
        if (!(error instanceof AccountPcError)) throw error;
        const headers = error.retryAfterMs !== undefined
          ? { "retry-after": String(Math.max(1, Math.ceil(error.retryAfterMs / 1000))) }
          : undefined;
        return jsonResponse({ error: { code: `account_pc_${error.failure}`, message: error.message } }, ACCOUNT_PC_STATUS[error.failure], headers);
      };
      if (parts[2] === "check") {
        try { return jsonResponse({ pcs: await manager.checkAccountPcs(body.pcs) }, 200, { "cache-control": "no-store" }); }
        catch (error) { return refused(error); }
      }
      if (parts[2] === "start") {
        try { return jsonResponse(await manager.startAccountPc(body.pc)); }
        catch (error) { return refused(error); }
      }
      if (parts[2] === "pair") {
        const requestId = requestIdContext.getStore()?.id;
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const line = (value: unknown): void => { try { controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`)); } catch {} };
            void manager.pairAccountPc(body.ticket, () => line({ waiting: true }), request.signal)
              .then((machine) => line({ machine }), (error: unknown) => {
                const code = error instanceof AccountPcError ? `account_pc_${error.failure}` as const : "internal_error";
                logAccess({ event: "relay.account_pc.failed", code, request_id: requestId });
                line({ error: { code, message: error instanceof Error ? error.message : String(error) } });
              })
              .finally(() => { try { controller.close(); } catch {} });
          },
        });
        return new Response(stream, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-accel-buffering": "no" } });
      }
      return fail("not_found", "not found", 404);
    }
    if (parts[0] === "ssh-candidates" && parts.length === 1) {
      setRequestRoute("/api/machines/ssh-candidates");
      // adding a PC is a driving device's; a watching one is not told which hosts this PC knows either
      if (readOnly) return fail("read_only", "this device can only watch", 403);
      if (request.method !== "GET") return fail("method_not_allowed", "Use GET", 405);
      return jsonResponse({ pcs: await manager.listSshCandidates() }, 200, { "cache-control": "no-store" });
    }
    if (parts[0] === "tailnet" && parts.length === 1) {
      setRequestRoute("/api/machines/tailnet");
      // adding a PC is a driving device's; a watching one is not told which PCs are there either
      if (readOnly) return fail("read_only", "this device can only watch", 403);
      if (request.method === "GET") return jsonResponse({ pcs: await manager.listTailnet() }, 200, { "cache-control": "no-store" });
      if (request.method !== "POST") return fail("method_not_allowed", "Use GET or POST", 405);
      const body: unknown = await request.json().catch(() => null);
      if (!isJsonObject(body)) return fail("invalid_body", "Expected the address of a PC found on Tailscale", 400);
      try { return jsonResponse({ machine: wireMachine(await manager.addTailnet(body.url), postedWire(body)) }, 201); }
      catch (error) {
        if (error instanceof TypedCodeError) {
          const [message, status] = CODE_FAILURES[error.failure];
          return fail(`typed_code_${error.failure}`, message, status);
        }
        if (!(error instanceof TailnetPcError)) throw error;
        return fail(`tailnet_${error.failure}`, error.message, error.failure === "not_found" ? 404 : error.failure === "unreachable" ? 502 : 409);
      }
    }
    if (parts[0] === "setup") {
      if (parts.length === 1 && request.method === "POST") {
        setRequestRoute("/api/machines/setup");
        const body = await request.json() as SetupRequest;
        // a setup that updates what runs there is an update of that PC: the owner's only, as above
        // the addresses its one-job-per-PC check compares, resolved first (ssh -G, off the event loop, 3 s at most)
        await manager.resolveFor(body);
        return jsonResponse(manager.setup(body), 202);
      }
      if (parts.length === 2) {
        setRequestRoute("/api/machines/setup/:job_id");
        const action = request.method === "POST" ? await request.json().catch(() => null) as SetupAction | null : null;
        const job = manager.job(parts[1]!);
        if (!job) return fail("job_not_found", "Setup job not found", 404);
        if (request.method === "POST") {
          if (!isJsonObject(action)) return fail("invalid_body", "Expected a setup action", 400);
          if (action.action === "answer" && job.challenge?.kind === "secret" && !canSendSecret(request)) return fail("https_required", "Passwords and key passphrases require HTTPS or localhost", 403);
          manager.action(parts[1]!, action);
        } else if (request.method === "DELETE") manager.action(parts[1]!, { action: "cancel" });
        else if (request.method !== "GET") return fail("method_not_allowed", "Use GET, POST or DELETE", 405);
        return jsonResponse(manager.job(parts[1]!));
      }
    }
    if (parts[0] === "settings" && parts.length === 1) {
      setRequestRoute("/api/machines/settings");
      if (request.method === "GET") return jsonResponse(manager.settings());
      if (request.method !== "PATCH") return fail("method_not_allowed", "Use GET or PATCH", 405);
      const patch = await request.json();
      if (!isJsonObject(patch)) return fail("invalid_body", "Expected PC settings", 400);
      return jsonResponse(manager.updateSettings(patch));
    }
    if (parts[0] === "install" && parts.length <= 2) {
      // its jobs name SSH addresses and PCs: read by the owner only (the change itself takes the guard above)
      if (!owner) return fail("forbidden", OWNER_ONLY, 403);
      if (parts.length === 1) {
        setRequestRoute("/api/machines/install");
        if (request.method !== "POST") return fail("method_not_allowed", "Use POST", 405);
        const body: unknown = await request.json().catch(() => null);
        if (!isJsonObject(body)) return fail("invalid_body", "Expected an SSH address, or the machine_id of a PC added here", 400);
        await manager.resolveFor(body);
        try { return jsonResponse(manager.install(body as unknown as PcInstallRequest) satisfies PcInstallJob, 202); }
        catch (error) {
          if (error instanceof PcUpdateRefused) return fail("install_unavailable", error.message, 409);
          throw error;
        }
      }
      setRequestRoute("/api/machines/install/:job_id");
      if (request.method === "DELETE") manager.cancelInstall(parts[1]!);
      else if (request.method !== "GET") return fail("method_not_allowed", "Use GET or DELETE", 405);
      const job = manager.installJob(parts[1]!);
      return job ? jsonResponse(job) : fail("job_not_found", "Install job not found", 404);
    }
    if (parts[0] === "update-all" && parts.length === 1) {
      setRequestRoute("/api/machines/update-all");
      if (request.method !== "POST") return fail("method_not_allowed", "Use POST", 405);
      return jsonResponse(manager.updateAll(ownWindow) satisfies PcUpdateAll, 202);
    }
    if (parts[0] === "runtime" && parts[1] === "move-all" && parts.length === 2) {
      setRequestRoute("/api/machines/runtime/move-all");
      if (readOnly) return fail("read_only", "this device can only watch", 403);
      if (!owner) return fail("forbidden", MOVE_OWNER_ONLY, 403);
      if (request.method !== "POST") return fail("method_not_allowed", "Use POST", 405);
      if (!updateRequestAllowed(request)) return fail("forbidden", MOVE_FROM_PAGE, 403);
      const plans = moveAllPlans(await request.json().catch(() => null), manager.list().length);
      if (!plans) return fail("invalid_body", "Expected { plans: [{ machine_id, revision }] }, each PC once", 400);
      if (plans.some(({ machine_id }) => visibility.hidden?.(machine_id))) return fail("read_only", "this device can only watch", 403);
      return jsonResponse(await moveAll(manager, plans), 202);
    }
    const id = parts[0]!;
    if (parts.length === 2 && path === "forward") {
      setRequestRoute("/api/machines/:machine_id/forward");
      if (request.method !== "POST") return fail("method_not_allowed", "Use POST", 405);
      if (readOnly) return fail("read_only", "this device can only watch", 403);
      const revoke = new AbortController();
      const unwatch = onRevoke?.(() => revoke.abort());
      const signal = AbortSignal.any([request.signal, revoke.signal]);
      try {
        const body: unknown = await request.json().catch(() => null);
        if (signal.aborted) return fail("forward_cancelled", "Opening this SSH port forward was cancelled", 499);
        if (!isJsonObject(body) || Object.keys(body).some((key) => key !== "port" && key !== "bind")
          || typeof body.port !== "number" || !Number.isInteger(body.port) || body.port < 1 || body.port > 65535
          || (body.bind !== undefined && (typeof body.bind !== "string" || !isForwardBind(body.bind)))) {
          return fail("invalid_body", "Expected an integer port from 1 to 65535 and, optionally, a loopback address", 400);
        }
        const input: MachineForwardRequest = { port: body.port, bind: body.bind };
        const bind = input.bind ?? "127.0.0.1";
        const port = await manager.forwardWebPort(id, input.port, bind, ovisPort ?? Number(url.port || (url.protocol === "https:" ? 443 : 80)), signal);
        if (signal.aborted) return fail("forward_cancelled", "Opening this SSH port forward was cancelled", 499);
        return jsonResponse({ url: `http://${bind}:${port}` } satisfies MachineForwardResponse);
      } catch (error) {
        if (!(error instanceof MachineForwardError)) throw error;
        const status = { machine_not_found: 404, forward_failed: 502, machine_offline: 503, forward_not_ssh: 409, forward_busy: 409, forward_full: 409, forward_cancelled: 499 }[error.code];
        return fail(error.code, error.message, status);
      } finally { unwatch?.(); }
    }
    if (parts.length === 2 && parts[1] === "update") {
      setRequestRoute("/api/machines/:machine_id/update");
      if (request.method === "DELETE") return jsonResponse({ cancelled: manager.cancelUpdate(id) });
      if (request.method !== "POST") return fail("method_not_allowed", "Use POST or DELETE", 405);
      const text = await request.text();
      let body: unknown = {};
      if (text.trim() !== "") { try { body = JSON.parse(text); } catch { body = null; } }
      const shown = isJsonObject(body) ? body.revision : undefined;
      if (!isJsonObject(body) || shown !== undefined && typeof shown !== "string") return fail("invalid_body", "Expected nothing, or { revision } of the offer shown", 400);
      try { return jsonResponse(manager.update(id, shown as string | undefined) satisfies PcUpdateStarted, 202); }
      catch (error) {
        if (error instanceof PcUpdateRefused || error instanceof MachineActionRequired) return fail("update_unavailable", error.message, 409);
        throw error;
      }
    }
    if (parts.length === 2 && parts[1] === "security-notice-seen" && request.method === "POST") {
      setRequestRoute("/api/machines/:machine_id/security-notice-seen");
      const text = await request.text();
      let body: unknown = null;
      try { body = JSON.parse(text); } catch { body = null; }
      if (!isJsonObject(body) || typeof body.carrier !== "string") return fail("invalid_body", "Expected { carrier } of the notice shown", 400);
      let seen: boolean;
      try { seen = await manager.securityNoticeSeen(id, body.carrier); }
      catch (error) {
        console.warn("Ovis: the downgrade notice stays owed", error instanceof Error ? error.name : error);
        return fail("notice_not_saved", "This PC could not keep the notice as seen. It shows again.", 503);
      }
      return seen ? new Response(null, { status: 204 }) : fail("no_notice", "This PC's connection names no such downgrade", 409);
    }
    if (parts.length === 2 && parts[1] === "update-bridge" && request.method === "POST") {
      setRequestRoute("/api/machines/:machine_id/update-bridge");
      const text = await request.text();
      const body: unknown = text.trim() === "" ? {} : (() => { try { return JSON.parse(text); } catch { return null; } })();
      const shown = isJsonObject(body) ? body.revision : undefined;
      if (!isJsonObject(body) || shown !== undefined && typeof shown !== "string") return fail("invalid_body", "Expected nothing, or { revision } of the offer shown", 400);
      await manager.resolveFor({ machine_id: id });
      return jsonResponse(manager.updateBridge(id, false, shown as string | undefined), 202);
    }
    if (parts.length === 1 && request.method === "PATCH") {
      setRequestRoute("/api/machines/:machine_id");
      const patch = await request.json();
      if (!isJsonObject(patch)) return fail("invalid_body", "Expected a PC update", 400);
      manager.patch(id, patch); return jsonResponse({ ok: true });
    }
    if (parts.length === 1 && request.method === "DELETE") { setRequestRoute("/api/machines/:machine_id"); manager.remove(id); return jsonResponse({ ok: true }); }
    if (readOnly && proxyReadNeedsDrive(path)) return fail("read_only", "this device can only watch", 403);
    const movePath = forwarding === "move";
    // a move's plan names every pane's folder and conversation, and the rest move or end them: a driving device's only
    if (readOnly && movePath) return fail("read_only", "this device can only watch", 403);
    if (movePath && !owner) return fail("forbidden", MOVE_OWNER_ONLY, 403);
    // that PC refuses a move route with a query (updateRequestAllowed), which would read as an Ovis too old below
    if (movePath && url.search !== "") return fail("invalid_query", "The move routes take no query", 400);
    if (movePath && request.method !== "GET" && !updateRequestAllowed(request)) return fail("forbidden", MOVE_FROM_PAGE, 403);
    if (forwarding !== null) {
      // `path` is a finite endpoint literal, never the machine id or an arbitrary suffix; a panel's ID is left out too
      setRequestRoute(`/api/machines/:machine_id/${panels !== null && panels !== "refused" ? panels.route : path}`);
      // Check before borrowing the PC credential even when the machine handler runs on its own.
      if (readOnly && mutatingMethod(request.method)) return fail("read_only", "this device can only watch", 403);
      return await forwardMachineRequest(manager, { request, url, id, path, kind: forwarding, readOnly, owner, herdrSidebar });
    }
    return fail("not_found", "Unknown PC endpoint", 404);
  } catch (e) {
    if (e instanceof TargetAccountPcError) return fail("pc_add_target_bound", e.message, 409);
    return fail("machine_request_failed", e instanceof Error ? e.message : String(e), 400);
  }
}
