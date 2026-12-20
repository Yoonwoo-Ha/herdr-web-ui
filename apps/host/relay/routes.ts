import { DeviceGoneError, DeviceReadOnlyError, PairingFinishingError, PairingGoneError, PcInAccountError } from "../services/access/devices.ts";
import { MachineCodeForAccountError } from "../services/machines/machine-profile.ts";
import { jsonResponse, readJsonObject, setRequestRoute } from "../platform/http.ts";
import { errorResponse } from "../herdr/worded-errors.ts";
import type { ServerContext } from "../routes/dispatch.ts";
import { RELAY_CONTROLS } from "../routes/dispatch-routes.ts";
import { updateRequestAllowed } from "../services/updates/update-api.ts";
import { ACCOUNT_ID, AccountServiceOffError, NoAccountNamedError, ResetRegistryUnavailableError } from "./service.ts";

/**
 * Drive authority and the outer origin gate are shared with Portal in dispatch.ts. `caller`: the paired device
 * the request came from, null for this PC itself: it holds the pairing code an offer gives it.
 */
export async function handleRelayRequest(request: Request, pathname: string, context: ServerContext, caller: string | null = null, local = false, own = false): Promise<Response> {
  const service = context.services.relay;
  const reply = (body: unknown, status = 200) => jsonResponse(body, status, { "cache-control": "no-store" });
  const fail = (code: string, message: string, status: number) => reply({ error: { code, message } }, status);
  if (pathname === "/api/relay" && request.method === "GET") {
    setRequestRoute("/api/relay");
    // this PC's ID, public key, name and named account go to its own window and CLI (`ovis status --json`, `ovis add`),
    // not to every device that reads the relay's state
    const fields = own ? service.publicFields() : null;
    return reply({
      ...service.status(),
      ...(own ? {
        server_id: fields?.server_id ?? service.serverId() ?? null,
        public_key: fields?.public_key ?? null,
        name: fields?.name ?? null,
        relay_account: service.savedRelayAccount(),
      } : {}),
    });
  }
  // to whoever reads the relay's state, a device through the relay too: sums of bytes, with nothing of who or what
  if (pathname === "/api/relay/usage" && request.method === "GET") {
    setRequestRoute("/api/relay/usage");
    return reply(service.usage());
  }
  if (request.method !== "POST") return fail("method_not_allowed", "Use GET for status and POST for relay actions.", 405);
  if (!updateRequestAllowed(request)) return fail("invalid_relay_request", "Use the relay controls from this app.", 403);
  // A relayed session would hold the relay it runs on; Portal visitors are refused in dispatch.ts (owner_only).
  if (context.peer.kind === "relay") return fail("local_required", "Control the relay from a direct connection to this PC.", 403);
  // the account this PC is to join, named by the call that makes the code (docs/relay.md, "Who gets
  // in"): a device that pairs with it is taken into that account alone.
  const account = pathname === "/api/relay/offer" ? request.headers.get("x-ovis-expect-account") : null;
  const invalidAccount = () => fail("invalid_account", "x-ovis-expect-account names no account id.", 400);
  try {
    // a machine makes a code for an account only (MachineCodeForAccountError), answered before the relay's state is
    // read: the same answer while the relay reconnects, so the command line takes back nothing and a code pending stays
    if (account === null && pathname === "/api/relay/offer" && context.services.options.profile === "machine") {
      setRequestRoute(pathname);
      throw new MachineCodeForAccountError();
    }
    switch (pathname) {
      case RELAY_CONTROLS.start: {
        setRequestRoute("/api/relay/start");
        const status = service.start();
        return reply(status, status.blocked ? 409 : !service.linked ? 500 : 200);
      }
      case RELAY_CONTROLS.stop:
        setRequestRoute("/api/relay/stop");
        return reply(await service.stop());
      case RELAY_CONTROLS.offer: {
        setRequestRoute("/api/relay/offer");
        const relayStatus = service.status();
        if (relayStatus.phase === "off" || relayStatus.blocked) return fail("relay_off", "Start the relay before pairing.", 409);
        // When the relay is unreachable but a direct LAN/Tailscale listener is up, still mint an offer carrying direct hints.
        if (relayStatus.phase === "error" && (relayStatus.direct?.carriers.length ?? 0) === 0) {
          return fail("relay_offline", "The relay is not reachable; wait until it is online before pairing.", 409);
        }
        // the relay tab's QR code says what it is for: it puts a PC in no
        // account into the account named for it, so a PC that is in one makes none (409 in_account), and neither
        // does one that no account was named for (409 no_account_named)
        if (account !== null && !ACCOUNT_ID.test(account)) return invalidAccount();
        // the code the caller made and wants this offer to carry (its `pairing.id`; 409 pairing_gone once it is no longer
        // pending, and nothing is started), or `new`: a fresh one
        const want = request.headers.get("x-ovis-pairing");
        if (want !== null && !/^(new|[0-9a-f]{32})$/.test(want)) return fail("invalid_pairing", "x-ovis-pairing names no pairing.", 400);
        const carry = want === null ? {} : { pairing: want };
        return reply(service.offer(caller, account !== null ? { account, ...carry } : { noAccountOnly: request.headers.get("x-ovis-no-account-only") === "1", ...carry }));
      }
      case RELAY_CONTROLS.keep: {
        setRequestRoute("/api/relay/offer/keep");
        // whatever the relay's state: a code made for an account is read by the id its answer gave
        const body = await readJsonObject(request);
        if (body instanceof Response) return body;
        if (typeof body.id !== "string") return fail("invalid_body", "Send the pairing's id.", 400);
        // the device that asks may have been removed, or made one that only watches, while its body was on its way
        if (caller !== null && !context.services.devices.canHoldCode(caller)) {
          if (!context.services.devices.has(caller)) throw new DeviceGoneError();
          return fail("read_only", "this device can only watch", 403);
        }
        const state = context.services.devices.accountPairingState(body.id);
        return reply(state.state === "live" ? { ...state, service_retry_ms: context.services.accountMailbox.serviceRetryMs() } : state);
      }
      case RELAY_CONTROLS.direct: {
        setRequestRoute("/api/relay/direct");
        const body = await readJsonObject(request);
        if (body instanceof Response) return body;
        if (!service.directAvailable) return fail("direct_unavailable", "This server does not take direct connections.", 409);
        if (typeof body.on !== "boolean") return fail("invalid_relay_direct", "Send { on: true } or { on: false }.", 400);
        return reply(await service.setDirect(body.on));
      }
      case RELAY_CONTROLS.reset: {
        setRequestRoute("/api/relay/reset-identity");
        // Reset ends every relay row: a PC under account policy requires the same local authority as Revoke all.
        if (context.services.devices.accountPolicyActive() && !local) return fail("local_required", "Resetting the relay identity is done at that PC", 403);
        const status = await service.resetIdentity();
        return reply(status, status.blocked ? 409 : 200);
      }
      default: return fail("method_not_allowed", "Unknown relay action.", 405);
    }
  } catch (error) {
    // the device that asked for an offer was revoked while its request was on its way: it is handed none
    if (error instanceof DeviceGoneError) return fail(error.code, error.message, 401);
    // or made one that only watches meanwhile: it is handed none either
    if (error instanceof DeviceReadOnlyError) return fail(error.code, error.message, 403);
    // the PC joined an account since the page read it: the page asks nothing more and says how a device is added there
    if (error instanceof PcInAccountError) return fail(error.code, error.message, 409);
    // the code an offer named is no longer pending: none is started in its place, and the one pending stays
    if (error instanceof PairingGoneError) return fail(error.code, error.message, 409);
    // a device that paired with the relay tab's code may still link: the QR code asks again once its time is over
    if (error instanceof PairingFinishingError) return jsonResponse({ error: { code: error.code, message: error.message } }, 409, { "cache-control": "no-store", "retry-after": String(error.retryAfter) });
    // no account was named for this PC: its page asks for the sign-in first, and for this code only once one is named
    if (error instanceof NoAccountNamedError) return fail(error.code, error.message, 409);
    if (error instanceof ResetRegistryUnavailableError) return fail(error.code, error.message, 503);
    // such a code lets a device in only on its account's word, which a PC with no account service cannot ask for
    if (error instanceof AccountServiceOffError) return fail(error.code, error.message, 409);
    // a machine makes a code for an account only: its command line says how a device is added there
    if (error instanceof MachineCodeForAccountError) return fail(error.code, error.message, 409);
    return errorResponse(error);
  }
}
