import { expect, it, jest, spyOn } from "bun:test";
import { act, createElement } from "react";
import { pcLinksDeviceKey, type PcLinks } from "../../../shared/pc-links.ts";
import { windowPcId } from "../../../shared/machines.ts";
import { openPage } from "../page.fixture.ts";
import { getTransport, setTransport } from "../transport.ts";
import { usePcLinks } from "./pcLinks.ts";

const pc = "a".repeat(32), other = "b".repeat(32), key = `ovis:pc-links:${pc}`;
const device = pcLinksDeviceKey("other device"), self = pcLinksDeviceKey("this device");
function answer(at = Date.now()): PcLinks {
  const date = (ms: number) => new Date(ms).toISOString();
  return { v: 1, checked_at: date(at), links: [{ id: "work", kind: "ssh", name: "Work", state: "connected" }],
    browsers: [{ id: "old", label: "Old", connected: false, last_seen_at: date(at - 31 * 86_400_000) },
      { id: "new", label: "New", connected: true, last_seen_at: date(at) }],
    devices: [{ account_device_key: device, connected: true, route: "relay" }] };
}

it("polls only visible On PCs on their sessions and dims their last answer without counting cached devices", async () => {
  const page = openPage(), before = getTransport(), paths: string[] = [];
  const pending = Promise.withResolvers<Response>();
  let reply: () => Promise<Response> = async () => Response.json(answer());
  let view: ReturnType<typeof usePcLinks> | undefined;
  function Probe({ shown, on }: { shown: boolean; on: boolean }) {
    view = usePcLinks(shown, [{ server_id: pc, machineId: windowPcId(pc), word: on ? "on" : "off" },
      { server_id: other, machineId: windowPcId(other), word: "off" }], self);
    return null;
  }
  const show = (shown: boolean, on: boolean) => page.render(createElement(Probe, { shown, on }));
  setTransport({ ...before, fetch: async path => { paths.push(String(path)); return reply(); } });
  jest.useFakeTimers();
  try {
    await show(false, true);
    expect(paths).toEqual([]);
    await show(true, true);
    expect(paths).toEqual([`/api/machines/${windowPcId(pc)}/pc-links`]);
    expect(view?.byPc.get(pc)?.browsers.map(b => [b.connected, b.folded])).toEqual([[false, true], [true, false]]);
    expect(view?.connectedDevices).toEqual(new Set([self, device]));
    expect(JSON.parse(page.window.localStorage.getItem(key) ?? "null")).toMatchObject({ v: 1 });
    reply = () => pending.promise;
    await act(async () => jest.advanceTimersByTime(60_000));
    expect(paths).toHaveLength(2);
    await show(true, false);
    await act(async () => pending.resolve(Response.json(answer())));
    expect(view?.byPc.get(pc)).toMatchObject({ dimmed: true, lastChecked: expect.stringContaining("Last checked"),
      links: [{ connected: false }], browsers: [{ connected: false }, { connected: false }] });
    expect(view?.connectedDevices).toEqual(new Set([self]));
    await act(async () => jest.advanceTimersByTime(120_000));
    expect(paths).toHaveLength(2);
  } finally { jest.useRealTimers(); setTransport(before); await page.close(); }
});

it("displays and caches only the known fields of a newer v1 answer", async () => {
  const page = openPage(), before = getTransport(), known = answer();
  const newer = { ...known, revision: 2, links: known.links.map(l => ({ ...l, failed_tries: 2 })),
    browsers: known.browsers.map(b => ({ ...b, agent: "new detail" })), devices: known.devices.map(d => ({ ...d, via: "new detail" })) };
  setTransport({ ...before, fetch: async () => Response.json(newer) });
  let view: ReturnType<typeof usePcLinks> | undefined;
  function Probe() {
    view = usePcLinks(true, [{ server_id: pc, machineId: "local", word: "on" }], self);
    return null;
  }
  try {
    await page.render(createElement(Probe));
    expect(view?.byPc.get(pc)?.links).toEqual(known.links.map(l => ({ ...l, connected: true })));
    expect(JSON.parse(page.window.localStorage.getItem(key) ?? "null")).toEqual(known);
  } finally { setTransport(before); await page.close(); }
});

it("drops a week-old answer and forgets a 404 without reading the roster", async () => {
  const page = openPage(), before = getTransport(), paths: string[] = [];
  let view: ReturnType<typeof usePcLinks> | undefined;
  function Probe({ on }: { on: boolean }) {
    view = usePcLinks(true, [{ server_id: pc, machineId: "local", word: on ? "on" : "off" }], self);
    return null;
  }
  const kept = page.window.localStorage;
  setTransport({ ...before, fetch: async path => { paths.push(String(path)); return new Response(null, { status: 404 }); } });
  try {
    kept.setItem(key, JSON.stringify(answer(Date.now() - 7 * 86_400_000)));
    await page.render(createElement(Probe, { on: false }));
    expect(view?.byPc.has(pc)).toBe(false);
    expect(kept.getItem(key)).toBeNull();
    kept.setItem(key, JSON.stringify(answer()));
    await page.render(createElement(Probe, { on: false }));
    expect(view?.byPc.get(pc)?.dimmed).toBe(true);
    await page.render(createElement(Probe, { on: true }));
    expect([paths, kept.getItem(key), view?.byPc.has(pc)]).toEqual([["/api/pc-links"], null, false]);
  } finally { setTransport(before); await page.close(); }
});

it("a five-second deadline drops only the silent PC from live presence, even if its body finishes late", async () => {
  const page = openPage(), before = getTransport();
  const late = Promise.withResolvers<Response>(), deadline = new AbortController();
  const sibling = pcLinksDeviceKey("sibling device");
  let silent = false, view: ReturnType<typeof usePcLinks> | undefined;
  function Probe() {
    view = usePcLinks(true, [pc, other].map(id => ({ server_id: id, word: "on", machineId: windowPcId(id) })), self);
    return null;
  }
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const scope = spyOn(AbortSignal, "timeout").mockImplementation(ms => silent && ms === 5000 ? deadline.signal : timeout(ms));
  setTransport({ ...before, fetch: async path => String(path).includes(other)
    ? Response.json({ ...answer(), devices: [{ account_device_key: sibling, connected: true }] })
    : silent ? late.promise : Response.json(answer()) });
  jest.useFakeTimers();
  try {
    await page.render(createElement(Probe));
    expect(view?.connectedDevices).toEqual(new Set([self, device, sibling]));
    silent = true;
    await act(async () => jest.advanceTimersByTime(60_000));
    await act(async () => deadline.abort());
    expect(view?.byPc.get(pc)?.dimmed).toBe(true);
    expect(view?.connectedDevices).toEqual(new Set([self, sibling]));
    await act(async () => late.resolve(Response.json(answer())));
    expect(view?.connectedDevices).toEqual(new Set([self, sibling]));
  } finally { scope.mockRestore(); jest.useRealTimers(); setTransport(before); await page.close(); }
});
