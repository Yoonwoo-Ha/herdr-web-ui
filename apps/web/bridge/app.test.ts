import { afterAll, expect, it, jest } from "bun:test";
import type { Way } from "../client/way.ts";
import type { Entity } from "../../../packages/wire/v1.ts";

const given = globalThis as unknown as Record<string, unknown>, names = ["Capacitor", "window", "document", "localStorage", "navigator", "location", "ovisWay", "fetch"], before = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
afterAll(() => { for (const [name, was] of before) { delete given[name]; if (was) Object.defineProperty(globalThis, name, was); } });

const plugin = (name: string, ...methods: string[]) => ({ name, methods: methods.map((name) => ({ name })) });
const stand = (name: string, value: unknown): void => { Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); };

it("saves a file, and pastes and copies, through the app, on a page that a PC serves itself", async () => {
  const asked: [string, unknown][] = [];
  const answers: Record<string, unknown> = { saveFile: { saved: "downloads" }, readText: { text: "ls -la" }, read: { image: { type: "image/png", data: btoa("a picture") } } };
  stand("document", { hidden: true, addEventListener: () => {}, activeElement: null });
  stand("localStorage", { getItem: () => null, setItem: () => {} });
  let loads = 0;
  stand("location", Object.assign(new URL("http://10.0.0.2:7317/next/pane/p"), { reload: () => { loads++; } }));
  const page = new EventTarget();
  stand("window", page);
  // as on a plain address: the WebView has no clipboard
  stand("navigator", { userAgent: "Android", languages: ["en"], maxTouchPoints: 5, userActivation: { isActive: true } });
  stand("Capacitor", { isNativePlatform: () => true, getPlatform: () => "android", PluginHeaders: [plugin("OvisClipboard", "readText", "writeText", "read"), plugin("OvisSave", "saveFile")],
    nativePromise: async (plugin: string, method: string, options: unknown) => { asked.push([`${plugin}.${method}`, options]); return answers[method] ?? {}; } });
  // what looks after the alerts 5 s later would do so in the midst of another test
  const real = setTimeout;
  stand("setTimeout", (run: () => void, ms?: number) => real(ms === 5_000 ? () => {} : run, ms === 5_000 ? 0 : ms));
  // anew, as another test may have loaded it for a browser
  await import(`./served.ts?${"app"}`);
  const way = (given["ovisWay"] as (browsers: Way) => Way)({ home: "/next", served: true, page: null, drawsIn: "/v1/page", openSocket: () => { throw new Error("no socket"); }, today: () => "/",
    fetch: async (url) => url.includes("path=gone") ? new Response(null, { status: 404 }) : new Response("one\n") });
  expect(await way.download!("/v1/panes/p/files?path=%2Fshop%2Fa.txt&download=")).toBe("saved");
  expect(asked.pop()).toEqual(["OvisSave.saveFile", expect.objectContaining({ name: "a.txt", data: btoa("one\n") })]);
  expect(await way.download!("/v1/panes/p/files?path=gone")).toBe("failed");
  const deadline = Date.now() + 10_000;
  while (!("clipboard" in navigator)) { if (Date.now() > deadline) throw new Error("It has no clipboard"); await Bun.sleep(25); }
  stand("setTimeout", real);
  // WebKit kept the page as it was left: the app answers nothing there any more
  for (const persisted of [false, true]) page.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));
  expect(loads).toBe(1);
  await navigator.clipboard.writeText("mine");
  expect(asked.pop()).toEqual(["OvisClipboard.writeText", { text: "mine" }]);
  expect(await navigator.clipboard.readText()).toBe("ls -la");
  const [item] = await navigator.clipboard.read();
  expect([item!.types, await (await item!.getType("image/png")).text()]).toEqual([["image/png"], "a picture"]);
  // an iPhone has no sheet on a plain address, and a link would leave the page
  let links = 0;
  stand("document", { hidden: true, addEventListener: () => {}, createElement: () => { links++; return { click: () => {} }; } });
  stand("Capacitor", { isNativePlatform: () => true, getPlatform: () => "ios", PluginHeaders: [] });
  expect([await way.download!("/v1/panes/p/files?path=%2Fshop%2Fa.txt&download="), links]).toEqual(["failed", 0]);
  // before iOS 16.4 the app's could not be read: the browser's stays
  const { useAppsClipboard } = await import("./app.ts"), own = {};
  stand("Capacitor", { isNativePlatform: () => true, getPlatform: () => "ios", PluginHeaders: [plugin("OvisClipboard", "readText", "writeText", "read")] });
  stand("navigator", { userAgent: "iPhone", languages: ["en"], clipboard: own });
  useAppsClipboard();
  expect(navigator.clipboard as unknown).toBe(own);
});

