import { expect, it } from "bun:test";
import { join } from "node:path";
import { HcConnection } from "../../../packages/hc/connection.ts";
import { FakeHcCore } from "../../../packages/hc/core.fake.ts";
import { KEY_HEADER, type ControlFrame } from "../../../packages/protocol/browser-control.ts";
import { BROWSER_PANELS_PATH } from "../../../packages/protocol/browser-panel.ts";
import { withEnv, withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { createHttpTransport, createNativeClient, type NativeClient } from "../../../packages/sdk/core.ts";
import { createHostClient, routeMissing } from "../../../packages/sdk/host.ts";
import { invokeSurface } from "../../../packages/sdk/surface.ts";
import { startCoreWire } from "../herdr-core/core-wire.ts";
import { withTestServer } from "../server-test-helpers.ts";
import { BrowserControls } from "../services/browser/browser-control.ts";
import type { ControlledPage } from "../services/browser/headless-page.ts";
import { fakeWire } from "../services/browser/page-wire.test-helpers.ts";
import { sshPc } from "../services/browser/ssh-pc.test-helpers.ts";
import { handleRequest, type ServerContext } from "./dispatch.ts";

interface Served {
  readonly origin: string;
  readonly token: string;
  /** the server's own context, for a request handed to the dispatcher as some other caller's */
  readonly context: ServerContext;
  readonly sdk: NativeClient;
  readonly app: ReturnType<typeof createHostClient>;
  /** a request with the server's token and nothing else, answered as { status, code } */
  readonly ask: (path: string, init?: RequestInit) => Promise<{ status: number; code: string | undefined }>;
  /** resolves once the roster the server keeps of this PC shows `paneId`: every listener heard that roster by then */
  readonly rosterShows: (paneId: string) => Promise<void>;
}

/** A server over a herdr-core with one workspace `w`, one tab `original` and one pane `t1`. */
function served(run: (served: Served) => Promise<void>, machines = true) {
  return withTempDir("browser-panels-", (dir) => withEnv({ HERDR_SOCKET: join(dir, "herdr.sock"), HOME: dir }, async () => {
    const core = new FakeHcCore();
    core.spawn({ cwd: dir, labels: { "herdr.space": "w", "herdr.tab": "original" } });
    const hc = new HcConnection(() => core.transport());
    const wire = startCoreWire(hc, join(dir, "herdr.sock"));
    const token = crypto.randomUUID();
    try {
      await withTestServer({ token, machines, tailscaleOwner: null, registerBridge: false }, async (server) => {
        await server.statusReady;
        const origin = `http://127.0.0.1:${server.port}`;
        const transport = createHttpTransport({ url: origin, token });
        await run({
          origin, token, context: server.context,
          sdk: createNativeClient({ transport }), app: createHostClient(transport),
          ask: async (path, init) => {
            const headers = new Headers(init?.headers);
            headers.set("authorization", `Bearer ${token}`);
            const response = await fetch(`${origin}${path}`, { ...init, headers });
            const body = await response.json().catch(() => null) as { error?: { code?: string } } | null;
            return { status: response.status, code: body?.error?.code };
          },
          rosterShows: (paneId) => {
            const machines = server.context.services.core.machines!;
            const shown = Promise.withResolvers<void>();
            const stop = machines.subscribe((event) => {
              if (event.type === "machines" && event.machines.find((machine) => machine.id === "local")?.snapshot?.panes.some((pane) => pane.pane_id === paneId)) shown.resolve();
            }, { internal: true });
            void machines.refreshLocal();
            return shown.promise.finally(stop);
          },
        });
      });
    } finally {
      await wire.stop();
      hc.close();
    }
  }));
}

const PAGE = "http://localhost:5173/app";
const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });

