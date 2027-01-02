/**
 * The browser panel routes (packages/protocol/browser-panel.ts): the panels this server keeps for its PCs, opened,
 * shown and closed. The dispatcher's gate ran first: a watching device changes nothing here, and a change comes from
 * this app's own page. A server that manages no PCs has no panels and none of these routes.
 */
import {
  BROWSER_PANEL_ID, BROWSER_PANELS_PATH, FOR_PANE_HEADER,
  type BrowserPanelClosed, type BrowserPanelDisplay, type BrowserPanelList, type BrowserPanelOpened,
} from "../../../packages/protocol/browser-panel.ts";
import { isOwnBrowser,
  ACT_SEGMENT, CONTROL_SEGMENT, HAND_BACK_SEGMENT, HAND_OVER_SEGMENT, INPUT_SEGMENT, KEY_HEADER, NO_REASON, TABS_SEGMENT, agentAction, handOverReason, personInput,
  type ActionResult, type BrowserControl, type ControlStarted, type ControlState, type OpenTabs,
} from "../../../packages/protocol/browser-control.ts";
import { fromSdkCaller } from "../../../packages/protocol/delegation.ts";
import { LOCAL_MACHINE } from "../../../packages/protocol/machines.ts";
import { errorResponse } from "../herdr/worded-errors.ts";
import { deviceAuthorizationValue } from "../services/access/auth.ts";
import { isJsonObject, jsonResponse, setRequestRoute } from "../platform/http.ts";
import type { BrowserControls } from "../services/browser/browser-control.ts";
import { BrowserPanelRefused, type BrowserPanels } from "../services/browser/browser-panels.ts";
import { ActionFailed } from "../services/browser/page-acts.ts";
import { NO_ROUTE, type RouteAnswer, type RouteRequest } from "./route-request.ts";

const NO_STORE = { "cache-control": "no-store" };
const fail = (code: string, message: string, status: number): Response => jsonResponse({ error: { code, message } }, status, NO_STORE);
const OWN_SECONDS = 150;
const OPEN_FIELDS = new Set(["machine_id", "pane_id", "url", "profile", "placement"]);

/**
 * Whether a request may be the person's side of a control (input, hand-back), never one that carries the agent's key or
 * names an SDK caller: an Ovis window's (its page's Origin, which admission checked), one through the relay, or one a
 * paired device signs with its own credential, as another Ovis that added this PC by its address passes on its
 * window's input (apps/host/services/machines/pc-browser-panels.ts). A program that forges one is not told apart.
 * `device: false`: the Ovis that passes the input on asks the window or the relay of its own callers, never a device
 * credential alone.
 */
export function personCaller({ request, ctx, pairedDevice }: Pick<RouteRequest, "request" | "ctx" | "pairedDevice">, { device = true } = {}): boolean {
  const { headers } = request;
  if (headers.has(KEY_HEADER) || fromSdkCaller(headers)) return false;
  if (ctx.peer.kind === "relay" || headers.has("origin")) return true;
  return device && pairedDevice !== null && deviceAuthorizationValue(request) !== undefined;
}

/** Whether a request comes from this PC itself, where its agents run (B1's test for a page of this PC's loopback). */
const fromHere = ({ ctx, loopback, forwarded }: RouteRequest): boolean => loopback && !forwarded && ctx.peer.kind !== "relay";

/**
 * Whether a request may be an agent's, which is told nothing of a page a person holds and does not close it under them:
 * one that names an SDK caller, or one from this PC that no window sent. A window's read carries no Origin, but the
 * app's client numbers each of its requests (apps/web/bridge/lib/api-request-id.ts).
 */
const agentCaller = (route: RouteRequest): boolean =>
  fromSdkCaller(route.request.headers) || (fromHere(route) && !personCaller(route) && !route.request.headers.has("x-request-id"));

/**
 * `<id>/control[/act|/hand-over|/input|/hand-back]`: an agent's control of the panel's page. Starting and acting need no
 * one's approval: the agent names its pane on this PC, and each action carries the key the start returned.
 */
