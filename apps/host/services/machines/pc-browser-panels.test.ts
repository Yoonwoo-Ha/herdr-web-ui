import { describe, expect, it } from "bun:test";
import { KEY_HEADER } from "../../../../packages/protocol/browser-control.ts";
import { pcPanels, type BrowserPanel } from "../../../../packages/protocol/browser-panel.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import type { CompletionTracker } from "../../panes/completion.ts";
import { bounded } from "../../relay/test-helpers.ts";
import { handleMachineRequest } from "../../routes/machine-api.ts";
import { withTestServer } from "../../server-test-helpers.ts";
import type { PushService } from "../notify/push-payload.ts";
import { MACHINE_PROXY_PATH } from "./machine-routing.ts";
import { MachineManager } from "./machines.ts";
import { pcPanelRefusal, pcPanelRequest } from "./pc-browser-panels.ts";
import { expectPcPanelsThroughHub, hubEvent, withFakeRoster } from "./pc-browser-panels.test-helpers.ts";

const ID = "bp_0123456789abcdef01234567";
const panel = (id: string, machine_id: string): BrowserPanel => ({
  id, machine_id, url: "https://example.com/", runs_in: "pc", profile: "agent", owners: [{ tab_id: "t", pane_id: "p", placement: "pane" }], opened_at: 1,
});

