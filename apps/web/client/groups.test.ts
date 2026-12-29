import { afterAll, beforeEach, expect, it, spyOn } from "bun:test";
import { preferencesConflict } from "../../../packages/wire/preferences.ts";
import type { Entity, Pane } from "../../../packages/wire/v1.ts";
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
const { foldedGroups, groupNameOf, groupsIn, groupsNow, keyIn, NOT_REGROUPED, REGROUPED, unread } = await import("./groups.ts"), { add, assign, goneIn, groupIn, keepGroup, move, rename } = await import("./group-edit.ts"), { all, said, UNSAID } = await import("./settings.ts");
await (await import("./words.ts")).learn();
afterAll(() => { for (const key of Object.keys(given)) if (key in before) Object.assign(globalThis, { [key]: before[key] }); else Reflect.deleteProperty(globalThis, key); });

/** What the PC keeps, and what others do between a reading here and the change made from it. */
const pc = { revision: 1, settings: {} as Record<string, unknown>, puts: 0, meanwhile: [] as (() => void)[], late: [] as (() => void)[] };
const fetched = spyOn(globalThis, "fetch");
beforeEach(() => {
  store.clear();
  fetched.mockClear();
  for (const key of Object.keys(all)) delete all[key];
  said.byPc = UNSAID;
  Object.assign(pc, { revision: 1, settings: { agentNamedGroups: true, agentGroupNames: ["Agents", "Tasks"], agentGroupOf: { "local:w1:p1": "Tasks", "mini:w1:p1": "Agents" } }, puts: 0, meanwhile: [], late: [] });
  fetched.mockImplementation((async (_url: string, init?: RequestInit) => {
    if (init?.method !== "PUT") return Response.json({ revision: pc.revision, settings: pc.settings });
    pc.meanwhile.shift()?.();
    const { settings, expected_revision } = JSON.parse(init.body as string) as { settings: Record<string, unknown>; expected_revision: number };
    if (expected_revision !== pc.revision) return Response.json(preferencesConflict({ revision: pc.revision, settings: pc.settings }), { status: 409 });
    pc.puts++; pc.revision++;
    Object.assign(pc.settings, settings);
    const answer = Response.json({ revision: pc.revision, settings: pc.settings });
    pc.late.shift()?.();
    return answer;
  }) as unknown as typeof fetch);
});
afterAll(() => fetched.mockRestore());
/** Somebody else changes something there. */
const change = (settings: Record<string, unknown>) => (): void => { pc.revision++; Object.assign(pc.settings, settings); };

const pane = (id: string, more: Partial<Pane> = {}): Pane => ({ kind: "pane", id, agent: { id: "claude", name: "Claude Code" }, status: "idle", title: id, folder: "/", ...more });
const view = (address: string, ...panes: Pane[]): PcView => ({ address, id: address === "" ? null : address.slice(4), name: "", connection: "live", watch: false, entities: new Map<string, Entity>([["pc", { kind: "pc", name: "", runtime: "herdr", version: "1", problem: null, workspaces: [] }], ...panes.map((one) => [`pane:${one.id}`, one] as const)]) }) as unknown as PcView;

it("has an agent in its own group, by the key today's Ovis has for it, else in that of the one that started it", () => {
  const desk = view("", pane("w1:p1"), pane("w1:p2", { parent: "w1:p1" }), pane("w1:p3", { parent: "w1:p2", own: "w7:p1" }), pane("w1:p4", { parent: "w1:p5" }), pane("w1:p5", { parent: "w1:p4" })), mini = view("/pc/mini", pane("w1:p1"));
  const groups = groupsIn({ agentGroupNames: ["Agents", "Tasks", 7], agentGroupOf: { "local:w1:p1": "Tasks", "mini:w1:p1": "Agents", "local:w1:p5": "Gone", "local:w1:p2": 7 } });
  const of = (on: PcView, id: string): string | null => groupNameOf(groups, on, on.entities.get(`pane:${id}`) as Pane);
  expect(groups.names).toEqual(["Agents", "Tasks"]);
  expect([of(desk, "w1:p1"), of(desk, "w1:p2"), of(desk, "w1:p3"), of(mini, "w1:p1")]).toEqual(["Tasks", "Tasks", "Tasks", "Agents"]);
  // a group that is no more leaves its agents, and two that name each other are asked once
  expect([of(desk, "w1:p4"), of(desk, "w1:p5")]).toEqual([null, null]);
  expect(groupNameOf({ ...groups, of: { "local:w7:p1": "Agents" } }, desk, desk.entities.get("pane:w1:p3") as Pane)).toBe("Agents");
  expect([keyIn("", "w1:p1"), keyIn("/pc/mini", "w1:p1"), keyIn(`/pc/${"a1".repeat(16)}`, "w1:p1")]).toEqual(["local:w1:p1", "mini:w1:p1", `shell-pc-${"a1".repeat(16)}:w1:p1`]);
});

