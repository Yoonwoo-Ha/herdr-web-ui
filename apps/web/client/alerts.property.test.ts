import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import type { AlertDevice } from "../../../packages/wire/v1.ts";
import { settingsPage } from "./settings.fixture.ts";

const page = settingsPage(), had = Object.getOwnPropertyDescriptor(globalThis, "caches"), asked = globalThis.fetch;
let subscription: object | null = null, held: Promise<unknown> = Promise.resolve();
/** What the PC knows of this device, by which it words its alerts, and what is chosen there for all of them. */
let device: AlertDevice | undefined, chosenThere: Record<string, unknown> = {}, revision = 1, /** It takes no device just now. */ refuses = false;
const pushManager = { getSubscription: async () => subscription, subscribe: async () => subscription = { options: { applicationServerKey: null }, toJSON: () => ({ endpoint: "https://push.example/1", keys: { p256dh: "p", auth: "a" } }), unsubscribe: async () => { subscription = null; } } };
const worker = { scope: "https://pc/", active: {}, pushManager, update: async () => {}, getNotifications: async () => [] };
Object.assign(globalThis, {
  Notification: { permission: "granted", requestPermission: async () => "granted" }, PushManager: class {}, caches: { open: async () => ({ put: async () => {}, delete: async () => true }) },
  fetch: async (url: string, how?: RequestInit) => {
    const news = how?.method === "PUT" ? JSON.parse(how.body as string) as object : undefined;
    if (url === "/api/preferences") {
      if (news) [chosenThere, revision] = [{ ...chosenThere, ...(news as { settings: object }).settings }, revision + 1];
      return Response.json({ revision, settings: chosenThere });
    }
    if (news && refuses) return Response.json({ error: { code: "failed" } }, { status: 503 });
    if (news) device = news as AlertDevice; else if (how?.method === "DELETE") device = undefined;
    return Response.json({ key: "" });
  },
});
Object.assign(navigator, {
  locks: { request: (_: string, turn: () => Promise<unknown>) => held = held.catch(() => {}).then(turn) }, languages: ["en-US"],
  serviceWorker: { getRegistration: async () => worker, register: async () => worker, addEventListener() {} },
});
const { stayOn, turnOff, turnOn } = await import("./alerts.ts"), { News } = await import("./news.ts"), { change, followPc, notifySettings, set } = await import("./settings.ts"), { resetSyncForTest } = await import("./settings-sync.ts");
beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); });
afterAll(() => { globalThis.fetch = asked; if (had) Object.defineProperty(globalThis, "caches", had); else Reflect.deleteProperty(globalThis, "caches"); page.restore(); });

const OURS = ["en", "ko", "ja", "zh"] as const, SYSTEMS = [["en-US"], ["ko-KR", "en-US"], ["fr", "ja"], ["zh-Hant-TW"], ["fr"], []];
type Step = { system: string[] } | { chosen: typeof OURS[number] | "system"; where: "here" | "in another window" | "on another device" } | "turned off" | "turned on" | "the PC takes no device" | "it takes them again";
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ system: fc.constantFrom(...SYSTEMS) }) },
  { weight: 2, arbitrary: fc.record({ chosen: fc.constantFrom(...OURS, "system" as const, "system" as const), where: fc.constantFrom("here" as const, "in another window" as const, "on another device" as const) }) },
  { weight: 2, arbitrary: fc.constantFrom<Step>("turned off", "turned on", "the PC takes no device", "it takes them again") },
);
const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); jest.advanceTimersByTime(200); } };
/** The part that goes by the language, which comes a while after the page has begun. */
let part: InstanceType<typeof News> | undefined;

test("a PC knows for its alerts which language this device speaks by now, whoever changed that and while the page is open: its system, or somebody in the settings, here, in another window or on another device, and also where the PC did not take it at first (#5402)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(step, { maxLength: 6 }), async (steps) => {
    let system = ["en-US"], chosen = "system", isOn = true;
    refuses = false;
    resetSyncForTest();
    chosenThere = {};
    page.store.set("ovis:settings", JSON.stringify({ alertsOn: true }));
    Object.assign(navigator, { languages: system });
    dispatchEvent(new Event("languagechange"));
    // the page begins, and its PC tells what is chosen for all devices
    await stayOn();
    followPc({ address: "", watch: false, connection: "live" });
    await settle();
    for (const one of steps) {
      if (one === "turned off") { isOn = false; await turnOff(); }
      // whoever turns them on is told where that failed, and tries it again
      else if (one === "turned on") { refuses = false; isOn = true; await turnOn(); }
      else if (one === "the PC takes no device") refuses = true;
      else if (one === "it takes them again") refuses = false;
      else if ("system" in one) { Object.assign(navigator, { languages: system = one.system }); dispatchEvent(new Event("languagechange")); }
      else {
        const news = { language: chosen = one.chosen };
        if (one.where === "here") set("language", chosen);
        else if (one.where === "on another device") { chosenThere = { ...chosenThere, ...news }; change(news); notifySettings(); }
        else {
          page.store.set("ovis:settings", JSON.stringify({ ...JSON.parse(page.store.get("ovis:settings")!) as object, ...news }));
          dispatchEvent(Object.assign(new Event("storage"), { key: "ovis:settings", storageArea: localStorage }));
        }
      }
      part ??= new News({ latest: () => [], views: () => [], subscribe: () => () => {}, each() {} } as never, { items: () => [], subscribe: () => () => {} } as never, () => {}, null, [], undefined);
      await settle();
      if (refuses) continue;
      // nobody has to do anything for that
      jest.advanceTimersByTime(60_000);
      await settle();
      const speaks = OURS.find((ours) => ours === chosen) ?? system.map((tag) => OURS.find((ours) => tag.startsWith(ours))).find(Boolean) ?? "en";
      expect(device?.language).toBe(isOn ? speaks : undefined);
    }
  }), { examples: [[[{ system: ["ko-KR", "en-US"] }, { system: ["ja"] }]], [[{ system: ["ko-KR", "en-US"] }]], [["the PC takes no device", { system: ["ko-KR", "en-US"] }, "it takes them again"]]] });
});
