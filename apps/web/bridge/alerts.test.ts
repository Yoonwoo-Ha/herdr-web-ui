import { afterEach, expect, it } from "bun:test";
import type { Entity, Pane } from "../../../packages/wire/v1.ts";
import type { Transport } from "./lib/transport.ts";
import { nextPc } from "./lib/nextShell.ts";
import { heldPushSubscription, pcTaken } from "./lib/push.ts";
import { fakeIndexedDB } from "./lib/indexedDB.fake.ts";
import { memoryStorage, withLanguages } from "./lib/test-helpers.ts";
import { type Shown, stayRegistered, test, tidyAlerts, troubled, turnOff, turnOn, wishes } from "./alerts.ts";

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

/** A browser that has this address for its alerts, until it is given up. */
async function inBrowser(walk: (held: () => boolean) => Promise<void>): Promise<void> {
  let held = true;
  const subscription = { endpoint: "https://push.example/one", options: { applicationServerKey: new TextEncoder().encode("key").buffer }, toJSON: () => ({ endpoint: "https://push.example/one", keys: {} }), unsubscribe: async () => { held = false; return true; } };
  const registration = { scope: `https://app.ovis.sh/s/${HERE}/`, pushManager: { getSubscription: async () => held ? subscription : null, subscribe: async () => { held = true; return subscription; } } };
  const fakes = { navigator: { languages: ["en"], language: "en", serviceWorker: { ready: Promise.resolve(registration), getRegistration: async () => registration, getRegistrations: async () => [registration] } }, PushManager: class {}, Notification: { permission: "granted" }, window: { location: { pathname: `/s/${HERE}/next/` }, localStorage: memoryStorage() }, localStorage: memoryStorage() };
  const before = Object.entries(fakes).map(([name, fake]) => { const was = Object.getOwnPropertyDescriptor(globalThis, name); Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: fake }); return [name, was] as const; });
  try { await walk(() => held); } finally { for (const [name, was] of before) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name); }
}

it("gives a browser's address up when alerts are turned off, also where the PC cannot be told, and asks nobody else for it", () => inBrowser(async (held) => {
  const { fetch } = globalThis, asked: string[] = [];
  globalThis.fetch = (async (url: string) => { asked.push(String(url)); return new Response(null, { status: 204 }); }) as unknown as typeof fetch;
  try { await turnOff(null); } finally { globalThis.fetch = fetch; }
  expect([held(), asked]).toEqual([false, []]);
}));

it("says why an alert to try them did not go", () => inBrowser(async () => {
  const says = (status: number, code?: string): Transport => ({ fetch: async () => code ? Response.json({ error: { code, message: code } }, { status }) : new Response(null, { status }) } as unknown as Transport);
  const said = [];
  for (const pc of [says(204), says(404, "subscription_not_found"), says(410, "subscription_gone"), says(403, "read_only"), says(500, "other")]) said.push(await test(pc));
  expect(said).toEqual(["sent", "missing", "gone", "watch", "failed"]);
}));

it("lets what somebody chose stand who turns alerts off or on while the page looks after them", () => inBrowser(async (held) => {
  const { factory } = fakeIndexedDB(), had = Object.getOwnPropertyDescriptor(globalThis, "indexedDB"), wish = (alertsOn: boolean): void => { localStorage.setItem("ovis:settings", JSON.stringify({ alertsOn })); };
  const pc = { fetch: async () => Response.json({ public_key: "a2V5" }) } as unknown as Transport;
  try {
    for (const on of [true, false]) {
      wish(!on);
      let pressed: Promise<void> | undefined;
      // it asks the store of this device for a new address, and that takes a moment
      Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: { open: (name: string, version: number) => { if (!pressed) { wish(on); pressed = on ? Promise.resolve() : turnOff(pc); } return factory.open(name, version); } } });
      await stayRegistered(HERE, pc);
      expect(pressed).toBeDefined();
      await pressed;
      expect([on, held()]).toEqual([on, on]);
    }
  } finally { if (had) Object.defineProperty(globalThis, "indexedDB", had); else Reflect.deleteProperty(globalThis, "indexedDB"); }
}), 30_000);

it("goes by what another tab chose while this one tells the PC", () => inBrowser(async (held) => {
  const { factory } = fakeIndexedDB(), had = Object.getOwnPropertyDescriptor(globalThis, "indexedDB"), wish = (alertsOn: boolean): void => { localStorage.setItem("ovis:settings", JSON.stringify({ alertsOn })); };
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: factory });
  try {
    // from the address that this browser has
    for (const on of [true, false]) {
      wish(!on);
      let turned = false;
      const pc = { fetch: async (_: string, init?: RequestInit) => {
        // the other tab has its own queue: it writes the switch down, and is done before the PC has answered this one
        if (init?.method && init.method !== "GET" && !turned) { turned = true; wish(on); }
        return Response.json({ public_key: "a2V5", ok: true });
      } } as unknown as Transport;
      await stayRegistered(HERE, pc);
      expect([on, turned, held()]).toEqual([on, true, on]);
    }
  } finally { if (had) Object.defineProperty(globalThis, "indexedDB", had); else Reflect.deleteProperty(globalThis, "indexedDB"); }
}), 30_000);

