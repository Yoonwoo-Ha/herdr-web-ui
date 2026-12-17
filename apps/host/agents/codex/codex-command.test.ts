import { describe, expect, test } from "bun:test";
import type { Json, ServedTurn, TurnShape } from "../../approvals/codex-server-wire.ts";
import type { CodexCommand } from "../common/command-driver.ts";
import { codexCommand, executeCommand, type CommandIo } from "./codex-command.ts";
import { codexCommands, servedCatalog } from "./codex-send.ts";
import { builtinCommands } from "../../panes/command-catalog.ts";

const THREAD = "t1";
const CWD = "/work/project";
type Reply = Json | "unsent" | "changed" | "unknown";

/** A server that answers each method from `answers` (a list answers one request after another), and a turn that ends as `turn`. */
function server(answers: Record<string, Reply | Reply[]> = {}, turn: "unsent" | "changed" | "unknown" | ServedTurn = { turn: "started", over: Promise.resolve(true) }) {
  const asked: { method: string; params: Json; write: boolean }[] = [];
  const turns: { input: string; shape: TurnShape }[] = [];
  const io: CommandIo = {
    ask: async (method, params, write) => {
      asked.push({ method, params, write: write === true });
      const answer = answers[method];
      return Array.isArray(answer) ? answer.shift() ?? "unsent" : answer ?? "unsent";
    },
    turn: async (input, shape) => { turns.push({ input, shape }); return turn; },
  };
  return { io, asked, turns, run: (route: CodexCommand) => executeCommand(route, THREAD, io) };
}

const route = (text: string): CodexCommand | null => codexCommand(text.slice(1).split(/\s/u, 1)[0] ?? "", text);
const sure = (text: string): CodexCommand => {
  const found = route(text);
  if (found === null) throw new Error(`${text} has no route`);
  return found;
};
const thread = (more: Json = {}) => ({ thread: { id: THREAD, cwd: CWD, status: { type: "idle" }, ...more } });
const skills = (...listed: Json[]) => ({ data: [{ cwd: CWD, skills: listed, errors: [] }] });
const goalOf = (status: string, objective = "ship it") => ({ goal: { threadId: THREAD, status, objective } });

describe("which Codex commands go to the pane's own server", () => {
  test.each([
    ["$probe hello", { kind: "skill", name: "probe", input: "$probe hello" }],
    ["$plugin:probe do\nthis", { kind: "skill", name: "plugin:probe", input: "$plugin:probe do\nthis" }],
    ["/review", { kind: "review", instructions: "" }],
    ["/review look at the tests", { kind: "review", instructions: "look at the tests" }],
    ["/rename  release work ", { kind: "rename", name: "release work" }],
    ["/goal", { kind: "goal", argument: "" }],
    ["/goal finish the tests", { kind: "goal", argument: "finish the tests" }],
    ["/goal clear", { kind: "goal", argument: "clear" }],
    ["/status", { kind: "status" }], ["/usage", { kind: "usage" }], ["/mcp", { kind: "mcp" }], ["/skills", { kind: "skills" }],
  ] as const)("%s", (text, expected) => {
    expect(route(text)).toEqual({ agent: "codex", ...expected });
  });

  test.each(["/new", "/resume", "/fork", "/clear", "/compact", "/rename", "/goal edit", "/goal EDIT", "/skills reload", "/mcp login github", "/mcp verbose",
    "/usage daily", "/status\n/new", "/statusline", "/model"])("%s stays in the terminal", (text) => {
    expect(codexCommands.route(text.slice(1).split(/\s/u, 1)[0] ?? "", text)).toBeNull();
  });
});