describe("a paired PC's own panels, as this server passes them on", () => {
  it("passes on the list, one panel, its control and the person's side, and nothing else of them", () => {
    const passed = ["browser-panels", `browser-panels/${ID}`, `browser-panels/${ID}/control`, `browser-panels/${ID}/control/input`, `browser-panels/${ID}/control/hand-back`];
    for (const path of passed) expect([path, MACHINE_PROXY_PATH.test(path)]).toEqual([path, true]);
    for (const path of [`browser-panels/${ID}/display`, `browser-panels/${ID}/control/act`, "browser-panels/short", `browser-panels/${ID}/control/input/extra`, "browser-panels/../auth"]) {
      expect([path, MACHINE_PROXY_PATH.test(path)]).toEqual([path, false]);
    }
    expect([["GET", "browser-panels"], ["GET", `browser-panels/${ID}`], ["DELETE", `browser-panels/${ID}`], ["GET", `browser-panels/${ID}/control`],
      ["POST", `browser-panels/${ID}/control/input`], ["POST", `browser-panels/${ID}/control/hand-back`]].map(([method, path]) => pcPanelRequest(path!, method!))).toEqual([
      { route: "browser-panels", person: false, control: false }, { route: "browser-panels/:id", person: false, control: false },
      { route: "browser-panels/:id", person: false, control: false }, { route: "browser-panels/:id/control", person: false, control: true },
      { route: "browser-panels/:id/control/input", person: true, control: false }, { route: "browser-panels/:id/control/hand-back", person: true, control: false },
    ]);
    // opening a page, a control's start or end, and any other method stay on that PC
    for (const [method, path] of [["POST", "browser-panels"], ["POST", `browser-panels/${ID}`], ["POST", `browser-panels/${ID}/control`], ["DELETE", `browser-panels/${ID}/control`], ["GET", `browser-panels/${ID}/control/input`]]) {
      expect(pcPanelRequest(path!, method!)).toBe("refused");
    }
    expect(pcPanelRequest("session", "GET")).toBeNull();
    const asked = pcPanelRequest(`browser-panels/${ID}/control/input`, "POST");
    if (asked === null || asked === "refused") throw new Error("not a panel request");
    expect(pcPanelRefusal(asked, { kind: "relay" }, true)).toBeNull();
    expect(pcPanelRefusal(asked, { kind: "address" }, true)).toBeNull();
    expect(pcPanelRefusal(asked, { kind: "relay" }, false)?.code).toBe("browser_control_person_only");
    for (const kind of ["ssh", "hc", "local"] as const) expect(pcPanelRefusal(asked, { kind }, true)?.code).toBe("browser_pc_unsupported");
  });

  it("brings that PC's own pages under its machine ID, and leaves out what it keeps for PCs of its own", () => {
    expect(pcPanels("desk", [panel("bp_aaaaaaaaaaaa", "local"), panel("bp_bbbbbbbbbbbb", "its-ssh-pc"), panel("bp_cccccccccccc", "desk")]))
      .toEqual([panel("bp_aaaaaaaaaaaa", "desk")]);
  });

  it("asks that PC alone, in its own words, through the fake transport: a watcher gets no frame, an agent no takeover", async () => {
    const asked: { method: string; path: string; search: string; authorization: string | null }[] = [];
    using pc = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
      const url = new URL(request.url);
      asked.push({ method: request.method, path: url.pathname, search: url.search, authorization: request.headers.get("authorization") });
      if (url.pathname === "/api/browser-panels") return Response.json({ panels: [panel(ID, "local")] });
      if (url.pathname.endsWith("/control")) return Response.json({ seq: 3, control: null, frame: url.searchParams.get("frame") === "0" ? null : { data: "data:image/jpeg;base64,AA", width: 1, height: 1 } });
      return Response.json({ panel: null });
    } });
    const kinds: Record<string, Machine["kind"]> = { desk: "relay", door: "address", box: "ssh", core: "hc" };
    const manager = {
      endpoint: (id: string) => id in kinds ? { url: pc.url.origin, token: "pc-credential" } : undefined,
      kindOf: (id: string) => kinds[id], list: () => [], trackTerminal: () => () => {}, retryNow: () => {}, ownWindowDrives: () => false,
    } as unknown as MachineManager;
    // `person`: what browser-routes.ts personCaller found of the caller, as machine-routes.ts hands it on
    const send = async (method: string, path: string, { origin = true, readOnly = false, key = false }: { origin?: boolean; readOnly?: boolean; key?: boolean } = {}) => {
      const person = origin;
      const headers = new Headers({ "x-herdr-machine": "1", "content-type": "application/json" });
      if (origin) headers.set("origin", "https://app.example");
      if (key) headers.set(KEY_HEADER, "k");
      const response = await handleMachineRequest(new Request(`https://app.example/api/machines/${path}`, {
        method, headers, ...(method === "POST" ? { body: JSON.stringify({ input: { kind: "click", x: 1, y: 1 } }) } : {}),
      }), manager, { readOnly, owner: true, person: person && !key });
      const body = await response.json() as Record<string, unknown>;
      return { status: response.status, code: (body["error"] as { code?: string } | undefined)?.code, body };
    };

    // that PC's own list, in its own words: this server keeps none of it and changes nothing in it
    expect(await send("GET", "desk/browser-panels")).toMatchObject({ status: 200, body: { panels: [panel(ID, "local")] } });
    expect(await send("GET", "door/browser-panels")).toMatchObject({ status: 200 });
    expect(await send("GET", `desk/browser-panels/${ID}/control`)).toMatchObject({ status: 200, body: { frame: { width: 1 } } });
    expect(await send("GET", `desk/browser-panels/${ID}/control?after=2`, { readOnly: true })).toMatchObject({ status: 200, body: { frame: null } });
    expect(await send("POST", `desk/browser-panels/${ID}/control/input`)).toMatchObject({ status: 200 });
    expect(await send("POST", `desk/browser-panels/${ID}/control/hand-back`)).toMatchObject({ status: 200 });
    expect(await send("DELETE", `desk/browser-panels/${ID}?tab_id=t`)).toMatchObject({ status: 200 });
    expect(asked).toEqual([
      { method: "GET", path: "/api/browser-panels", search: "", authorization: "Bearer pc-credential" },
      { method: "GET", path: "/api/browser-panels", search: "", authorization: "Bearer pc-credential" },
      { method: "GET", path: `/api/browser-panels/${ID}/control`, search: "", authorization: "Bearer pc-credential" },
      { method: "GET", path: `/api/browser-panels/${ID}/control`, search: "?after=2&frame=0", authorization: "Bearer pc-credential" },
      { method: "POST", path: `/api/browser-panels/${ID}/control/input`, search: "", authorization: "Bearer pc-credential" },
      { method: "POST", path: `/api/browser-panels/${ID}/control/hand-back`, search: "", authorization: "Bearer pc-credential" },
      { method: "DELETE", path: `/api/browser-panels/${ID}`, search: "?tab_id=t", authorization: "Bearer pc-credential" },
    ]);
    asked.length = 0;

    // refused here, and that PC never asked: what its own agents do there, a PC that keeps no panels of its own, the
    // person's side from a caller that may not be the person, and a device that only watches
    expect(await Promise.all([
      send("POST", "desk/browser-panels"),
      send("POST", `desk/browser-panels/${ID}/display`),
      send("POST", `desk/browser-panels/${ID}/control`),
      send("POST", `desk/browser-panels/${ID}/control/act`),
      send("GET", "box/browser-panels"),
      send("GET", "core/browser-panels"),
      send("POST", `desk/browser-panels/${ID}/control/input`, { origin: false }),
      send("POST", `desk/browser-panels/${ID}/control/input`, { key: true }),
      send("POST", `desk/browser-panels/${ID}/control/hand-back`, { readOnly: true }),
      send("DELETE", `desk/browser-panels/${ID}`, { readOnly: true }),
    ]).then((all) => all.map(({ status, code }) => `${status} ${code}`))).toEqual([
      // display and act are no route of a PC here: a change of this server's own PCs, which the owner makes from its settings
      "405 method_not_allowed", "403 forbidden", "405 method_not_allowed", "403 forbidden", "501 browser_pc_unsupported", "501 browser_pc_unsupported",
      "403 browser_control_person_only", "403 browser_control_person_only", "403 read_only", "403 read_only",
    ]);
    expect(asked).toEqual([]);
  });
});

