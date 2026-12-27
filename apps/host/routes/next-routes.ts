import { type AlertDevice, BrowserInput, type Notices, type Way, WayKey } from "../../../next/protocol/v1.ts";
import { isDone, type Wired } from "../../../next/server/terminals.ts";
import { BROWSER_REFUSALS } from "../../../packages/protocol/browser-panel.ts";
import { type AlertPrefs, isAlertLanguage } from "../../../packages/protocol/notify-policy.ts";
import { jsonResponse, setRequestRoute } from "../platform/http.ts";
import { connectionData } from "../core/index.ts";
import type { FrameRecorder, PageFrame } from "../services/access/audit-log.ts";
import { nextPath } from "../services/access/auth.ts";
import { lanExposed } from "../services/access/access.ts";
import { type DeviceStore, streamKeys } from "../services/access/devices.ts";
import { decoded } from "../services/access/next-audit.ts";
import { cameBy } from "../services/next-counts.ts";
import { sameOrigin } from "../services/access/machine-security.ts";
import { passOn, passOnSocket } from "../services/machines/next-pcs.ts";
import type { RelayStatus } from "../../../packages/protocol/protocol.ts";
import { relayNoticeFromStatus, type RelayNoticeKind } from "../../../packages/protocol/relay-notice.ts";
import { personCaller } from "./browser-routes.ts";
import { waitingJoins } from "./machine-pairing-events.ts";
import { NO_ROUTE, type RouteAnswer, type RouteRequest } from "./route-request.ts";
import { TUNNEL } from "./tunnel.ts";

/** Who has no device of their own here: let in because nothing on this PC is locked. */
const OPEN = "open";
/** The owner of an alert, as the devices of this PC and its own alerts name it. */
export const deviceOf = (owner: string | null): string | null | undefined => owner === OPEN ? undefined : owner;
/** What a device wishes to hear of, as today's alerts and as the new ones name it. */
export const choicesOf = ({ wishes: { questions, permissions = questions, finished, failed, workers = false, off = [] }, language }: AlertDevice): AlertPrefs => ({ input: questions, permission: permissions, done: finished, error: failed, workers, pcs_off: off, ...isAlertLanguage(language) && { language } });
export const wishesOf = ({ input, permission = input, done, error = true, workers = false, pcs_off: off = [] }: AlertPrefs): AlertDevice["wishes"] => ({ questions: input, permissions: permission, finished: done, failed: error, workers, off });

/** What the owner of an alert may do now, for next/server: a device paired to watch gets the alert, never its buttons. While a removal could not be written nobody knows whose it was, and only this PC itself is let in. */
export const alertAccess = (devices: Pick<DeviceStore, "gated" | "failsClosed" | "has" | "canDrive">) => (owner: string | null): "all" | "watch" | null =>
  owner === null || (owner === OPEN && !devices.gated) ? "all" : owner === OPEN || devices.failsClosed || !devices.has(owner) ? null : devices.canDrive(owner) ? "all" : "watch";

/**
 * The one door from this host to the new Ovis (next/server), of this PC or behind `/pc/:id` of another one. Who may come
 * in is decided before it, as for every route here; next/ itself knows neither devices nor tokens.
 */
