import { afterAll, beforeEach, expect, it, spyOn } from "bun:test";
import { dropAddress, keepAddress, savedHere, savedInApp } from "./elsewhere.ts";

const names = ["Capacitor", "localStorage", "location"], before = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
afterAll(() => { for (const [name, was] of before) { if (was) Object.defineProperty(globalThis, name, was); else delete (globalThis as Record<string, unknown>)[name]; } });
const stand = (name: string, value: unknown): void => { Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); };

const DESK = "https://desk.tail1.ts.net", LAPTOP = "https://laptop.tail1.ts.net", ID = "a".repeat(32), STUDIO = `https://app.ovis.sh/s/${ID}/`;
const app = (state: unknown, ...methods: string[]): [string, unknown][] => {
  const asked: [string, unknown][] = [];
  stand("Capacitor", { isNativePlatform: () => true, PluginHeaders: [{ name: "HerdrShell", methods: methods.map((name) => ({ name })) }],
    nativePromise: async (_: string, method: string, given: unknown) => { if (method === "getState") return state; asked.push([method, given]); return {}; } });
  return asked;
};
beforeEach(() => {
  const all = new Map<string, string>();
  stand("localStorage", { getItem: (key: string) => all.get(key) ?? null, setItem: (key: string, value: string) => { all.set(key, value); } });
  stand("location", new URL(DESK));
});

it("names the PCs the app has saved but the one it shows, and opens each in the app", async () => {
  const asked = app({ saved: [DESK, "https://app.ovis.sh", STUDIO, LAPTOP, "http://192.168.1.9:7317", "no address"], names: { [STUDIO]: "Studio" }, current: DESK }, "getState", "open");
  const all = await savedInApp(true);
  expect(all.map(({ name, hint, server }) => [name, hint, server])).toEqual([["Studio", "", ID], ["laptop", "Tailscale", undefined], ["192.168.1.9:7317", "", undefined]]);
  for (const pc of all) await pc.open();
  expect(asked).toEqual([["open", { url: `${STUDIO}#picked`, scope: STUDIO }], ["open", { url: LAPTOP }], ["open", { url: "http://192.168.1.9:7317" }]]);
});

it("leaves those behind the relay to a page that reaches them itself, and takes an iPhone's address of one for that of the web", async () => {
  const mine = `capacitor://app.ovis.sh/s/${ID}/`, state = { saved: [mine, LAPTOP], names: {}, current: "" };
  const asked = app(state, "getState", "open");
  expect((await savedInApp(false, "capacitor://app.ovis.sh")).map(({ name }) => name)).toEqual(["laptop"]);
  await (await savedInApp(true))[0]!.open();
  expect(asked).toEqual([["open", { url: `${STUDIO}#picked`, scope: STUDIO }]]);
});

it("asks nothing of an app that cannot say it", async () => {
  app({ saved: [LAPTOP] }, "open");
  expect(await savedInApp(true)).toEqual([]);
});

it("keeps the addresses opened in a browser without a code in them, the last one first, until they are dropped", () => {
  keepAddress(new URL(`${DESK}/?pair=123456`));
  keepAddress(new URL(LAPTOP));
  keepAddress(new URL(DESK));
  expect(savedHere().map(({ id }) => id)).toEqual([DESK, LAPTOP]);
  const full = spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("full"); });
  expect([dropAddress(DESK), savedHere().map(({ id }) => id)]).toEqual([false, [DESK, LAPTOP]]);
  full.mockRestore();
  expect(dropAddress(DESK)).toBe(true);
  expect(savedHere().map(({ id }) => id)).toEqual([LAPTOP]);
  localStorage.setItem("ovis:pc-addresses", JSON.stringify(["javascript:alert(1)", 5, LAPTOP]));
  expect(savedHere().map(({ id }) => id)).toEqual([LAPTOP]);
});