it("keeps a page of this PC as the panel of the pane's tab, for the SDK and the app alike, until the tab lets go", () =>
  served(async ({ sdk, app }) => {
    const { panel, tabId, paneId } = await sdk.browser.open("t1", PAGE);
    expect(panel).toMatchObject({ machine_id: "local", url: PAGE, runs_in: "viewer", profile: "viewer", owners: [{ tab_id: "original", pane_id: "t1", placement: "pane" }] });
    expect([tabId, paneId]).toEqual(["original", "t1"]);
    expect((await sdk.browser.open("t1", PAGE, { profile: "viewer" })).panel).toEqual(panel);
    expect(await app.browser.list()).toEqual([panel]);
    expect(await app.browser.list("local")).toEqual([panel]);
    expect(await app.browser.list("desk")).toEqual([]);
    expect(await sdk.browser.get(panel.id)).toEqual(panel);
    expect(await sdk.browser.display(panel.id)).toEqual({ url: PAGE });

    expect(await sdk.browser.close(panel.id, { tabId: "another-tab" })).toEqual(panel);
    expect(await app.browser.close(panel.id, "original")).toBeNull();
    expect(await sdk.browser.list()).toEqual([]);
    await expect(sdk.browser.get(panel.id)).rejects.toMatchObject({ kind: "not_found", code: "browser_panel_closed" });
    await expect(sdk.browser.display(panel.id)).rejects.toMatchObject({ kind: "not_found", code: "browser_panel_closed" });
    await expect(sdk.browser.close(panel.id)).rejects.toMatchObject({ kind: "not_found", code: "browser_panel_closed" });
  }));

it("refuses an address that is no web page, a closed pane, a profile that is not shared and a request it cannot read, and keeps nothing of them", () =>
  served(async ({ sdk, ask }) => {
    const id = "bp_0123456789abcdef01234567";
    expect(await Promise.all([
      ask(BROWSER_PANELS_PATH, post({ pane_id: "t1", url: "file:///etc/passwd" })),
      ask(BROWSER_PANELS_PATH, post({ pane_id: "t1", url: "javascript:alert(1)" })),
      ask(BROWSER_PANELS_PATH, post({ pane_id: "t9", url: PAGE })),
      ask(BROWSER_PANELS_PATH, post({ pane_id: "t1", url: PAGE, profile: "default" })),
      ask(BROWSER_PANELS_PATH, post({ machine_id: "gone", pane_id: "t1", url: PAGE })),
      ask(BROWSER_PANELS_PATH, post({ pane_id: "t1" })),
      ask(BROWSER_PANELS_PATH, post({ pane_id: "t1", url: PAGE, tab_id: "original" })),
      ask(BROWSER_PANELS_PATH, post("not json")),
      ask(BROWSER_PANELS_PATH, { method: "PUT" }),
      ask(`${BROWSER_PANELS_PATH}/${id}`, { method: "PATCH" }),
      ask(`${BROWSER_PANELS_PATH}/${id}/display`),
      ask(`${BROWSER_PANELS_PATH}/${id}/display`, { method: "POST" }),
      ask(`${BROWSER_PANELS_PATH}/${id}`, { method: "DELETE" }),
      ask(`${BROWSER_PANELS_PATH}/short`),
      ask(`${BROWSER_PANELS_PATH}/${id}/display/more`),
    ])).toEqual([
      { status: 400, code: "browser_not_web" }, { status: 400, code: "browser_not_web" }, { status: 404, code: "pane_not_found" },
      { status: 403, code: "browser_profile_not_shared" }, { status: 404, code: "machine_not_found" },
      { status: 400, code: "invalid_body" }, { status: 400, code: "invalid_body" }, { status: 400, code: "invalid_body" },
      { status: 405, code: "method_not_allowed" }, { status: 405, code: "method_not_allowed" }, { status: 405, code: "method_not_allowed" },
      { status: 404, code: "browser_panel_closed" }, { status: 404, code: "browser_panel_closed" },
      { status: 404, code: "not_found" }, { status: 404, code: "not_found" },
    ]);
    expect(await sdk.browser.list()).toEqual([]);
    await expect(sdk.browser.open("t1", "file:///etc/passwd")).rejects.toMatchObject({ kind: "usage", code: "browser_not_web" });
  }));