async function control(route: RouteRequest, controls: BrowserControls, id: string, rest: readonly string[]): Promise<Response> {
  const { request, url, permissions, ctx } = route;
  const { method } = request;
  const key = request.headers.get(KEY_HEADER) ?? "";
  // the agent's side: agents run on this PC, so only a caller here
  const agentHere = (): void => { if (!fromHere(route)) throw new BrowserPanelRefused("browser_control_elsewhere"); };
  const person = (): void => { if (!personCaller(route)) throw new BrowserPanelRefused("browser_control_person_only"); };
  const body = async (): Promise<Record<string, unknown> | null> => {
    const value: unknown = await request.json().catch(() => null);
    return isJsonObject(value) ? value : null;
  };
  if (rest.length === 0) {
    setRequestRoute(`${BROWSER_PANELS_PATH}/:id/${CONTROL_SEGMENT}`);
    if (method === "GET") {
      const after = url.searchParams.get("after");
      const seq = after === null ? undefined : Number(after);
      if (seq !== undefined && !Number.isSafeInteger(seq)) return fail("invalid_query", "after is a whole number", 400);
      // a device that only watches, here or in another Ovis, which says so of it (machine-proxy.ts), sees who holds the page and
      // what was done, never the page, nor where it is while a person holds it. An Ovis of before that word only leaves the
      // picture out for one; a window that does so numbers its request
      const agent = agentCaller(route), bare = url.searchParams.get("frame") === "0";
      const watches = permissions.readOnly || url.searchParams.has("watches") || (bare && !agent && !request.headers.has("x-request-id"));
      const state = await controls.state(id, seq, request.signal, agent || watches, key);
      if (watches || bare) state.frame = null;
      if (watches) for (const its of ["dialog", "file"] as const) delete state.control?.[its];
      return jsonResponse(state satisfies ControlState, 200, NO_STORE);
    }
    if (method === "POST") {
      agentHere();
      const given = await body();
      const { pane_id: pane, fresh = false, own = false, tab, ...more } = given ?? {};
      if (Object.keys(more).length > 0 || typeof pane !== "string" || pane === "" || typeof fresh !== "boolean" || (typeof own !== "boolean" && !isOwnBrowser(own)) || (fresh && own !== false) || (tab !== undefined && (typeof tab !== "string" || tab === "" || own === false))) {
        return fail("invalid_body", "Expected { pane_id } and, optionally, fresh or own, and with own a tab", 400);
      }
      // the person is asked, and their Chrome may have to be opened; or they use the page just now
      ctx.timeout(request, OWN_SECONDS);
      return jsonResponse(await controls.start(id, pane, { fresh, own, tab }, request.signal) satisfies ControlStarted, 200, NO_STORE);
    }
    if (method !== "DELETE") return fail("method_not_allowed", "Use GET, POST or DELETE", 405);
    agentHere();
    controls.endByAgent(id, key);
    return jsonResponse({ ended: true }, 200, NO_STORE);
  }
  if (rest.length > 1 || ![ACT_SEGMENT, HAND_OVER_SEGMENT, INPUT_SEGMENT, HAND_BACK_SEGMENT].includes(rest[0]!)) return fail("not_found", "not found", 404);
  setRequestRoute(`${BROWSER_PANELS_PATH}/:id/${CONTROL_SEGMENT}/${rest[0]}`);
  if (method !== "POST") return fail("method_not_allowed", "Use POST", 405);
  if (rest[0] === HAND_BACK_SEGMENT) {
    person();
    return jsonResponse({ control: controls.handBack(id) } satisfies { control: BrowserControl }, 200, NO_STORE);
  }
  const given = await body();
  if (rest[0] === INPUT_SEGMENT) {
    person();
    const input = personInput(given?.["input"]), meant = given?.["target_id"];
    if (input === null || Object.keys(given ?? {}).some((field) => field !== "input" && field !== "target_id") || (meant !== undefined && typeof meant !== "string")) return fail("invalid_body", "Expected { input } and, optionally, target_id", 400);
    return jsonResponse({ control: await controls.input(id, input, meant) } satisfies { control: BrowserControl }, 200, NO_STORE);
  }
  agentHere();
  if (rest[0] === HAND_OVER_SEGMENT) {
    const reason = handOverReason(given?.["reason"]);
    if (reason === null || Object.keys(given ?? {}).length !== 1) return fail("invalid_body", NO_REASON, 400);
    ctx.timeout(request, OWN_SECONDS);
    return jsonResponse({ control: await controls.handOver(id, key, reason, request.signal) } satisfies { control: BrowserControl }, 200, NO_STORE);
  }
  const action = agentAction(given?.["action"]);
  if (action === null || Object.keys(given ?? {}).length !== 1) return fail("invalid_body", "Expected { action }", 400);
  // they may be asked anew before that, or use the page just now
  ctx.timeout(request, OWN_SECONDS);
  return jsonResponse({ result: await controls.act(id, key, action, request.signal) } satisfies { result: ActionResult }, 200, NO_STORE);
}

/** `tabs`: which tabs the person has open in their own browser. An agent on this PC asks, and they are asked whether it may work there, as with a control. */
async function tabs(route: RouteRequest, controls: BrowserControls): Promise<Response> {
  const { request, ctx } = route;
  setRequestRoute(`${BROWSER_PANELS_PATH}/${TABS_SEGMENT}`);
  if (request.method !== "POST") return fail("method_not_allowed", "Use POST", 405);
  if (!fromHere(route)) throw new BrowserPanelRefused("browser_control_elsewhere");
  const given: unknown = await request.json().catch(() => null), { pane_id: pane, own = true, ...more } = isJsonObject(given) ? given : {};
  if (Object.keys(more).length > 0 || typeof pane !== "string" || pane === "" || (own !== true && !isOwnBrowser(own))) return fail("invalid_body", "Expected { pane_id } and, optionally, own", 400);
  ctx.timeout(request, OWN_SECONDS);
  return jsonResponse({ tabs: await controls.tabs(pane, own, request.signal) } satisfies OpenTabs, 200, NO_STORE);
}

