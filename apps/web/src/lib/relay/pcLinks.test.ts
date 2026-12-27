import { expect, it, jest, spyOn } from "bun:test";
import { act, createElement } from "react";
import { pcLinksDeviceKey, type PcLinks } from "../../../../../packages/protocol/pc-links.ts";
import { otherPcId } from "./otherPcs.ts";
import { openPage } from "../page.fixture.ts";
import { getTransport, setTransport } from "../../../../../next/bridge/lib/transport.ts";
import { usePcLinks } from "./pcLinks.ts";
import { pcLinksAnswer, pcLinksRead } from "./pcLinksCache.ts";
import { useReachedPcs } from "./pcLinksReach.ts";

const pc = "a".repeat(32), other = "b".repeat(32), key = `ovis:pc-links:${pc}`;
const device = pcLinksDeviceKey("other device"), day = "2026-12-08";
function answer(at = Date.now()): PcLinks {
  const date = (ms: number) => new Date(ms).toISOString();
  return { v: 1, checked_at: date(at), links: [{ id: "work", kind: "address", name: "Work", state: "connected" }],
    browsers: [{ id: "old", label: "Old", connected: false, last_seen_at: date(at - 31 * 86_400_000) },
      { id: "new", label: "New", connected: true, last_seen_at: date(at) }],
    devices: [{ account_device_key: device, connected: true, route: "relay", last_used_day: day }] };
}

it("polls only visible On PCs on their sessions and keeps the days of their last answer", async () => {
  const page = openPage(), before = getTransport(), paths: string[] = [];
  const pending = Promise.withResolvers<Response>();
  let reply: () => Promise<Response> = async () => Response.json(answer());
  let view: ReturnType<typeof usePcLinks> | undefined;
  function Probe({ shown, on }: { shown: boolean; on: boolean }) {
    view = usePcLinks(shown, [{ server_id: pc, machineId: otherPcId(pc), word: on ? "on" : "off" },
      { server_id: other, machineId: otherPcId(other), word: "off" }]);
    return null;
  }
  const show = (shown: boolean, on: boolean) => page.render(createElement(Probe, { shown, on }));
  setTransport({ ...before, fetch: async path => { paths.push(String(path)); return reply(); } });
  jest.useFakeTimers();
  try {
    await show(false, true);
    expect(paths).toEqual([]);
    await show(true, true);
    expect(paths).toEqual([`/api/machines/${otherPcId(pc)}/pc-links`]);
    expect(view?.deviceDays).toEqual(new Map([[device, day]]));
    expect(JSON.parse(page.window.localStorage.getItem(key) ?? "null")).toMatchObject({ v: 1 });
    reply = () => pending.promise;
    await act(async () => jest.advanceTimersByTime(60_000));
    expect(paths).toHaveLength(2);
    await show(true, false);
    await act(async () => pending.resolve(Response.json(answer())));
    expect(view?.deviceDays).toEqual(new Map([[device, day]]));
    await act(async () => jest.advanceTimersByTime(120_000));
    expect(paths).toHaveLength(2);
  } finally { jest.useRealTimers(); setTransport(before); await page.close(); }
});

it("caches only the known fields of a newer v1 answer", async () => {
  const page = openPage(), before = getTransport(), known = answer();
  const newer = { ...known, revision: 2, links: known.links.map(l => ({ ...l, failed_tries: 2 })),
    browsers: known.browsers.map(b => ({ ...b, agent: "new detail" })), devices: known.devices.map(d => ({ ...d, via: "new detail" })) };
  setTransport({ ...before, fetch: async () => Response.json(newer) });
  function Probe() {
    usePcLinks(true, [{ server_id: pc, machineId: "local", word: "on" }]);
    return null;
  }
  try {
    await page.render(createElement(Probe));
    expect(JSON.parse(page.window.localStorage.getItem(key) ?? "null")).toEqual(known);
  } finally { setTransport(before); await page.close(); }
});

