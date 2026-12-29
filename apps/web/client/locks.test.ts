import { afterAll, beforeEach, expect, it, spyOn } from "bun:test";
import type { Entity, Pane, Pc } from "../../../packages/wire/v1.ts";
import type { PcView } from "./pc.ts";

const store = new Map<string, string>(), before = { ...globalThis } as Record<string, unknown>, events = new EventTarget();
const given = {
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value), removeItem: (key: string) => void store.delete(key) },
  CSS: { supports: () => true }, navigator: { language: "en-US", userAgent: "Bun", platform: "Linux x86_64", maxTouchPoints: 0 }, location: { href: "http://127.0.0.1/next/", pathname: "/next/", hash: "", search: "", origin: "http://127.0.0.1", protocol: "http:" },
  document: { documentElement: { dataset: {}, style: { setProperty() {}, removeProperty() {} } }, body: {}, querySelector: () => null, addEventListener() {} }, getComputedStyle: () => ({ fontFamily: "", getPropertyValue: () => "" }), window: globalThis,
  addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events), dispatchEvent: events.dispatchEvent.bind(events),
};
Object.assign(globalThis, given);
const { followLocks, isLocked, lock } = await import("./locks.ts");
await (await import("./words.ts")).learn();
afterAll(() => { for (const key of Object.keys(given)) if (key in before) Object.assign(globalThis, { [key]: before[key] }); else Reflect.deleteProperty(globalThis, key); });

/** What went to the PC: its settings, or the lock that it keeps itself. */
const asked: string[] = [], fetched = spyOn(globalThis, "fetch");
beforeEach(() => {
  asked.length = 0;
  fetched.mockImplementation((async (url: string, init?: RequestInit) => {
    asked.push(`${init?.method ?? "GET"} ${url}${url === "/v1/lock" ? ` ${init!.body as string}` : ""}`);
    return Response.json({ revision: 1, settings: { agentLocks: true, lockedAgents: ["local:p1"] } });
  }) as unknown as typeof fetch);
});
afterAll(() => fetched.mockRestore());

const pane: Pane = { kind: "pane", id: "p1", agent: { id: "claude", name: "Claude" }, status: "idle", title: "p1", folder: "/" };
const view = (pc: Partial<Pc>, own: Partial<Pane> = {}): PcView => ({ address: "", id: null, name: "", connection: "live", brief: false, watch: false, seen: 1, entities: new Map<string, Entity>([
  ["pc", { kind: "pc", name: "", runtime: "herdr", version: "1", problem: null, workspaces: [], ...pc }], ["pane:p1", { ...pane, ...own }],
]) });
/** An older one tells a lock with the pin, and keeps it with the settings. */
const older = view({ pins: [{ kind: "pane", id: "p1", locked: true }] }), newer = view({ locks: true }, { locked: true });

it("lets go of a lock where the PC keeps it: an older one with its settings", async () => {
  followLocks([older]);
  expect(isLocked(older, pane)).toBe(true);
  expect(await lock(older, pane, false)).toBeNull();
  expect(asked).toEqual(["GET /api/preferences", "PUT /api/preferences"]);
});

it("lets go of it by the lock of its own where the PC was updated in that very moment", async () => {
  followLocks([older]);
  const done = lock(older, pane, false);
  followLocks([newer]);
  expect(await done).toBeNull();
  expect(asked).toEqual(['POST /v1/lock {"pane":"p1","on":false}']);
});

it("lets go of nothing that was locked again before it came to that", async () => {
  followLocks([older]);
  const first = lock(older, pane, false);
  followLocks([newer]);
  const second = lock(newer, pane, true);
  expect(await Promise.all([first, second])).toEqual([null, null]);
  expect(asked).toEqual(['POST /v1/lock {"pane":"p1","on":true}']);
});