it("puts an agent into a group beside what another device did there meanwhile, and takes along what is gone", async () => {
  const desk = view("", pane("w1:p1"), pane("w2:p1")), told: unknown[] = [];
  addEventListener(REGROUPED, (event) => told.push((event as CustomEvent).detail));
  all["agentGroupOf"] = { "local:w1:p1": "Tasks", "mini:w1:p1": "Agents", "local:w9:p9": "Tasks" };
  Object.assign(pc.settings, { agentGroupOf: all["agentGroupOf"] });
  pc.meanwhile = [change({ agentGroupOf: { "local:w1:p1": "Agents", "mini:w1:p1": "Agents", "local:w9:p9": "Tasks", "local:w3:p1": "Tasks" } })];
  expect(await assign(goneIn([desk]), desk, desk, { id: "w2:p1" }, "Tasks")).toBe(true);
  // of a PC that is not listed here nothing is said, nor of a pane this page has not heard of yet
  expect(pc.settings["agentGroupOf"]).toEqual({ "local:w1:p1": "Agents", "mini:w1:p1": "Agents", "local:w3:p1": "Tasks", "local:w2:p1": "Tasks" });
  expect(groupsNow()).toEqual({ names: ["Agents", "Tasks"], of: pc.settings["agentGroupOf"] as Record<string, string> });
  expect(await assign(goneIn([desk]), desk, desk, { id: "w2:p1" }, null)).toBe(true);
  expect(pc.settings["agentGroupOf"]).not.toHaveProperty("local:w2:p1");
  // what is so already is not written again
  const { puts } = pc;
  await assign(goneIn([desk]), desk, desk, { id: "w2:p1" }, null);
  await assign(goneIn([desk]), desk, desk, { id: "w1:p1" }, "Agents");
  expect(pc.puts).toBe(puts);
  expect(told).toEqual(["Tasks", null, null, "Agents"]);
});

it("keeps the group of an agent that came after somebody looked who is gone", async () => {
  const desk = view("", pane("w1:p1"));
  all["agentGroupOf"] = { "local:w1:p1": "Tasks", "local:w9:p9": "Tasks" };
  const gone = goneIn([desk]);
  expect(gone).toEqual(["local:w9:p9"]);
  // a request goes on for a while, in which another device begins something
  Object.assign(all, { agentGroupOf: { "local:w1:p1": "Tasks", "local:w9:p9": "Tasks", "local:w2:p1": "Agents" } });
  Object.assign(pc.settings, { agentGroupOf: all["agentGroupOf"] });
  await assign(gone, desk, desk, { id: "w3:p1" }, "Tasks");
  expect(pc.settings["agentGroupOf"]).toEqual({ "local:w1:p1": "Tasks", "local:w2:p1": "Agents", "local:w3:p1": "Tasks" });
});