it("reads a newer PC's unknown word as not known, keeping the rest of its answer", () => {
  const known = answer();
  const newer = { ...known, links: [{ id: "odd", kind: "tunnel", name: "Odd", state: "sleeping", error_kind: "quantum" }, ...known.links],
    devices: [{ ...known.devices[0]!, route: "carrier-pigeon" }] };
  expect(pcLinksAnswer(newer)).toEqual({ ...known, links: [{ id: "odd", kind: null, name: "Odd", state: null }, ...known.links],
    devices: [{ account_device_key: device, connected: true, last_used_day: day }] });
  // what is not a v1 answer at all is still nothing
  expect(pcLinksAnswer({ ...known, links: [{ id: 1, kind: "address", name: "Odd", state: "connected" }] })).toBeNull();
});

it("reads a PC an older Ovis reaches by a way this one does not know as up", () => {
  const lab = "e".repeat(32);
  const parsed = pcLinksAnswer({ ...answer(), links: [{ id: "lab", kind: "ssh", name: "Lab", state: "connected", server_id: lab }] });
  expect([...pcLinksRead([{ id: pc, answer: parsed!, live: true }]).reached]).toEqual([lab]);
});

it("keeps a newer PC's unknown wait on a person out of its answer and its cache, reading that link as not known", () => {
  const known = answer();
  const parsed = pcLinksAnswer({ ...known, links: [{ ...known.links[0]!, state: "reconnecting", action_required: "approve_on_watch" }] });
  expect(parsed?.links).toEqual([{ id: "work", kind: "address", name: "Work", state: null }]);
});

it("keeps one read and one parse of a PC's kept answer while nothing changes, and the same result object", async () => {
  const page = openPage(), before = getTransport();
  setTransport({ ...before, fetch: async () => new Response(null, { status: 503 }) });
  page.window.localStorage.setItem(key, JSON.stringify(answer()));
  const reads = spyOn(page.window.localStorage, "getItem");
  const views: ReturnType<typeof usePcLinks>[] = [];
  const targets = [{ server_id: pc, machineId: "local", word: "off" as const }];
  function Probe({ tick }: { tick: number }) {
    views.push(usePcLinks(true, targets));
    return createElement("i", null, tick);
  }
  try {
    const keptReads = () => reads.mock.calls.filter(([name]) => name === key).length;
    await page.render(createElement(Probe, { tick: 1 }));
    const first = keptReads();
    for (const tick of [2, 3, 4]) await page.render(createElement(Probe, { tick }));
    expect(views.at(-1)?.deviceDays.get(device)).toBe(day);
    expect(new Set(views.slice(-3)).size).toBe(1);
    expect(keptReads()).toBe(first);
  } finally { reads.mockRestore(); setTransport(before); await page.close(); }
});

it("marks a PC reached only from a live answer of an On PC, never a kept or timed-out one", async () => {
  const page = openPage(), before = getTransport();
  const reachedId = "c".repeat(32), late = Promise.withResolvers<Response>(), deadline = new AbortController();
  const linked = { ...answer(), links: [{ id: "to-c", kind: "address" as const, name: "C", state: "connected" as const, server_id: reachedId }] };
  let silent = false, linkState: "connected" | "reconnecting" = "connected", reached: ReadonlySet<string> = new Set();
  function Probe({ on }: { on: boolean }) {
    usePcLinks(true, [{ server_id: pc, machineId: otherPcId(pc), word: on ? "on" : "off" }]);
    reached = useReachedPcs();
    return null;
  }
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const scope = spyOn(AbortSignal, "timeout").mockImplementation(ms => silent && ms === 5000 ? deadline.signal : timeout(ms));
  setTransport({ ...before, fetch: async () => silent ? late.promise : Response.json({ ...linked, links: linked.links.map(l => ({ ...l, state: linkState })) }) });
  page.window.localStorage.setItem(key, JSON.stringify(linked));
  jest.useFakeTimers();
  try {
    await page.render(createElement(Probe, { on: false }));
    expect([...reached]).toEqual([]);
    await page.render(createElement(Probe, { on: true }));
    expect([...reached]).toEqual([reachedId]);
    // the PC it reached stopped: its next answer holds that link no more, and nothing else keeps it reached
    linkState = "reconnecting";
    await act(async () => jest.advanceTimersByTime(60_000));
    expect([...reached]).toEqual([]);
    linkState = "connected";
    await act(async () => jest.advanceTimersByTime(60_000));
    expect([...reached]).toEqual([reachedId]);
    silent = true;
    await act(async () => jest.advanceTimersByTime(60_000));
    await act(async () => deadline.abort());
    expect([...reached]).toEqual([]);
  } finally { scope.mockRestore(); jest.useRealTimers(); setTransport(before); await page.close(); }
});

