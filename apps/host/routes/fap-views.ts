import { FAP_WHOLE_THREAD } from "../../../packages/protocol/fap-terminal.ts";
import { FAP_VIEWS_PATH, type ViewSnapshot, type WorkerViews } from "../../../packages/protocol/fap-views.ts";
import { personInput } from "../../../packages/protocol/browser-control.ts";
import { heldCoreEndpoint } from "../herdr-core/runtime.ts";
import { untilAborted } from "../panes/prompt-answer-keys.ts";
import { hostBridge } from "../services/fap/bridge.ts";
import { isJsonObject, jsonResponse, setRequestRoute } from "../platform/http.ts";
import { verifiedTerminal } from "./fap-terminal.ts";
import { personCaller } from "./browser-routes.ts";
import { NO_ROUTE, stillDrives, type RouteAnswer, type RouteRequest } from "./route-request.ts";

const reply = (body: object, code = 200) => jsonResponse(body, code, { "cache-control": "no-store" });
const missing = () => reply({ error: { code: "view_unavailable", message: "This worker view is no longer available." } }, 409);
const denied = () => reply({ error: { code: "owner_only", message: "Use a direct owner connection for worker views." } }, 403);
const actions = new Set(["read", "frame", "input", "handBack", "publish", "stop", "heartbeat", "offer", "answer", "receive", "leave", "picture", "preview"]);
const MAX_BODY = 200_000;

/** The preview limit also applies to uploads without a Content-Length header. */
async function readBody(request: Request): Promise<unknown> {
  if (Number(request.headers.get("content-length")) > MAX_BODY) return reply({}, 413);
  if (!request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = "", size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) {
        void reader.cancel().catch(() => undefined);
        return reply({}, 413);
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch { return null; }
  finally { reader.releaseLock(); }
}

// A host predating the extension can still use the verified terminal. An explicit but
// contradictory reference must never silently select a page or report on this PC.
function consistent(view: Record<string, unknown>, refs: WorkerViews, name: keyof WorkerViews) {
  if (!Object.hasOwn(view, name)) return true;
  const hint = view[name], local = refs[name];
  return !!local && isJsonObject(hint) && Object.entries(local).every(([field, value]) => hint[field] === value);
}

/** The experiment is off unless this server owns the local view socket.
 * Authentication, host, thread and both terminal labels are checked again on every browser input.
 * The socket only supplies hints. The currently held page decides what the person can see. */
export async function workerViewRoute(route: RouteRequest): Promise<RouteAnswer> {
  if (route.pathname !== FAP_VIEWS_PATH) return NO_ROUTE;
  setRequestRoute(FAP_VIEWS_PATH);
  const { ctx, request } = route;
  const { options, bootId, core, workerViews: broker, browserControls: controls } = ctx.services;
  if (!broker || options.fapDisabled || options.localFiles === false) return reply({ enabled: false }, 404);
  if (route.readOnly || !route.permissions.owner || route.bridgeAuthorized || ctx.peer.kind !== "socket"
    || !stillDrives(route)) return denied();
  if (request.method !== "POST") return reply({}, 405);
  const data = await readBody(request);
  if (data instanceof Response) return data;
  if (!isJsonObject(data) || data.bootId !== bootId || !stillDrives(route)) return missing();
  const { action, hostId, thread } = data;
  const local = route.ownWindow && route.loopback && !route.forwarded && !route.funnel;
  if (action === "available") return reply({ enabled: true, local });
  const current = core.sessions.captureLifetime();
  const endpoint = heldCoreEndpoint();
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5_000)]);
  const allowed = () => !signal.aborted && current() && heldCoreEndpoint() === endpoint && stillDrives(route);
  try {
    if (action === "connect") {
      if (!allowed()) return missing();
      const hello = await untilAborted(hostBridge().hello(), signal);
      return hello && allowed() && "host_id" in hello && hello.host_id ? reply({ hostId: hello.host_id }) : missing();
    }
    if (typeof action !== "string" || !actions.has(action)) return reply({}, 400);
    if (typeof hostId !== "string" || !hostId || hostId.length > 256 ||
        typeof thread !== "string" || !FAP_WHOLE_THREAD.test(thread) || !allowed()) return missing();
    const result = await hostBridge().callOnHost(hostId, "thread_read", { thread, limit: 1, max_bytes: 1024 }, { signal, allowed });
    if (!allowed() || result.kind !== "ok") return missing();
    const view = result["thread"];
    if (!isJsonObject(view) || view.thread !== thread || (view.status !== "running" && view.status !== "idle")) {
      broker.drop(hostId, thread);
      return missing();
    }
    if (action !== "read" && action !== "frame" && !personCaller(route, { device: false })) return denied();
    if (action !== "read" && action !== "frame" && action !== "input" && action !== "handBack") {
      const desktop = broker.desktop(hostId, thread);
      if (action !== "stop" && action !== "leave" &&
        !consistent(view, desktop ? { desktop_ref: desktop } : {}, "desktop_ref")) return missing();
      const answer = broker.signal(hostId, thread, data, local);
      return answer ? reply(answer) : missing();
    }
    const { terminal } = await verifiedTerminal(route, view, thread, signal, allowed);
    if (!allowed()) return missing();
    const refs = broker.refs(hostId, thread, terminal ? { terminal_id: terminal.terminalId, instance_id: terminal.instanceId } : undefined);
    const live = terminal && controls?.forTerminal(terminal.terminalId);
    const ref = refs.browser_ref;
    const linked = live && ref && consistent(view, refs, "browser_ref") && live.paneId === terminal?.paneId &&
      live.controlId === ref.control_id && live.panelId === ref.panel_id;
    if (!linked) delete refs.browser_ref;
    if (!consistent(view, refs, "artifact_ref")) delete refs.artifact_ref;
    if (!consistent(view, refs, "desktop_ref")) delete refs.desktop_ref;
    if (action === "read") {
      const report = refs.artifact_ref && broker.report(hostId, thread)?.report;
      return reply({ terminal, local, ...refs, ...(typeof view.name === "string" && { name: view.name.slice(0, 128) }),
        ...(broker.preview(hostId, thread) && { preview: true }),
        ...(report && { report: { summary: report.summary, artifacts: report.artifacts } }) } satisfies ViewSnapshot);
    }
    if (!controls || !linked || !ref || data.controlId !== ref.control_id || data.instanceId !== terminal?.instanceId ||
      data.lifetime !== terminal.lifetime || data.panelId !== ref.panel_id) return missing();
    if (action === "input") {
      const input = personInput(data.input);
      if (!input) return reply({}, 400);
      await controls.input(ref.panel_id, input, () => allowed() &&
        controls.forTerminal(terminal.terminalId)?.controlId === ref.control_id);
    } else if (action === "handBack") controls.handBack(ref.panel_id);
    const state = await controls.state(ref.panel_id);
    if (!allowed() || !state.control || controls.forTerminal(terminal.terminalId)?.controlId !== ref.control_id) return missing();
    return reply({ state });
  } catch { return missing(); }
}
