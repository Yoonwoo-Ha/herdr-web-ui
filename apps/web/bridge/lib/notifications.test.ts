import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { AgentStatus } from "../../../../packages/protocol/protocol.ts";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import { alertKindAllowed, parseAlerts } from "../../../../packages/protocol/notify-policy.ts";
import { alertPcAllowed, alertStatus, alertsAllow, closeAlerts, dismissedAlertStatus, dismissPaneNotifications, paneAlertsMuted, shouldNotifyStatus, showPaneEndedNotification, showPaneStatusNotification } from "./notifications.ts";

describe("alertStatus", () => {
  it("takes a pane at rest that waits on its turn's background work for working, and leaves the rest as they are", () => {
    expect(["done", "idle", "unknown"].map((status) => alertStatus(status, true))).toEqual(["working", "working", "working"]);
    expect(alertStatus("blocked", true)).toBe("blocked");
    expect(alertStatus("done", false)).toBe("done");
    expect(alertStatus("done", undefined)).toBe("done");
    expect(shouldNotifyStatus(alertStatus("done", true), alertStatus("done", false))).toBe(true);
  });
});

describe("shouldNotifyStatus", () => {
  it("notifies when a known pane becomes blocked", () => {
    expect(shouldNotifyStatus("working", "blocked")).toBe(true);
  });

  it("notifies when a known pane becomes done", () => {
    expect(shouldNotifyStatus("blocked", "done")).toBe(true);
  });

  it("does not notify for the busy baseline states", () => {
    expect(shouldNotifyStatus("idle", "working")).toBe(false);
    expect(shouldNotifyStatus("working", "idle")).toBe(false);
  });

  it("does not notify when the status does not change", () => {
    expect(shouldNotifyStatus("blocked", "blocked")).toBe(false);
  });

  it("does not notify on first sight of a pane", () => {
    expect(shouldNotifyStatus(undefined, "blocked")).toBe(false);
  });

  it("carries unknown future statuses through without notifying", () => {
    expect(shouldNotifyStatus("working", "teleporting" as AgentStatus)).toBe(false);
  });
});

describe("alertsAllow", () => {
  it("lets through what the device chose, and nothing that is not an alert", () => {
    expect(alertsAllow({ input: true, done: "off" }, "blocked")).toBe(true);
    expect(alertsAllow({ input: false, done: "always" }, "blocked")).toBe(false);
    expect(alertsAllow({ input: false, done: "long" }, "done")).toBe(true);
    expect(alertsAllow({ input: true, done: "off" }, "done")).toBe(false);
    expect(alertsAllow({ input: true, done: "always" }, "working")).toBe(false);
  });

  it("tells a permission by its own choice, which follows questions until the device makes it", () => {
    expect(alertsAllow({ input: true, done: "off" }, "blocked", "permission")).toBe(true);
    expect(alertsAllow({ input: false, done: "off" }, "blocked", "permission")).toBe(false);
    expect(alertsAllow({ input: false, done: "off", permission: true }, "blocked", "permission")).toBe(true);
    expect(alertsAllow({ input: true, done: "off", permission: false }, "blocked", "permission")).toBe(false);
    expect(alertsAllow({ input: true, done: "off", permission: false }, "blocked", "question")).toBe(true);
    expect(alertsAllow({ input: false, done: "off", permission: true }, "blocked")).toBe(false);
  });
});

describe("alert kinds and PCs", () => {
  it("wants an error until it is turned off, and nothing of a PC turned off", () => {
    expect(alertKindAllowed({ input: true, done: "off" }, "error")).toBe(true);
    expect(alertKindAllowed({ input: true, done: "always", error: false }, "error")).toBe(false);
    expect(alertKindAllowed({ input: false, done: "off", error: true }, "error")).toBe(true);
    expect(alertKindAllowed({ input: true, done: "off" }, "ended")).toBe(false);
    expect(alertPcAllowed({ input: true, done: "long", pcs_off: ["Home PC"] }, "Home PC")).toBe(false);
    expect(alertPcAllowed({ input: true, done: "long", pcs_off: ["Home PC"] }, "Desk")).toBe(true);
  });

  it("keeps only known choices from a subscription, so an older device keeps today's alerts", () => {
    expect(parseAlerts({ input: false, done: "always" })).toEqual({ input: false, done: "always" });
    expect(parseAlerts({ input: true, done: "long", permission: false, error: true, pcs_off: ["Desk", "Desk", 7, ""] }))
      .toEqual({ input: true, done: "long", permission: false, error: true, pcs_off: ["Desk"] });
    expect(parseAlerts({ permission: "no", error: 1, pcs_off: "Desk" })).toEqual({ input: true, done: "long" });
  });
});

