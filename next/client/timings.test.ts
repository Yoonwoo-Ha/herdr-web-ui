import { afterAll, expect, it } from "bun:test";

const kept = new Map<string, string>();
const stored = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
afterAll(() => { if (stored) Object.defineProperty(globalThis, "localStorage", stored); else Reflect.deleteProperty(globalThis, "localStorage"); });
Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } } });
const { firstSeen, opens, paneStands } = await import("./timings.ts"), { record, report } = await import("./timings-kept.ts");

it("reports the usual time and the slow one of each kind, for this build and the one before, also of what the earlier client kept", () => {
  kept.set("ovis:device-timings", JSON.stringify([{ id: "0.5.19", samples: { "first screen": [900, 1100], other: [1] } }, { id: "0.5.18", samples: { send: [5] } }]));
  for (const ms of [300, 100, 200.4, -1, Number.NaN]) record("first screen", ms, "new");
  record("send", 40, "new");
  expect(report()).toEqual({ count: 6, first: 200, text: "Build new: first screen median 200 ms (p90 300, n=3)\nBuild new: send median 40 ms (p90 40, n=1)\nBuild 0.5.19: first screen median 1000 ms (p90 1100, n=2)" });
  for (let n = 0; n < 60; n++) record("send", n, "new");
  expect(report().text).toContain("send median 40 ms (p90 55, n=40)");
});

it("begins anew where what is kept is broken", () => {
  for (const broken of ["{", "{}", "[null]", '[{"id":"a","samples":{"send":["x"]}}]']) { kept.set("ovis:device-timings", broken); expect(report()).toEqual({ count: 0, first: null, text: "" }); }
});

it("calls no first screen slow whose PC was away, also once that is back", async () => {
  kept.clear();
  const had = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame");
  let frames = 0;
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: () => { frames++; return 0; } });
  try { firstSeen(false); firstSeen(true); } finally { if (had) Object.defineProperty(globalThis, "requestAnimationFrame", had); else Reflect.deleteProperty(globalThis, "requestAnimationFrame"); }
  expect([frames, report().count]).toEqual([0, 0]);
});

it("measures a pane that stands there already as somebody goes to it, and none that has gone", () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame");
  let frames = 0;
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: () => { frames++; return 0; } });
  try {
    opens("a");
    const goes = [paneStands("a"), paneStands("b")];
    expect(frames).toBe(1);
    opens("b");
    expect(frames).toBe(2);
    for (const go of goes) go();
    opens("a");
    expect(frames).toBe(2);
  } finally { if (had) Object.defineProperty(globalThis, "requestAnimationFrame", had); else Reflect.deleteProperty(globalThis, "requestAnimationFrame"); opens(null); }
});
