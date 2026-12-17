import { TAILNET_NODE_ROUTES, type TailnetNodesAnswer } from "../protocol/tailnet-nodes.ts";
import { machinePath, type OwnJoinRequest, type HerdrCoreFacts, type HerdrIdentity, type HerdrRuntimeFacts, type PendingKey } from "../protocol/machines.ts";
import type { DevicesRevokedAll, HealthAuth, LanExposure, DirectExposure, SecuritySummary, DeviceKind, PairedDevice, PairingCode, PushKey, PortalAuth, PortalInvite, PushSubscriptionStatus, PortalStatus, RelayStatus, RemoteAccess } from "../protocol/protocol.ts";
import type { AlertPrefs } from "../protocol/notify-policy.ts";
import { ApiError, type HostHttp } from "./host-http.ts";

export interface PushRegistration {
  endpoint?: string;
  expirationTime?: number | null;
  keys?: Record<string, string>;
}

export type TailscaleServed = { ok: true; access: RemoteAccess } | { ok: false; code: string | null; operator: boolean };

/** POST /api/relay/offer: a one-time pairing offer for the QR code, good until `expires_at`. */
export interface RelayOffer {
  readonly url: string;
  readonly expires_at: string;
  /** asked for with `x-ovis-no-account-only`: the account named for the PC as it made this code. Absent from an older server */
  readonly account?: string | null;
}

/** POST /api/relay/code: a code to type on the device being paired, good until `expires_at`; it replaces any showing. */
export interface RelayCode {
  readonly code: string;
  readonly expires_at: string;
  readonly server_id: string;
  /** the app the code is typed in: `OVIS_RELAY_APP_URL`, app.ovis.sh unless set; absent from an older PC, which offers codes on app.ovis.sh only */
  readonly app?: string;
  /** the relay the code waits on, for a PC that asks another for its code (apps/host/services/machines/tailnet-pcs.ts); absent from an older PC, which holds codes on Ovis's relay */
  readonly relay?: string;
}

export interface HealthInfo {
  ok: boolean;
  herdr: HerdrIdentity;
  /** this Ovis server's version (`0.5.3`), authenticated only; absent from an older server */
  version?: string;
  /** `server_id`: this PC's relay ID, told to an authenticated browser where the PC has one; absent from an older server */
  web_ui?: { boot_id: string | null; revision: string | null; server_id?: string };
  /** Absent only on a server that predates the token gate. */
  auth?: HealthAuth;
  /** authenticated only; absent from an older server */
  relay?: RelayStatus;
  /** present only while this server is reachable beyond this PC with no token and nothing paired */
  lan_exposure?: LanExposure;
  /** present only while lan_exposure is not: the relay's direct carrier listens on this PC's network, for relay-paired devices only */
  direct_exposure?: DirectExposure;
  /** authenticated only; absent from an older server, which the summary shows as unavailable */
  security?: SecuritySummary;
  /** authenticated only; absent from an older server and until the server's first look for hc has ended */
  herdr_core?: HerdrCoreFacts;
  /** a driving owner only; absent from an older server */
  herdr_runtime?: HerdrRuntimeFacts;
}

