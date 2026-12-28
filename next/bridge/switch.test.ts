import { afterEach, expect, it } from "bun:test";
import type { Transport } from "./lib/transport.ts";
import { alertSwitch } from "./switch.ts";

const before = new Map<string, PropertyDescriptor | undefined>();
function stand(name: string, value: unknown): void {
  if (!before.has(name)) before.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}
afterEach(() => { for (const [name, was] of before) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name); before.clear(); });

const nobody = (): Promise<Transport> => Promise.reject(new Error("Nobody is asked")), nothing = (): Promise<void> => Promise.resolve();
const until = async (is: () => boolean): Promise<void> => { const end = Date.now() + 5_000; while (!is()) { if (Date.now() > end) throw new Error("Never"); await Bun.sleep(5); } };

it("asks the phone of an app again as somebody comes back from its settings, and tells what shows whether alerts are on", async () => {
  let says = "denied", asked = 0, told = 0, seen = (): void => {};
  stand("Capacitor", { isNativePlatform: () => true, getPlatform: () => "ios", PluginHeaders: [{ name: "OvisPush", methods: [{ name: "checkPermissions" }, { name: "requestPermissions" }] }],
    nativePromise: async () => { asked += 1; return { notifications: says }; } });
  stand("window", { dispatchEvent: ({ type }: Event) => { if (type === "ovis-alerts") told += 1; return true; } });
  const page = { hidden: false, addEventListener: (_: string, listener: () => void) => { seen = listener; } };
  stand("document", page);
  const { can, phone } = alertSwitch(true, nobody, nothing);
  expect(can).toBe(true);
  await until(() => phone!.now() === "denied");
  // allowed in the phone's settings; nobody is asked while the page is not seen
  says = "granted";
  page.hidden = true;
  seen();
  expect(asked).toBe(1);
  page.hidden = false;
  seen();
  await until(() => phone!.now() === "granted");
  expect([asked, told]).toEqual([2, 2]);
  expect(await phone!.ask()).toBe("granted");
});

it("has none in an app from before its plugin, and asks the browser itself on a page that is in no app", () => {
  stand("Capacitor", { isNativePlatform: () => true, PluginHeaders: [] });
  expect(alertSwitch(true, nobody, nothing).can).toBe(false);
  stand("window", { Notification: {}, PushManager: {} });
  stand("navigator", { serviceWorker: {} });
  const { can, phone } = alertSwitch(false, nobody, nothing);
  expect([can, phone]).toEqual([true, undefined]);
});