export function nextRoutes(route: RouteRequest): RouteAnswer | Promise<RouteAnswer> {
  const { request, url, pathname, ctx, permissions, loopback, requestIngress, actor } = route;
  const { next, devices, core: { machines } } = ctx.services, path = nextPath(pathname);
  if (path === null) return NO_ROUTE;
  const pc = pathname === path ? null : pathname.split("/")[2]!;
  setRequestRoute(pc === null ? "/v1" : "/pc/:id/v1");
  const until = permissions.streamLifetime(devices), owner = permissions.alertOwner === undefined ? OPEN : permissions.alertOwner, [, pane, line] = LINE.exec(path) ?? [];
  // only `upgrade` knows whether it can be one: what comes through the relay has no header that says so
  const relay = pc === null ? next.socket(url, !permissions.readOnly, until, owner)
    : machines && line ? passOnSocket(machines, pc, path + url.search, permissions.readOnly) : null;
  // nor does another page draw a file of another PC, which cannot see who asks
  if ((relay || pc !== null) && !sameOrigin(request)) return failure(403, "invalid_origin", "Another page asks for this");
  // an agent of this PC would see there what a person does in the page they took from it, or give it a file: one that forges a window's request is not told apart
  if ((relay && line === "browser" || path === "/v1/pages" || GIVES.test(path)) && !personCaller(route, { device: pc === null })) return failure(403, "browser_control_person_only", BROWSER_REFUSALS.browser_control_person_only.message);
  const wired = relay && actor && pane ? heard(relay, line === "browser", ctx.services.auditLog.frames(actor), { pane_id: decoded(pane), ...pc === null ? {} : { machine_id: pc } }, url.searchParams.has("take"), permissions.readOnly || url.searchParams.has("watches")) : relay;
  if (wired && ctx.upgrade(request, { data: connectionData({ relay: wired, ...permissions.terminalGrant() }) })) return undefined;
  ctx.timeout(request, 60);
  if (pc !== null) {
    // a device of this PC is called by this PC, about every PC of the list: another one does not know whom to stop calling, who is here, nor what it counts
    if (path === "/v1/alerts" || path === "/v1/here" || path === "/v1/look" || path === "/v1/mute" || path === "/v1/pin" || path === "/v1/counts" || path === "/v1/alerts/opened" || path === "/v1/notices" || path === "/v1/way" || !machines) return failure(404, "not_found", "Only this PC itself has that");
    return passOn(machines, pc, path + url.search, request, permissions.readOnly, until);
  }
  if (path === "/v1/notices" && request.method === "GET") return jsonResponse(notices(route), 200, { "cache-control": "no-store" });
  if (path === "/v1/way") return way(route);
  if (path === "/v1/counts") {
    const way = requestIngress();
    cameBy(request, way === "direct" ? loopback ? "local" : "lan" : way);
  }
  return next.fetch(request, until, owner, !permissions.readOnly).then((answer) => answer ?? NO_ROUTE);
}

/** What only this host knows and whoever uses this PC ought to: how open it is, which devices are new, and which Ovis. */
function notices({ request, url, ctx, access, joinViewer, permissions, ownWindow, funnel, requestIngress }: RouteRequest): Notices {
  const { hostname, token, devices, relay, tailnetNodes, options: { updates } } = ctx.services, waits = ownWindow && !funnel ? tailnetNodes.prompt() : null,
    // what the relay asks for is for the owner to do, and not for who came in by it or because nothing is locked
    kept = access.level === "full" && access.role === "drive" && access.via !== "open" && access.via !== "relay" && requestIngress() !== "relay" ? relayKeepsOut(relay.status()) : null, offer = permissions.readOnly ? undefined : updates?.status();
  // one that signed in with the token or a login was added at no time: as in today's, it hears of who came since its page was opened
  const opened = Date.now() - Number(url.searchParams.get("age")), viewer = joinViewer.since === undefined && opened > 0 ? { ...joinViewer, since: new Date(opened).toISOString() } : joinViewer;
  return {
    ...lanExposed({ hostname, tokenConfigured: token !== "", gated: devices.gated }) ? { open: hostname } : {},
    devices: waitingJoins(ctx, access, streamKeys(request), viewer).map(({ event_id, label, enrolled_at, approved_by }) => ({ id: event_id, name: label, at: Date.parse(enrolled_at), ...approved_by ? { by: approved_by.label } : {} })),
    ...waits ? { waits: { id: waits.id, name: waits.hostname } } : {},
    ...kept ? { relay: kept } : {},
    // one that is being put on is none to offer. While it looks for another, the one it knows stands
    ...offer?.available && offer.latest_revision && (offer.phase === "idle" || offer.phase === "checking" || offer.phase === "error") ? { version: { id: offer.latest_revision, name: offer.latest_version } } : {},
  };
}