async function answer(route: RouteRequest, panels: BrowserPanels, controls: BrowserControls | null, rest: readonly string[]): Promise<Response> {
  const { request, url, ctx } = route;
  const { method } = request;
  if (rest.length === 0) {
    setRequestRoute(BROWSER_PANELS_PATH);
    if (method === "GET") return jsonResponse({ panels: panels.list(url.searchParams.get("machine_id") ?? undefined) } satisfies BrowserPanelList, 200, NO_STORE);
    if (method !== "POST") return fail("method_not_allowed", "Use GET or POST", 405);
    const body: unknown = await request.json().catch(() => null);
    if (!isJsonObject(body) || Object.keys(body).some((key) => !OPEN_FIELDS.has(key)) || typeof body["pane_id"] !== "string" || body["pane_id"] === ""
      || typeof body["url"] !== "string" || (body["machine_id"] !== undefined && (typeof body["machine_id"] !== "string" || body["machine_id"] === ""))
      || (body["profile"] !== undefined && typeof body["profile"] !== "string") || (body["placement"] !== undefined && body["placement"] !== "pane")) {
      return fail("invalid_body", "Expected { pane_id, url } and, optionally, machine_id, profile and placement", 400);
    }
    const panel = await panels.open({
      machineId: body["machine_id"] ?? LOCAL_MACHINE, paneId: body["pane_id"], url: body["url"], profile: body["profile"], placement: body["placement"],
      // an SDK of before names no pane of its own: the page stands beside it then, unless it asked for another place
      agentPane: fromSdkCaller(request.headers) ? request.headers.get(FOR_PANE_HEADER) ?? body["pane_id"] : undefined,
    });
    return jsonResponse({ panel } satisfies BrowserPanelOpened, 200, NO_STORE);
  }
  if (rest[0] === TABS_SEGMENT && rest.length === 1 && controls !== null) return tabs(route, controls);
  const id = rest[0]!;
  if (!BROWSER_PANEL_ID.test(id)) return fail("not_found", "not found", 404);
  if (rest[1] === CONTROL_SEGMENT && controls !== null) return control(route, controls, id, rest.slice(2));
  if (rest.length > 2 || (rest.length === 2 && rest[1] !== "display")) return fail("not_found", "not found", 404);
  if (rest.length === 2) {
    setRequestRoute(`${BROWSER_PANELS_PATH}/:id/display`);
    if (method !== "POST") return fail("method_not_allowed", "Use POST", 405);
    const relay = ctx.peer.kind === "relay";
    const shown = panels.display(id, { relay });
    return jsonResponse(shown satisfies BrowserPanelDisplay, 200, NO_STORE);
  }
  setRequestRoute(`${BROWSER_PANELS_PATH}/:id`);
  if (method === "GET") return jsonResponse({ panel: panels.get(id) } satisfies BrowserPanelOpened, 200, NO_STORE);
  if (method !== "DELETE") return fail("method_not_allowed", "Use GET or DELETE", 405);
  if (agentCaller(route) && controls?.refuses(id) === true) throw new BrowserPanelRefused("browser_control_paused");
  const closed = panels.close(id, url.searchParams.get("tab_id") ?? undefined);
  // a panel no tab holds has no page to drive, one a person took included; the tab that let go may be the one its agent drives from
  if (closed === null) controls?.close(id);
  controls?.observe();
  return jsonResponse({ panel: closed } satisfies BrowserPanelClosed, 200, NO_STORE);
}

export function browserRoutes(route: RouteRequest): RouteAnswer | Promise<RouteAnswer> {
  const { pathname } = route;
  if (pathname !== BROWSER_PANELS_PATH && !pathname.startsWith(`${BROWSER_PANELS_PATH}/`)) return NO_ROUTE;
  const panels = route.ctx.services.browserPanels;
  if (panels === null) return NO_ROUTE;
  return answer(route, panels, route.ctx.services.browserControls, pathname === BROWSER_PANELS_PATH ? [] : pathname.slice(BROWSER_PANELS_PATH.length + 1).split("/")).catch((error: unknown) => {
    if (error instanceof BrowserPanelRefused) return fail(error.code, error.message, error.status);
    if (error instanceof ActionFailed) return fail("browser_action_failed", error.message, 422);
    return errorResponse(error);
  });
}
