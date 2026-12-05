import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { deviceTimingReport, finishPaneTiming, readDeviceTimingReport, recordDeviceTiming, startPaneTiming, timingPaint } from "./deviceTimings.ts";

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

test("keeps the two most recently recorded builds, including a build revisited after an update", () => {
  const store = storage();
  for (const build of ["alpha", "beta", "alpha", "gamma"]) {
    recordDeviceTiming(store, { build, kind: "send", ms: 10 });
  }
  const report = deviceTimingReport(store);
  expect(report.text.match(/\b(?:alpha|beta|gamma)\b/g)).toEqual(["gamma", "alpha"]);
  expect(report.count).toBe(3);
});

test("drops the oldest samples separately for each timing kind", () => {
  const store = storage();
  recordDeviceTiming(store, { build: "alpha", kind: "send", ms: 50 });
  for (let ms = 1; ms <= 42; ms++) recordDeviceTiming(store, { build: "alpha", kind: "first screen", ms });

  const report = deviceTimingReport(store);
  expect(report.count).toBe(41);
  expect(report.firstScreenMedian).toBe(23);
});

test("summarizes an unsorted even sample with a midpoint median and nearest-rank p90", () => {
  const store = storage();
  for (const ms of [900, 100, 10, 70, 60, 50, 40, 30, 80, 20]) {
    recordDeviceTiming(store, { build: "alpha", kind: "pane open", ms });
  }
  const report = deviceTimingReport(store);
  expect(report.text.match(/\b\d+\b/g)?.map(Number)).toEqual([55, 100, 10]);
});

test("ignores invalid persisted values and recovers from invalid JSON on the next sample", () => {
  const store = storage();
  store.setItem("ovis:device-timings", JSON.stringify([
    { id: "illegal\nbuild", samples: { send: [10] } },
    { id: "alpha", samples: { send: ["20", -1, null, 25] } },
    { id: "beta", samples: null },
  ]));
  expect(deviceTimingReport(store).count).toBe(1);

  store.setItem("ovis:device-timings", "{");
  expect(deviceTimingReport(store).text).toBe("");
  recordDeviceTiming(store, { build: "beta", kind: "first screen", ms: 17 });

  expect(deviceTimingReport(store).firstScreenMedian).toBe(17);
});

// the browser side: a frame and the task after it run at once, and the clock is set by each test
let clock = 0;
const realFrame = globalThis.requestAnimationFrame;
beforeEach(() => {
  clock = 0;
  // no test sees a window by default (scripts/test-dom.ts): this one gets the storage and visibility it reads
  Object.assign(globalThis, { window: { localStorage: storage() }, document: { visibilityState: "visible" } });
  globalThis.requestAnimationFrame = (run: FrameRequestCallback) => { run(clock); return 0; };
  spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void) => { run(); return 0; }) as unknown as typeof setTimeout);
  spyOn(performance, "now").mockImplementation(() => clock);
});
afterEach(() => {
  mock.restore();
  globalThis.requestAnimationFrame = realFrame;
  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "document");
});

test("records a timing once, at the first paint that shows it", () => {
  const paint = timingPaint("send", 0);
  clock = 120;
  paint(() => false);
  clock = 180;
  paint(() => true);
  clock = 900;
  paint(() => true);
  expect(readDeviceTimingReport().text).toMatch(/send median 180 ms \(p90 180, n=1\)$/);
});

test("drops a send or a pane open that waited longer than the person would wait on the app, but not the first screen", () => {
  const send = timingPaint("send", 0);
  clock = 30_001;
  send(() => true);
  clock = 30_500;
  send(() => true);
  expect(readDeviceTimingReport().count).toBe(0);
  timingPaint("first screen", 0)(() => true);
  expect(readDeviceTimingReport().text).toMatch(/first screen median 30500 ms/);
});

test("times a pane open from the last pick, and never for a pane picked before it", () => {
  startPaneTiming("pc:a");
  clock = 40;
  startPaneTiming("pc:b");
  clock = 100;
  finishPaneTiming("pc:a", () => true);
  expect(readDeviceTimingReport().count).toBe(0);
  finishPaneTiming("pc:b", () => true);
  expect(readDeviceTimingReport().text).toMatch(/pane open median 60 ms/);
});