describe("paneAlertsMuted", () => {
  it("all four paths suppress only the keyed pane", () => {
    const muted = [paneStorageId("local", "w1:p1"), paneStorageId("pc-2", "w1:p2")];
    expect(paneAlertsMuted(muted, "local", "w1:p1")).toBe(true);
    expect(paneAlertsMuted(muted, "pc-2", "w1:p1")).toBe(false);
    expect(paneAlertsMuted(muted, "local", "w1:p2")).toBe(false);
    expect(paneAlertsMuted(muted, "pc-2", "w1:p2")).toBe(true);
    expect(muted).not.toContain("w1:p2");
    expect(paneAlertsMuted(null, "local", "w1:p1")).toBe(false);
    expect(paneAlertsMuted(undefined, "local", "w1:p1")).toBe(false);
    expect(paneAlertsMuted([], "local", "w1:p1")).toBe(false);
  });
});

describe("tab alerts shown through the worker", () => {
  const saved = { Notification: globalThis.Notification, navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"), document: Object.getOwnPropertyDescriptor(globalThis, "document") };
  afterEach(() => {
    (globalThis as { Notification?: unknown }).Notification = saved.Notification;
    for (const key of ["navigator", "document"] as const) {
      const descriptor = saved[key];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  });
  function hiddenTabWithWorker(): Array<{ data: unknown }> {
    const shown: Array<{ data: unknown }> = [];
    (globalThis as { Notification?: unknown }).Notification = { permission: "granted" };
    Object.defineProperty(globalThis, "document", { configurable: true, value: { hidden: true } });
    const registration = { active: {}, showNotification: async (_title: string, options: { data: unknown }) => { shown.push({ data: options.data }); } };
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { serviceWorker: { getRegistration: async () => registration } } });
    return shown;
  }

  it("names the pane's workspace, as the server's push does, so a tap after the pane ends opens it (apps/web/public/sw.js)", async () => {
    const shown = hiddenTabWithWorker();
    await showPaneEndedNotification("w1:p9", "Mac · claude", undefined, "local", "w1");
    await showPaneStatusNotification("w2:p1", "Mac · codex", "blocked", undefined, "pc-2", "w2");
    await showPaneStatusNotification("w3:p1", "Mac · codex", "done", undefined, "local");
    expect(shown.map((entry) => entry.data)).toEqual([
      { pane_id: "w1:p9", machine_id: "local", workspace_id: "w1", alert_id: expect.any(String), kind: "ended" },
      { pane_id: "w2:p1", machine_id: "pc-2", workspace_id: "w2", alert_id: expect.any(String), kind: "input" },
      { pane_id: "w3:p1", machine_id: "local", alert_id: expect.any(String), kind: "done" },
    ]);
  });

  type Data = { pane_id?: string; machine_id?: string; workspace_id?: string; alert_id?: string; kind?: string };
  /** iOS keeps every notification; on other browsers an old handle can close the tag's replacement. */
  function notificationCentre({ replaceByTag = false, afterList }: { replaceByTag?: boolean; afterList?: () => void } = {}) {
    let delivered: Array<{ tag: string; data: Data; close: () => void }> = [];
    const add = (tag: string, data: Data): void => {
      if (replaceByTag) delivered = delivered.filter((other) => other.tag !== tag);
      const notification = { tag, data, close: () => {
        delivered = delivered.filter((other) => replaceByTag ? other.tag !== tag : other !== notification);
      } };
      delivered.push(notification);
    };
    (globalThis as { Notification?: unknown }).Notification = { permission: "granted" };
    Object.defineProperty(globalThis, "document", { configurable: true, value: { hidden: true } });
    const registration = {
      active: {},
      showNotification: async (_title: string, options: { tag: string; data: Data }) => add(options.tag, options.data),
      getNotifications: async (filter?: { tag?: string }) => {
        const listed = delivered.filter((notification) => !filter?.tag || notification.tag === filter.tag);
        afterList?.();
        return listed;
      },
    };
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { serviceWorker: { getRegistration: async () => registration } } });
    return {
      add,
      alertIds: () => delivered.map((notification) => notification.data.alert_id),
      delivered: () => delivered.map((notification) => `${notification.data.machine_id ?? "local"} ${notification.data.pane_id}`),
    };
  }

  it("closes the pane's earlier alert, as a push does, and no other pane's", async () => {
    const centre = notificationCentre();
    await showPaneStatusNotification("w1:p1", "Mac · codex", "blocked", undefined, "local", "w1");
    await showPaneStatusNotification("w1:p2", "Mac · codex", "blocked", undefined, "local", "w1");
    await showPaneStatusNotification("w1:p1", "Mac · codex", "blocked", undefined, "pc-2", "w1");
    await showPaneStatusNotification("w1:p1", "Mac · codex", "done", undefined, "local", "w1");
    expect(centre.delivered()).toEqual(["local w1:p2", "pc-2 w1:p1", "local w1:p1"]);
  });

  it("dismisses delivered SW notifications for a pane when resolved on another device, leaving other panes alone", async () => {
    const centre = notificationCentre();
    await showPaneStatusNotification("w1:p1", "Mac · codex", "blocked", undefined, "local", "w1");
    await showPaneStatusNotification("w1:p2", "Mac · codex", "blocked", undefined, "local", "w1");
    await showPaneStatusNotification("w1:p1", "Mac · codex", "blocked", undefined, "pc-2", "w1");
    await dismissPaneNotifications("w1:p1", "local", "blocked");
    expect(centre.delivered()).toEqual(["local w1:p2", "pc-2 w1:p1"]);
    await dismissPaneNotifications("w1:p1", "pc-2", "blocked");
    expect(centre.delivered()).toEqual(["local w1:p2"]);
  });

  it("keeps a Done push that arrived before roster dismisses the pane's old permission push", async () => {
    const centre = notificationCentre();
    const pane = { pane_id: "w1:p1", machine_id: "local" };
    const tag = "herdr-pane-w1:p1";
    const blocked = { ...pane, alert_id: "old-permission", kind: "permission" };
    const done = { ...pane, alert_id: "new-done", kind: "done" };
    centre.add(tag, blocked);
    centre.add(tag, done);

    await dismissPaneNotifications("w1:p1", "local", "blocked");

    expect(centre.alertIds()).toEqual(["new-done"]);
  });

  it("leaves a new blocked alert delivered while dismissal re-lists worker handles", async () => {
    const pane = { pane_id: "w1:p1", machine_id: "local", kind: "input" };
    const tag = "herdr-pane-w1:p1";
    let first = true;
    const centre = notificationCentre({ replaceByTag: true, afterList: () => {
      if (!first) return;
      first = false;
      centre.add(tag, { ...pane, alert_id: "new-input" });
    } });
    centre.add(tag, { ...pane, alert_id: "old-input" });

    await dismissPaneNotifications("w1:p1", "local", "blocked");

    expect(centre.alertIds()).toEqual(["new-input"]);
  });

  for (const kind of ["ended", "input"]) {
    it(`leaves a new alert (${kind}) that replaced an old one while those that are over are listed`, async () => {
      const pane = { pane_id: "w1:p1", machine_id: "local" };
      const tag = "herdr-pane-w1:p1";
      let first = true;
      const centre = notificationCentre({ replaceByTag: true, afterList: () => {
        if (!first) return;
        first = false;
        centre.add(tag, { ...pane, alert_id: "new", kind });
      } });
      centre.add(tag, { ...pane, alert_id: "old", kind: "input" });

      await closeAlerts((alert) => alert.kind === "input");

      expect(centre.alertIds()).toEqual(["new"]);
    });
  }

  describe("in the phone app, which shows the PC's pushes itself", () => {
    type AppAlert = { id: string; pane_id: string; machine_id: string | null; kind: string | null };
    let up: AppAlert[];
    let calls: string[];
    function phoneApp(methods: string[], afterList?: () => void): void {
      calls = [];
      (globalThis as { Capacitor?: unknown }).Capacitor = {
        isNativePlatform: () => true,
        PluginHeaders: [{ name: "OvisPush", methods: methods.map((name) => ({ name })) }],
        nativePromise: async (_plugin: string, method: string, options: { ids?: string[] }) => {
          calls.push(method);
          if (method === "listAlerts") { const alerts = [...up]; afterList?.(); return { alerts }; }
          if (method === "dismiss") up = up.filter(({ id }) => !options.ids!.includes(id));
          return undefined;
        },
      };
    }
    beforeEach(() => {
      up = [
        { id: "a", pane_id: "w1:p1", machine_id: null, kind: "input" },
        { id: "b", pane_id: "w1:p1", machine_id: "pc-2", kind: "input" },
        { id: "c", pane_id: "w1:p2", machine_id: null, kind: "done" },
        { id: "d", pane_id: "w1:p3", machine_id: null, kind: null },
      ];
    });
    afterEach(() => { delete (globalThis as { Capacitor?: unknown }).Capacitor; });
    const ids = () => up.map(({ id }) => id);

    it("takes back the pane's answered question and nothing else", async () => {
      phoneApp(["listAlerts", "dismiss"]);
      await dismissPaneNotifications("w1:p1", "local", "done");
      expect(ids()).toEqual(["a", "b", "c", "d"]);
      expect(calls).toEqual(["listAlerts"]);
      await dismissPaneNotifications("w1:p1", "local", "blocked");
      expect(ids()).toEqual(["b", "c", "d"]);
    });

    it("takes back what is over among all that are up, and leaves one that came meanwhile", async () => {
      phoneApp(["listAlerts", "dismiss"], () => { up = [...up.slice(1), { id: "new", pane_id: "w1:p1", machine_id: null, kind: "input" }]; });
      await closeAlerts(({ machineId, paneId }) => machineId === "local" && paneId === "w1:p1");
      expect(ids()).toEqual(["b", "c", "d", "new"]);
    });

    it("asks nothing of an app built before it could", async () => {
      phoneApp(["subscribe"]);
      await closeAlerts(() => true);
      await dismissPaneNotifications("w1:p1", "local", "blocked");
      expect(calls).toEqual([]);
    });
  });

  describe("in a browser without the worker, where an old handle closes what its tag shows now", () => {
    let up: Map<string, string>;
    function browserWithoutWorker(): void {
      up = new Map();
      hiddenTabWithWorker();
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: { serviceWorker: { getRegistration: async () => undefined } } });
      class ByTag extends EventTarget {
        static permission = "granted";
        readonly data: unknown;
        private readonly tag: string;
        constructor(_title: string, options: { tag: string; body: string; data: unknown }) {
          super();
          this.data = options.data;
          this.tag = options.tag;
          up.set(options.tag, options.body);
        }
        close(): void { up.delete(this.tag); }
      }
      (globalThis as { Notification?: unknown }).Notification = ByTag;
    }
    afterEach(() => closeAlerts(() => true));

    it("closes an alert once: the pane's next one stays", async () => {
      browserWithoutWorker();
      await showPaneStatusNotification("w1:p1", "Mac · codex", "blocked");
      await closeAlerts(({ kind }) => kind === "input");
      expect(up.size).toBe(0);
      await showPaneStatusNotification("w1:p1", "Mac · codex", "done");
      await closeAlerts(({ kind }) => kind === "input");
      expect([...up.values()]).toEqual(["work finished"]);
    });

    it("keeps the news that a terminal ended, shown in place of its question", async () => {
      browserWithoutWorker();
      await showPaneStatusNotification("w1:p1", "Mac · codex", "blocked");
      await showPaneEndedNotification("w1:p1", "Mac · codex");
      await closeAlerts(({ kind }) => kind === "input");
      expect(up.size).toBe(1);
    });
  });
});

describe("dismissedAlertStatus", () => {
  it("dismisses when a blocked prompt resolves or a finished/failed agent resumes working", () => {
    expect(dismissedAlertStatus("blocked", "working")).toBe("blocked");
    expect(dismissedAlertStatus("blocked", "idle")).toBe("blocked");
    expect(dismissedAlertStatus("blocked", "done")).toBe("blocked");
    expect(dismissedAlertStatus("done", "working")).toBe("done");
    expect(dismissedAlertStatus("failed", "working")).toBe("failed");
    expect(dismissedAlertStatus("failed", "blocked")).toBe("failed");
    expect(dismissedAlertStatus("failed", "idle")).toBe("failed");
    expect(dismissedAlertStatus("failed", "failed")).toBeUndefined();
    expect(dismissedAlertStatus("working", "blocked")).toBeUndefined();
    expect(dismissedAlertStatus("working", "done")).toBeUndefined();
    expect(dismissedAlertStatus("blocked", "blocked")).toBeUndefined();
    expect(dismissedAlertStatus(undefined, "working")).toBeUndefined();
  });
});
