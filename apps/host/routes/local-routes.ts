import { badRequest, jsonResponse, setRequestRoute } from "../platform/http.ts";
import { confirmedTargets, targetRefusals } from "../core/index.ts";
import { errorResponse, wordedHeaders } from "../herdr/worded-errors.ts";
import { readHerdrUi } from "../herdr-host/herdr-ui.ts";
import { readGhosttyConfig } from "../services/ghostty-config.ts";
import { scopeToPolicy, serverFileScope } from "../services/files/file-view.ts";
import { TAILSCALE_CONTROLS } from "./dispatch-routes.ts";
import { openTailscaleApp, remoteAccess, serveTailscale } from "../services/access/tailscale.ts";
import { DEFAULT_PORT } from "../../../packages/protocol/protocol.ts";
import { machineReadError } from "../services/machines/machine-profile.ts";
import { NO_ROUTE, tailscaleCli, type RouteAnswer, type RouteRequest } from "./route-request.ts";

/** The roster read that never delivers: what another Ovis server asks for a watching device. A PC without it (0.5.16)
 * answers 404, so it is never read actively on a watcher's behalf (machine-api.ts). */
export const SESSION_PASSIVE_PATH = "/api/session/passive";

/** This PC's herdr settings, Tailscale, how it is reached, and its session. */
export function localRoutes(route: RouteRequest): RouteAnswer | Promise<RouteAnswer> {
  const { request, pathname, ctx, bridgeAuthorized, requestHost, tailscaleControl, engineRefusal } = route;
  const { options, identityOf, browserSnapshot } = ctx.services;
  const { clientSnapshot, passiveSnapshot } = ctx.services.core;
  if (pathname === "/api/herdr-ui") {
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    return jsonResponse(readHerdrUi(options.herdrConfigPath), 200, { "cache-control": "no-store" });
  }

  // reads files of this PC under /api/fs/file's policy (readGhosttyConfig): a device that can only watch is refused it,
  // as is a server that reads no files of this disk (OTHER_MACHINE_FILES); a typed path that is no readable config is
  // answered alike whether it is missing, refused or no file, so the answer tells nothing more of that path
  if (pathname === "/api/ghostty-config") {
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    if (route.readOnly) return jsonResponse({ error: { code: "read_only", message: "this device can only watch" } }, 403);
    if (options.localFiles === false) return jsonResponse({ error: { code: "unsupported", message: "This server reads no Ghostty config: the files are on another machine" } }, 501);
    const asked = route.url.searchParams.get("path");
    const read = readGhosttyConfig(asked, undefined, scopeToPolicy(serverFileScope(options)));
    if ("refused" in read) return badRequest("invalid_path", read.refused);
    if ("unreadable" in read) {
      const paths = asked === null ? { paths: read.unreadable } : {};
      return jsonResponse({ error: { code: "ghostty_config_unreadable", message: "Not a readable Ghostty config", ...paths } }, 404, { "cache-control": "no-store" });
    }
    return jsonResponse(read, 200, { "cache-control": "no-store" });
  }

  if (tailscaleControl) return (async () => {
    setRequestRoute(pathname);
    const refuse = (code: string, message: string, status: number, extra: Record<string, unknown> = {}) =>
      jsonResponse({ error: { code, message, ...extra } }, status, { "cache-control": "no-store" });
    if (request.method !== "POST") return refuse("method_not_allowed", "use POST", 405);
    if (request.headers.get("x-herdr-machine") !== "1") return refuse("invalid_origin", "Use controls from this app", 403);
    if (pathname === TAILSCALE_CONTROLS.open) {
      const opened = openTailscaleApp();
      if (opened.ok) return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
      if (opened.detail !== undefined) console.warn(`Tailscale app did not open: ${opened.detail}`);
      return refuse(opened.code, "This PC has no Tailscale app to open.", 409);
    }
    // a tailnet request gets in as this PC's owner only by that login (apps/host/services/access/access.ts decideAccess): with no owner
    // known, a serve could open Ovis to another login's tailnet request, so nothing is run
    if ((await identityOf(false, requestHost, true)).owner === null) return refuse("tailscale_owner_unknown", "This PC's Tailscale login is not known: Ovis is not served.", 409);
    const served = await serveTailscale(ctx.port ?? DEFAULT_PORT, undefined, tailscaleCli(ctx));
    if (served.ok) return jsonResponse({ ...served.access, relay: ctx.services.relay.status() }, 200, { "cache-control": "no-store" });
    // the CLI's own words go to this PC's log only, never to the page
    if (served.detail !== undefined) console.warn(`tailscale serve refused: ${served.detail}`);
    return refuse(served.code, "Tailscale did not serve Ovis here.", 409, served.operator === true ? { operator: true } : {});
  })();

  if (pathname === "/api/access") return (async () => {
    setRequestRoute(pathname);
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    return jsonResponse({ ...await remoteAccess(ctx.port ?? DEFAULT_PORT, undefined, tailscaleCli(ctx)), relay: ctx.services.relay.status() }, 200, { "cache-control": "no-store" });
  })();

  if (pathname === "/api/session" || pathname === SESSION_PASSIVE_PATH) return (async () => {
    setRequestRoute(pathname);
    try {
      // Passive callers (the passive route, `?passive=1` or watch-only sessions) read the roster projection without
      // entering `deliverySnapshot`, `gjcChanged`, or `drainPending`, so reading the session never dispatches queued input.
      const passive = pathname === SESSION_PASSIVE_PATH || route.url.searchParams.get("passive") === "1" || route.readOnly;
      // another Ovis server reading this PC (its bridge token) applies its own rows; a browser gets this server's
      const snapshot = await (passive ? passiveSnapshot() : clientSnapshot());
      // An SDK's list asks for the send targets beside the roster (`targets=1`), and why a pane can have none: the
      // roster's own rows stay as read.
      const targets = pathname === SESSION_PASSIVE_PATH && route.url.searchParams.get("targets") === "1"
        ? { targets: await confirmedTargets(snapshot), refusals: targetRefusals(snapshot) } : {};
      return jsonResponse({ snapshot: bridgeAuthorized ? snapshot : browserSnapshot(snapshot), ...targets }, 200, wordedHeaders());
    } catch (error) {
      return options.profile === "machine" ? machineReadError(error, options.machineEngine ?? "herdr", engineRefusal) : errorResponse(error);
    }
  })();
  return NO_ROUTE;
}