describe("a paired PC's status socket", () => {
  it("has the hub's windows read that PC's panels again once the socket is replaced: a change told meanwhile is not lost", () =>
    withTempDir("pc-panels-observer-", async (dir) => {
      using pc = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request, bun) => bun.upgrade(request) ? undefined : new Response(null, { status: 400 }), websocket: { message() {} } });
      const manager = new MachineManager(dir, {} as PushService, {} as CompletionTracker, async () => { throw new Error("local fixture offline"); });
      try {
        type Runtime = { machine: Machine; endpoint?: { url: string; token: string }; generation: number };
        const internals = manager as unknown as { machines: Map<string, Runtime>; runtime(machine: Machine): Runtime; openObserver(runtime: Runtime, generation: number, replaced?: boolean): void };
        const runtime = internals.runtime({ id: "desk", kind: "relay", name: "Desk", enabled: true, state: "connected", error: null, snapshot: null, relay: { server_id: "0".repeat(32), relay: "wss://relay.invalid" } });
        runtime.endpoint = { url: `http://127.0.0.1:${pc.port}`, token: "pc-credential" };
        internals.machines.set("desk", runtime);
        const told = Promise.withResolvers<void>();
        const stop = manager.subscribe((event) => {
          if (event.type === "machine-message" && event.machine_id === "desk" && event.message.type === "browser-panels") told.resolve();
        }, { internal: true });
        internals.openObserver(runtime, runtime.generation, true);
        await bounded(told.promise, 5_000);
        stop();
      } finally { await manager.stop(); }
    }));
});

describe("a paired PC's own panels, between two real servers", () => {
  it("shows the hub a panel an agent opened on a PC added by its address, tells it each change, and passes on its frames, takeover and close", () =>
    withFakeRoster("pc-panels-", async () => {
      const token = crypto.randomUUID();
      await withTestServer({ token, tailscaleOwner: null, registerBridge: false, prefix: "pc-panels-pc-" }, (pcServer) =>
        withTestServer({ token: "", tailscaleOwner: null, registerBridge: false, prefix: "pc-panels-hub-" }, async (hubServer) => {
          await pcServer.statusReady;
          const pc = `http://127.0.0.1:${pcServer.port}`;
          const hub = `http://127.0.0.1:${hubServer.port}`;
          const added = await fetch(`${hub}/api/machines/address`, {
            method: "POST", headers: { origin: hub, "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" },
            body: JSON.stringify({ address: pc, code: pcServer.context.services.devices.startPairing().code, name: "Desk" }),
          });
          expect(added.status).toBe(201);
          const { machine } = await added.json() as { machine: Machine };
          await hubEvent(hub, (event) => event.type === "machines" && event.machines.some((row) => row.id === machine.id && row.state === "connected" && row.snapshot !== null)).event;
          const { devices } = hubServer.context.services;
          const script = devices.pair(devices.startPairing().code, "Script", "drive");
          if (script === null) throw new Error("the script's device did not pair");
          await expectPcPanelsThroughHub({ hub, pc, token, machineId: machine.id, hubPanels: hubServer.context.services.browserPanels!, hubDevice: script.token });
        }));
    }), 60_000);
});

