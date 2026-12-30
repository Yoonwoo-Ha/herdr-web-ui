import { afterEach, beforeEach, expect, it } from "bun:test";
import type { Agents } from "../../../packages/wire/v1.ts";

const store = new Map<string, string>();
Object.assign(globalThis, {
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); }, removeItem: (key: string) => { store.delete(key); } },
  location: { href: "http://127.0.0.1/", pathname: "/", hash: "", search: "", origin: "http://127.0.0.1", protocol: "http:" },
  document: { documentElement: { dataset: {} }, addEventListener() {}, querySelector: () => null }, window: globalThis, addEventListener() {},
});
const { lastStart } = await import("./last-start.ts"), { keepAgent, lastAgent } = await import("./last-agent.ts"), { launchOf } = await import("./starts.ts");

const CLAUDE: Agents["agents"][number] = { id: "claude", name: "Claude Code", permissions: ["plan", "auto"], efforts: ["low", "high"] } as Agents["agents"][number];
const before = globalThis.fetch;
let answers: () => Response, came: string[] = [];
beforeEach(() => { store.clear(); came = []; answers = () => Response.json({ agents: [CLAUDE] }); globalThis.fetch = (async (path: string) => { came.push(path); return answers(); }) as unknown as typeof fetch; });
afterEach(() => { globalThis.fetch = before; });

it("starts the agent that was started last, on the PC that is asked, as the settings say", async () => {
  keepAgent("claude");
  expect(await lastStart("/pc/a", { claudeLaunchMode: "auto", claudeLaunchModel: "opus", claudeLaunchEffort: "high" }, {})).toEqual({ agent: "claude", permission: "auto", model: "opus", effort: "high" });
  expect(came).toEqual(["/pc/a/v1/agents"]);
});

it("knows the agent by the name that these screens kept it under before", () => {
  store.set("ovis:next-agent", "codex");
  expect(lastAgent()).toBe("codex");
  keepAgent("");
  expect(lastAgent()).toBe("");
});

it("starts none where none was started, or the PC lacks it, fails or cannot be reached", async () => {
  expect(await lastStart("", {}, {})).toBeNull();
  expect(came).toEqual([]);
  keepAgent("codex");
  expect(await lastStart("", {}, {})).toBeNull();
  keepAgent("claude");
  answers = () => new Response("", { status: 503 });
  expect(await lastStart("", {}, {})).toBeNull();
  answers = () => { throw new TypeError("no line"); };
  expect(await lastStart("", {}, {})).toBeNull();
});

it("leaves out of a start what the agent of that PC does not take", () => {
  expect(launchOf(CLAUDE, { permission: "fullAccess", model: "", effort: "max" })).toEqual({});
  expect(launchOf(CLAUDE, { permission: "plan", model: "small", effort: "high" }, [{ id: "small", name: "Small", efforts: ["low"], usual: null }])).toEqual({ permission: "plan", model: "small" });
  expect(launchOf(undefined, { permission: "plan", model: "", effort: "high" })).toEqual({});
});
