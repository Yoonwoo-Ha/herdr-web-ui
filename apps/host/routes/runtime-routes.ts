import { ownerAccess } from "../services/access/access.ts";
import { badRequest, jsonResponse, setRequestRoute } from "../platform/http.ts";
import { errorResponse } from "../herdr/worded-errors.ts";
import { DEFAULT_PORT } from "../../../packages/protocol/protocol.ts";
import { remoteAccess } from "../services/access/tailscale.ts";
import { handleUpdateRequest, updateRequestAllowed } from "../services/updates/update-api.ts";
import { handleHerdrUpdateRequest } from "../services/updates/herdr-update.ts";
import { RUNTIME_MOVE_PATH } from "../services/machines/runtime-move.ts";
import type { StopRefusal } from "../services/machines/runtime-move-service.ts";
import { NO_ROUTE, tailscaleCli, type RouteAnswer, type RouteRequest } from "./route-request.ts";

/** Updating this PC's Ovis and herdr. */
export function updateRoutes(route: RouteRequest): RouteAnswer | Promise<RouteAnswer> {
  const { request, pathname, ctx, access, bridgeAuthorized, bridgeUpdatePath } = route;
  const { options } = ctx.services;
  // installing an update on this PC (Ovis or herdr; a check installs too where OVIS_AUTO_UPDATE=1) is the owner's, as changing its PCs is (machine-api.ts): from any device
  // he signed in or paired himself. The connection server's bridge token asks its own install by revision (bridgeUpdatePath)
  if (request.method === "POST" && (pathname === "/api/updates/install" || pathname === "/api/updates/cancel" || pathname === "/api/updates/check" || pathname === "/api/herdr/update") && !ownerAccess(access) && !(bridgeAuthorized && bridgeUpdatePath)) {
    setRequestRoute(pathname);
    return jsonResponse({ error: { code: "forbidden", message: "Only the owner's own signed-in or paired devices can update this PC, from this app's own page." } }, 403);
  }
  if (pathname === "/api/updates" || pathname.startsWith("/api/updates/")) {
    // the bridge token cannot read /api/access: where this server answers comes with its update status (#2191)
    const where = bridgeAuthorized ? async () => {
      const port = ctx.port ?? DEFAULT_PORT;
      const serving = await remoteAccess(port, undefined, tailscaleCli(ctx)).then((access) => access.tailscale.serving_url, () => null);
      return { port, serving_url: serving };
    } : undefined;
    return handleUpdateRequest(request, pathname, options.updates, where);
  }
  if (pathname === "/api/herdr/update") { setRequestRoute(pathname); return handleHerdrUpdateRequest(request, options.herdrUpdate); }
  return NO_ROUTE;
}

