import { afterEach, expect, it, mock, spyOn } from "bun:test";
import { FAP_VIEWS_PATH } from "../../../packages/protocol/fap-views.ts";
import * as fap from "../services/fap/bridge.ts";
import * as runtime from "../herdr-core/runtime.ts";
import * as caps from "../runtime/capabilities.ts";
import { ViewBroker } from "../services/fap/view-broker.ts";
import { workerViewRoute } from "./fap-views.ts";

afterEach(() => mock.restore());

function fixture() {
  const thread = crypto.randomUUID();
  const hostId: string = crypto.randomUUID();
  const instanceId = crypto.randomUUID();
  const anchor = { bootId: "boot", hostId, thread };
  const state = { owner: true, readOnly: false, bridge: false, kind: "socket", here: true, drive: true, local: true,
    socket: "/own", live: true, instance: instanceId as string, controlId: "control-id", panelId: "bp_1234567",
    origin: true, reads: 0, acts: 0, off: false, lost: false, wrongThread: false, status: "running",
    hints: {} as Record<string, unknown>, hello: async () => ({ host_id: hostId }) };
  const view = () => ({ paneId: "p", panelId: state.panelId, controlId: state.controlId });
  const broker = new ViewBroker({ browser: view, tasks: () => [] });
  const ref = { provider: "herdr-core", terminal_id: "t1", instance_id: instanceId, ownership: "owned" };
  spyOn(fap, "hostBridge").mockReturnValue({
    hello: () => state.hello(),
    async callOnHost(host: string) {
      if (host !== hostId) return { kind: "error" };
      return { kind: "ok", thread: { thread: state.wrongThread ? "other" : thread, terminal_ref: ref, status: state.status, ...state.hints } };
    },
  } as never);
  spyOn(runtime, "heldCoreEndpoint").mockImplementation(() => state.socket || null);
  spyOn(runtime, "hcMachine").mockReturnValue(null);
  spyOn(caps, "capabilities").mockReturnValue(caps.HERDR_CORE);
  spyOn(runtime, "coreConnection").mockReturnValue({ async call() {
    return { address: "t1", state: state.live ? "live" : "ended", labels: { "fap.instance": state.instance, "fap.thread": thread } };
  } } as never);
  const browserControls = {
    forTerminal: view,
    state() { state.reads++; if (state.lost) state.drive = false; return { control: {}, frame: { data: "restricted" } }; },
    input() { state.acts++; },
    handBack() { state.acts++; },
  };
  const query = async (patch: object, signal?: AbortSignal) => {
    const request = new Request("http://localhost" + FAP_VIEWS_PATH, {
      method: "POST", ...(signal && { signal }), headers: state.origin ? { origin: "http://localhost" } : {}, body: JSON.stringify({ ...anchor, ...patch }),
    });
    const res = await workerViewRoute({
      request, pathname: FAP_VIEWS_PATH, loopback: state.here, ownWindow: state.here, bridgeAuthorized: state.bridge,
      readOnly: state.readOnly, permissions: { owner: state.owner, terminalGrant: () => ({ deviceId: "own", readOnly: state.readOnly }) },
      ctx: { peer: { kind: state.kind }, services: {
        workerViews: state.off ? undefined : broker, browserControls, bootId: "boot", options: { localFiles: state.local },
        devices: { canDrive: () => state.drive },
        core: { sessions: { captureLifetime: () => () => true }, passiveSnapshot: () => ({
          panes: [{ terminal_id: "t1", pane_id: "p" }], herdr_lifetime: "lifetime",
        }) },
      } },
    } as never);
    if (!(res instanceof Response)) throw new Error("Missing worker view handler");
    return { status: res.status, body: await res.json() };
  };
  const proof = { instanceId, lifetime: "lifetime", panelId: state.panelId, controlId: state.controlId };
  return { state, query, proof };
}

