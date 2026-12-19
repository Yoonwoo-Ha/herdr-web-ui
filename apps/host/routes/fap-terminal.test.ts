import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { FAP_TERMINAL_PATH } from "../../../packages/protocol/fap-terminal.ts";
import * as runtime from "../herdr-core/runtime.ts";
import * as caps from "../runtime/capabilities.ts";
import * as fap from "../services/fap/bridge.ts";
import { fapTerminalRoute } from "./fap-terminal.ts";

afterEach(() => mock.restore());

const query = { bootId: "boot", hostId: "agent-host", thread: "01929384-bcdf-7888-8444-999999999999" };
const ref = { provider: "herdr-core", terminal_id: "t42", instance_id: "instance-1", ownership: "owned" };
const pane = { pane_id: "p1", terminal_id: "t42" };

function fixture() {
  const state = {
    drive: true, live: true, held: true, bridge: false, readOnly: false, linked: true, calls: 0, gets: 0,
    view: { thread: query.thread, status: "running", surface: "terminal", terminal_ref: ref as unknown },
    terminal: { address: "t42", state: "live", labels: { "fap.thread": query.thread, "fap.instance": ref.instance_id } },
    panes: [pane], interrupt: "",
  };
  spyOn(caps, "capabilities").mockReturnValue(caps.HERDR_CORE);
  spyOn(runtime, "heldCoreEndpoint").mockImplementation(() => state.held ? "/tmp/owned" : null);
  spyOn(runtime, "hcMachine").mockReturnValue(null);
  spyOn(runtime, "coreConnection").mockReturnValue({
    async call(method: string, params: unknown) {
      state.gets++;
      expect(method).toBe("terminal.get");
      expect(params).toEqual({ terminal: "t42" });
      if (state.interrupt === "machine") state.held = false;
      if (state.interrupt === "runtime") state.live = false;
      if (state.interrupt === "access") state.drive = false;
      return state.terminal;
    },
  } as never);
  spyOn(fap, "hostBridge").mockReturnValue({
    async callOnHost(hostId: string, op: string, params: unknown) {
      state.calls++;
      expect(op).toBe("thread_read");
      expect(params).toEqual({ thread: query.thread, limit: 1, max_bytes: 1024 });
      if (hostId !== query.hostId) return { kind: "error" };
      return { kind: "ok", thread: state.view };
    },
  } as never);
  const resolve = async (input: unknown = query) => {
    const request = new Request("http://localhost" + FAP_TERMINAL_PATH, { method: "POST", body: JSON.stringify(input) });
    const response = await fapTerminalRoute({
      pathname: FAP_TERMINAL_PATH, request, readOnly: state.readOnly, bridgeAuthorized: state.bridge,
      permissions: { owner: true, terminalGrant: () => ({ deviceId: "device", readOnly: state.readOnly }) },
      ctx: { peer: { kind: "direct" }, services: {
        options: { fapDisabled: !state.linked }, bootId: "boot", devices: { canDrive: () => state.drive },
        core: { sessions: { captureLifetime: () => () => state.live }, passiveSnapshot: async () => ({ panes: state.panes, herdr_lifetime: "run" }) },
      } },
    } as never);
    if (!(response instanceof Response)) throw new Error("missing handler");
    return { status: response.status, body: await response.json() };
  };
  return { state, resolve };
}

describe("worker terminal lookup", () => {
  it("returns only a navigation target, and only while the local thread and live terminal agree", async () => {
    const { state, resolve } = fixture();
    for (const ownership of ["owned", "borrowed"]) {
      state.view.terminal_ref = { ...ref, ownership };
      expect(await resolve()).toEqual({ status: 200, body: {
        terminal: { paneId: "p1", terminalId: "t42", lifetime: "run", instanceId: "instance-1" },
      } });
    }
    expect([state.calls, state.gets]).toEqual([2, 2]);
    for (const interrupt of ["machine", "runtime", "access"]) {
      Object.assign(state, { interrupt, live: true, held: true, drive: true });
      expect((await resolve()).body).toEqual({ terminal: null });
    }
  });

  it("declines a changed host, dead terminal, ambiguous roster, reused ID and changed labels", async () => {
    const { state, resolve } = fixture();
    expect((await resolve({ ...query, hostId: "other" })).body).toEqual({ terminal: null });
    state.panes = [pane, { ...pane, pane_id: "p2" }];
    expect((await resolve()).body).toEqual({ terminal: null });
    state.panes = [pane];
    const original = state.terminal;
    for (const change of [{ state: "ended" }, { address: "t2" }, { labels: { ...original.labels, "fap.thread": "other" } },
      { labels: { ...original.labels, "fap.instance": "new" } }]) {
      state.terminal = { ...original, ...change };
      expect((await resolve()).body).toEqual({ terminal: null });
    }
    expect(state.gets).toBe(4);
  });

  it("never uses a name, a foreign address, unchecked reference or previous host", async () => {
    const { state, resolve } = fixture();
    expect((await resolve({ ...query, thread: "alias" })).status).toBe(400);
    expect((await resolve({ ...query, to: "t42" })).status).toBe(400);
    expect((await resolve({ ...query, bootId: "old" })).body).toEqual({ terminal: null });
    expect(state.calls).toBe(0);
    for (const change of [{ provider: "x" }, { ownership: "..." }, { instance_id: "" }, { terminal_id: "far/t42" }, { terminal_id: "worker" }]) {
      state.view.terminal_ref = { ...ref, ...change };
      expect((await resolve()).body).toEqual({ terminal: null });
    }
    state.view.terminal_ref = undefined;
    expect((await resolve()).body).toEqual({ terminal: null, starting: true });
    state.view.surface = "exec";
    expect((await resolve()).body).toEqual({ terminal: null });
    state.view.terminal_ref = ref;
    state.view.thread = "other";
    expect((await resolve()).body).toEqual({ terminal: null });
    expect(state.gets).toBe(0);
  });

  it("keeps watchers, proxies, revoked devices and disabled links out", async () => {
    const { state, resolve } = fixture();
    for (const key of ["readOnly", "bridge", "drive", "linked"] as const) {
      state[key] = !state[key];
      expect((await resolve()).status).toBe(403);
      state[key] = !state[key];
    }
    state.held = false;
    expect((await resolve()).body).toEqual({ terminal: null });
    expect([state.calls, state.gets]).toEqual([0, 0]);
  });
});