describe("a $skill", () => {
  test("starts a turn with the one enabled skill of that name, by the path Codex lists for the thread's own folder", async () => {
    const path = `${CWD}/.agents/skills/probe/SKILL.md`;
    const over = Promise.resolve(true);
    const codex = server({ "thread/read": thread(), "skills/list": skills({ name: "probe", path, enabled: true }, { name: "other", path: "/x/SKILL.md", enabled: true }) }, { turn: "started", over });
    expect(await codex.run(sure("$probe hello"))).toEqual({ over });
    expect(codex.asked).toEqual([
      { method: "thread/read", params: { threadId: THREAD, includeTurns: false }, write: false },
      { method: "skills/list", params: { cwds: [CWD], forceReload: true }, write: false },
    ]);
    expect(codex.turns).toEqual([{ input: "$probe hello", shape: { skill: { name: "probe", path } } }]);
  });

  test.each([
    ["two enabled skills share the name", skills({ name: "probe", path: "/a/SKILL.md", enabled: true }, { name: "probe", path: "/b/SKILL.md", enabled: true })],
    ["the skill is disabled", skills({ name: "probe", path: "/a/SKILL.md", enabled: false })],
    ["Codex lists no such skill", skills({ name: "other", path: "/a/SKILL.md", enabled: true })],
    ["its path is not absolute", skills({ name: "probe", path: "skills/probe/SKILL.md", enabled: true })],
    ["the list is of another folder", { data: [{ cwd: "/elsewhere", skills: [{ name: "probe", path: "/a/SKILL.md", enabled: true }], errors: [] }] }],
  ] as [string, Json][])("is left to the terminal when %s", async (_why, listed) => {
    const codex = server({ "thread/read": thread(), "skills/list": listed });
    expect(await codex.run(sure("$probe hello"))).toBe("unsent");
    expect(codex.turns).toEqual([]);
  });

  test("is left to the terminal while the thread runs a turn, and is never typed once its turn may have started", async () => {
    const listed = { "thread/read": thread(), "skills/list": skills({ name: "probe", path: "/a/SKILL.md", enabled: true }) };
    expect(await server(listed, { turn: "running", over: Promise.resolve(true) }).run(sure("$probe"))).toBe("unsent");
    expect(await server(listed, "unknown").run(sure("$probe"))).toBe("unknown");
    expect(await server(listed, "changed").run(sure("$probe"))).toBe("changed");
    expect(await server({ "thread/read": "changed" }).run(sure("$probe"))).toBe("changed");
  });

  test("goes on past a skill of the folder that failed to load", async () => {
    const codex = server({ "thread/read": thread(), "skills/list": { data: [{ cwd: CWD, skills: [{ name: "probe", path: "/a/SKILL.md", enabled: true }], errors: [{ path: "/b/SKILL.md", message: "bad front matter" }] }] } });
    expect(await codex.run(sure("$probe"))).toHaveProperty("over");
  });
});

describe("/review", () => {
  test("reviews the uncommitted changes bare, and by the instructions given", async () => {
    const codex = server();
    expect(await codex.run(sure("/review"))).toHaveProperty("over");
    await codex.run(sure("/review look at the tests"));
    expect(codex.turns.map(({ shape }) => shape)).toEqual([
      { review: { type: "uncommittedChanges" } }, { review: { type: "custom", instructions: "look at the tests" } },
    ]);
    expect(codex.asked).toEqual([]);
  });

  test("is left to the terminal while the thread runs a turn", async () => {
    expect(await server({}, { turn: "running", over: Promise.resolve(true) }).run(sure("/review"))).toBe("unsent");
  });
});

describe("/rename", () => {
  test("sets the name and answers with the one Codex reads back", async () => {
    const codex = server({ "thread/name/set": {}, "thread/read": thread({ name: "release work" }) });
    expect(await codex.run(sure("/rename release work"))).toEqual({ text: expect.stringContaining("release work") });
    expect(codex.asked[0]).toEqual({ method: "thread/name/set", params: { threadId: THREAD, name: "release work" }, write: true });
  });

  test("ran once Codex answered it, whatever the read after it says", async () => {
    expect(await server({ "thread/name/set": {}, "thread/read": "unsent" }).run(sure("/rename mine"))).toEqual({ text: expect.stringContaining("mine") });
  });

  test.each(["unsent", "changed", "unknown"] as const)("ends %s as its request did", async (failure) => {
    const codex = server({ "thread/name/set": failure });
    expect(await codex.run(sure("/rename mine"))).toBe(failure);
    expect(codex.asked).toHaveLength(1);
  });
});

