import { expect, it } from "bun:test";
import { join } from "node:path";
import { HcConnection } from "../../../packages/hc/connection.ts";
import { FakeHcCore } from "../../../packages/hc/core.fake.ts";
import { withEnv, withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { createHttpTransport, createNativeClient, type NativeClient } from "../../../packages/sdk/core.ts";
import { createHostClient } from "../../../packages/sdk/host.ts";
import { sessionSnapshot } from "../herdr/client.ts";
import { startCoreWire } from "../herdr-core/core-wire.ts";
import { withTestServer } from "../server-test-helpers.ts";

interface Clients {
  readonly sdk: NativeClient;
  readonly app: ReturnType<typeof createHostClient>;
  readonly core: FakeHcCore;
}

function workspace(run: (clients: Clients) => Promise<void>) {
  return withTempDir("layout-", dir => withEnv({ HERDR_SOCKET: join(dir, "herdr.sock"), HOME: dir }, async () => {
    const core = new FakeHcCore();
    core.spawn({ cwd: dir, labels: { "herdr.space": "w", "herdr.tab": "original" } });
    const hc = new HcConnection(() => core.transport());
    const wire = startCoreWire(hc, join(dir, "herdr.sock"));
    const token = crypto.randomUUID();
    try {
      await withTestServer({ token, machines: false, tailscaleOwner: null, registerBridge: false }, async server => {
        await server.statusReady;
        const transport = createHttpTransport({ url: `http://127.0.0.1:${server.port}`, token });
        await run({ core, sdk: createNativeClient({ transport }), app: createHostClient(transport) });
      });
    } finally {
      await wire.stop();
      hc.close();
    }
  }));
}

it("keeps the user's tab and both concurrent app and SDK tabs when a split retries", () =>
  workspace(async ({ app, sdk, core }) => {
    const [user, agent] = await Promise.all([
      app.workspaces.createTab({ workspace_id: "w", label: "logs" }),
      sdk.workspaces.createTab("w", { label: "build" }),
    ]);
    core.conflictNext(1);
    const split = await app.panes.splitPane("t1", "down");
    const shown = await sessionSnapshot();
    expect(shown.tabs.map(tab => tab.label).sort()).toEqual(["1", "build", "logs"]);
    expect(shown.panes.map(pane => pane.pane_id).sort()).toEqual(["t1", user.pane_id, agent.pane_id, split.pane_id].sort());
    expect(shown.layouts.find(layout => layout.tab_id === "original")?.splits[0]?.direction).toBe("down");
  }));

it("rejects missing targets without creating a replacement tab or pane", () =>
  workspace(async ({ sdk }) => {
    await expect(sdk.workspaces.createTab("missing")).rejects.toMatchObject({ code: "workspace_not_found" });
    await expect(sdk.workspaces.split("missing", "down")).rejects.toMatchObject({ code: "pane_not_found" });
    expect((await sessionSnapshot()).panes.map(pane => pane.pane_id)).toEqual(["t1"]);
  }));

it("refuses a split after another app takes the layout, before starting a shell", () =>
  workspace(async ({ app, core }) => {
    core.docs.set("herdr-app", { value: { spaces: [] }, version: 1 });
    await expect(app.panes.splitPane("t1", "right")).rejects.toMatchObject({ code: "unsupported" });
    expect((await sessionSnapshot()).panes.map(pane => pane.pane_id)).toEqual(["t1"]);
    expect(core.herdrAppWrites).toEqual([]);
  }));

it("adds app and SDK tabs by label after another app takes the layout, writing no layout document", () =>
  workspace(async ({ sdk, app, core }) => {
    core.docs.set("herdr-app", { value: { spaces: [{ id: "app-space", name: "Home", tabs: [
      { id: "app-tab", name: "", root: { type: "block", id: "b", content: { terminal: "t1" } } },
    ] }] }, version: 1 });
    const user = await app.workspaces.createTab({ workspace_id: "app-space", label: "logs" });
    const agent = await sdk.workspaces.createTab("app-space", { label: "build" });
    const shown = await sessionSnapshot();
    expect(shown.panes.filter(pane => pane.workspace_id === "app-space").map(pane => pane.pane_id).sort()).toEqual(["t1", user.pane_id, agent.pane_id].sort());
    // t1's own labels say w/original: only the app's document puts it here
    expect(shown.panes.find(pane => pane.pane_id === "t1")?.tab_id).toBe("app-tab");
    expect(shown.tabs[0]?.tab_id).toBe("app-tab");
    expect(core.docs.get("ovis-layout")).toBeUndefined();
    expect(core.herdrAppWrites).toEqual([]);
  }));

it("reports a non-retryable conflict when a second writer wins both split saves", () =>
  workspace(async ({ sdk, core }) => {
    core.conflictNext(2);
    await expect(sdk.workspaces.split("t1", "down")).rejects.toMatchObject({
      kind: "conflict", code: "layout_not_saved", retryable: false,
    });
    expect((await sessionSnapshot()).panes.map(pane => pane.pane_id)).toEqual(["t1", "t2"]);
  }));

it("does not restore a split pane another device closed before the retry", () =>
  workspace(async ({ app, core }) => {
    core.conflictNext(1);
    core.heard = method => {
      if (method !== "doc.set") return;
      core.heard = null;
      core.program("t2").exit(0);
    };
    await expect(app.panes.splitPane("t1", "down")).rejects.toMatchObject({ status: 409, code: "layout_not_saved" });
    expect(core.docs.get("ovis-layout")?.version).toBe(1);
  }));
