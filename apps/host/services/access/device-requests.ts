import { badRequest, isJsonObject, jsonResponse, setRequestRoute } from "../../platform/http.ts";
import { deviceKindFromUserAgent, inferDeviceKind, isDeviceKind } from "../../../../packages/protocol/access.ts";
import type { DeviceConnection, DevicePairToken, DevicesRevokedAll } from "../../../../packages/protocol/protocol.ts";
import type { Access } from "./access.ts";
import { DEVICE_COOKIE_CLEARED, deviceCookie, isSecureRequest, noContent } from "./auth.ts";
import { DeviceGoneError, normalizeLabel, PairingRateLimitedError, streamKeys, type DeviceStore } from "./devices.ts";
import { listedDevices, managesDevices } from "./listed-devices.ts";
import { sameOrigin } from "./machine-security.ts";

/** The request names `application/json` among the types it accepts: a browser's fetch sends `*\/*` and never asks. */
function acceptsJson(request: Request): boolean {
  return (request.headers.get("accept") ?? "").split(",").some((type) => type.split(";")[0]!.trim().toLowerCase() === "application/json");
}

export interface DeviceConnections {
  list(): Map<string, DeviceConnection>;
  check(timeoutMs: number): Promise<void>;
}

const CHECK_MS = 3_000;

/**
 * /api/devices*. Pairing itself is public, like /api/auth: it is how a device gets in. The
 * rest reaches here only through the gate in index.ts, and anything that changes the list
 * needs the app's own mutation guard (same origin + X-Herdr-Machine), like the other mutations.
 * `onRevoked` is told the id of every device a request revoked, once the registry says so: the
 * cleanup that follows (push subscriptions, page media) works from those ids, never from the path.
 * `loginStands`: whether the node a Tailscale login came from is still let in now, not only when the request was admitted.
 */