it("keeps the panel of a tab made a moment ago through the roster reads that catch up with that tab", () =>
  served(async ({ sdk, rosterShows }) => {
    const made = await sdk.workspaces.createTab("w", { label: "build" });
    const { panel } = await sdk.browser.open(made.pane_id, "http://localhost:3000/");
    expect(panel.owners).toMatchObject([{ pane_id: made.pane_id }]);
    await rosterShows("t1");
    await rosterShows(made.pane_id);
    expect(await sdk.browser.list()).toEqual([panel]);
  }));

it("opens a site beside the agent's pane, in a split and in a new tab, each in that pane's own panel", () =>
  served(async ({ sdk }) => {
    const site = "https://example.com/";
    const beside = await sdk.browser.open("t1", site);
    expect(beside).toMatchObject({ tabId: "original", paneId: "t1", panel: { url: site, runs_in: "pc", profile: "agent" } });
    const split = await sdk.browser.open("t1", "https://example.com/split", { place: "split" });
    expect(split.tabId).toBe("original");
    expect(split.paneId).not.toBe("t1");
    const tab = await sdk.browser.open("t1", "https://example.com/tab", { place: "tab" });
    expect(tab.tabId).not.toBe("original");
    const there = await sdk.browser.open("t1", "https://example.com/there", { place: { tabId: tab.tabId } });
    expect([there.tabId, there.paneId]).toEqual([tab.tabId, tab.paneId]);
    const onPane = await sdk.browser.open("t1", "https://example.com/pane", { place: { paneId: split.paneId } });
    expect([onPane.tabId, onPane.paneId]).toEqual(["original", split.paneId]);
    for (const opened of [beside, split, tab, there, onPane]) expect(opened.panel.owners).toEqual([expect.objectContaining({ tab_id: opened.tabId, pane_id: opened.paneId, placement: "pane" })]);
    await expect(sdk.browser.open("t1", site, { place: "elsewhere" as never })).rejects.toMatchObject({ kind: "usage", code: "invalid_arguments" });
    await expect(sdk.browser.open("t1", site, { place: { tabId: "no-such-tab" } })).rejects.toMatchObject({ code: "tab_not_found" });
  }));

/** Who asks where an SSH PC's page is framed. What a case leaves out is the owner's own app, in a window on this PC. */
interface Asker {
  /** where the request comes from; null for one that came through the relay */
  readonly address?: string | null;
  /** headers in place of the app's own, or on top of them; null takes one away */
  readonly headers?: Readonly<Record<string, string | null>>;
  readonly query?: string;
  readonly peer?: ServerContext["peer"];
}

