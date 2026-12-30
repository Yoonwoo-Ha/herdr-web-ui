import { jsonResponse, setRequestRoute } from "../platform/http.ts";
import { errorResponse } from "../herdr/worded-errors.ts";
import { forgetPageMedia } from "../services/files/file-page.ts";
import { handleAuthRequest } from "../services/access/auth.ts";
import { handleJoinSeen, JOIN_SEEN_PATH } from "../services/access/join-notices.ts";
import { handleTailnetNodeRequest } from "../services/access/tailnet-nodes.ts";
import { handleDeviceRequest } from "../services/access/device-requests.ts";
import { NO_ROUTE, type RouteAnswer, type RouteRequest } from "./route-request.ts";

/** Signing in and out, and the devices of this PC: waiting ones, joins seen, tailnet nodes and the paired ones. */
export function deviceRoutes(route: RouteRequest): RouteAnswer | Promise<RouteAnswer> {
  const { request, pathname, ctx, relayPeer, access, funnel, client, pairedDevice, tailnetNode, ownWindow, joinViewer, authenticated } = route;
  const { token, devices } = ctx.services;
  const { push, logPushError } = ctx.services.core;
  if (pathname === "/api/auth") {
    setRequestRoute(pathname);
    if (relayPeer !== undefined) return jsonResponse({ error: { code: "device_key_required", message: "Relay access uses a paired device key" } }, 403);
    // signing out also ends the page media this browser was given (by its device, else by its address)
    // a browser can hold the token and a device cookie at once, and its renders are then the
    // client's: signing out ends both kinds
    if (request.method === "DELETE" && authenticated) {
      if (pairedDevice !== null) forgetPageMedia({ device: pairedDevice.id });
      forgetPageMedia({ client });
    }
    return handleAuthRequest(request, token, client);
  }
  if (pathname === JOIN_SEEN_PATH) return handleJoinSeen(request, ctx.services.joins, access, joinViewer);
  if (pathname === "/api/devices/tailnet-nodes" || pathname.startsWith("/api/devices/tailnet-nodes/")) return (async () => {
    try {
      return await handleTailnetNodeRequest(request, pathname, {
        nodes: ctx.services.tailnetNodes, rows: devices, ownWindow: ownWindow && !funnel, locked: devices.failsClosed,
      });
    } catch (error) { return errorResponse(error); }
  })();
  if (pathname === "/api/devices" || pathname.startsWith("/api/devices/")) return (async () => {
    try {
      // one device, or all of them: the registry names what was revoked, and the cleanup follows its ids
      const revokeAccess = access;
      return await handleDeviceRequest(request, pathname, devices, revokeAccess, ctx.peer.kind === "relay" ? ctx.peer.key : null, (revoked) => {
        for (const id of revoked) {
          // The device registry is the delivery authority even if cleaning the push file fails.
          try { push.revokeDevice(id); } catch (error) { logPushError(error); }
          // and every page media address its renders were given
          forgetPageMedia({ device: id });
        }
      }, ctx.lanHttps === true, { list: () => ctx.services.relay.connections(), check: (ms) => ctx.services.relay.checkConnections(ms) }, ownWindow && !funnel,
      () => tailnetNode === null ? !ctx.services.tailnetNodes.anyBlocked() : !ctx.services.tailnetNodes.isBlocked(tailnetNode));
    } catch (error) { return errorResponse(error); }
  })();
  return NO_ROUTE;
}