/** Switching this PC's runtime, and the move to herdr-core. */
export function runtimeRoutes(route: RouteRequest): RouteAnswer | Promise<RouteAnswer> {
  const { request, pathname, ctx, access, bridgeAuthorized } = route;
  const { options } = ctx.services;
  if (pathname === "/api/runtime") return (async () => {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    if (!updateRequestAllowed(request)) return jsonResponse({ error: { code: "forbidden", message: "a runtime switch must come from this app's own page" } }, 403);
    // only a driving owner, never a watching device, a stranger on an open install or a Portal visitor
    // (the move's own boundary, moveDriver below)
    if (!(access.level === "full" && access.role === "drive" && access.via !== "open" && access.via !== "portal")) return jsonResponse({ error: { code: "forbidden", message: "only a device that drives this PC can switch its runtime" } }, 403);
    if (!options.runtimeService) return jsonResponse({ error: { code: "runtime_locked", message: "this server cannot switch its runtime" } }, 409);
    let body: unknown;
    try { body = await request.json(); } catch { return badRequest("invalid_json", "send { \"runtime\": \"herdr\" | \"herdr-core\" }"); }
    if (ctx.services.runtimeMove?.busy()) return jsonResponse({ error: { code: "runtime_switching", message: "a move to herdr-core is waiting or running" } }, 409);
    const answer = options.runtimeService.request(body !== null && typeof body === "object" ? (body as Record<string, unknown>)["runtime"] : undefined);
    return answer.ok ? jsonResponse({ accepted: true }, 202) : jsonResponse({ error: { code: answer.code, message: answer.message } }, answer.status);
  })();

  // who may move this PC's runtime: a driving owner, or the connection server holding the bridge token,
  // which already drives every pane here. A Portal visitor never, whatever its role. A relay device that
  // drives may: a connection server reaches a PC added through the relay as one
  const moveDriver = bridgeAuthorized || access.level === "full" && access.role === "drive" && access.via !== "open" && access.via !== "portal";

  const requireMovePost = (driverMsg: string, pageMsg: string): NonNullable<typeof ctx.services.runtimeMove> | Response => {
    if (!moveDriver) return jsonResponse({ error: { code: "forbidden", message: driverMsg } }, 403);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    if (!updateRequestAllowed(request)) return jsonResponse({ error: { code: "forbidden", message: pageMsg } }, 403);
    return ctx.services.runtimeMove ?? jsonResponse({ error: { code: "runtime_locked", message: "this server cannot switch its runtime" } }, 409);
  };

  if (pathname === `${RUNTIME_MOVE_PATH}/install`) return (async () => {
    setRequestRoute(pathname);
    // downloads and runs a program on this PC: the runtime switch's own boundary, and only from this app's page
    // its download alone may take 120 s (herdr-core/install.ts): the answer outlasts the usual minute, as
    // another PC's proxy waits for it (machine-routing.ts slowMachinePath)
    if (moveDriver && request.method === "POST") ctx.timeout(request, 180);
    const move = requireMovePost("only a device that drives this PC can install herdr-core", "an install must come from this app's own page");
    if (move instanceof Response) return move;
    try {
      const refused = await move.install();
      if (refused === null) return jsonResponse({ installed: true });
      return jsonResponse({ error: { code: refused, message: refused === "installing" ? "herdr-core is already being installed" : "Ovis offers no herdr-core install here" } }, 409);
    } catch (error) {
      return jsonResponse({ error: { code: "install_failed", message: error instanceof Error ? error.message : String(error) } }, 502);
    }
  })();

  if (pathname === `${RUNTIME_MOVE_PATH}/stop`) return (async () => {
    setRequestRoute(pathname);
    // ends a command in a pane of this PC: the move's own boundary, and only from this app's page
    const move = requireMovePost("only a device that drives this PC can end a pane's command", "a stop must come from this app's own page");
    if (move instanceof Response) return move;
    let body: unknown;
    try { body = await request.json(); } catch { return badRequest("invalid_json", "send { \"pane_id\": \"...\", \"force\"?: true }"); }
    const fields = body !== null && typeof body === "object" ? body as Record<string, unknown> : {};
    const paneId = fields["pane_id"];
    if (typeof paneId !== "string" || paneId === "") return badRequest("invalid_pane", "pane_id must name a pane of the plan");
    if (fields["force"] !== undefined && typeof fields["force"] !== "boolean") return badRequest("invalid_force", "force must be true or false");
    const command = fields["command"];
    if (command !== undefined && typeof command !== "string") return badRequest("invalid_command", "command must name the command shown");
    try {
      const refused = await move.stopPane(paneId, fields["force"] === true, command);
      if (refused === null) return jsonResponse({ ok: true });
      return jsonResponse({ error: { code: refused, message: stopRefusalText(refused) } }, 409);
    } catch (error) {
      return errorResponse(error);
    }
  })();

  if (pathname === `${RUNTIME_MOVE_PATH}/stop-all`) return (async () => {
    setRequestRoute(pathname);
    // ends commands in panes of this PC: the move's own boundary, and only from this app's page
    const move = requireMovePost("only a device that drives this PC can end a pane's command", "a stop must come from this app's own page");
    if (move instanceof Response) return move;
    let body: unknown;
    try { body = await request.json(); } catch { return badRequest("invalid_json", "send {} to ask, or { \"token\": \"...\" } to confirm"); }
    const token = body !== null && typeof body === "object" ? (body as Record<string, unknown>)["token"] : undefined;
    if (token !== undefined && (typeof token !== "string" || token === "")) return badRequest("invalid_token", "token must be the one the ask returned");
    try {
      if (token === undefined) {
        const offer = await move.prepareStopAll();
        return typeof offer === "string" ? jsonResponse({ error: { code: offer, message: stopRefusalText(offer) } }, 409) : jsonResponse(offer);
      }
      const refused = await move.stopAll(token);
      if (refused === null) return jsonResponse({ ok: true });
      return jsonResponse({ error: { code: refused, message: refused === "no_offer" ? "that confirm is used or unknown: ask again" : stopRefusalText(refused) } }, 409);
    } catch (error) {
      return errorResponse(error);
    }
  })();

  if (pathname === `${RUNTIME_MOVE_PATH}/end-previous`) return (async () => {
    setRequestRoute(pathname);
    // ends terminals on herdr-core an earlier move left there: the move's own boundary, and only from this app's page
    const move = requireMovePost("only a device that drives this PC can end what an earlier move left on herdr-core", "ending them must come from this app's own page");
    if (move instanceof Response) return move;
    let body: unknown;
    try { body = await request.json(); } catch { return badRequest("invalid_json", "send {} to ask, or { \"token\": \"...\" } to confirm"); }
    const token = body !== null && typeof body === "object" ? (body as Record<string, unknown>)["token"] : undefined;
    if (token !== undefined && (typeof token !== "string" || token === "")) return badRequest("invalid_token", "token must be the one the ask returned");
    try {
      const answer = token === undefined ? await move.prepareEndPrevious() : await move.endPrevious(token);
      if (typeof answer === "object") return "lock_unsafe" in answer ? jsonResponse({ error: { code: "move_lock_unsafe", message: answer.lock_unsafe } }, 409) : jsonResponse(answer);
      if (answer === "locked") return jsonResponse({ error: { code: "already_moving", message: "Another Ovis on this PC is moving this herdr session: wait for that move to end." } }, 409);
      return jsonResponse({ error: { code: answer, message: endPreviousRefusalText(answer) } }, 409);
    } catch (error) {
      return errorResponse(error);
    }
  })();

  if (pathname === `${RUNTIME_MOVE_PATH}/reopen`) return (async () => {
    setRequestRoute(pathname);
    // starts agents in this PC's herdr panes: the move's own boundary, and only from this app's page
    const move = requireMovePost("only a device that drives this PC can reopen the agents a move ended", "reopening them must come from this app's own page");
    if (move instanceof Response) return move;
    let body: unknown;
    try { body = await request.json(); } catch { return badRequest("invalid_json", "send { \"move\": \"...\", \"panes\": [...] } as shown"); }
    const fields = body !== null && typeof body === "object" ? body as Record<string, unknown> : {};
    const id = fields["move"];
    const panes = fields["panes"];
    if (typeof id !== "string" || id === "" || !Array.isArray(panes) || !panes.every((pane) => typeof pane === "string")) return badRequest("invalid_reopen", "move must name the move shown and panes the agents shown");
    try {
      const answer = await move.reopen(id, panes as string[]);
      if (typeof answer === "object") return "lock_unsafe" in answer ? jsonResponse({ error: { code: "move_lock_unsafe", message: answer.lock_unsafe } }, 409) : jsonResponse(answer);
      if (answer === "locked") return jsonResponse({ error: { code: "already_moving", message: "Another Ovis on this PC is moving or reopening this herdr session: wait for it to end." } }, 409);
      return jsonResponse({ error: { code: answer, message: reopenRefusalText(answer) } }, 409);
    } catch (error) {
      return errorResponse(error);
    }
  })();

  if (pathname === RUNTIME_MOVE_PATH) return (async () => {
    setRequestRoute(pathname);
    // folders and conversation ids of every pane, and agents ended and started: the runtime switch's own boundary
    if (!moveDriver) return jsonResponse({ error: { code: "forbidden", message: "only a device that drives this PC can move its runtime" } }, 403);
    const move = ctx.services.runtimeMove;
    if (!move) return jsonResponse({ error: { code: "runtime_locked", message: "this server cannot switch its runtime" } }, 409);
    if (request.method === "GET") {
      try { return jsonResponse(await move.read(), 200, { "cache-control": "no-store" }); } catch (error) { return errorResponse(error); }
    }
    if (request.method !== "POST" && request.method !== "DELETE") return badRequest("method_not_allowed", "use GET, POST or DELETE");
    if (!updateRequestAllowed(request)) return jsonResponse({ error: { code: "forbidden", message: "a runtime move must come from this app's own page" } }, 403);
    if (request.method === "DELETE") {
      // a wait ends with no body; an interrupted result is set aside only when `move` names the journal the device showed
      const body: unknown = await request.json().catch(() => null);
      const shown = body !== null && typeof body === "object" ? (body as Record<string, unknown>)["move"] : undefined;
      move.cancel(typeof shown === "string" ? shown : undefined);
      return jsonResponse({ ok: true });
    }
    let body: unknown;
    try { body = await request.json(); } catch { return badRequest("invalid_json", "send { \"revision\": \"...\" }"); }
    const revision = body !== null && typeof body === "object" ? (body as Record<string, unknown>)["revision"] : undefined;
    if (typeof revision !== "string" || revision === "") return badRequest("invalid_revision", "revision must name the plan shown");
    try {
      const refused = await move.start(revision);
      if (refused === null) return jsonResponse({ accepted: true }, 202);
      if (refused === "locked") return jsonResponse({ error: { code: "already_moving", message: "Another Ovis on this PC is moving this herdr session already: its own page, or a connection server reaching it. Wait for that move to end; a holder that stopped lets go on its own." } }, 409);
      // why the lock cannot be taken here, in MoveLockUnsafe's own words (none names a path)
      if (typeof refused === "object") return jsonResponse({ error: { code: "move_lock_unsafe", message: refused.lock_unsafe } }, 409);
      return jsonResponse({ error: { code: refused, message: refused === "plan_changed" ? "the panes changed since the plan was shown: look again" : refused === "already_moving" ? "a move is already waiting or running" : refused === "runtime_switching" ? "the server is switching its runtime: try again once it is back" : refused === "previous_move_running" ? "an earlier move's terminals still run on herdr-core: end them first, so nothing is built there twice" : refused === "previous_move_unknown" ? "herdr-core could not be asked whether an earlier move's terminals still run there: try again once it answers" : refused === "core_served" ? "another Ovis already serves herdr-core on this PC: close it, or open that one, then move" : refused === "core_not_held" ? "this server holds no herdr-core to bring herdr's work into: restart the app" : "no move to herdr-core is offered here" } }, 409);
    } catch (error) {
      return errorResponse(error);
    }
  })();
  return NO_ROUTE;
}

