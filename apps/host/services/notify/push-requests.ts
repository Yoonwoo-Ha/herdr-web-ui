import { parseAlerts } from "../../../../packages/protocol/notify-policy.ts";
import { badRequest, jsonResponse, setRequestRoute } from "../../platform/http.ts";
import type { PushService } from "./push-payload.ts";

/**
 * /api/push routes. All sit behind the token gate (they are /api/ and not health/auth):
 * a subscription receives pane titles until it is removed.
 *   GET    /api/push                        -> { public_key }
 *   POST   /api/push/subscribe { subscription, alerts?, replaces?, stays? } -> 204 (alerts: this device's AlertPrefs; replaces: the
 *          endpoint this subscription takes over from: if the caller registered it, it is dropped, and its alerts are kept
 *          when none are sent; another owner's is left alone; stays: the new screens go on telling this device)
 *          | 410 subscription_gone (its push service retired the endpoint: subscribe anew)
 *   DELETE /api/push/subscribe { endpoint } -> 204
 *   POST   /api/push/test      { endpoint } -> 204 | 404 subscription_not_found | 410 subscription_gone | 502 push_failed
 *   POST   /api/push/status    { subscription } -> PushSubscriptionStatus | 404 subscription_not_found (unknown, another
 *          owner's, other keys, a legacy owner: one answer, so nothing is enumerated)
 */
function subscriptionGone(): Response {
  return jsonResponse({ error: { code: "subscription_gone", message: "the push service retired this subscription; subscribe again" } }, 410);
}

function subscriptionNotFound(): Response {
  return jsonResponse({ error: { code: "subscription_not_found", message: "this device is not subscribed" } }, 404);
}

const PUSH_ROUTES = ["POST /api/push/subscribe", "DELETE /api/push/subscribe", "POST /api/push/test", "POST /api/push/status"];

export async function handlePushRequest(request: Request, pathname: string, push: PushService, deviceId: string | null | undefined, browserKeys: readonly string[] = []): Promise<Response | null> {
  if (pathname === "/api/push" || pathname === "/api/push/subscribe" || pathname === "/api/push/test" || pathname === "/api/push/status") setRequestRoute(pathname);
  const route = `${request.method} ${pathname}`;
  if (route === "GET /api/push") return jsonResponse({ public_key: push.publicKey() });
  if (!PUSH_ROUTES.includes(route)) {
    const known = pathname === "/api/push" || PUSH_ROUTES.some((candidate) => candidate.endsWith(` ${pathname}`));
    return known ? badRequest("method_not_allowed", `${request.method} is not supported on ${pathname}`) : null;
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return badRequest("invalid_json", "request body must be JSON");
  }
  const body = (typeof payload === "object" && payload !== null ? payload : {}) as { subscription?: unknown; endpoint?: unknown; alerts?: unknown; replaces?: unknown; stays?: unknown };

  if (route === "POST /api/push/subscribe") {
    const subscription = push.parse(body.subscription);
    if (!subscription) return badRequest("invalid_subscription", "subscription needs an https endpoint and p256dh/auth keys");
    if (push.retired(subscription.endpoint)) return subscriptionGone();
    push.subscribe(subscription, body.alerts === undefined ? undefined : parseAlerts(body.alerts), deviceId, browserKeys,
      typeof body.replaces === "string" ? body.replaces : undefined);
    if (body.stays !== true) push.takeOver(subscription.endpoint);
    return new Response(null, { status: 204 });
  }
  if (route === "POST /api/push/status") {
    // the open LAN signs in as nobody: no record can be its own, so it is told that before any is looked
    // at, and its device stays quiet rather than reading "not subscribed" for a subscription that works
    if (deviceId === undefined) return jsonResponse({ error: { code: "status_unavailable", message: "this sign-in has no device to answer for" } }, 403);
    const subscription = push.parse(body.subscription);
    if (!subscription) return badRequest("invalid_subscription", "subscription needs an https endpoint and p256dh/auth keys");
    const status = push.status(subscription, deviceId);
    return status ? jsonResponse(status, 200, { "cache-control": "no-store" }) : subscriptionNotFound();
  }
  if (typeof body.endpoint !== "string") return badRequest("missing_endpoint", "endpoint is required");
  if (route === "DELETE /api/push/subscribe") {
    push.unsubscribe(body.endpoint);
    return new Response(null, { status: 204 });
  }
  // an endpoint names a browser and proves no owner: nobody sends to a device of somebody else
  if (push.ofAnother(body.endpoint, deviceId)) return subscriptionNotFound();
  const delivery = await push.sendTest(body.endpoint);
  if (!delivery) return push.retired(body.endpoint) ? subscriptionGone() : subscriptionNotFound();
  if (delivery.ok) return new Response(null, { status: 204 });
  if (delivery.gone) return subscriptionGone();
  return jsonResponse({ error: { code: "push_failed", message: `push service answered ${delivery.status ?? "nothing"}` } }, 502);
}