describe("/goal", () => {
  test("shows the goal, or that none is set", async () => {
    expect(await server({ "thread/goal/get": goalOf("paused") }).run(sure("/goal"))).toEqual({ text: expect.stringContaining("ship it") });
    const none = server({ "thread/goal/get": { goal: null } });
    expect(await none.run(sure("/goal"))).toHaveProperty("text");
    expect(none.asked).toEqual([{ method: "thread/goal/get", params: { threadId: THREAD }, write: false }]);
  });

  test("sets an objective as the person's own, active, where no goal is set", async () => {
    const codex = server({ "thread/goal/get": { goal: null }, "thread/goal/set": goalOf("active", "finish the tests") });
    expect(await codex.run(sure("/goal finish the tests"))).toEqual({ text: expect.stringContaining("finish the tests") });
    expect(codex.asked.at(-1)).toEqual({ method: "thread/goal/set", params: { threadId: THREAD, origin: "user", objective: "finish the tests", status: "active" }, write: true });
  });

  test.each(["active", "paused", "blocked", "usageLimited", "budgetLimited"])("leaves replacing a goal that is %s to the terminal, where Codex asks first", async (status) => {
    const codex = server({ "thread/goal/get": goalOf(status) });
    expect(await codex.run(sure("/goal another one"))).toBe("unsent");
    expect(codex.asked.filter(({ write }) => write)).toEqual([]);
  });

  test("starts anew from a complete goal by clearing it first, and is never typed once the old one is gone", async () => {
    const codex = server({ "thread/goal/get": goalOf("complete"), "thread/goal/clear": { cleared: true }, "thread/goal/set": goalOf("active", "next") });
    expect(await codex.run(sure("/goal next"))).toEqual({ text: expect.stringContaining("next") });
    expect(codex.asked.map(({ method }) => method)).toEqual(["thread/goal/get", "thread/goal/clear", "thread/goal/set"]);
    const refused = server({ "thread/goal/get": goalOf("complete"), "thread/goal/clear": { cleared: true }, "thread/goal/set": "unsent" });
    expect(await refused.run(sure("/goal next"))).toBe("unknown");
  });

  test("pauses, resumes and clears by the requests the TUI makes", async () => {
    const codex = server({ "thread/goal/set": [goalOf("paused"), goalOf("active")], "thread/goal/clear": { cleared: true } });
    for (const text of ["/goal pause", "/goal RESUME", "/goal clear"]) expect(await codex.run(sure(text))).toHaveProperty("text");
    expect(codex.asked).toEqual([
      { method: "thread/goal/set", params: { threadId: THREAD, origin: "user", status: "paused" }, write: true },
      { method: "thread/goal/set", params: { threadId: THREAD, origin: "user", status: "active" }, write: true },
      { method: "thread/goal/clear", params: { threadId: THREAD, origin: "user" }, write: true },
    ]);
  });

  test("leaves an objective Codex would write to a file, and a goal of another thread, to the terminal", async () => {
    const long = server();
    expect(await long.run(sure(`/goal ${"x".repeat(4001)}`))).toBe("unsent");
    expect(long.asked).toEqual([]);
    expect(await server({ "thread/goal/get": { goal: { threadId: "other", status: "active", objective: "theirs" } } }).run(sure("/goal"))).toBe("unsent");
  });
});