export function createAccessRequests(http: HostHttp) {
  const { getJson, postJson, sendJson, apiFetch, errorFrom } = http;

  function fetchRemoteAccess(): Promise<RemoteAccess> {
    return getJson<RemoteAccess>("/api/access");
  }

  /** Has this PC's server run `tailscale serve` for itself (this PC's own window only): the access it then has, or its refusal. */
  async function serveOnTailscale(): Promise<TailscaleServed> {
    const response = await apiFetch("/api/access/tailscale/serve", { method: "POST", headers: { "x-herdr-machine": "1" } });
    if (response.ok) return { ok: true, access: await response.json() as RemoteAccess };
    const body = await response.json().catch(() => null) as { error?: { code?: string; operator?: boolean } } | null;
    return { ok: false, code: body?.error?.code ?? null, operator: body?.error?.operator === true };
  }

  /** Opens the Tailscale app on this PC (this PC's own window only); false where it has none or it did not open. */
  async function openTailscaleApp(): Promise<boolean> {
    return (await apiFetch("/api/access/tailscale/open", { method: "POST", headers: { "x-herdr-machine": "1" } })).ok;
  }

  function fetchPortal(): Promise<PortalStatus> {
    return getJson<PortalStatus>("/api/portal");
  }

  async function requestPortal(action: "start" | "stop", relay?: string, auth?: PortalAuth): Promise<void> {
    const url = `/api/portal/${action}`;
    const response = await apiFetch(url, { method: "POST", headers: { "content-type": "application/json", "x-herdr-update": "1" }, body: JSON.stringify(relay === undefined ? {} : { relay, auth }) });
    if (!response.ok) throw await errorFrom(url, response);
  }

  /** A private link for `name`, good for `days`: a bearer secret the server keeps nowhere, so this is the one time it is read. */
  async function issuePortalInvite(name: string, days: number): Promise<PortalInvite> {
    const url = "/api/portal/invite";
    const response = await apiFetch(url, { method: "POST", headers: { "content-type": "application/json", "x-herdr-update": "1" }, body: JSON.stringify({ name, days }) });
    if (!response.ok) throw await errorFrom(url, response);
    return (await response.json()) as PortalInvite;
  }

  /** Settings → Phone & devices: the Ovis relay, through which paired phones reach this PC from anywhere. */
  function fetchRelay(): Promise<RelayStatus> {
    return getJson<RelayStatus>("/api/relay");
  }

  /**
   * GET /api/relay/usage of the PC `machineId`: what that PC sent and received through the relay, as it counted itself
   * (RelayUsage). Another PC's answer comes as it is, for the caller to check.
   */
  function fetchRelayUsage(machineId: string, signal?: AbortSignal): Promise<unknown> {
    return getJson(machinePath(machineId, "relay/usage"), { cache: "no-store", ...(signal && { signal }) });
  }

  /**
   * The relay actions answer with the state they left the relay in, a refusal too: a start that
   * serve-only blocks is a 409 whose body is still the RelayStatus, so it is the answer, not an error.
   * Only a body without a phase (the origin gate, a watching device, an older server) is one.
   * A start gives up after 20 s (the server starts the relay at once and answers), so one that never answers does not
   * hold Turn on, or the setup guide's other ways. A stop or a reset may take the server longer, and is waited for.
   */
  async function requestRelay(action: "start" | "stop" | "reset-identity", timeoutMessage = "No answer"): Promise<RelayStatus> {
    const url = `/api/relay/${action}`;
    const bounded = new AbortController();
    // kept here too: Safari before 15.4 has no signal.reason
    let gaveUp: DOMException | null = null;
    const timer = action === "start" ? setTimeout(() => { gaveUp = new DOMException(timeoutMessage, "TimeoutError"); bounded.abort(gaveUp); }, 20_000) : undefined;
    try {
      const response = await apiFetch(url, { method: "POST", headers: { "x-herdr-update": "1" }, signal: bounded.signal });
      if (!response.ok) {
        const body: unknown = await response.clone().json().catch(() => null);
        if (body !== null && typeof body === "object" && "phase" in body) return body as RelayStatus;
        throw await errorFrom(url, response);
      }
      return (await response.json()) as RelayStatus;
    } catch (error) {
      // a browser may answer the abort with its own words (Safari 14): the deadline's are ours
      throw gaveUp ?? error;
    } finally { clearTimeout(timer); }
  }

  /** POST /api/relay/direct: whether paired phones may connect straight to this PC on its networks while the relay is on. */
  function requestRelayDirect(on: boolean): Promise<RelayStatus> {
    return getJson<RelayStatus>("/api/relay/direct", { method: "POST", headers: { "content-type": "application/json", "x-herdr-update": "1" }, body: JSON.stringify({ on }) });
  }

  /**
   * `noAccountOnly`: the offer is to put this PC in an account (the relay tab's QR code). The PC then makes it only while
   * it is in no account, answers 409 `in_account` once it is in one, and ends the offer's code when it joins one. It
   * makes none before an account is named for it either (409 `no_account_named`; RelayStatus `account_named`).
   */
  function requestRelayOffer({ noAccountOnly = false }: { noAccountOnly?: boolean } = {}): Promise<RelayOffer> {
    return getJson<RelayOffer>("/api/relay/offer", { method: "POST", headers: { "x-herdr-update": "1", ...(noAccountOnly ? { "x-ovis-no-account-only": "1" } : {}) } });
  }

  function requestRelayCode(): Promise<RelayCode> {
    return getJson<RelayCode>("/api/relay/code", { method: "POST", headers: { "x-herdr-update": "1" } });
  }

  /** POST /api/relay/code/cancel: takes the code showing off the relay. `keepalive`: the request outlives a page that is going. */
  function cancelRelayCode(keepalive = false): Promise<{ readonly ok: true }> {
    return getJson<{ readonly ok: true }>("/api/relay/code/cancel", { method: "POST", headers: { "x-herdr-update": "1" }, ...(keepalive ? { keepalive } : {}) });
  }

  /**
   * POST /api/relay/link: a pairing link without a code; the phone that opens it compares six digits with this PC.
   * `localOnly`: this PC's screen waits to be added to an account, so what comes is approved on this PC only.
   */
  function requestRelayLink(options: { localOnly?: boolean } = {}): Promise<{ readonly url: string; readonly window_id?: string }> {
    return getJson<{ readonly url: string; readonly window_id?: string }>("/api/relay/link", { method: "POST", headers: { "x-herdr-update": "1", ...(options.localOnly ? { "x-ovis-local-only": "1" } : {}) } });
  }

  /** POST /api/relay/link/close: end the current pairing window, or only the named generation when supplied. */
  function closeRelayLink(windowId?: string): Promise<{ readonly ok: true }> {
    return getJson<{ readonly ok: true }>("/api/relay/link/close", { method: "POST", headers: {
      "x-herdr-update": "1",
      "x-ovis-pairing-window": windowId ?? "current",
      // Older hosts close the current window unconditionally if the legacy ID is absent.
      ...(windowId === undefined ? {} : { "x-ovis-window": windowId }),
    } });
  }

  /** GET /api/relay/joins: local pairing requests. Only entries carrying digits are shown on this PC. */
  async function fetchOwnJoins(): Promise<OwnJoinRequest[]> {
    return (await getJson<{ readonly joins: OwnJoinRequest[] }>("/api/relay/joins")).joins;
  }

  /** GET /api/account/status, for why this PC lets nobody of its account in: what a PC that cannot read its own account state says (403 `strict`). Null for none. */
  async function fetchListReason(): Promise<string | null> {
    const response = await apiFetch("/api/account/status", { cache: "no-store" });
    if (response.ok) return null;
    const body = await response.json().catch(() => null) as { error?: { code?: unknown; reason?: unknown } } | null;
    const said = body?.error?.code === "strict" ? body.error.reason : null;
    return typeof said === "string" && said !== "" ? said : null;
  }

  /** POST /api/relay/join: Approve or Decline of a first join on this PC's own window, its digits compared there. */
  async function decideOwnJoin(id: string, decision: "approve" | "decline"): Promise<void> {
    const url = "/api/relay/join";
    const response = await apiFetch(url, { method: "POST", headers: { "content-type": "application/json", "x-herdr-update": "1" }, body: JSON.stringify({ id, decision }) });
    if (!response.ok) throw await errorFrom(url, response);
  }

  /** POST /api/relay/pairing: a tap on the PC, or the number picked on a trusted device. */
  async function decideRelayPairing(id: string, decision: "approve" | "decline", digits?: string): Promise<void> {
    const url = "/api/relay/pairing";
    const response = await apiFetch(url, { method: "POST", headers: { "content-type": "application/json", "x-herdr-update": "1" }, body: JSON.stringify({ id, decision, digits }) });
    if (!response.ok) throw await errorFrom(url, response);
  }

  /** POST /api/account/confirm-page: opens this PC's confirm page on its own desktop (own window only; 409 when it cannot). */
  async function openConfirmPage(): Promise<void> {
    const url = "/api/account/confirm-page";
    const response = await apiFetch(url, { method: "POST", headers: { "x-herdr-machine": "1" } });
    if (!response.ok) throw await errorFrom(url, response);
  }

  /** Declines one device waiting for this PC's screen (S2-34, T72); the PC answers the list that is left. Approving stays on the screen. */
  async function declinePendingKey(id: string): Promise<readonly PendingKey[]> {
    const url = "/api/devices/pending/decline";
    const response = await apiFetch(url, { method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body: JSON.stringify({ id }) });
    if (!response.ok) throw await errorFrom(url, response);
    return ((await response.json()) as { pending: PendingKey[] }).pending;
  }

  async function fetchHealth(): Promise<HealthInfo> {
    return await getJson<HealthInfo>("/api/health");
  }

  /**
   * POST /api/auth. Resolves once the server has set its HttpOnly session cookie;
   * there is nothing to store client-side. Throws ApiError (401 `invalid_token`) on
   * a mismatch.
   */
  async function authenticate(token: string): Promise<void> {
    const response = await apiFetch("/api/auth", {
      method: "POST",
      headers: { "content-type": "application/json", "x-herdr-machine": "1" },
      body: JSON.stringify({ token }),
    });
    if (!response.ok) throw await errorFrom("/api/auth", response);
  }

  /** POST /api/devices/pair: the code shown on the PC, once; the server answers with this device's own HttpOnly cookie. */
  async function pairDevice(code: string, label: string, kind?: DeviceKind): Promise<void> {
    const response = await apiFetch("/api/devices/pair", { method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body: JSON.stringify({ code, label, ...(kind === undefined ? {} : { kind }) }) });
    if (!response.ok) throw await errorFrom("/api/devices/pair", response);
  }

  async function fetchDevices(check = false): Promise<PairedDevice[]> {
    return (await getJson<{ devices: PairedDevice[] }>(check ? "/api/devices?check=1" : "/api/devices")).devices;
  }

  async function startPairing(): Promise<PairingCode> {
    return postJson("/api/devices/pair/start", {});
  }

  /**
   * POST /api/devices/pair/cancel { code }: takes that six-digit code back, and the typed relay code bound to it, when it
   * is the one pending; `cancelled` is false when it was not (used up, expired, or replaced by a newer code).
   * `keepalive`: the request outlives a page that is going (a reload, a closed tab).
   */
  async function endPairing(code: string, keepalive = false): Promise<{ readonly ok: true; readonly cancelled: boolean }> {
    return (await sendJson("/api/devices/pair/cancel", "POST", { code }, keepalive)).json() as Promise<{ readonly ok: true; readonly cancelled: boolean }>;
  }

  async function renameDevice(id: string, label: string): Promise<PairedDevice> {
    return (await sendJson(`/api/devices/${encodeURIComponent(id)}`, "PATCH", { label })).json() as Promise<PairedDevice>;
  }

  /** POST /api/devices/joins/seen: a join this window showed is seen, for every window of the PC (`device-paired-seen`). */
  async function markJoinSeen(eventId: string): Promise<void> {
    await sendJson("/api/devices/joins/seen", "POST", { event_id: eventId });
  }

  /** GET /api/devices/tailnet-nodes: the tailnet nodes of the owner's login this PC has seen, and the one waiting on the card (this PC's own window only). */
  function fetchTailnetNodes(): Promise<TailnetNodesAnswer> {
    return getJson<TailnetNodesAnswer>(TAILNET_NODE_ROUTES.list);
  }

  /** POST /api/devices/tailnet-nodes/block: these nodes get nothing by the owner's Tailscale login until Allow. */
  async function blockTailnetNodes(ids: readonly string[]): Promise<TailnetNodesAnswer> {
    return postJson(TAILNET_NODE_ROUTES.block, { ids });
  }

  /** POST /api/devices/tailnet-nodes/answer: Allow or Decline of the blocked node on the card; refused while the PC is locked. */
  async function answerTailnetNode(id: string, decision: "allow" | "decline"): Promise<void> {
    await sendJson(TAILNET_NODE_ROUTES.answer, "POST", { id, decision });
  }

  async function revokeDevice(id: string): Promise<void> {
    await sendJson(`/api/devices/${encodeURIComponent(id)}`, "DELETE", {});
  }

  /**
   * POST /api/devices/revoke-all: every paired device loses its pairing access in one durable step,
   * this browser's own included (the answer clears its device cookie). The access token, the PC
   * itself and its Tailscale login get in as before.
   */
  async function revokeAllDevices(): Promise<DevicesRevokedAll> {
    return postJson("/api/devices/revoke-all", {});
  }

  /** DELETE /api/auth: clears the session and device cookies, so the next health check reports the gate again. */
  async function signOut(): Promise<void> {
    const response = await apiFetch("/api/auth", { method: "DELETE" });
    if (!response.ok) throw await errorFrom("/api/auth", response);
  }

  /** Portal's own sign-out, answered by its gateway and never by this server: a same-origin POST that clears Portal's session cookie for this address. */
  async function signOutOfPortal(): Promise<void> {
    const url = "/_portal/auth/logout";
    const response = await apiFetch(url, { method: "POST" });
    if (!response.ok) throw await errorFrom(url, response);
  }

  /** Chunked btoa: the naive one-liner blows the stack on multi-MB screenshots. */

  /** GET /api/push: the server's VAPID key, the `applicationServerKey` this device subscribes with. */
  async function fetchPushKey(): Promise<string> {
    return (await getJson<PushKey>("/api/push")).public_key;
  }

  async function registerPushSubscription(subscription: PushRegistration, alerts?: AlertPrefs): Promise<void> {
    await sendJson("/api/push/subscribe", "POST", alerts === undefined ? { subscription } : { subscription, alerts });
  }

  async function unregisterPushSubscription(endpoint: string): Promise<void> {
    await sendJson("/api/push/subscribe", "DELETE", { endpoint });
  }

  /** One confirmation push to this device only; ApiError 502 `push_failed` when the push service refused it. */
  async function sendTestPush(endpoint: string): Promise<void> {
    await sendJson("/api/push/test", "POST", { endpoint });
  }

  /**
   * POST /api/push/status: what the server knows of this browser's own subscription (the one its
   * PushManager holds, never the selected PC's), once it has proven the keys. `null` when the
   * server does not know it: another owner's, a stranger's or never registered are one answer.
   * A server from before the route throws its 404 `not_found` (`routeMissing`).
   */
  async function fetchPushSubscriptionStatus(subscription: PushRegistration): Promise<PushSubscriptionStatus | null> {
    try {
      return await (await sendJson("/api/push/status", "POST", { subscription })).json() as PushSubscriptionStatus;
    } catch (error) {
      if (error instanceof ApiError && error.code === "subscription_not_found") return null;
      throw error;
    }
  }

  return {
    fetchRemoteAccess, serveOnTailscale, openTailscaleApp, fetchPortal, requestPortal, issuePortalInvite,
    fetchRelay, fetchRelayUsage, requestRelay, requestRelayDirect, requestRelayOffer, requestRelayCode, cancelRelayCode,
    requestRelayLink, closeRelayLink, fetchOwnJoins, fetchListReason, decideOwnJoin, decideRelayPairing,
    openConfirmPage, declinePendingKey, fetchHealth, authenticate, pairDevice, fetchDevices, startPairing,
    endPairing, renameDevice, markJoinSeen, fetchTailnetNodes, blockTailnetNodes, answerTailnetNode, revokeDevice,
    revokeAllDevices, signOut, signOutOfPortal, fetchPushKey, registerPushSubscription,
    unregisterPushSubscription, sendTestPush, fetchPushSubscriptionStatus,
  };
}