const WHY: Readonly<Record<Exclude<RelayNoticeKind, "sign-in-grace">, NonNullable<Notices["relay"]>["why"]>> = { "sign-in-required": "sign_in", "not-listed": "not_listed", "pc-limit": "pcs", "data-limit": "data" };
/** Why Ovis's relay lets this PC's devices in no longer, or will not from a day on, as today's screens say it; null while all is well, and "other" while nobody can tell. */
export function relayKeepsOut(status: RelayStatus, now = Date.now()): NonNullable<Notices["relay"]> | null {
  const told = relayNoticeFromStatus(status, status.account_named === true, now);
  if (told === null) return null;
  if (told?.kind !== "sign-in-grace") return { why: told ? WHY[told.kind] : "other" };
  const from = Date.parse(told.enforceAt ?? "");
  return Number.isNaN(from) ? { why: "other" } : { why: "sign_in", from };
}

/** The way to this PC from any network, told only to a paired device, which alone can go it. */
async function way({ request, ctx: { services: { tunnel }, peer }, access }: RouteRequest): Promise<Response> {
  const device = access.level === "full" ? access.device : undefined;
  if (!tunnel || !device || (request.method !== "GET" && request.method !== "POST")) return failure(404, "not_found", "This PC has no such way");
  if (request.method === "POST") {
    // whoever named a key while pairing has not shown yet that it is theirs, and a tunnel does not lead to the next one
    if (peer.kind === "relay" && (peer.key === "" || peer.sessionId === TUNNEL)) return failure(403, "sign_in", "Come with this device's own key first");
    const given = WayKey.safeParse(await request.json().catch(() => null));
    if (!given.success) return failure(400, "bad_request", "This is no key");
    switch (tunnel.bind(given.data.key, device.id)) {
      case null: return failure(403, "sign_in", "This device is not let in just now");
      case "taken": return failure(409, "taken", "Another device has this key");
      case "gone": return failure(410, "gone", "This key was another device's: bring a new one");
      case "many": return failure(429, "too_many", "This device has brought too many keys: pair it anew");
      case "bound":
    }
  }
  return jsonResponse({ addresses: tunnel.addresses() } satisfies Way, 200, { "cache-control": "no-store" });
}

const failure = (status: number, code: string, message: string): Response => jsonResponse({ error: { code, message } }, status);
/** Whose terminal a socket is of, or whose web page. */
const LINE = /^\/v1\/panes\/([^/]+)\/(terminal|browser)$/;
/** Where a file goes that somebody gives a web page. */
const GIVES = /^\/v1\/panes\/[^/]+\/browser\/pieces$/;

/** What somebody does with a web page by this message, as the log of remote actions calls it. */
function pageDone(message: string | Uint8Array): PageFrame["type"] | undefined {
  let said: unknown;
  try { said = typeof message === "string" && JSON.parse(message); } catch { return undefined; }
  const word = BrowserInput.safeParse(said).data;
  switch (word?.type) {
    case undefined: case "size": case "seen": case "there": case "read": case "wheel": return undefined;
    case "open": case "take": case "give": case "close": return `browser-${word.type}`;
    // a mouse on its way over it is no action, as on a terminal
    case "pointer": return word.do === "move" ? undefined : "browser-input";
    case "back": case "forward": case "reload": case "close_window": case "answer": case "pick": case "files": case "key": case "text": case "composing": case "copy": return "browser-input";
  }
}

/** The same connection, and the log of remote actions hears that somebody types there or takes the terminal, or what they do with a `page`: not what is written. */
function heard(relay: Wired, page: boolean, record: FrameRecorder, where: { pane_id: string; machine_id?: string }, takes: boolean, watches: boolean): Wired {
  return {
    bind(wire) { relay.bind(wire); if (!page && takes && !watches) record({ type: "take-over", ...where }, false); },
    message(message) {
      relay.message(message);
      const type = page ? pageDone(message) : undefined;
      if (type) record({ type, ...where }, false, watches);
      if (!page && typeof message !== "string" && isDone(message)) record({ type: "input", ...where, text: "" }, false, watches);
    },
    close: (code) => relay.close(code),
  };
}
