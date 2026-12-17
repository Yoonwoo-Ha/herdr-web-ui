import { expect, it } from "bun:test";
import { join } from "node:path";
import { HcConnection } from "../../../packages/hc/connection.ts";
import { FakeHcCore } from "../../../packages/hc/core.fake.ts";
import { BROWSER_PANELS_PATH } from "../../../packages/protocol/browser-panel.ts";
import { withEnv, withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { createHttpTransport, createNativeClient, type NativeClient } from "../../../packages/sdk/core.ts";
import { createHostClient, routeMissing } from "../../../packages/sdk/host.ts";
import { startCoreWire } from "../herdr-core/core-wire.ts";
import { withTestServer } from "../server-test-helpers.ts";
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
    const panel = await sdk.browser.open("t1", PAGE);
    expect(panel).toMatchObject({ machine_id: "local", url: PAGE, runs_in: "viewer", profile: "viewer", owners: [{ tab_id: "original", pane_id: "t1" }] });
    expect(await sdk.browser.open("t1", PAGE, { profile: "viewer" })).toEqual(panel);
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

it("refuses another PC's address, a closed pane, a profile that is not shared and a request it cannot read, and keeps nothing of them", () =>
  served(async ({ sdk, ask }) => {
    const id = "bp_0123456789abcdef01234567";
    expect(await Promise.all([
      ask(BROWSER_PANELS_PATH, post({ pane_id: "t1", url: "http://192.168.1.20:3000/" })),
      ask(BROWSER_PANELS_PATH, post({ pane_id: "t1", url: "https://example.com/" })),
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
      { status: 400, code: "browser_wrong_pc" }, { status: 400, code: "browser_wrong_pc" }, { status: 404, code: "pane_not_found" },
      { status: 403, code: "browser_profile_not_shared" }, { status: 404, code: "machine_not_found" },
      { status: 400, code: "invalid_body" }, { status: 400, code: "invalid_body" }, { status: 400, code: "invalid_body" },
      { status: 405, code: "method_not_allowed" }, { status: 405, code: "method_not_allowed" }, { status: 405, code: "method_not_allowed" },
      { status: 404, code: "browser_panel_closed" }, { status: 404, code: "browser_panel_closed" },
      { status: 404, code: "not_found" }, { status: 404, code: "not_found" },
    ]);
    expect(await sdk.browser.list()).toEqual([]);
    await expect(sdk.browser.open("t1", "http://192.168.1.20:3000/")).rejects.toMatchObject({ kind: "usage", code: "browser_wrong_pc" });
  }));

it("keeps the panel of a tab made a moment ago through the roster reads that catch up with that tab", () =>
  served(async ({ sdk, rosterShows }) => {
    const made = await sdk.workspaces.createTab("w", { label: "build" });
    const panel = await sdk.browser.open(made.pane_id, "http://localhost:3000/");
    expect(panel.owners).toMatchObject([{ pane_id: made.pane_id }]);
    await rosterShows("t1");
    await rosterShows(made.pane_id);
    expect(await sdk.browser.list()).toEqual([panel]);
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