it("forwards an SSH PC's port only for the owner's own app in a window on this PC, and opens none for anyone else", () =>
  served(({ origin, token, context }) => withTempDir("browser-panels-desk-", async (dir) => {
    await using desk = sshPc(dir);
    const panel = await desk.panels.open({ machineId: "desk", paneId: "w1:p1", url: PAGE });
    const { devices } = context.services;
    const watcher = devices.pair(devices.startPairing().code, "Viewer", "watch");
    if (watcher === null) throw new Error("the watching device did not pair");
    const display = async ({ address = "127.0.0.1", headers = {}, query = "", peer }: Asker): Promise<string> => {
      const sent = new Headers({ host: new URL(origin).host, origin, authorization: `Bearer ${token}`, "x-herdr-machine": "1", "x-herdr-update": "1" });
      for (const [name, value] of Object.entries(headers)) if (value === null) sent.delete(name); else sent.set(name, value);
      const asked: ServerContext = {
        ...context, requestIP: () => (address === null ? null : { address }), ...(peer === undefined ? {} : { peer }),
        services: { ...context.services, browserPanels: desk.panels },
      };
      const response = await handleRequest(new Request(`${origin}${BROWSER_PANELS_PATH}/${panel.id}/display${query}`, { method: "POST", headers: sent }), asked);
      if (response === undefined) throw new Error("the dispatcher answered nothing");
      const body = await response.json() as { url?: string; error?: { code?: string } };
      return `${response.status} ${body.error?.code ?? body.url}`;
    };
    const relayed: ServerContext["peer"] = { kind: "relay", device: { id: "aaaaaaaaaaaaaaaa", label: "Phone", role: "drive" }, sessionId: "s", serverId: "0123456789abcdef0123456789abcdef", key: "" };

    expect(await Promise.all([
      display({ address: "100.64.0.7" }),
      display({ headers: { "x-forwarded-for": "100.64.0.7" } }),
      display({ address: null, peer: relayed, headers: { authorization: null } }),
      display({ headers: { "x-herdr-update": null } }),
      display({ query: "?from=a-link" }),
      display({ headers: { origin: "https://elsewhere.example" } }),
      display({ headers: { authorization: `Device ${watcher.token}` } }),
    ])).toEqual([
      "501 browser_viewer_elsewhere", "501 browser_viewer_elsewhere", "501 browser_relay_unsupported",
      "403 owner_only", "403 owner_only", "403 invalid_origin", "403 read_only",
    ]);
    expect(desk.opened).toEqual([]);

    expect(await display({})).toBe("200 http://127.0.0.1:30001/app");
    expect(desk.opened).toEqual([5173]);
  })));

it("has no such routes on a server that manages no PCs", () =>
  served(async ({ sdk, app, ask }) => {
    expect(await ask(BROWSER_PANELS_PATH)).toEqual({ status: 404, code: "not_found" });
    expect(routeMissing(await app.browser.list().catch((error: unknown) => error))).toBe(true);
    await expect(sdk.browser.open("t1", PAGE)).rejects.toMatchObject({ kind: "not_found", code: "not_found" });
  }, false));