it("renames, orders, adds and removes a group from what the PC has now, and its agents stay or are in none", async () => {
  const desk = view("");
  store.set("ovis:agent-group-folds", JSON.stringify(["Tasks", ""]));
  keepGroup("", "/home/me/shop/", "Tasks");
  // somebody put another agent into it at the same moment
  pc.meanwhile = [change({ agentGroupOf: { "local:w1:p1": "Tasks", "local:w1:p2": "Tasks", "mini:w1:p1": "Agents" } })];
  expect(await rename(desk, "Tasks", "Work")).toBeNull();
  expect(pc.settings).toMatchObject({ agentGroupNames: ["Agents", "Work"], agentGroupOf: { "local:w1:p1": "Work", "local:w1:p2": "Work", "mini:w1:p1": "Agents" } });
  expect([foldedGroups(), groupIn("", "/home/me/shop", ["Work"]), store.get("ovis:agent-group-by-folder")]).toEqual([["Work", ""], "Work", JSON.stringify({ "local\n/home/me/shop": "Work" })]);
  expect(await rename(desk, "Work", "Agents")).toBe("Not done.");
  // another device was first with the same
  expect(await rename(desk, "Tasks", "Work")).toBeNull();
  expect([pc.settings["agentGroupNames"], foldedGroups()]).toEqual([["Agents", "Work"], ["Work", ""]]);
  await add(desk, "Replies");
  await add(desk, "Replies");
  await move(desk, "Replies", -1);
  expect(pc.settings["agentGroupNames"]).toEqual(["Agents", "Replies", "Work"]);
  await move(desk, "Agents", -1);
  await move(desk, "Work", 1);
  expect(pc.settings["agentGroupNames"]).toEqual(["Agents", "Replies", "Work"]);
  await rename(desk, "Work", null);
  expect(pc.settings).toMatchObject({ agentGroupNames: ["Agents", "Replies"], agentGroupOf: { "mini:w1:p1": "Agents" } });
  expect([foldedGroups(), groupIn("", "/home/me/shop", ["Work"])]).toEqual([[""], null]);
  expect([await rename(desk, "Work", null), await move(desk, "Work", 1)]).toEqual([null, "Not done."]);
  for (let i = 0; i < 10; i++) expect(await add(desk, `G${i}`)).toBeNull();
  expect(await add(desk, "One more")).toBe("Not done.");
  expect(pc.settings["agentGroupNames"]).toHaveLength(12);
});

it("stays with what the PC told after it had made a change, though the answer to that comes later", async () => {
  const desk = view(""), { take } = await import("./taken.ts"), tells = (): void => take({ ...pc.settings }), names = (): unknown => all["agentGroupNames"];
  tells();
  // another device adds one at once
  pc.late = [() => { tells(); change({ agentGroupNames: ["Agents", "Work", "Answers"] })(); tells(); }];
  expect(await rename(desk, "Tasks", "Work")).toBeNull();
  expect(names()).toEqual(["Agents", "Work", "Answers"]);
  // or takes back what was done here
  pc.late = [() => { tells(); change({ agentGroupNames: ["Agents", "Work", "Answers"] })(); tells(); }];
  expect(await add(desk, "More")).toBeNull();
  expect(names()).toEqual(["Agents", "Work", "Answers"]);
  // what it tells late, of before the change, does not count
  const before = { ...pc.settings };
  pc.late = [() => take(before)];
  expect(await add(desk, "More")).toBeNull();
  expect(names()).toEqual(["Agents", "Work", "Answers", "More"]);
});

it("changes nothing for a device that may only watch, and says why something was not done", async () => {
  const desk = view("", pane("w1:p1")), said: unknown[] = [];
  addEventListener(NOT_REGROUPED, () => said.push(unread.why));
  expect(await rename({ ...desk, watch: true }, "Tasks", null)).toBe("This device can only watch.");
  expect(fetched).not.toHaveBeenCalled();
  fetched.mockImplementation((async () => Response.json({ error: { code: "read_only", message: "This device can only watch" } }, { status: 403 })) as unknown as typeof fetch);
  expect(await assign(goneIn([desk]), desk, desk, { id: "w1:p1" }, "Agents")).toBe(false);
  fetched.mockImplementation((async () => { throw new Error("gone"); }) as unknown as typeof fetch);
  expect(await assign(goneIn([desk]), desk, desk, { id: "w1:p1" }, null)).toBe(false);
  expect(said).toEqual(["Agents: Not done. This device can only watch", "No answer from the PC. It may have been done all the same."]);
  expect(pc.puts).toBe(0);
});

it("says so where there is no such group any more, or no room for one more agent", async () => {
  const desk = view("", pane("w1:p1"), pane("w2:p1"));
  expect(await assign([], desk, desk, { id: "w2:p1" }, "No such group")).toBe(false);
  expect(unread.why).toBe("No such group: Not done.");
  pc.settings["agentGroupOf"] = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`mini:w${i}:p1`, "Agents"]));
  expect(await assign([], desk, desk, { id: "w2:p1" }, "Tasks")).toBe(false);
  expect(await assign([], desk, desk, { id: "w2:p1" }, null)).toBe(true);
  expect(pc.puts).toBe(0);
});
