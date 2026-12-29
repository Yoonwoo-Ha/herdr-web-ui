import { EXTENSION_PATH } from "../../../packages/protocol/browser-control.ts";
import { connectionData } from "../core/index.ts";
import { jsonResponse, setRequestRoute } from "../platform/http.ts";
import { comesFromNear } from "../services/access/access.ts";
import { NO_ROUTE, type RouteAnswer, type RouteRequest } from "./route-request.ts";

/** A page of the web says of itself which site it is of, and can say nothing else. */
const EXTENSION = /^chrome-extension:\/\/[a-p]{32}$/;

/**
 * Where a Chrome of the person's own comes in, by Ovis's own extension (own-bridge.ts). It has no sign-in at this PC, and nothing
 * is told or asked of it here: which one it is, and whether it is let in, is said in a channel that only this PC can open. It is let
 * near only on the person's own networks, and while one is connected here or offered this PC. For all others there is nothing here.
 */
export function extensionRoutes({ request, pathname, ctx, relayPeer, funnel, client }: RouteRequest): RouteAnswer {
  if (pathname !== EXTENSION_PATH) return NO_ROUTE;
  setRequestRoute(EXTENSION_PATH);
  const isNear = relayPeer === undefined && !funnel && comesFromNear(ctx.requestIP(request)?.address, request.headers), relay = isNear && EXTENSION.test(request.headers.get("origin") ?? "") ? ctx.services.chromes?.comes(client ?? "") : undefined;
  if (relay && ctx.upgrade(request, { data: connectionData({ relay, deviceId: undefined, readOnly: true }) })) return undefined;
  relay?.close();
  return jsonResponse({ error: { code: "not_found", message: `unknown endpoint ${pathname}` } }, 404);
}