/** A control's routes, answered by the server's dispatcher over the server's own panels, with pages that only record. */
it("drives a panel's page for the agent of its tab with the key alone, gives it to the person on their input, and ends it with the panel", () =>
  served(async ({ origin, token, context, sdk }) => {
    const sent: string[] = [];
    const page = (): ControlledPage => ({
      targetId: "target-1", wire: fakeWire("target-1").wire, url: () => PAGE, title: () => "App",
      navigate: async () => undefined, evaluate: async () => ({ url: PAGE, title: "App", text: "", cut: false, elements: [] }),
      click: async (x, y) => { sent.push(`click ${x},${y}`); }, type: async (text) => { sent.push(`type ${text}`); },
      press: async (key) => { sent.push(`press ${key}`); }, scroll: async (dx, dy) => { sent.push(`scroll ${dx},${dy}`); },
      screenshot: async () => "", close: () => { sent.push("closed"); },
    });
    const { browserPanels, core } = context.services;
    const controls = new BrowserControls({ panels: browserPanels!, machines: () => core.machines!.list(), localSnapshot: core.passiveSnapshot, openPage: async () => page() });
    const asked: ServerContext = { ...context, requestIP: () => ({ address: "127.0.0.1" }), services: { ...context.services, browserControls: controls } };
    const { devices } = context.services;
    const watcher = devices.pair(devices.startPairing().code, "Viewer", "watch");
    if (watcher === null) throw new Error("the watching device did not pair");
    const call = async (path: string, init: { method?: string; body?: unknown; key?: string; as?: string } = {}): Promise<{ status: number; body: Record<string, unknown> }> => {
      const headers = new Headers({ host: new URL(origin).host, origin, authorization: init.as ?? `Bearer ${token}`, "x-herdr-machine": "1" });
      if (init.key !== undefined) headers.set(KEY_HEADER, init.key);
      if (init.body !== undefined) headers.set("content-type", "application/json");
      const request = new Request(`${origin}${path}`, { method: init.method ?? "GET", headers, ...(init.body === undefined ? {} : { body: typeof init.body === "string" ? init.body : JSON.stringify(init.body) }) });
      const response = await handleRequest(request, asked);
      if (response === undefined) throw new Error("the dispatcher answered nothing");
      return { status: response.status, body: await response.json() as Record<string, unknown> };
    };
    const code = (answer: { status: number; body: Record<string, unknown> }): string => `${answer.status} ${(answer.body["error"] as { code?: string } | undefined)?.code ?? "ok"}`;
    const { panel } = await sdk.browser.open("t1", PAGE);
    const at = `${BROWSER_PANELS_PATH}/${panel.id}/control`;

    expect(code(await call(at, { method: "POST", body: { pane_id: "t1" }, as: `Device ${watcher.token}` }))).toBe("403 read_only");
    const started = await call(at, { method: "POST", body: { pane_id: "t1" } });
    expect(started.body["control"]).toMatchObject({ panel_id: panel.id, runs_in: "pc", profile: "agent", holder: "agent", agent: { pane_id: "t1", tab_id: "original" } });
    const key = started.body["key"] as string;
    const click = { action: { kind: "click", x: 10, y: 20 } };
    expect(await Promise.all([
      call(`${at}/act`, { method: "POST", body: click }),
      call(`${at}/act`, { method: "POST", body: click, key: "not-the-key" }),
      call(at, { method: "POST", body: { pane_id: "t1", extra: 1 } }),
      call(`${at}/act`, { method: "POST", body: { action: { kind: "evaluate", script: "1" } }, key }),
      call(`${at}/act`, { method: "POST", body: { action: { kind: "click", x: 5_000, y: 1 } }, key }),
      call(`${at}/input`, { method: "POST", body: { input: { kind: "text", text: "" } } }),
      call(`${at}?after=soon`),
      call(at, { method: "PUT" }),
      call(`${at}/act`, { key }),
      call(`${at}/elsewhere`, { method: "POST" }),
    ]).then((answers) => answers.map(code))).toEqual([
      "403 browser_control_not_yours", "403 browser_control_not_yours", "400 invalid_body", "400 invalid_body", "400 invalid_body", "400 invalid_body",
      "400 invalid_query", "405 method_not_allowed", "405 method_not_allowed", "404 not_found",
    ]);
    expect(sent).toEqual([]);

    expect(code(await call(`${at}/act`, { method: "POST", body: click, key }))).toBe("200 ok");
    expect(code(await call(`${at}/input`, { method: "POST", body: { input: { kind: "click", x: 1, y: 2 } }, as: `Device ${watcher.token}` }))).toBe("403 read_only");
    expect((await call(`${at}/input`, { method: "POST", body: { input: { kind: "click", x: 1, y: 2 } } })).body["control"]).toMatchObject({ holder: "person" });
    expect(code(await call(`${at}/act`, { method: "POST", body: click, key }))).toBe("409 browser_control_paused");
    expect((await call(`${at}/hand-back`, { method: "POST" })).body["control"]).toMatchObject({ holder: "agent" });
    expect(code(await call(`${at}/act`, { method: "POST", body: { action: { kind: "type", text: "hi", submit: true } }, key }))).toBe("200 ok");
    expect(sent).toEqual(["click 10,20", "click 1,2", "type hi", "press Enter"]);
    expect((await call(at)).body).toMatchObject({ control: { holder: "agent", last_action: { by: "agent", kind: "type", chars: 2 } } });

    expect(code(await call(`${BROWSER_PANELS_PATH}/${panel.id}`, { method: "DELETE" }))).toBe("200 ok");
    expect(sent.at(-1)).toBe("closed");
    expect(code(await call(`${at}/act`, { method: "POST", body: click, key }))).toBe("404 browser_control_ended");
    expect(code(await call(at))).toBe("404 browser_panel_closed");
  }));