export async function handleDeviceRequest(request: Request, pathname: string, store: DeviceStore, access: Access, relayKey: string | null, onRevoked?: (ids: string[]) => void, lanHttps = false, connections?: DeviceConnections, ownWindow = false, loginStands: () => boolean = () => false): Promise<Response> {
  // its list gone, this PC starts a new one when a person pairs a device at the PC itself, and for nobody else
  if (pathname === "/api/devices/pair/start" && request.method === "POST" && ownWindow && sameOrigin(request) && request.headers.get("x-herdr-machine") === "1") store.startOver();
  if (store.error !== null) return jsonResponse({ error: { code: "device_store_unavailable", message: access.level === "full" ? store.error : "Device pairing is unavailable; ask the owner to check Settings → Devices on the host." } }, 503);
  const json = async (): Promise<Record<string, unknown> | Response> => {
    try {
      const body = (await request.json()) as unknown;
      return isJsonObject(body) ? body : badRequest("invalid_body", "request body must be a JSON object");
    } catch { return badRequest("invalid_json", "request body must be JSON"); }
  };
  if (pathname === "/api/devices/pair") {
    setRequestRoute(pathname);
    if (access.level === "full" && access.via === "relay") return jsonResponse({ error: { code: "device_key_required", message: "Pair relay devices through the encrypted channel" } }, 403);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    const body = await json();
    if (body instanceof Response) return body;
    // no code: the owner's own Tailscale login stands for it, for another PC's Ovis that asks for its token
    // (address-pc.ts). A page of another site can send neither the header nor this origin
    const byLogin = body["code"] === undefined && access.level === "full" && access.via === "tailscale" && access.role === "drive"
      && acceptsJson(request) && sameOrigin(request) && request.headers.get("x-herdr-machine") === "1";
    if (typeof body["code"] !== "string" && !byLogin) return badRequest("missing_code", "code is required");
    // the LAN HTTPS listener counts its wrong codes like the relay does, apart from it
    if (lanHttps) {
      try { store.assertRelayPairing("lan"); } catch (error) {
        if (error instanceof PairingRateLimitedError) return jsonResponse({ error: { code: error.code, message: error.message } }, 429, { "retry-after": String(error.retryAfter), "cache-control": "no-store" });
        throw error;
      }
    }
    const firstPair = !store.gated;
    const label = normalizeLabel(body["label"], "Device");
    const ua = request.headers.get("user-agent");
    const uaKind = deviceKindFromUserAgent(ua);
    const kind = isDeviceKind(body["kind"])
      ? body["kind"]
      : uaKind === "computer" && ua !== null && /Macintosh/.test(ua) && /\biPad\b/.test(label)
        ? "phone"
        : uaKind ?? inferDeviceKind(label);
    // a node blocked while the body was on its way gets no row: one newer than the block would lift it (tailnetNodeGate)
    if (byLogin && !loginStands()) return badRequest("missing_code", "code is required");
    const paired = byLogin ? store.pairByLogin(label, Date.now(), streamKeys(request), kind)
      : store.pair(String(body["code"]), label, "drive", Date.now(), streamKeys(request), lanHttps, kind);
    if (paired === null) {
      if (byLogin) return badRequest("missing_code", "code is required");
      if (lanHttps) store.noteRelayFailure("lan");
      return jsonResponse({ error: { code: "invalid_code", message: "the code is wrong, spent or expired; start a new pairing on the PC" } }, 401);
    }
    const cookies = [deviceCookie(paired.token, isSecureRequest(request))];
    if (!acceptsJson(request)) return noContent(...cookies);
    // a script asked for the token itself, to send as `Authorization: Device <token>` (#2744); a
    // browser never asks, so its page never reads the credential its HttpOnly cookie keeps. A first
    // pairing waits in memory for its cookie to come back; a script may store the token and use it
    // after a restart, so its pairing is confirmed (written, gate closed) before the answer
    if (firstPair) store.match(paired.token);
    const answer = jsonResponse({ token: paired.token } satisfies DevicePairToken, 200, { "cache-control": "no-store" });
    for (const cookie of cookies) answer.headers.append("set-cookie", cookie);
    return answer;
  }
  // A bearer takes precedence over loopback authentication. The verified, non-forwarded owner request may
  // retry a failed disk write even when remote management is closed pending repair.
  const restrictedRevoke = store.accountPolicyActive() && access.level === "full" && !(ownWindow && access.via === "token") && !store.canRevokeAsPc(access);
  if (pathname === "/api/devices") {
    setRequestRoute(pathname);
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    const drive = access.level === "full" && access.role === "drive";
    // how the other devices are connected, and pinging them all, is for a caller that may manage them:
    // not a watching device, which sees the list as before
    if (managesDevices(access) && connections && new URL(request.url).searchParams.get("check") === "1") await connections.check(CHECK_MS);
    // Callers without PC-level Revoke authority get their verdict for each row (T19, T20).
    const callerId = access.level === "full" ? access.device?.id ?? null : null;
    const devices = listedDevices(store, access, () => connections?.list() ?? new Map())
      .map((device) => restrictedRevoke ? { ...device, remote_revoke: drive ? store.remoteRevoke(callerId, device.id) : "read_only" as const } : device);
    return jsonResponse({ devices, ...(restrictedRevoke ? { revoke_all: "local_only" as const } : {}) }, 200, { "cache-control": "no-store" });
  }
  if (!sameOrigin(request) || request.headers.get("x-herdr-machine") !== "1") return jsonResponse({ error: { code: "invalid_origin", message: "Manage devices from this app" } }, 403);
  if (access.level === "full" && access.role === "watch") return jsonResponse({ error: { code: "read_only", message: "this device can only watch" } }, 403);
  if (pathname === "/api/devices/pair/start") {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    // a code admits whoever holds it, so through the relay to a PC in an account only those who may approve a pairing
    // may start one; a PC in no account keeps letting any driving relay device start one, as before
    if (access.level === "full" && access.via === "relay" && store.account() !== null && !(access.device && store.isAccountApproverSession(access.device.id, relayKey ?? ""))) {
      return jsonResponse({ error: { code: "account_required", message: "Start a pairing on this PC, or from a device linked to your account" } }, 403);
    }
    try {
      const remote = access.level === "full" && access.via === "relay";
      // its starter is recorded as the new device's adder; on a PC in an account that starter must stay a member
      const startedBy = remote ? access.device?.id ?? null : null;
      // the paired device that asks, through the relay or at this PC's own address: the code goes when it is revoked
      const by = access.level === "full" ? access.device?.id ?? null : null;
      const open = access.level === "full" && access.via === "open";
      return jsonResponse(store.startPairing(Date.now(), { remote, startedBy, memberRequired: remote && store.account() !== null, ownPc: ownWindow, by, ...(open ? { open } : {}) }), 200, { "cache-control": "no-store" });
    } catch (error) {
      if (error instanceof PairingRateLimitedError) return jsonResponse({ error: { code: error.code, message: error.message } }, 429, { "retry-after": String(error.retryAfter), "cache-control": "no-store" });
      if (error instanceof DeviceGoneError) return jsonResponse({ error: { code: error.code, message: error.message } }, 401, { "cache-control": "no-store" });
      throw error;
    }
  }
  if (pathname === "/api/devices/pair/cancel") {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    // whoever may start a code may take it back (the same rule as /pair/start)
    if (access.level === "full" && access.via === "relay" && store.account() !== null && !(access.device && store.isAccountApproverSession(access.device.id, relayKey ?? ""))) {
      return jsonResponse({ error: { code: "account_required", message: "End a pairing on this PC, or from a device linked to your account" } }, 403);
    }
    const text = await request.text();
    let body: unknown = {};
    try { if (text.trim() !== "") body = JSON.parse(text); } catch { return badRequest("invalid_json", "request body must be JSON"); }
    if (!isJsonObject(body)) return badRequest("invalid_body", "code must be the six-digit pairing code");
    const { code, id } = body;
    if (code !== undefined && (typeof code !== "string" || !/^\d{6}$/.test(code))) return badRequest("invalid_body", "code must be the six-digit pairing code");
    if (id !== undefined && (typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id))) return badRequest("invalid_body", "id must be the pairing's id");
    const match = code === undefined && id === undefined ? undefined : { ...code !== undefined ? { code } : {}, ...id !== undefined ? { id } : {} };
    return jsonResponse({ ok: true, cancelled: store.endPairing(match) }, 200, { "cache-control": "no-store" });
  }
  if (pathname === "/api/devices/revoke-all") {
    setRequestRoute("/api/devices/revoke-all");
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    if (restrictedRevoke) return jsonResponse({ error: { code: "local_required", message: "Revoke all is done at that PC" } }, 403);
    const revoked = store.revokeAll();
    onRevoked?.(revoked);
    // the caller's own device cookie, if it holds one, names a device that is gone, under either name
    const answer = jsonResponse({ revoked: revoked.length } satisfies DevicesRevokedAll, 200, { "cache-control": "no-store" });
    answer.headers.append("set-cookie", DEVICE_COOKIE_CLEARED);
    return answer;
  }
  const id = pathname.slice("/api/devices/".length);
  setRequestRoute("/api/devices/:device_id");
  if (!/^[0-9a-f]{16}$/.test(id)) return badRequest("invalid_device", "no such device");
  if (request.method === "DELETE") {
    // `x-ovis-unless-account`: the caller removes the device because it is no member of that account (`ovis add`,
    // of a device its code let in). One that became a member of it since the caller read the list stays. The check
    // and the revoke are one step here, so no link comes between them. Membership is what the row says: a first
    // member linked itself and named its account, which nothing here proves (docs/account.md, rule 4)
    const unless = request.headers.get("x-ovis-unless-account");
    if (restrictedRevoke && (store.has(id) || store.removalUnsaved(id))) {
      const verdict = store.remoteRevoke(access.device?.id ?? null, id);
      if (verdict === "older") return jsonResponse({ error: { code: "older_device", message: "removing an older device is done from that PC or from an older device" } }, 403);
      if (verdict === "unorderable") return jsonResponse({ error: { code: "local_required", message: "Remove this device at that PC" } }, 403);
    }
    if (unless !== null && store.isMemberOf(id, unless)) return jsonResponse({ error: { code: "account_member", message: "that device is a member of the account by now" } }, 409);
    // a revoke takes the key's other rows too (DeviceStore.revoke): each one's cleanup runs, not the named row's alone
    const removed: string[] = [];
    const unlisten = store.onRemoved((event) => removed.push(event.device_id));
    let revoked: boolean;
    try { revoked = store.revoke(id, access.level === "full" && access.device ? { device_id: access.device.id, label: access.device.label } : "pc"); }
    finally { unlisten(); }
    if (!revoked) return jsonResponse({ error: { code: "not_found", message: "no such device" } }, 404);
    onRevoked?.(removed);
    return noContent();
  }
  if (request.method === "PATCH") {
    const body = await json();
    if (body instanceof Response) return body;
    const updated = store.update(id, { label: normalizeLabel(body["label"], "Device") });
    return updated ? jsonResponse(updated) : jsonResponse({ error: { code: "not_found", message: "no such device" } }, 404);
  }
  return badRequest("method_not_allowed", "use PATCH or DELETE");
}