describe("the commands that only read", () => {
  test("/status tells the thread's own state, model and folder", async () => {
    const codex = server({ "thread/read": thread({ model: "gpt-6.2-sol", reasoningEffort: "high", name: "release work" }) });
    const answer = await codex.run(sure("/status"));
    for (const value of ["idle", "gpt-6.2-sol", "high", CWD, THREAD, "release work"]) expect(answer).toEqual({ text: expect.stringContaining(value) });
    expect(await server({ "thread/read": { thread: { id: "other", status: { type: "idle" } } } }).run(sure("/status"))).toBe("unsent");
  });

  test("/usage shows whichever of the two reads Codex answers, and is typed when it answers neither", async () => {
    const used = { summary: { lifetimeTokens: 1200 }, dailyUsageBuckets: null, threadUsage: { threadId: THREAD, estimatedUsageCreditsMicros: 2_500_000 } };
    const limits = { rateLimits: { primary: { usedPercent: 23.4, windowDurationMins: 300, resetsAt: 1_797_500_000 }, secondary: null } };
    const both = server({ "account/usage/read": used, "account/rateLimits/read": limits });
    const answer = await both.run(sure("/usage"));
    for (const value of ["2.5", "1200", "23%", "5h"]) expect(answer).toEqual({ text: expect.stringContaining(value) });
    expect(both.asked).toEqual([
      { method: "account/usage/read", params: { threadId: THREAD }, write: false },
      { method: "account/rateLimits/read", params: { threadId: THREAD, excludeResetCreditDetails: true }, write: false },
    ]);
    expect(await server({ "account/rateLimits/read": limits }).run(sure("/usage"))).toEqual({ text: expect.stringContaining("23%") });
    expect(await server().run(sure("/usage"))).toBe("unsent");
    expect(await server({ "account/usage/read": "changed" }).run(sure("/usage"))).toBe("changed");
    // another thread's usage is not this conversation's
    expect(await server({ "account/usage/read": { summary: {}, threadUsage: { threadId: "other", estimatedUsageCreditsMicros: 9 } } }).run(sure("/usage"))).toBe("unsent");
  });

  test("/mcp lists every page of the thread's servers", async () => {
    const codex = server({ "mcpServerStatus/list": [
      { data: [{ name: "github", runtimeStatus: "connected", authStatus: "oAuth", tools: { a: {}, b: {} } }], nextCursor: "next" },
      { data: [{ name: "linear", runtimeStatus: null, authStatus: "notLoggedIn", tools: {} }], nextCursor: null },
    ] });
    const answer = await codex.run(sure("/mcp"));
    for (const value of ["github", "connected", "2 tools", "linear", "0 tools"]) expect(answer).toEqual({ text: expect.stringContaining(value) });
    expect(codex.asked.map(({ params }) => params)).toEqual([
      { threadId: THREAD, cursor: null, detail: "toolsAndAuthOnly" }, { threadId: THREAD, cursor: "next", detail: "toolsAndAuthOnly" },
    ]);
    expect(await server({ "mcpServerStatus/list": { data: [], nextCursor: null } }).run(sure("/mcp"))).toHaveProperty("text");
    expect(await server().run(sure("/mcp"))).toBe("unsent");
  });

  test("/skills lists the enabled skills of the thread's folder", async () => {
    const codex = server({ "thread/read": thread(), "skills/list": skills({ name: "probe", path: "/a/SKILL.md", enabled: true }, { name: "off", path: "/b/SKILL.md", enabled: false }) });
    const answer = await codex.run(sure("/skills"));
    expect(answer).toEqual({ text: expect.stringContaining("$probe") });
    expect(answer).not.toEqual({ text: expect.stringContaining("$off") });
    expect(codex.turns).toEqual([]);
  });
});

describe("the catalog of a pane on its own Codex server", () => {
  const catalog = builtinCommands("codex");
  const names = (rows: ReturnType<typeof servedCatalog>) => rows.map((row) => row.name);
  const bare = (rows: ReturnType<typeof servedCatalog>, name: string) => rows.find((row) => row.name === name)?.forms?.some((form) => form.match === "bare") ?? false;

  test("lists the commands the server answers only once it named the thread the pane shows", () => {
    const waiting = servedCatalog(catalog, false);
    expect(names(waiting)).toEqual(names(catalog));
    expect(bare(waiting, "review")).toBeFalse();
    expect(waiting.find((row) => row.name === "plan")?.chatPaletteHidden).toBeUndefined();
    const selected = servedCatalog(catalog, true);
    expect(names(selected)).toEqual([...names(catalog), "status", "usage", "mcp", "skills"]);
    expect(bare(selected, "review")).toBeTrue();
    // a name is still needed: the TUI's bare /rename opens its own prompt
    expect(bare(selected, "rename")).toBeFalse();
    for (const name of ["status", "usage", "mcp", "skills"]) expect(codexCommands.route(name, `/${name}`), name).not.toBeNull();
  });

  test("leaves a skill or a prompt of the same name as it is, and lists no command twice", () => {
    const skill = { name: "status", description: "mine", source: "skill", trigger: "$" } as const;
    const twice = servedCatalog(servedCatalog([...catalog, skill], true), true);
    expect(twice.filter((row) => row.name === "status")).toHaveLength(2);
    expect(twice).toContainEqual(skill);
  });
});