it("has an agent's control routes on the server as it is made, refusing what names no control or no pane", () =>
  served(async ({ sdk, ask }) => {
    const { panel } = await sdk.browser.open("t1", PAGE);
    const at = `${BROWSER_PANELS_PATH}/${panel.id}/control`;
    expect(await sdk.browser.controlState(panel.id)).toMatchObject({ control: null, frame: null });
    expect(await Promise.all([
      ask(`${at}/act`, { ...post({ action: { kind: "read" } }), headers: { "content-type": "application/json", "x-herdr-machine": "1", [KEY_HEADER]: "k" } }),
      ask(at, { ...post({ pane_id: "t9" }), headers: { "content-type": "application/json", "x-herdr-machine": "1" } }),
      ask(`${at}/hand-back`, { method: "POST", headers: { "x-herdr-machine": "1" } }),
    ])).toEqual([
      { status: 404, code: "browser_control_ended" }, { status: 404, code: "pane_not_found" }, { status: 403, code: "browser_control_person_only" },
    ]);
  }));

it("keeps an agent's control to this PC and its loopback, the page's frames to devices that drive, and the hold to the person", () =>
  served(async ({ origin, token, context, sdk }) => {
    const navigated: string[] = [];
    let frame: ((shown: ControlFrame) => void) | null = null;
    const page = (): ControlledPage => ({
      targetId: "target-1", wire: fakeWire("target-1").wire, url: () => PAGE, title: () => "App",
      navigate: async (to) => { navigated.push(to); }, evaluate: async () => ({ url: PAGE, title: "App", text: "", cut: false, elements: [] }),
      click: async () => undefined, type: async () => undefined, press: async () => undefined, scroll: async () => undefined,
      screenshot: async () => "", close: () => undefined,
    });
    const { browserPanels, core, devices } = context.services;
    const controls = new BrowserControls({ panels: browserPanels!, machines: () => core.machines!.list(), localSnapshot: core.passiveSnapshot,
      openPage: async ({ onFrame }) => { frame = onFrame; return page(); } });
    const watcher = devices.pair(devices.startPairing().code, "Viewer", "watch");
    if (watcher === null) throw new Error("the watching device did not pair");
    const relayed: ServerContext["peer"] = { kind: "relay", device: { id: "aaaaaaaaaaaaaaaa", label: "Phone", role: "drive" }, sessionId: "s", serverId: "0123456789abcdef0123456789abcdef", key: "" };
    interface Who { readonly address?: string | null; readonly peer?: ServerContext["peer"]; readonly auth?: string | null; readonly window?: boolean; readonly forwardedFor?: string }
    const relay: Who = { address: null, peer: relayed, auth: null };
    const call = async (path: string, who: Who, init: { method?: string; body?: unknown; key?: string } = {}) => {
      const headers = new Headers({ host: new URL(origin).host, "x-herdr-machine": "1" });
      if (who.window === true) headers.set("origin", origin);
      if (who.auth !== null) headers.set("authorization", who.auth ?? `Bearer ${token}`);
      if (who.forwardedFor !== undefined) headers.set("x-forwarded-for", who.forwardedFor);
      if (init.key !== undefined) headers.set(KEY_HEADER, init.key);
      if (init.body !== undefined) headers.set("content-type", "application/json");
      const asked: ServerContext = {
        ...context, services: { ...context.services, browserControls: controls },
        requestIP: () => (who.address === null ? null : { address: who.address ?? "127.0.0.1" }), ...(who.peer === undefined ? {} : { peer: who.peer }),
      };
      const response = await handleRequest(new Request(`${origin}${path}`, { method: init.method ?? "GET", headers, ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }) }), asked);
      if (response === undefined) throw new Error("the dispatcher answered nothing");
      return { status: response.status, body: await response.json() as Record<string, unknown> };
    };
    const code = (answer: { status: number; body: Record<string, unknown> }): string => `${answer.status} ${(answer.body["error"] as { code?: string } | undefined)?.code ?? "ok"}`;
    const { panel } = await sdk.browser.open("t1", PAGE);
    const at = `${BROWSER_PANELS_PATH}/${panel.id}/control`;
    const start = { method: "POST", body: { pane_id: "t1" } };

    // H2: the agent's side answers only a caller on this PC
    expect(await Promise.all([call(at, relay, start), call(at, { address: "100.64.0.7" }, start), call(at, { forwardedFor: "100.64.0.7" }, start)]).then((all) => all.map(code)))
      .toEqual(["403 browser_control_elsewhere", "403 browser_control_elsewhere", "403 browser_control_elsewhere"]);
    const started = await call(at, {}, start);
    expect(code(started)).toBe("200 ok");
    const key = started.body["key"] as string;
    expect(code(await call(`${at}/act`, relay, { method: "POST", body: { action: { kind: "read" } }, key }))).toBe("403 browser_control_elsewhere");
    expect(code(await call(at, relay, { method: "DELETE", key }))).toBe("403 browser_control_elsewhere");

    // the page goes to any web page, and to nothing that is not one
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "chrome://settings/"]) {
      expect(code(await call(`${at}/act`, {}, { method: "POST", body: { action: { kind: "navigate", url } }, key }))).toBe("400 browser_not_web");
    }
    for (const url of ["https://example.com/", "http://localhost:5173/next"]) {
      expect(code(await call(`${at}/act`, {}, { method: "POST", body: { action: { kind: "navigate", url } }, key }))).toBe("200 ok");
    }
    expect(navigated).toEqual([PAGE, "https://example.com/", "http://localhost:5173/next"]);

    // M1: frames to a device that drives, through the relay too; never to one that only watches
    frame!({ data: `data:image/jpeg;base64,${"A".repeat(120_000)}`, width: 1280, height: 800 });
    const framed = (answer: { body: Record<string, unknown> }): number | undefined => (answer.body["frame"] as ControlFrame | null)?.data.length;
    expect(framed(await call(at, relay))).toBe(120_023);
    expect(framed(await call(at, { auth: `Device ${watcher.token}` }))).toBeUndefined();
    expect((await call(at, { auth: `Device ${watcher.token}` })).body["control"]).toMatchObject({ holder: "agent" });
    expect(framed(await call(`${at}?frame=0`, {}))).toBeUndefined();

    // M3: only the person's side takes the page and hands it back
    const click = { method: "POST", body: { input: { kind: "click", x: 1, y: 1 } } };
    expect(code(await call(`${at}/input`, {}, click))).toBe("403 browser_control_person_only");
    expect(code(await call(`${at}/input`, { window: true }, { ...click, key }))).toBe("403 browser_control_person_only");
    expect(code(await call(`${at}/input`, relay, click))).toBe("200 ok");
    expect(code(await call(`${at}/act`, {}, { method: "POST", body: { action: { kind: "press", key: "a" } }, key }))).toBe("409 browser_control_paused");
    expect(code(await call(`${at}/hand-back`, {}, { method: "POST" }))).toBe("403 browser_control_person_only");
    expect(code(await call(`${at}/hand-back`, { window: true }, { method: "POST", key }))).toBe("403 browser_control_person_only");
    expect(code(await call(`${at}/act`, {}, { method: "POST", body: { action: { kind: "press", key: "a" } }, key }))).toBe("409 browser_control_paused");
    expect(code(await call(`${at}/hand-back`, { window: true }, { method: "POST" }))).toBe("200 ok");
    expect(code(await call(`${at}/act`, {}, { method: "POST", body: { action: { kind: "press", key: "a" } }, key }))).toBe("200 ok");

    // M2: the state the CLI and MCP hand an agent carries no image
    (context.services as unknown as { browserControls: BrowserControls }).browserControls = controls;
    const surfaced = await invokeSurface(sdk as never, "browser.state", { panelId: panel.id }) as { frame: ControlFrame | null };
    expect(surfaced.frame).toBeNull();
    expect(JSON.stringify(surfaced).length).toBeLessThan(2_000);
    controls.stop();
  }));
