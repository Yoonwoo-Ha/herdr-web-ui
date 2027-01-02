import { expect, it, spyOn } from "bun:test";
import { join } from "node:path";
import type { BrowserInput, BrowserWord } from "../../../packages/wire/v1.ts";
import { HcConnection } from "../../../packages/hc/connection.ts";
import { FakeHcCore } from "../../../packages/hc/core.fake.ts";
import { KEY_HEADER, type BrowserControl, type ControlFrame, type ControlState, type PageDialog } from "../../../packages/protocol/browser-control.ts";
import { BROWSER_CONTROL_END_REASONS, BROWSER_PANELS_PATH, browserNotStarted } from "../../../packages/protocol/browser-panel.ts";
import { withEnv, withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { createHttpTransport, createNativeClient, type NativeClient, type OvisError, toSafeErrorPayload } from "../../../packages/sdk/core.ts";
import { createHostClient, routeMissing } from "../../../packages/sdk/host.ts";
import { invokeSurface } from "../../../packages/sdk/surface.ts";
import { startCoreWire } from "../herdr-core/core-wire.ts";
import { withTestServer } from "../server-test-helpers.ts";
import { BrowserControls } from "../services/browser/browser-control.ts";
import { type ControlledPage, NotStarted } from "../services/browser/controlled-page.ts";
import type { OwnChromes } from "../services/browser/own-chromes.ts";
import { fakePage } from "../services/browser/page-wire.test-helpers.ts";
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

it("takes a page for the agent's where an SDK caller opened it, and not where a window of Ovis did", () =>
  served(async ({ origin, token, context, sdk }) => {
    const panels = context.services.browserPanels!;
    const window = new Request(`${origin}${BROWSER_PANELS_PATH}`, { ...post({ pane_id: "t1", url: PAGE }), headers: { host: new URL(origin).host, origin, authorization: `Bearer ${token}`, "content-type": "application/json" } });
    expect((await handleRequest(window, { ...context, requestIP: () => ({ address: "127.0.0.1" }) }))?.status).toBe(200);
    expect(panels.list()).toHaveLength(1);
    expect(panels.openedByAgent("t1")).toBeUndefined();
    const { paneId } = await sdk.browser.open("t1", PAGE, { place: "tab" });
    expect(paneId).not.toBe("t1");
    expect(panels.openedByAgent("t1")?.url).toBe(PAGE);
    expect(panels.openedByAgent(paneId)).toBeUndefined();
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

/** Who asks where a page is framed. What a case leaves out is the owner's own app, in a window on this PC. */
interface Asker {
  /** where the request comes from; null for one that came through the relay */
  readonly address?: string | null;
  /** headers in place of the app's own, or on top of them; null takes one away */
  readonly headers?: Readonly<Record<string, string | null>>;
  readonly peer?: ServerContext["peer"];
}

it("frames a page for a window on this PC or on another device, and for none through the relay, of another origin or that only watches", () =>
  served(async ({ origin, token, context, sdk }) => {
    const { panel } = await sdk.browser.open("t1", PAGE);
    const { devices } = context.services;
    const watcher = devices.pair(devices.startPairing().code, "Viewer", "watch");
    if (watcher === null) throw new Error("the watching device did not pair");
    const display = async ({ address = "127.0.0.1", headers = {}, peer }: Asker): Promise<string> => {
      const sent = new Headers({ host: new URL(origin).host, origin, authorization: `Bearer ${token}`, "x-herdr-machine": "1" });
      for (const [name, value] of Object.entries(headers)) if (value === null) sent.delete(name); else sent.set(name, value);
      const asked: ServerContext = { ...context, requestIP: () => (address === null ? null : { address }), ...(peer === undefined ? {} : { peer }) };
      const response = await handleRequest(new Request(`${origin}${BROWSER_PANELS_PATH}/${panel.id}/display`, { method: "POST", headers: sent }), asked);
      if (response === undefined) throw new Error("the dispatcher answered nothing");
      const body = await response.json() as { url?: string; error?: { code?: string } };
      return `${response.status} ${body.error?.code ?? body.url}`;
    };
    const relayed: ServerContext["peer"] = { kind: "relay", device: { id: "aaaaaaaaaaaaaaaa", label: "Phone", role: "drive" }, sessionId: "s", serverId: "0123456789abcdef0123456789abcdef", key: "" };

    expect(await Promise.all([
      display({}),
      display({ address: "100.64.0.7" }),
      display({ address: null, peer: relayed, headers: { authorization: null } }),
      display({ headers: { origin: "https://elsewhere.example" } }),
      display({ headers: { authorization: `Device ${watcher.token}` } }),
    ])).toEqual([`200 ${PAGE}`, `200 ${PAGE}`, "501 browser_relay_unsupported", "403 invalid_origin", "403 read_only"]);
  }));

it("has no such routes on a server that manages no PCs", () =>
  served(async ({ sdk, app, ask }) => {
    expect(await ask(BROWSER_PANELS_PATH)).toEqual({ status: 404, code: "not_found" });
    expect(routeMissing(await app.browser.list().catch((error: unknown) => error))).toBe(true);
    await expect(sdk.browser.open("t1", PAGE)).rejects.toMatchObject({ kind: "not_found", code: "not_found" });
  }, false));

interface Answer { readonly status: number; readonly body: Record<string, unknown> }
const code = ({ status, body }: Answer): string => `${status} ${(body["error"] as { code?: string } | undefined)?.code ?? "ok"}`;

/** A control's routes, answered by the server's dispatcher over the server's own panels, with pages that only record. */
it("drives a panel's page for the agent of its tab with the key alone, gives it to the person on their input, and ends it with the panel", () =>
  served(async ({ origin, token, context, sdk }) => {
    const sent: string[] = [];
    const page = (): ControlledPage => fakePage(PAGE, (line) => sent.push(line), { view: async () => undefined, navigate: async () => undefined });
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
      call(`${at}/input`, { method: "POST", body: { input: { kind: "press", key: "a" }, target_id: 5 } }),
      call(`${at}/input`, { method: "POST", body: { input: { kind: "press", key: "a" }, target: "page-1" } }),
      call(`${at}?after=soon`),
      call(at, { method: "PUT" }),
      call(`${at}/act`, { key }),
      call(`${at}/elsewhere`, { method: "POST" }),
    ]).then((answers) => answers.map(code))).toEqual([
      "403 browser_control_not_yours", "403 browser_control_not_yours", ...Array(6).fill("400 invalid_body"),
      "400 invalid_query", "405 method_not_allowed", "405 method_not_allowed", "404 not_found",
    ]);
    expect(sent).toEqual([]);

    expect(code(await call(`${at}/act`, { method: "POST", body: click, key }))).toBe("200 ok");
    expect(code(await call(`${at}/input`, { method: "POST", body: { input: { kind: "click", x: 1, y: 2 } }, as: `Device ${watcher.token}` }))).toBe("403 read_only");
    expect((await call(`${at}/input`, { method: "POST", body: { input: { kind: "click", x: 1, y: 2 } } })).body["control"]).toMatchObject({ holder: "person" });
    // what was meant for a window that has closed since goes nowhere
    const { target_id } = (await call(at)).body["control"] as BrowserControl, press = (target_id: string) => call(`${at}/input`, { method: "POST", body: { input: { kind: "press", key: "Tab" }, target_id } });
    expect([await press("a-window"), await press(target_id)].map(code)).toEqual(["422 browser_action_failed", "200 ok"]);
    expect(code(await call(`${at}/act`, { method: "POST", body: click, key }))).toBe("409 browser_control_paused");
    expect((await call(`${at}/hand-back`, { method: "POST" })).body["control"]).toMatchObject({ holder: "agent" });
    expect(code(await call(`${at}/act`, { method: "POST", body: { action: { kind: "close-window" } }, key }))).toBe("422 browser_action_failed");
    expect(code(await call(`${at}/act`, { method: "POST", body: { action: { kind: "type", text: "hi", submit: true } }, key }))).toBe("200 ok");
    expect(sent).toEqual(["click 10,20", "click 1,2", "press Tab", "type hi", "press Enter"]);
    expect((await call(at)).body).toMatchObject({ control: { holder: "agent", last_action: { by: "agent", kind: "type", chars: 2 } } });

    expect(code(await call(`${BROWSER_PANELS_PATH}/${panel.id}`, { method: "DELETE" }))).toBe("200 ok");
    expect(sent.at(-1)).toBe("closed");
    expect(code(await call(`${at}/act`, { method: "POST", body: click, key }))).toBe("404 browser_control_ended");
    expect(code(await call(at))).toBe("404 browser_panel_closed");
  }));

it("opens no page in the person's own Chrome for a call that was given up while they were asked, and leaves its agent the page that it has", () =>
  served(async ({ origin, token, context, sdk }) => {
    const { browserPanels, core } = context.services, opened: string[] = [], opens = (where: string) => async (): Promise<ControlledPage> => { opened.push(where); return fakePage(PAGE, () => undefined, { navigate: async () => undefined }); };
    const asked = Promise.withResolvers<void>(), yes = Promise.withResolvers<string>();
    const own = { lets: () => { asked.resolve(); return yes.promise; }, openPage: () => opens("theirs"), of: () => undefined } as unknown as OwnChromes;
    const controls = new BrowserControls({ own, panels: browserPanels!, machines: () => core.machines!.list(), localSnapshot: core.passiveSnapshot, openPage: opens("Ovis's") });
    const { panel } = await sdk.browser.open("t1", PAGE), at = `${BROWSER_PANELS_PATH}/${panel.id}/control`, gives = new AbortController();
    const call = async (path: string, body: object, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<Answer> => {
      const request = new Request(`${origin}${path}`, { ...post(body), headers: { host: new URL(origin).host, authorization: `Bearer ${token}`, "content-type": "application/json", "x-herdr-machine": "1", ...headers }, ...signal && { signal } });
      const response = (await handleRequest(request, { ...context, requestIP: () => ({ address: "127.0.0.1" }), services: { ...context.services, browserControls: controls } }))!;
      return { status: response.status, body: await response.json() as Record<string, unknown> };
    };
    const { body: { key } } = await call(at, { pane_id: "t1" }), late = call(at, { pane_id: "t1", own: true }, {}, gives.signal);
    await asked.promise;
    gives.abort();
    yes.resolve("their Chrome");
    expect([code(await late), opened]).toEqual(["501 browser_control_unavailable", ["Ovis's"]]);
    expect(code(await call(`${at}/act`, { action: { kind: "click", x: 1, y: 1 } }, { [KEY_HEADER]: key as string }))).toBe("200 ok");
    controls.stop();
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

it("tells an agent which browser did not start, as the server wrote it", () =>
  served(async ({ sdk, context }) => {
    const { panel } = await sdk.browser.open("t1", PAGE), warn = spyOn(console, "warn").mockImplementation(() => undefined);
    context.services.browserControls!["options"].openPage = async () => { throw new NotStarted("Brave", "it ended at once"); };
    const failure = await sdk.browser.control(panel.id, "t1").then(() => null, (error: unknown) => toSafeErrorPayload(error as OvisError));
    warn.mockRestore();
    expect(failure).toMatchObject({ kind: "unsupported", code: "browser_control_unavailable", status: 501, message: browserNotStarted("Brave") });
  }));

/** Who asks about a control. What a case leaves out is a program on this PC that sends the server's token and nothing else. */
interface Who {
  readonly address?: string | null;
  readonly peer?: ServerContext["peer"];
  readonly auth?: string | null;
  /** the request carries the app's own Origin, as a change an Ovis window makes does */
  readonly window?: boolean;
  readonly headers?: Readonly<Record<string, string>>;
}
const relay: Who = {
  address: null, auth: null,
  peer: { kind: "relay", device: { id: "aaaaaaaaaaaaaaaa", label: "Phone", role: "drive" }, sessionId: "s", serverId: "0123456789abcdef0123456789abcdef", key: "" },
};

/** The person's click in the panel. */
const click = { method: "POST", body: { input: { kind: "click", x: 1, y: 1 } } };

/** The panel of pane `t1`, whose page only records, and its control's routes as they answer whoever asks. */
async function controlled({ origin, token, context, sdk }: Served) {
  const navigated: string[] = [], /** so long each request may take, where it said so */ seconds: number[] = [];
  let frame: ((shown: ControlFrame) => void) | null = null, dialog: PageDialog | undefined;
  // a page that has a dialog open wants a file as well
  const page = (): ControlledPage => fakePage(PAGE, () => undefined, { navigate: async (to) => { navigated.push(to); }, dialog: () => dialog, file: () => dialog && { id: "8", from: dialog.from, takes: ".pdf" } });
  const { browserPanels, core } = context.services;
  const openPage = async ({ onFrame }: { readonly onFrame: typeof frame }): Promise<ControlledPage> => { frame = onFrame; return page(); };
  /** the person's own Chrome, which has let that agent in, and in whose pane there is another one once that is `left` */
  let there = true;
  const /** the browser that each was to go on in, if it could */ before: unknown[] = [];
  const own = { lets: async (_pane: unknown, _url: unknown, _gone: unknown, _browser: unknown, in_: unknown) => { before.push(in_); return "theirs"; }, stays: async (chrome: string, terminal: string) => {
    if (!there) controls.endsOwn(chrome, BROWSER_CONTROL_END_REASONS.ownTaken, terminal);
    return there;
  }, openPage: () => openPage, tabs: async (chrome: string) => [{ id: "7", title: `a tab of ${chrome}`, url: PAGE, active: true }], of: () => ({ name: "macbook", mac: true, away: false }) } as unknown as OwnChromes;
  const controls = new BrowserControls({ own, panels: browserPanels!, machines: () => core.machines!.list(), localSnapshot: core.passiveSnapshot, openPage });
  const call = async (path: string, who: Who, init: { method?: string; body?: unknown; key?: string } = {}): Promise<Answer> => {
    const headers = new Headers({ host: new URL(origin).host, "x-herdr-machine": "1", ...who.headers });
    if (who.window === true) headers.set("origin", origin);
    if (who.auth !== null) headers.set("authorization", who.auth ?? `Bearer ${token}`);
    if (init.key !== undefined) headers.set(KEY_HEADER, init.key);
    if (init.body !== undefined) headers.set("content-type", "application/json");
    const asked: ServerContext = {
      ...context, services: { ...context.services, browserControls: controls }, timeout: (_request, given) => { seconds.push(given); },
      requestIP: () => (who.address === null ? null : { address: who.address ?? "127.0.0.1" }), ...(who.peer === undefined ? {} : { peer: who.peer }),
    };
    const response = await handleRequest(new Request(`${origin}${path}`, { method: init.method ?? "GET", headers, ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }) }), asked);
    if (response === undefined) throw new Error("the dispatcher answered nothing");
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  const { panel } = await sdk.browser.open("t1", PAGE);
  return { controls, panel, at: `${BROWSER_PANELS_PATH}/${panel.id}/control`, navigated, seconds, before, show: (shown: ControlFrame): void => frame!(shown), asks: (asked: PageDialog): void => { dialog = asked; }, left: (): void => { there = false; }, call };
}

it("tells an agent on this PC which tabs the person has open in their own browser, and starts it in a copy of one, which goes nowhere", () =>
  served(async (server) => {
    const { at, navigated, seconds, before, call } = await controlled(server), tabs = `${BROWSER_PANELS_PATH}/tabs`, asks = (body: unknown, who: Who = {}, method = "POST"): Promise<Answer> => call(tabs, who, { method, ...method === "POST" && { body } });
    expect(await asks({ pane_id: "t1" })).toEqual({ status: 200, body: { tabs: [{ id: "7", title: "a tab of theirs", url: PAGE, active: true }] } });
    // they may be asked before that
    expect(seconds.at(-1)).toBeGreaterThan(25 + 30);
    for (const body of [{}, { pane_id: "" }, { pane_id: "t1", own: "lynx" }, { pane_id: "t1", own: false }, { pane_id: "t1", all: true }]) expect(code(await asks(body))).toBe("400 invalid_body");
    expect([code(await asks({ pane_id: "t1" }, { address: "192.168.0.9" })), code(await asks(undefined, {}, "GET")), code(await asks({ pane_id: "t9" }))]).toEqual(["403 browser_control_elsewhere", "405 method_not_allowed", "404 pane_not_found"]);
    for (const body of [{ pane_id: "t1", tab: "7" }, { pane_id: "t1", own: true, tab: "" }, { pane_id: "t1", own: true, tab: 7 }]) expect(code(await call(at, {}, { method: "POST", body }))).toBe("400 invalid_body");
    expect(code(await call(at, {}, { method: "POST", body: { pane_id: "t1", own: true, tab: "7" } }))).toBe("200 ok");
    expect(navigated).toEqual([]);
    // a page goes on in the browser that it is in, and another copy comes from the one that told of its tab
    for (const tab of [{}, { tab: "8" }]) expect(code(await call(at, {}, { method: "POST", body: { pane_id: "t1", own: true, ...tab } }))).toBe("200 ok");
    expect(before.slice(-2)).toEqual(["theirs", undefined]);
  }));

it("keeps an agent's control to this PC and its loopback, the page's frames to devices that drive, and the hold to the person", () =>
  served(async (server) => {
    const { context, sdk } = server;
    const { controls, panel, at, navigated, show, call } = await controlled(server);
    const { devices } = context.services;
    const watcher = devices.pair(devices.startPairing().code, "Viewer", "watch");
    if (watcher === null) throw new Error("the watching device did not pair");
    const start = { method: "POST", body: { pane_id: "t1" } };

    // H2: the agent's side answers only a caller on this PC
    expect(await Promise.all([call(at, relay, start), call(at, { address: "100.64.0.7" }, start), call(at, { headers: { "x-forwarded-for": "100.64.0.7" } }, start)]).then((all) => all.map(code)))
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
    show({ data: `data:image/jpeg;base64,${"A".repeat(120_000)}`, width: 1280, height: 800 });
    const framed = (answer: Answer): number | undefined => (answer.body["frame"] as ControlFrame | null)?.data.length;
    expect(framed(await call(at, relay))).toBe(120_023);
    expect(framed(await call(at, { auth: `Device ${watcher.token}` }))).toBeUndefined();
    expect((await call(at, { auth: `Device ${watcher.token}` })).body["control"]).toMatchObject({ holder: "agent" });
    expect(framed(await call(`${at}?frame=0`, {}))).toBeUndefined();

    // M3: only the person's side takes the page and hands it back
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

/** Who may be an agent. */
const agents: readonly (readonly [string, Who])[] = [
  ["a program on this PC", {}],
  ["a browser on this PC that opens the address itself", { headers: { "sec-fetch-site": "none", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36" } }],
  // the SDK, the CLI and the MCP server say who they are, and send the app's Origin as a window does
  ["the SDK", { window: true, headers: { "x-ovis-client": "sdk" } }],
  ["the SDK through another Ovis", { address: "100.64.0.7", headers: { "x-ovis-client": "sdk" } }],
];
/** Who reads for a window of the person's. */
const windows: readonly (readonly [string, Who])[] = [
  // a read carries no Origin, and Safari before 16.4 does not say which site it is from: the app's client numbers it
  ["a window", { headers: { "x-request-id": "0d5e3a52-7c1f-4f0b-9a53-2f1f6f0c9f11" } }],
  ["a window through the relay", { ...relay, headers: { "x-request-id": "0d5e3a52-7c1f-4f0b-9a53-2f1f6f0c9f12" } }],
  // which passes no number on
  ["a window of another Ovis", { address: "100.64.0.7" }],
];

it("tells an agent of a page the person holds nothing but that they hold it, and still shows it to their windows", () =>
  served(async (server) => {
    const { context } = server, { at, show, asks, call } = await controlled(server);
    await call(at, {}, { method: "POST", body: { pane_id: "t1" } });
    show({ data: "data:image/jpeg;base64,AAAA", width: 1280, height: 800 });
    asks({ id: "7", kind: "alert", from: "localhost:5173", says: "Your balance is 30" });
    const told = async (who: Who, path = at) => {
      const { control, frame } = (await call(path, who)).body as unknown as ControlState;
      return { holder: control?.holder, url: control?.url, title: control?.title, framed: frame !== null, ...(control?.dialog && { says: control.dialog.says }), ...(control?.file && { wants: control.file.takes }) };
    };
    const page = { url: PAGE, title: "App", framed: true, says: "Your balance is 30", wants: ".pdf" };
    const nothing = { url: "", title: "", framed: false }, watcher = context.services.devices.pair(context.services.devices.startPairing().code, "Viewer", "watch")!;
    /** who only watches: here, or in another Ovis, which says so of them. One of before asks no more than without the picture */
    const watching: readonly (readonly [string, Who, string])[] = [["a device", { auth: `Device ${watcher.token}` }, at], ["a device of another Ovis", { address: "100.64.0.7" }, `${at}?frame=0&watches=1`], ["a device of an older Ovis", { address: "100.64.0.7" }, `${at}?frame=0`],
      ["one that says there that it is an agent", { address: "100.64.0.7", headers: { "x-ovis-client": "sdk" } }, `${at}?frame=0&watches=1`]];

    for (const [name, who] of [...agents, ...windows]) expect([name, await told(who)]).toEqual([name, { holder: "agent", ...page }]);
    expect(code(await call(`${at}/input`, { window: true }, click))).toBe("200 ok");
    for (const [name, who] of agents) expect([name, await told(who)]).toEqual([name, { holder: "person", ...nothing }]);
    for (const [name, who] of windows) expect([name, await told(who)]).toEqual([name, { holder: "person", ...page }]);
    // it is who asks that counts, and not whether they ask for the picture: no window of another Ovis asks without it
    for (const [name, who] of windows.filter(([, { headers }]) => headers)) expect([name, await told(who, `${at}?frame=0`)]).toEqual([name, { holder: "person", ...page, framed: false }]);
    for (const [name, who] of agents) expect([name, await told(who, `${at}?frame=0`)]).toEqual([name, { holder: "person", ...nothing }]);
    for (const [name, who, path] of watching) expect([name, await told(who, path)]).toEqual([name, { holder: "person", ...nothing }]);
    expect(code(await call(`${at}/hand-back`, { window: true }, { method: "POST" }))).toBe("200 ok");
    for (const [name, who] of agents) expect([name, await told(who)]).toEqual([name, { holder: "agent", ...page }]);
    for (const [name, who, path] of watching) expect([name, await told(who, path)]).toEqual([name, { holder: "agent", url: PAGE, title: "App", framed: false }]);
  }));

it("tells of a page in the person's own Chrome where it is and shows it to their windows and to the agent that has its key, and to any other agent who has it alone", () =>
  served(async (server) => {
    const { at, show, asks, seconds, call } = await controlled(server), start = { method: "POST", body: { pane_id: "t1", own: true } }, key = (await call(at, {}, start)).body["key"] as string;
    show({ data: "data:image/jpeg;base64,AAAA", width: 1280, height: 800 });
    asks({ id: "7", kind: "alert", from: "localhost:5173", says: "Your balance is 30" });
    const told = async (who: Who, given: { key?: string } = {}) => {
      const { control, frame } = (await call(at, who, given)).body as unknown as ControlState;
      return { holder: control?.holder, url: control?.url, title: control?.title, did: control?.last_action?.kind, says: control?.dialog?.says, wants: control?.file?.takes, framed: frame !== null };
    };
    const page = { holder: "agent", url: PAGE, title: "App", did: "navigate", says: "Your balance is 30", wants: ".pdf", framed: true } as const, nothing = { holder: "agent", url: "", title: "", did: undefined, says: undefined, wants: undefined, framed: false } as const;
    // a picture is an act of its own, once it is looked who takes it
    for (const [name, who] of agents) expect([name, await told(who), await told(who, { key: "a guess" }), await told(who, { key })]).toEqual([name, nothing, nothing, { ...page, framed: false }]);
    for (const [name, who] of windows) expect([name, await told(who)]).toEqual([name, page]);
    // they may be asked for that one anew before it does something, which may take its whole time after that
    seconds.length = 0;
    expect(code(await call(`${at}/act`, {}, { method: "POST", body: { action: { kind: "answer-dialog", dialog: "7", accept: true } }, key }))).toBe("422 browser_action_failed");
    expect(seconds.at(-1)).toBeGreaterThan(25 + 2 * 30);
    seconds.length = 0;
    expect(code(await call(`${at}/hand-over`, {}, { method: "POST", body: { reason: "Sign in, please" }, key }))).toBe("200 ok");
    expect(seconds.at(-1)).toBeGreaterThan(25 + 30);
  }));

for (const [what, waits] of [["as that asks", false], ["as that waits for a change", true]] as const) {
  it(`tells the key of a page in the person's own Chrome nothing once another conversation is in the pane of its agent, ${what}`, () =>
    served(async (server) => {
      const { at, show, asks, left, call } = await controlled(server), key = (await call(at, {}, { method: "POST", body: { pane_id: "t1", own: true } })).body["key"] as string;
      asks({ id: "7", kind: "alert", from: "localhost:5173", says: "Your balance is 30" });
      const { seq, control } = (await call(at, {}, { key })).body as unknown as ControlState;
      expect(control).toMatchObject({ url: PAGE, title: "App", dialog: { says: "Your balance is 30" }, file: { takes: ".pdf" } });
      const waiting = waits ? call(`${at}?after=${seq}`, {}, { key }) : undefined;
      left();
      if (waits) show({ data: "data:image/jpeg;base64,AAAA", width: 1280, height: 800 });
      expect((await (waiting ?? call(at, {}, { key }))).body).toMatchObject({ control: null, frame: null });
    }));
}

it("lets no agent hand back or close a page the person holds; their window does both", () =>
  served(async (server) => {
    const { at, panel, call } = await controlled(server);
    const close = (id: string, who: Who) => call(`${BROWSER_PANELS_PATH}/${id}`, who, { method: "DELETE" });
    await call(at, {}, { method: "POST", body: { pane_id: "t1" } });
    expect(code(await call(`${at}/input`, { window: true }, click))).toBe("200 ok");
    for (const [name, agent] of agents) {
      expect([name, code(await call(`${at}/hand-back`, agent, { method: "POST" }))]).toEqual([name, "403 browser_control_person_only"]);
      expect([name, code(await close(panel.id, agent))]).toEqual([name, "409 browser_control_paused"]);
    }
    expect(code(await call(`${at}/hand-back`, { window: true }, { method: "POST" }))).toBe("200 ok");
    expect(code(await call(`${at}/input`, { window: true }, click))).toBe("200 ok");
    expect(code(await close(panel.id, { window: true }))).toBe("200 ok");
    expect(code(await call(at, {}))).toBe("404 browser_panel_closed");

    // a page nobody holds against it is the agent's to close, as before
    const next = await server.sdk.browser.open("t1", PAGE);
    await call(`${BROWSER_PANELS_PATH}/${next.panel.id}/control`, {}, { method: "POST", body: { pane_id: "t1" } });
    expect(code(await close(next.panel.id, {}))).toBe("200 ok");
  }));

it("takes a page that its agent hands over with a reason from that agent alone, and tells why to whoever reads who has it", () =>
  served(async (server) => {
    const { context } = server;
    const { at, call } = await controlled(server), { devices } = context.services;
    const { key } = (await call(at, {}, { method: "POST", body: { pane_id: "t1" } })).body as { key: string };
    const over = (who: Who, body: unknown, by = key) => call(`${at}/hand-over`, who, { method: "POST", body, key: by }), please = { reason: "Sign in, please \u26a0\ufe0f \u0645\u06cc\u200c\u0631\u0648\u0645" };
    expect(await Promise.all([over(relay, please), over({ address: "100.64.0.7" }, please), over({}, please, "not-the-key"), call(`${at}/hand-over`, {}, { method: "GET", key })]).then((all) => all.map(code)))
      .toEqual(["403 browser_control_elsewhere", "403 browser_control_elsewhere", "403 browser_control_not_yours", "405 method_not_allowed"]);
    // one line of plain words, and none that says where the page is
    for (const reason of [undefined, 1, "", " \n ", "a".repeat(161), "Sign in at https://bank.test/reset?token=1", "See www.bank.test", "\u001b[31mSign in", "At https:\u200b//bank.test", "See w\u00adww\u2060.bank.test", "At https:\u200d//bank.test", "See w\ufe0fww.bank.test", "\u200b\u3164", "\u200c \ufe0f"]) {
      expect([reason, code(await over({}, { reason }))]).toEqual([reason, "400 invalid_body"]);
    }
    expect(code(await over({}, { ...please, url: PAGE }))).toBe("400 invalid_body");
    // what does not show is taken out: what turns the words around, and what only a machine would read. What a sign or a language needs stays
    expect((await over({}, { reason: " \u202eSign\u200b in,\n  please\u{e0041} \u26a0\ufe0f \u0645\u06cc\u200c\u0631\u0648\u0645\u200e " })).body["control"]).toMatchObject({ holder: "person", url: "", title: "", last_action: { by: "agent", kind: "hand-over", ...please } });
    expect(code(await over({}, please))).toBe("409 browser_control_paused");

    const watcher = devices.pair(devices.startPairing().code, "Viewer", "watch")!;
    for (const who of [{}, { window: true }, relay, { auth: `Device ${watcher.token}` }]) expect((await call(at, who)).body["control"]).toMatchObject({ holder: "person", last_action: please });
    expect(code(await call(`${at}/hand-back`, { window: true }, { method: "POST" }))).toBe("200 ok");
    expect((await call(at, {})).body["control"]).toMatchObject({ holder: "agent", url: PAGE });
  }));

const ROOM = "viewer=v&width=700&height=500&sharpness=2";

it("shows the page beside a pane on a line of its own to a person's window alone, who opens, takes and uses it there; one that only watches hears of it", () =>
  served(async ({ origin, token, context }) => {
    const { devices, browserControls, auditLog } = context.services, controls = browserControls!;
    const sent: string[] = [], logged: [type: string, pane: unknown, failed: boolean, watching: boolean | undefined][] = [];
    let frame: ((shown: ControlFrame) => void) | null = null;
    controls["options"].openPage = async ({ onFrame }) => { frame = onFrame; return fakePage(PAGE, (line) => sent.push(line)); };
    const recorder = spyOn(auditLog, "frames").mockImplementation(() => (message, failed, watching) => { logged.push([message.type, "pane_id" in message ? message.pane_id : null, failed, watching]); });
    const signed = (role: "drive" | "watch"): string => {
      const { token } = devices.pair(devices.startPairing().code, role, role)!;
      // the first device counts from its first request on, and one that was paired before that does not
      devices.match(token);
      return `Device ${token}`;
    };
    /** The line as somebody has it, null where they are not let in. */
    const line = async (headers: Record<string, string>, query = ROOM) => {
      const words: BrowserWord[] = [], pictures: number[] = [], opened = Promise.withResolvers<boolean>();
      const socket = new WebSocket(`${origin.replace("http", "ws")}/v1/panes/t1/browser?${query}`, { headers } as never);
      socket.binaryType = "arraybuffer";
      socket.onopen = () => opened.resolve(true);
      socket.onerror = () => opened.resolve(false);
      socket.onmessage = ({ data }) => { if (typeof data === "string") words.push(JSON.parse(data) as BrowserWord); else pictures.push((data as ArrayBuffer).byteLength); };
      /** waits, for at most 5 s, until it is so */
      const heard = async (so: () => boolean): Promise<void> => {
        for (let tries = 0; tries < 500 && !so(); tries++) await Bun.sleep(10);
      };
      return await opened.promise ? { words, pictures, heard, says: (word: BrowserInput) => socket.send(JSON.stringify(word)), close: () => socket.close() } : null;
    };
    const [phone, viewer] = [signed("drive"), signed("watch")];
    // whoever is not signed in or of another page, an agent of this PC, a program that says it is one, and a window that says half of its room
    for (const [headers, query] of [
      [{ origin }, ROOM], [{ origin: "https://elsewhere.example", authorization: phone }, ROOM], [{ authorization: `Bearer ${token}` }, ROOM],
      [{ origin, authorization: `Bearer ${token}`, "x-ovis-client": "sdk" }, ROOM], [{ origin, authorization: phone }, "viewer=v&width=700"],
    ] as const) expect([headers, query, await line(headers, query)]).toEqual([headers, query, null]);

    const mine = (await line({ origin, authorization: phone }))!, watches = (await line({ origin, authorization: viewer }))!;
    await mine.heard(() => mine.words.length === 1 && watches.words.length === 1);
    expect([mine.words, watches.words]).toEqual([[{ type: "page", uses: true, page: null, tabs: [] }], [{ type: "page", uses: false, page: null }]]);
    mine.says({ type: "open", url: PAGE });
    const page = { loading: false, back: false, forward: false, taken: true, driven: false }, front = "target-1";
    await mine.heard(() => frame !== null && mine.words.length > 2);
    expect(mine.words.at(-1)).toEqual({ type: "page", uses: true, page: { ...page, shared: true, url: PAGE, title: "App", wide: 700, front, blank: true }, tabs: [{ id: expect.any(String), url: PAGE, title: "App", on: true }] });
    frame!({ data: `data:image/jpeg;base64,${Buffer.from("a picture").toString("base64")}`, width: 700, height: 500 });
    await mine.heard(() => mine.pictures.length === 1);
    expect(mine.pictures).toEqual([9]);
    mine.says({ type: "pointer", do: "move", x: 0.5, y: 0.5, buttons: 0 });
    mine.says({ type: "wheel", x: 0.5, y: 0.5, across: 0, down: 120, front });
    // they saw another one as they wrote this
    mine.says({ type: "text", text: "secret", front: "target-0" });
    mine.says({ type: "text", text: "hunter2" });
    // this does nothing in the page
    mine.says({ type: "read", note: "1" });
    // it asks for nothing of its own there: what it says is not done, and goes into the log as that
    watches.says({ type: "text", text: "not mine" });
    watches.says({ type: "take" });
    mine.says({ type: "give" });
    await mine.heard(() => logged.length === 6);
    expect(sent.filter((line) => !line.startsWith("view "))).toEqual([`go ${PAGE}`, "scroll 0,120", "type hunter2"]);
    expect(new Set(sent.filter((line) => line.startsWith("view ")))).toEqual(new Set(["view 700x500@2"]));
    const told = watches.words.filter((word) => word.type === "page" && word.page?.taken === true);
    expect([told.at(-1), JSON.stringify(told).includes("localhost"), watches.pictures]).toEqual([{ type: "page", uses: false, page }, false, []]);
    expect(logged.filter(([, , , watching]) => watching !== true)).toEqual([["browser-open", "t1", false, false], ["browser-input", "t1", false, false], ["browser-input", "t1", false, false], ["browser-give", "t1", false, false]]);
    expect(logged.filter(([, , , watching]) => watching === true)).toEqual([["browser-input", "t1", false, true], ["browser-take", "t1", false, true]]);
    recorder.mockRestore();
    mine.close();
    watches.close();
  }));
