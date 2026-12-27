import { afterEach, expect, it } from "bun:test";
import type { Entity, Pane } from "../protocol/v1.ts";
import type { Transport } from "../../apps/web/src/lib/transport.ts";
import { nextPc } from "../../apps/web/src/lib/nextShell.ts";
import { memoryStorage, withLanguages } from "../../apps/web/src/lib/test-helpers.ts";
import { type Shown, stayRegistered, tidyAlerts, wishes } from "./alerts.ts";

const HERE = "a".repeat(32), THERE = "b".repeat(32);
const pane = (id: string, status: Pane["status"], failed = false): [string, Entity] => [`pane:${id}`, { kind: "pane", id, status, agent: null, title: id, folder: "/", ...failed && { failed } }];
const pc = (address: string, connection: string, ...panes: [string, Entity][]): Shown[number] => ({ address, connection, entities: new Map(panes) });

afterEach(() => { delete (globalThis as { Capacitor?: unknown }).Capacitor; });

it("takes the phone app's alerts away once they are over, and leaves those of a PC that says nothing", async () => {
  let up = [
    { id: "asks", pane_id: "p1", machine_id: null, kind: "input" }, { id: "answered", pane_id: "p2", machine_id: null, kind: "permission" },
    { id: "read", pane_id: "p3", machine_id: null, kind: "done" }, { id: "works", pane_id: "p4", machine_id: null, kind: "done" },
    { id: "stopped", pane_id: "p5", machine_id: null, kind: "error" }, { id: "closed", pane_id: "p6", machine_id: null, kind: "input" },
    { id: "older", pane_id: "p1", machine_id: "tower", kind: "input" }, { id: "behind", pane_id: "p1", machine_id: "laptop", kind: "input" }, { id: "unreached", pane_id: "p1", machine_id: `shell-pc-${THERE}`, kind: "input" },
  ];
  let lists = 0;
  (globalThis as { Capacitor?: unknown }).Capacitor = {
    isNativePlatform: () => true, PluginHeaders: [{ name: "OvisPush", methods: [{ name: "listAlerts" }, { name: "dismiss" }] }],
    nativePromise: async (_plugin: string, method: string, { ids = [] }: { ids?: string[] }) => {
      if (method === "listAlerts") { lists += 1; return { alerts: up }; }
      up = up.filter(({ id }) => !ids.includes(id));
      return undefined;
    },
  };
  const shown = [
    pc(`/pc/${HERE}`, "live", pane("p1", "blocked"), pane("p2", "working"), pane("p3", "idle"), pane("p4", "working"), pane("p5", "idle", true)),
    pc(`/pc/${HERE}/pc/laptop`, "live", pane("p1", "working")),
    // it has not heard from its runtime yet: these panes are those of before
    pc(`/pc/${HERE}/pc/tower`, "live", ["pc", { kind: "pc", version: null } as Entity], pane("p1", "working")), pc(`/pc/${THERE}`, "lost", pane("p1", "working")),
  ];
  await tidyAlerts((machine) => nextPc(HERE, machine), () => shown);
  expect(up.map(({ id }) => id)).toEqual(["asks", "read", "stopped", "older", "unreached"]);
  await tidyAlerts((machine) => nextPc(HERE, machine), () => [...shown]);
  expect(lists).toBe(1);
});

it("knows the pane of an alert also after it went to another workspace", async () => {
  // herdr gave it the id p9 there, the page goes on with p1
  let up = [{ id: "moved", pane_id: "p9", machine_id: null, kind: "input" }, { id: "before", pane_id: "p1", machine_id: null, kind: "input" }, { id: "answered", pane_id: "p8", machine_id: null, kind: "input" }];
  (globalThis as { Capacitor?: unknown }).Capacitor = {
    isNativePlatform: () => true, PluginHeaders: [{ name: "OvisPush", methods: [{ name: "listAlerts" }, { name: "dismiss" }] }],
    nativePromise: async (_plugin: string, method: string, { ids = [] }: { ids?: string[] }) => {
      if (method === "listAlerts") return { alerts: up };
      up = up.filter(({ id }) => !ids.includes(id));
      return undefined;
    },
  };
  const own = ([key, entity]: [string, Entity], id: string): [string, Entity] => [key, { ...entity, own: id } as Entity];
  await tidyAlerts((machine) => nextPc(HERE, machine), () => [pc(`/pc/${HERE}`, "live", own(pane("p1", "blocked"), "p9"), own(pane("p2", "working"), "p8"))]);
  expect(up.map(({ id }) => id)).toEqual(["moved", "before"]);
});

it("asks the phone whether it may before it looks after where this device's alerts go", async () => {
  const asked: string[] = [];
  (globalThis as { Capacitor?: unknown }).Capacitor = {
    isNativePlatform: () => true, PluginHeaders: [{ name: "OvisPush", methods: [{ name: "checkPermissions" }] }],
    nativePromise: async (_plugin: string, method: string) => { asked.push(method); return { notifications: "granted" }; },
  };
  // there is no database here to go on with
  await stayRegistered(HERE, {} as Transport).catch(() => {});
  expect(asked).toEqual(["checkPermissions"]);
});

it("wishes for the alerts that today's settings have, and for those of before where they have none", () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const of = (settings?: unknown) => {
    Object.defineProperty(globalThis, "localStorage", { value: memoryStorage(settings === undefined ? {} : { "ovis:settings": typeof settings === "string" ? settings : JSON.stringify(settings) }), configurable: true, writable: true });
    const { input, done, language } = withLanguages(["ko-KR"], wishes);
    return [input, done, language];
  };
  try {
    expect(of({ alertInput: false, alertDone: "always", language: "ko" })).toEqual([false, "always", "ko"]);
    expect(of({ alertDone: "off", language: "en" })).toEqual([true, "off", "en"]);
    for (const none of [undefined, "{", [], { alertInput: "no", alertDone: "sometimes", language: "xx" }]) expect(of(none)).toEqual([true, "long", "ko"]);
  } finally { if (had) Object.defineProperty(globalThis, "localStorage", had); else Reflect.deleteProperty(globalThis, "localStorage"); }
});