it("drops a week-old answer and forgets a 404 without reading the roster", async () => {
  const page = openPage(), before = getTransport(), paths: string[] = [];
  let view: ReturnType<typeof usePcLinks> | undefined;
  function Probe({ on }: { on: boolean }) {
    view = usePcLinks(true, [{ server_id: pc, machineId: "local", word: on ? "on" : "off" }]);
    return null;
  }
  const kept = page.window.localStorage;
  setTransport({ ...before, fetch: async path => { paths.push(String(path)); return new Response(null, { status: 404 }); } });
  try {
    kept.setItem(key, JSON.stringify(answer(Date.now() - 7 * 86_400_000)));
    await page.render(createElement(Probe, { on: false }));
    expect(view?.deviceDays.has(device)).toBe(false);
    expect(kept.getItem(key)).toBeNull();
    kept.setItem(key, JSON.stringify(answer()));
    // the kept answer is read once per mount, not on every render: the probe is mounted anew to read it
    await page.render(createElement(Probe, { on: false, key: "again" }));
    expect(view?.deviceDays.has(device)).toBe(true);
    await page.render(createElement(Probe, { on: true, key: "again" }));
    expect([paths, kept.getItem(key), view?.deviceDays.has(device)]).toEqual([["/api/pc-links"], null, false]);
  } finally { setTransport(before); await page.close(); }
});

it("a five-second deadline drops only what the silent PC reaches, even if its body finishes late", async () => {
  const page = openPage(), before = getTransport();
  const late = Promise.withResolvers<Response>(), deadline = new AbortController();
  const reachedId = "c".repeat(32), siblingId = "d".repeat(32);
  const reaches = (server_id: string): PcLinks => ({ ...answer(), links: [{ id: "link", kind: "address", name: "Link", state: "connected", server_id }] });
  let silent = false, reached: ReadonlySet<string> = new Set();
  function Probe() {
    usePcLinks(true, [pc, other].map(id => ({ server_id: id, word: "on", machineId: otherPcId(id) })));
    reached = useReachedPcs();
    return null;
  }
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const scope = spyOn(AbortSignal, "timeout").mockImplementation(ms => silent && ms === 5000 ? deadline.signal : timeout(ms));
  setTransport({ ...before, fetch: async path => String(path).includes(other)
    ? Response.json(reaches(siblingId))
    : silent ? late.promise : Response.json(reaches(reachedId)) });
  jest.useFakeTimers();
  try {
    await page.render(createElement(Probe));
    expect([...reached].sort()).toEqual([reachedId, siblingId]);
    silent = true;
    await act(async () => jest.advanceTimersByTime(60_000));
    await act(async () => deadline.abort());
    expect([...reached]).toEqual([siblingId]);
    await act(async () => late.resolve(Response.json(reaches(reachedId))));
    expect([...reached]).toEqual([siblingId]);
  } finally { scope.mockRestore(); jest.useRealTimers(); setTransport(before); await page.close(); }
});