it("keeps the app's alerts at the PC, takes away what is over, and tells the app which PC it is", async () => {
  // told in the test before: the page is as it was opened
  const { appHears, lookAfterAlerts } = await import("./app.ts");
  jest.useFakeTimers();
  // somebody looks at it, and turned them on
  stand("document", { hidden: false, addEventListener: () => {}, activeElement: null, querySelector: () => null });
  stand("localStorage", { getItem: (key: string) => key === "ovis:settings" ? JSON.stringify({ alertsOn: true }) : null, setItem: () => {}, removeItem: () => {} });
  const asked: string[] = [], sent: string[] = [];
  let up = [{ id: "answered", pane_id: "p", machine_id: null, kind: "input" }, { id: "asks", pane_id: "p", machine_id: "tower", kind: "input" }];
  const app = { isNativePlatform: () => true, getPlatform: () => "android", PluginHeaders: [plugin("OvisPush", "checkPermissions", "subscribe", "getSubscription", "listAlerts", "dismiss"), plugin("HerdrShell", "identify")],
    nativePromise: async (name: string, method: string, given: { ids?: string[]; server_id?: string }) => {
      asked.push(`${name}.${method} ${given?.server_id ?? given?.ids?.join() ?? ""}`.trim());
      if (method === "listAlerts") return { alerts: up };
      if (method === "dismiss") up = up.filter(({ id }) => !given.ids!.includes(id));
      if (method === "checkPermissions") return { notifications: "granted" };
      return method === "subscribe" ? { subscription: { endpoint: "https://push.test/new", keys: { p256dh: "a", auth: "b" } } } : {};
    } };
  stand("Capacitor", app);
  stand("fetch", async (url: string, init?: RequestInit) => { sent.push(`${init?.method ?? "GET"} ${url}`); return Response.json({ public_key: "key", ok: true }); });
  const pane = (status: string): [string, Entity] => ["pane:p", { kind: "pane", id: "p", status, agent: null, title: "p", folder: "/" } as unknown as Entity], pc = ["pc", { kind: "pc", name: "Studio", server: "s1", version: "1" } as unknown as Entity] as const;
  lookAfterAlerts();
  appHears([{ address: "", connection: "live", entities: new Map([pc, pane("working")]) }, { address: "/pc/tower", connection: "live", entities: new Map([pc, pane("blocked")]) }]);
  expect(asked).toEqual(["HerdrShell.identify s1"]);
  jest.advanceTimersByTime(5_000);
  jest.useRealTimers();
  const deadline = Date.now() + 10_000;
  while (up.length > 1 || !sent.some((one) => one.startsWith("POST"))) { if (Date.now() > deadline) throw new Error("It did not get there"); await Bun.sleep(25); }
  expect(up.map(({ id }) => id)).toEqual(["asks"]);
  expect(asked).toContain("OvisPush.subscribe");
  expect(sent.filter((one) => one.startsWith("POST"))).toEqual(["POST /api/push/subscribe"]);
  // the address leads to another Ovis now, one that the relay does not know: the app lets go of the ID it kept
  appHears([{ address: "", connection: "live", entities: new Map([["pc", { kind: "pc", name: "Attic", version: "1" } as unknown as Entity]]) }]);
  expect(asked).toContain("HerdrShell.identify");
});

it("tells the PC of a new address until the PC has it, also where it was away meanwhile", async () => {
  const { appHears, lookAfterAlerts, troubledHere } = await import("./app.ts"), real = setTimeout, waits: { run: () => void; ms: number }[] = [];
  const until = async (what: string, is: () => boolean): Promise<void> => { const deadline = Date.now() + 10_000; while (!is()) { if (Date.now() > deadline) throw new Error(`Never: ${what}`); await Bun.sleep(25); } };
  // it is told by the test when the time to try again has come
  stand("setTimeout", (run: () => void, ms?: number) => {
    if (ms === 5_000) run();
    else if (ms! >= 30_000) waits.push({ run, ms: ms! });
    else return real(run, ms);
    return real(() => {}, 0);
  });
  const again = (): number[] => waits.splice(0).map(({ run, ms }) => { run(); return ms; });
  try {
    let seen = (): void => {}, held: object | null = null, now = "live", refuses = false;
    const told: string[] = [];
    stand("document", { hidden: false, addEventListener: (_: string, listener: () => void) => { seen = listener; }, activeElement: null, querySelector: () => null });
    stand("Capacitor", { isNativePlatform: () => true, getPlatform: () => "android", PluginHeaders: [plugin("OvisPush", "checkPermissions", "subscribe", "getSubscription", "listAlerts", "dismiss")],
      nativePromise: async (_: string, method: string) => {
        if (method === "subscribe") held = { endpoint: "https://push.test/newer", keys: { p256dh: "a", auth: "b" } };
        return method === "checkPermissions" ? { notifications: "granted" } : method === "listAlerts" ? { alerts: [] } : { subscription: held };
      } });
    stand("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method !== "POST" || !url.endsWith("/subscribe")) return Response.json({ public_key: "key", ok: true });
      told.push(now);
      if (refuses) throw new TypeError("The line broke");
      return Response.json({ ok: true });
    });
    const here = (connection: string): void => { now = connection; appHears([{ address: "", connection, entities: new Map([["pc", { kind: "pc", name: "Attic", version: "1" } as unknown as Entity]]) }]); };
    here("live");
    lookAfterAlerts();
    await until("the PC has the address", () => told.length === 1);
    // the phone gets another one, and the PC does not hear of it
    held = null;
    refuses = true;
    waits.length = 0;
    await until("it is to be tried again", () => { if (told.length === 2 && waits.length > 0) return true; seen(); return false; });
    expect(again()).toEqual([30_000]);
    await until("it is tried again, and later once more", () => told.length === 3 && waits.length > 0);
    // nothing is asked of a PC that is away
    here("connecting");
    expect(again()).toEqual([60_000]);
    // its answer comes after whatever was begun
    await troubledHere();
    expect([told.length, waits.length]).toEqual([3, 0]);
    // once it is reached that is done at once, and what fails then is not left for longer
    here("live");
    await until("it is tried as the PC is back", () => told.length === 4 && waits.length > 0);
    refuses = false;
    expect(again()).toEqual([30_000]);
    await until("the PC has the new one", () => told.length === 5);
    expect(told).toEqual(Array(5).fill("live"));
  } finally { stand("setTimeout", real); }
});