it("does not go by what it found before, where alerts could not be turned on and the PC is away", () => inBrowser(async () => {
  let away = false;
  const pc = { fetch: async (url: string) => { if (away) throw new TypeError("The line broke"); return Response.json(url.includes("subscription") || url.includes("status") ? { registered: true, last_success_at: null, last_failure_at: null, last_failure_status: null } : { public_key: "a2V5", ok: true }); } } as unknown as Transport;
  expect(await turnOn(pc)).toBe(true);
  expect(await troubled(pc)).toBeNull();
  away = true;
  await turnOn(pc).catch(() => {});
  expect(await troubled(pc)).toBeUndefined();
}));

it("leaves them off where another tab turns them off while this one turns them on", () => inBrowser(async (held) => {
  localStorage.setItem("ovis:settings", JSON.stringify({ alertsOn: true }));
  const pc = { fetch: async () => { localStorage.setItem("ovis:settings", JSON.stringify({ alertsOn: false })); return Response.json({ public_key: "a2V5", ok: true }); } } as unknown as Transport;
  for (const anew of [false, true]) {
    localStorage.setItem("ovis:settings", JSON.stringify({ alertsOn: true }));
    expect([await turnOn(pc, anew), held()]).toEqual([false, false]);
  }
}));

it("gives a browser's address up before the PC has answered", () => inBrowser(async (held) => {
  const answer = Promise.withResolvers<Response>(), asked = Promise.withResolvers<void>();
  const off = turnOff({ fetch: () => { asked.resolve(); return answer.promise; } } as unknown as Transport);
  await asked.promise;
  const deadline = Date.now() + 5_000;
  while (held()) { if (Date.now() > deadline) throw new Error("The browser waits for the PC"); await Bun.sleep(5); }
  answer.resolve(Response.json({ ok: true }));
  await off;
}));

it("keeps what it knows of a new address where the PC's answer about the one before comes only then", () => inBrowser(async () => {
  localStorage.setItem("ovis:settings", JSON.stringify({ alertsOn: true }));
  const { pushManager } = (await navigator.serviceWorker.getRegistration())!, first = await pushManager.getSubscription() as unknown as Record<string, unknown>;
  let now: PushSubscription | null = { ...first, unsubscribe: async () => { now = null; return true; } } as unknown as PushSubscription;
  const second = { ...first, endpoint: "https://push.example/two", toJSON: () => ({ endpoint: "https://push.example/two", keys: {} }) } as unknown as PushSubscription;
  Object.assign(pushManager, { getSubscription: async () => now, subscribe: async () => now = second });
  const answer = Promise.withResolvers<Response>(), asked = Promise.withResolvers<void>(), { setTimeout } = globalThis, late: (() => void)[] = [];
  const says = Response.json({ public_key: "a2V5", ok: true });
  // the ten seconds that the PC has are over when this says so
  globalThis.setTimeout = ((end: () => void, ms?: number) => ms === 10_000 ? (late.push(end), 0) : setTimeout(end, ms)) as unknown as typeof setTimeout;
  try {
    const off = turnOff({ fetch: () => { asked.resolve(); return answer.promise; } } as unknown as Transport);
    await asked.promise;
    for (const end of late) end();
    await off;
  } finally { globalThis.setTimeout = setTimeout; }
  localStorage.setItem("ovis:settings", JSON.stringify({ alertsOn: true }));
  expect(await turnOn({ fetch: async () => says.clone() } as unknown as Transport)).toBe(true);
  expect([(await heldPushSubscription())?.json.endpoint, pcTaken()]).toEqual(["https://push.example/two", "https://push.example/two"]);
  // that it was read is told, and what comes of it is done before the store is asked below
  const read = Promise.withResolvers<void>(), last = says.clone();
  answer.resolve(new Proxy(last, { get: (of, name) => { if (name === "ok") read.resolve(); const is: unknown = Reflect.get(of, name, of); return typeof is === "function" ? is.bind(of) as unknown : is; } }));
  await read.promise;
  expect([(await heldPushSubscription())?.json.endpoint, pcTaken()]).toEqual(["https://push.example/two", "https://push.example/two"]);
}));

it("tells the PC what was chosen last, also where somebody chooses twice before it has answered", () => inBrowser(async () => {
  const { factory } = fakeIndexedDB(), had = Object.getOwnPropertyDescriptor(globalThis, "indexedDB"), choose = (alertInput: boolean): void => { localStorage.setItem("ovis:settings", JSON.stringify({ alertsOn: true, alertInput })); }, told: boolean[] = [], first = Promise.withResolvers<void>(), asked = Promise.withResolvers<void>();
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: factory });
  const pc = { fetch: async (_: string, init?: RequestInit) => {
    const { alerts } = typeof init?.body === "string" ? JSON.parse(init.body) as { alerts?: { input: boolean } } : {};
    if (alerts) { told.push(alerts.input); asked.resolve(); if (told.length === 1) await first.promise; }
    return Response.json({ public_key: "a2V5", ok: true });
  } } as unknown as Transport;
  try {
    choose(true);
    const one = stayRegistered(null, pc);
    await asked.promise;
    choose(false);
    const two = stayRegistered(null, pc);
    first.resolve();
    await Promise.all([one, two]);
    expect([told[0], told.at(-1)]).toEqual([true, false]);
  } finally { if (had) Object.defineProperty(globalThis, "indexedDB", had); else Reflect.deleteProperty(globalThis, "indexedDB"); }
}), 30_000);