function reopenRefusalText(refused: "no_offer" | "already_moving" | "changed" | "not_owner"): string {
  switch (refused) {
    case "no_offer": return "no interrupted move is shown here";
    case "already_moving": return "a move is waiting or running";
    case "changed": return "the agents or the move changed since you looked: look again";
    case "not_owner": return "that move ended agents in another herdr session: reopen them from the Ovis that serves it";
  }
}

function endPreviousRefusalText(refused: "no_offer" | "unavailable" | "already_moving" | "runtime_switching" | "changed" | "previous_move_unknown" | "nothing_to_end"): string {
  switch (refused) {
    case "no_offer": return "that confirm is used or unknown: ask again";
    case "unavailable": return "no move to herdr-core is offered here";
    case "already_moving": return "a move is waiting or running";
    case "runtime_switching": return "the server is switching its runtime: try again once it is back";
    case "changed": return "the shells changed since you looked: look again";
    case "previous_move_unknown": return "herdr-core could not be asked: try again once it answers";
    case "nothing_to_end": return "no shell of an earlier move from this PC is left to end";
  }
}

function stopRefusalText(refused: StopRefusal): string {
  switch (refused) {
    case "not_waiting": return "no move is waiting";
    case "not_running": return "that pane is not a shell running a command";
    case "changed": return "the panes changed since you looked: look again";
    case "own_server": return "that pane runs this Ovis server";
    case "own_group_unknown": return "Ovis cannot tell its own process group here, so it ends nothing";
    case "not_tried": return "send Ctrl+C first, and force only once it has had a few seconds";
    case "not_local": return "this PC does not show that command in front of its shell, so Ovis does not signal it";
    case "read_only": return "bringing herdr's work into the app ends nothing in herdr: end it there";
  }
}
