/**
 * The browser panel routes (packages/protocol/browser-panel.ts): the panels this server keeps for its PCs, opened,
 * shown and closed. The dispatcher's gate ran first: a watching device changes nothing here, and a change comes from
 * this app's own page. A server that manages no PCs has no panels and none of these routes.
 */
import {
  BROWSER_PANEL_ID, BROWSER_PANELS_PATH,
  type BrowserPanelClosed, type BrowserPanelDisplay, type BrowserPanelList, type BrowserPanelOpened,
} from "../../../packages/protocol/browser-panel.ts";
import { LOCAL_MACHINE } from "../../../packages/protocol/machines.ts";
import { errorResponse } from "../herdr/worded-errors.ts";
import { isJsonObject, jsonResponse, setRequestRoute } from "../platform/http.ts";
import { BrowserPanelRefused, type BrowserPanels } from "../services/browser/browser-panels.ts";
import { MachineForwardError } from "../services/machines/port-forward.ts";
import { updateRequestAllowed } from "../services/updates/update-api.ts";
import { NO_ROUTE, type RouteAnswer, type RouteRequest } from "./route-request.ts";

const NO_STORE = { "cache-control": "no-store" };
const fail = (code: string, message: string, status: number): Response => jsonResponse({ error: { code, message } }, status, NO_STORE);
const OPEN_FIELDS = new Set(["machine_id", "pane_id", "url", "profile"]);

async function answer(route: RouteRequest, panels: BrowserPanels, rest: readonly string[]): Promise<Response> {
  const { request, url, ctx, permissions, loopback, forwarded } = route;
  const { method } = request;
  if (rest.length === 0) {
    setRequestRoute(BROWSER_PANELS_PATH);
    if (method === "GET") return jsonResponse({ panels: panels.list(url.searchParams.get("machine_id") ?? undefined) } satisfies BrowserPanelList, 200, NO_STORE);
    if (method !== "POST") return fail("method_not_allowed", "Use GET or POST", 405);
    const body: unknown = await request.json().catch(() => null);
    if (!isJsonObject(body) || Object.keys(body).some((key) => !OPEN_FIELDS.has(key)) || typeof body["pane_id"] !== "string" || body["pane_id"] === ""
      || typeof body["url"] !== "string" || (body["machine_id"] !== undefined && (typeof body["machine_id"] !== "string" || body["machine_id"] === ""))
      || (body["profile"] !== undefined && typeof body["profile"] !== "string")) {
      return fail("invalid_body", "Expected { pane_id, url } and, optionally, machine_id and profile", 400);
    }
    const panel = await panels.open({ machineId: body["machine_id"] ?? LOCAL_MACHINE, paneId: body["pane_id"], url: body["url"], profile: body["profile"] });
    return jsonResponse({ panel } satisfies BrowserPanelOpened, 200, NO_STORE);
  }
  const id = rest[0]!;
  if (!BROWSER_PANEL_ID.test(id) || rest.length > 2 || (rest.length === 2 && rest[1] !== "display")) return fail("not_found", "not found", 404);
  if (rest.length === 2) {
    setRequestRoute(`${BROWSER_PANELS_PATH}/:id/display`);
    if (method !== "POST") return fail("method_not_allowed", "Use POST", 405);
    const relay = ctx.peer.kind === "relay";
    const shown = await panels.display(id, { here: loopback && !forwarded && !relay, relay, owner: permissions.owner && updateRequestAllowed(request) }, request.signal);
    return jsonResponse(shown satisfies BrowserPanelDisplay, 200, NO_STORE);
  }
  setRequestRoute(`${BROWSER_PANELS_PATH}/:id`);
  if (method === "GET") return jsonResponse({ panel: panels.get(id) } satisfies BrowserPanelOpened, 200, NO_STORE);
  if (method !== "DELETE") return fail("method_not_allowed", "Use GET or DELETE", 405);
  return jsonResponse({ panel: await panels.close(id, url.searchParams.get("tab_id") ?? undefined) } satisfies BrowserPanelClosed, 200, NO_STORE);
}

export function browserRoutes(route: RouteRequest): RouteAnswer | Promise<RouteAnswer> {
  const { pathname } = route;
  if (pathname !== BROWSER_PANELS_PATH && !pathname.startsWith(`${BROWSER_PANELS_PATH}/`)) return NO_ROUTE;
  const panels = route.ctx.services.browserPanels;
  if (panels === null) return NO_ROUTE;
  return answer(route, panels, pathname === BROWSER_PANELS_PATH ? [] : pathname.slice(BROWSER_PANELS_PATH.length + 1).split("/")).catch((error: unknown) => {
    if (error instanceof BrowserPanelRefused) return fail(error.code, error.message, error.status);
    if (error instanceof MachineForwardError) return fail(error.code, error.message, 499);
    return errorResponse(error);
  });
}
