import { expect, it, jest, spyOn } from "bun:test";
import { act, createElement } from "react";
import { pcLinksDeviceKey, type PcLinks } from "../../../../../packages/protocol/pc-links.ts";
import { otherPcId } from "./otherPcs.ts";
import { openPage } from "../page.fixture.ts";
import { getTransport, setTransport } from "../transport.ts";
import { usePcLinks } from "./pcLinks.ts";
import { pcLinksAnswer } from "./pcLinksCache.ts";
import { useReachedPcs } from "./pcLinksReach.ts";
import { pcLinks } from "../../../../../packages/protocol/pc-links.ts";
import type { Machine } from "../../../../../packages/protocol/machines.ts";
import { pcRow } from "./pcRow.ts";
import { linkSession, pcSession } from "./pcSession.ts";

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
    view = usePcLinks(shown, [{ server_id: pc, machineId: otherPcId(pc), word: on ? "on" : "off" },
      { server_id: other, machineId: otherPcId(other), word: "off" }], self);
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

it("reads a newer PC's unknown word as not known, keeping the rest of its answer", () => {
  const known = answer();
  const newer = { ...known, links: [{ id: "odd", kind: "tunnel", name: "Odd", state: "sleeping", error_kind: "quantum" }, ...known.links],
    devices: [{ ...known.devices[0]!, route: "carrier-pigeon" }] };
  expect(pcLinksAnswer(newer)).toEqual({ ...known, links: [{ id: "odd", kind: null, name: "Odd", state: null }, ...known.links],
    devices: [{ account_device_key: device, connected: true }] });
  // what is not a v1 answer at all is still nothing
  expect(pcLinksAnswer({ ...known, links: [{ id: 1, kind: "ssh", name: "Odd", state: "connected" }] })).toBeNull();
});

it("keeps a newer PC's unknown wait on a person out of its answer and its cache, reading that link as not known", () => {
  const known = answer();
  const parsed = pcLinksAnswer({ ...known, links: [{ ...known.links[0]!, state: "reconnecting", action_required: "approve_on_watch" }] });
  expect(parsed?.links).toEqual([{ id: "work", kind: "ssh", name: "Work", state: null }]);
  expect(pcLinksAnswer({ ...known, links: [{ ...known.links[0]!, action_required: "update_bridge" }] })?.links[0]?.action_required).toBe("update_bridge");
});

it("words a PC's SSH link on another device exactly as that PC's own sidebar words it", () => {
  const refused = "ssh: connect to host nas.lan port 22: Connection refused";
  const base: Machine = { id: "nas", kind: "ssh", name: "Nas", enabled: true, state: "reconnecting", error: refused, snapshot: null, target: { destination: "me@nas.lan" } };
  const machines: Machine[] = [base, { ...base, id: "off", enabled: false }, { ...base, id: "updating", updating: { job_id: "j", step: "upload", progress: null } },
    { ...base, id: "profile", herdr_profile_id: "p1" }, { ...base, id: "forward", error: "SSH port forward timed out", failing_ms: 2_000 },
    { ...base, id: "forward-long", error: "SSH port forward timed out", failing_ms: 12_000 }, { ...base, id: "auth", error: "Too many authentication failures" },
    { ...base, id: "update", action_required: "update_bridge", state: "connected", error: null },
    { ...base, id: "approve", action_required: "tailscale_check", error: null }, { ...base, id: "left", enabled: false, state: "disconnected", action_required: "tailscale_check", error: null }];
  const sidebar = machines.map(m => [m.id, pcRow({ session: pcSession(m) }).word]);
  const seen = pcLinksAnswer(JSON.parse(JSON.stringify(pcLinks(machines, []))))!.links
    .map(link => [link.id, link.state === null ? "unknown" : pcRow({ session: linkSession({ ...link, state: link.state }) }).word]);
  expect(seen).toEqual(sidebar);
});

it("keeps one read and one parse of a PC's kept answer while nothing changes, and the same result object", async () => {
  const page = openPage(), before = getTransport();
  setTransport({ ...before, fetch: async () => new Response(null, { status: 503 }) });
  page.window.localStorage.setItem(key, JSON.stringify(answer()));
  const reads = spyOn(page.window.localStorage, "getItem");
  const views: ReturnType<typeof usePcLinks>[] = [];
  const targets = [{ server_id: pc, machineId: "local", word: "off" as const }];
  function Probe({ tick }: { tick: number }) {
    views.push(usePcLinks(true, targets, self));
    return createElement("i", null, tick);
  }
  try {
    const keptReads = () => reads.mock.calls.filter(([name]) => name === key).length;
    await page.render(createElement(Probe, { tick: 1 }));
    const first = keptReads();
    for (const tick of [2, 3, 4]) await page.render(createElement(Probe, { tick }));
    expect(views.at(-1)?.byPc.get(pc)?.dimmed).toBe(true);
    expect(new Set(views.slice(-3)).size).toBe(1);
    expect(keptReads()).toBe(first);
  } finally { reads.mockRestore(); setTransport(before); await page.close(); }
});

it("marks a PC reached only from a live answer of an On PC, never a kept or timed-out one", async () => {
  const page = openPage(), before = getTransport();
  const reachedId = "c".repeat(32), late = Promise.withResolvers<Response>(), deadline = new AbortController();
  const linked = { ...answer(), links: [{ id: "to-c", kind: "ssh" as const, name: "C", state: "connected" as const, server_id: reachedId }] };
  let silent = false, linkState: "connected" | "reconnecting" = "connected", reached: ReadonlySet<string> = new Set();
  function Probe({ on }: { on: boolean }) {
    usePcLinks(true, [{ server_id: pc, machineId: otherPcId(pc), word: on ? "on" : "off" }], self);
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
    // the kept answer is read once per drawing of the map, not on every render: the map is drawn anew to read it
    await page.render(createElement(Probe, { on: false, key: "again" }));
    expect(view?.byPc.get(pc)?.dimmed).toBe(true);
    await page.render(createElement(Probe, { on: true, key: "again" }));
    expect([paths, kept.getItem(key), view?.byPc.has(pc)]).toEqual([["/api/pc-links"], null, false]);
  } finally { setTransport(before); await page.close(); }
});

it("a five-second deadline drops only the silent PC from live presence, even if its body finishes late", async () => {
  const page = openPage(), before = getTransport();
  const late = Promise.withResolvers<Response>(), deadline = new AbortController();
  const sibling = pcLinksDeviceKey("sibling device");
  let silent = false, view: ReturnType<typeof usePcLinks> | undefined;
  function Probe() {
    view = usePcLinks(true, [pc, other].map(id => ({ server_id: id, word: "on", machineId: otherPcId(id) })), self);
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