it("limits the received bytes even when a request has no declared length", async () => {
  const { query, state } = fixture();
  expect((await query({ action: "read", padding: "가".repeat(70_000) })).status).toBe(413);
  expect(state.reads).toBe(0);
});

it("stops waiting for a cold link when the requester leaves", async () => {
  const { state, query } = fixture();
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<{ host_id: string }>();
  state.hello = () => { started.resolve(); return pending.promise; };
  const controller = new AbortController();
  const result = query({ action: "connect" }, controller.signal);
  await started.promise;
  controller.abort();
  expect((await result).status).toBe(409);
  pending.resolve({ host_id: "late" });
});

it("blocks stale desktop reads and offers but permits cleanup of the original share", async () => {
  const { state, query } = fixture();
  const start = (await query({ action: "publish", preview: true })).body as { shareId: string; publisher: string };
  const frame = "data:image/jpeg;base64,/9j/AA==";
  expect((await query({ action: "picture", ...start, frame })).status).toBe(200);
  expect((await query({ action: "preview", shareId: start.shareId })).body).toEqual({ frame });
  state.hints = { desktop_ref: { provider: "ovis", share_id: "replacement" } };
  expect((await query({ action: "preview", shareId: start.shareId })).status).toBe(409);
  expect((await query({ action: "stop", ...start })).status).toBe(200);
  state.hints = {};
  const direct = (await query({ action: "publish" })).body as typeof start;
  const offer = { action: "offer", shareId: direct.shareId, sdp: "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n" };
  const peer = (await query(offer)).body as { peer: string };
  state.hints = { desktop_ref: { provider: "ovis", share_id: start.shareId } };
  expect((await query(offer)).status).toBe(409);
  expect((await query({ action: "receive", shareId: direct.shareId, ...peer })).status).toBe(409);
  expect((await query({ action: "leave", shareId: direct.shareId, ...peer })).status).toBe(200);
  expect((await query({ action: "stop", ...direct })).status).toBe(200);
});

it("requires direct owner access, a current host and a live matching terminal for every frame and input", async () => {
  const { state, query, proof } = fixture();
  const frame = { action: "frame", ...proof };
  expect((await query(frame)).status).toBe(200);
  const input = { ...proof, action: "input", input: { kind: "press", key: "Enter" } };
  expect((await query(input)).status).toBe(200);
  for (const patch of [{ panelId: "other" }, { instanceId: "new" }, { hostId: "old" }, { bootId: "old" },
    { thread: "alias" }, { controlId: "other" }, { lifetime: "old" }]) {
    expect((await query({ ...input, ...patch })).status).toBe(409);
  }
  const previous = { ...state };
  for (const change of [{ owner: false }, { readOnly: true }, { bridge: true }, { drive: false }, { kind: "channel" },
    { kind: "relay" }, { local: false }, { socket: "" }, { live: false }, { instance: "other" }, { controlId: "other" },
    { wrongThread: true }, { status: "archived" }, { off: true }]) {
    Object.assign(state, previous, change);
    expect((await query(frame)).status).not.toBe(200);
    expect((await query(input)).status).not.toBe(200);
    expect(state.acts).toBe(1);
    expect(state.reads).toBe(2);
  }
  Object.assign(state, previous, { lost: true });
  expect(JSON.stringify(await query(frame))).not.toContain("restricted");
});

it("requires a local window to publish and never accepts an agent request as person input", async () => {
  const { state, query, proof } = fixture();
  state.origin = false;
  expect((await query({ action: "handBack", ...proof })).status).toBe(403);
  expect((await query({ action: "publish" })).status).toBe(403);
  state.origin = true;
  state.here = false;
  expect((await query({ action: "publish" })).status).toBe(409);
  state.here = true;
  const start = await query({ action: "publish" });
  expect(start.status).toBe(200);
  const read = await query({ action: "read" });
  expect(read.body).toMatchObject({ desktop_ref: { provider: "ovis" }, browser_ref: { control_id: proof.controlId } });
  expect(JSON.stringify(read.body)).not.toContain("publisher");
});
