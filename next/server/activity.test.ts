import { afterEach, expect, it, setSystemTime } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentOf } from "../agents/index.ts";
import type { Pane } from "../protocol/v1.ts";
import { Chats } from "./chats.ts";
import { Rests } from "./rests.ts";
import type { Runtime } from "./runtime.ts";

const folders: string[] = [];
afterEach(() => { setSystemTime(); for (const dir of folders.splice(0)) rmSync(dir, { recursive: true }); });

/** The runtime can stay on the same mark for hours. Only the agent's own record grows. */
function follow(id: "omo" | "agy", kind: Runtime["kind"] = "herdr-core", holds = false) {
  const dir = mkdtempSync(join(tmpdir(), "activity-")), agent = agentOf(id)!;
  let record = join(dir, "turn.jsonl");
  folders.push(dir);
  const start = Date.parse("2026-12-27T16:17:48Z");
  let time = start, step = 0, terminal = "", present = true;
  const runtime = { kind, running: async () => ({ folder: dir, processes: [], session: null, ...holds && { held: () => ({ path: record, as: join(dir, "0000-00-00T00-00-00-000Z_one.jsonl") }) } }), screen: async () => terminal, seen: async () => kind === "herdr-core" } as unknown as Runtime;
  const chats = new Chats(runtime);
  let rests = new Rests(runtime, chats);
  chats.find = async () => holds ? Promise.reject(new Error("Its process tells the record")) : ({ terminal, folder: dir, processes: [], agent, program: undefined,
    chat: present ? { record, conversation: "one", records: agent.records!, agrees: true, sure: true } : null });
  const add = (line: object): void => {
    const stamp = new Date(time).toISOString();
    appendFileSync(record, JSON.stringify({ timestamp: stamp, created_at: stamp, step_index: step++, ...line }) + "\n");
  };
  const looks: Promise<unknown>[] = [];
  const look = chats.activity.bind(chats);
  chats.activity = (...of) => {
    const asked = look(...of).then((told) => {
      const { words } = told;
      if (words) told.words = () => { const page = words(); looks.push(page); return page; };
      return told;
    });
    looks.push(asked);
    return asked;
  };
  /** A pane is looked at again after two seconds, and the list does not wait for that: the next reading tells what was seen. */
  const read = async (ms = 2_000, status: Pane["status"] = "working", mark = "one", since = start): Promise<Pane> => {
    time += ms;
    setSystemTime(time);
    const list = async (): Promise<Pane> => (await rests.of([{ kind: "pane", id: "p", title: "Shop", folder: dir, agent: { id, name: agent.name }, status, ...kind === "herdr-core" && { since } }], new Map([["p", mark]])))[0]!;
    await list();
    while (looks.length > 0) {
      await Promise.allSettled(looks.splice(0));
      // what follows in the look itself waits for nothing outside
      await new Promise((done) => { setImmediate(done); });
    }
    return list();
  };
  const life = (state: string, source = "terminal-monitors", activeCount = 1): void => add({ type: "custom", customType: "session-lifecycle", data: { state, since: new Date(time).toISOString(), runActive: state === "running", waitingOn: { children: state === "waiting_children" ? 1 : 0, background: activeCount ? [{ source, activeCount }] : [] } } });
  const user = (): void => add(id === "omo" ? { type: "message", inputSource: "interactive", message: { role: "user", content: "Go" } } : { type: "USER_INPUT", status: "DONE", content: "Go" });
  const restart = (): void => {
    // A new path also makes the incremental reader start cold.
    const bytes = readFileSync(record);
    record = join(dir, "again.jsonl");
    appendFileSync(record, bytes);
    rests = new Rests(runtime, chats);
  };
  return { read, add, life, user, restart, screen: (text: string, hasRecord = true) => { terminal = text; present = hasRecord; }, pass: (ms: number) => { time += ms; }, seen: (at: number) => rests.seen("p", at) };
}

for (const kind of ["herdr-core", "herdr"] as const) {
  it(`follows 21 OmO waits under one ${kind} report, with one finish per human request`, async () => {
    const { user, life, read, screen, pass, seen } = follow("omo", kind);
    screen(readFileSync(join(import.meta.dir, "../agents/omo/recordings/5.1.188-working-56.ansi"), "utf8"));
    user();
    // The 21 waits of t3n1. Each pair is the start and end in seconds since 01:17:48.
    const waits = [[1242, 1321], [1329, 1346], [1519, 1523], [1528, 1610], [1616, 1694], [1745, 1793],
      [1871, 1900], [1906, 1982], [2038, 2158], [2219, 2276], [2285, 2822], [2888, 3014], [3102, 3398],
      [3453, 3611], [3655, 3733], [3763, 3939], [3947, 4004], [4019, 4192], [4207, 4283], [4294, 4321], [4324, 4876]] as const;
    let elapsed = 0;
    const finishes: number[] = [];
    for (const [i, [from, to]] of waits.entries()) {
      if (i === 17) user();
      life("running");
      expect((await read()).status).toBe("working");
      pass((from - elapsed) * 1_000 - 2_000);
      life("waiting_background");
      const rest = await read();
      expect(rest).toMatchObject({ status: "done", backgroundCount: 1 });
      expect(rest.background).toBeUndefined();
      if (!rest.continued) finishes.push(i);
      await seen(rest.since!);
      expect((await read((to - from) * 1_000 - 2_000)).status).toBe("idle");
      elapsed = to;
    }
    expect(finishes).toEqual([0, 17]);
  });

  it(`ends an Antigravity turn with a command on ${kind}, then sees its wake and the next message`, async () => {
    const { user, add, pass, read, screen } = follow("agy", kind);
    const task = "00000000-0000-4000-8000-000000000001/task-34";
    user();
    add({ type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name: "run_command" }] });
    add({ type: "GENERIC", status: "RUNNING", content: `Tool is running as a background task with task id: ${task}` });
    screen("────────────\n>\n────────────\n? for shortcuts");
    expect((await read()).status).toBe("working");
    pass(3_000);
    add({ type: "PLANNER_RESPONSE", status: "DONE", content: "Waiting." });
    expect(await read()).toMatchObject({ status: "done", backgroundCount: 1, said: "Waiting." });
    add({ type: "SYSTEM_MESSAGE", source: "SYSTEM", status: "DONE", content: `[Message] sender=${task} content=Task id "${task}" finished` });
    expect((await read()).status).toBe("working");
    add({ type: "PLANNER_RESPONSE", status: "DONE", content: "" });
    expect(await read()).toMatchObject({ status: "done", continued: true });
    user();
    expect((await read()).status).toBe("working");
    add({ type: "GENERIC", status: "CANCELED" });
    const ended = await read();
    expect([ended.status, ended.continued, ended.backgroundCount]).toEqual(["done", undefined, undefined]);
  });
}

for (const [name, state, source, jobs, count] of [
  ["background bash", "waiting_background", "terminal-background-sessions", 2, 2],
  ["child task", "waiting_children", "", 0, 1],
  ["memory reflection", "waiting_human", "", 0, undefined],
] as const) it(`shows OmO at rest beside a ${name}, with priority for a question`, async () => {
  const { read, life, user, add } = follow("omo");
  user();
  life(state, source, jobs);
  if (name === "memory reflection") add({ type: "custom_message", customType: "omo-memory:notice", display: false, content: "reflecting" });
  const rest = await read();
  expect([rest.status, rest.backgroundCount]).toEqual(["done", count]);
  expect((await read(0, "blocked")).status).toBe("blocked");
});

it("accepts a later runtime stop with no final response, then a read mark from another client", async () => {
  const { read, user } = follow("agy");
  user();
  expect((await read()).status).toBe("working");
  const end = Date.now() + 2_000;
  expect((await read(3_100, "done", "two", end)).status).toBe("done");
  expect((await read(0, "idle", "two", end)).status).toBe("idle");
});

it("never flashes a finish in a subsecond gap or lets a busy record be overruled by a footer", async () => {
  const { read, life, user, pass, screen } = follow("omo");
  screen("────────────\n❯\n────────────\n(😺 OmO Native by Q Kim) done");
  user();
  life("running");
  expect((await read()).status).toBe("working");
  pass(2_000);
  life("waiting_background");
  expect((await read(400, "done", "two")).status).toBe("working");
  life("running");
  expect((await read(100, "working", "three")).status).toBe("working");
});

it("recognizes an Antigravity refusal and a quota error, and consults the prompt only without a record", async () => {
  const { user, add, read, screen } = follow("agy");
  user();
  add({ type: "GENERIC", status: "ERROR", error: "permission check failed: user denied permission to run command" });
  expect((await read()).status).toBe("done");
  add({ type: "ERROR_MESSAGE", status: "ERROR", error: "Quota exceeded" });
  expect(await read()).toMatchObject({ status: "done", failed: true, said: "Quota exceeded" });
  screen("────────────\n>\n────────────\nesc to cancel", false);
  // a record that is lost for a moment under one report changes nothing: the prompt counts from the next one on
  expect((await read()).status).toBe("done");
  expect((await read(undefined, "working", "two")).status).toBe("working");
  screen("────────────\n>\n────────────\n? for shortcuts    Gemini · high · 2 task(s) · /tasks", false);
  // a prompt has no time of its own, so its first rest may be a pause
  expect((await read(undefined, "working", "two")).status).toBe("working");
  expect(await read(undefined, "working", "two")).toMatchObject({ status: "done", backgroundCount: 2 });
});

it("replays the recorded Antigravity command through a restart during the automatic turn", async () => {
  const { add, read, restart, pass } = follow("agy");
  // Real 1.6.3 transcript. Move only the clock, preserving the order of steps on either side of the wake.
  const steps = readFileSync(join(import.meta.dir, "../agents/agy/recordings/1.6.3-talk.jsonl"), "utf8").trim().split("\n");
  const step = (index: number): void => {
    const line = JSON.parse(steps[index]!);
    delete line.created_at;
    add(line);
  };
  for (const i of [32, 33, 34]) step(i);
  expect((await read()).status).toBe("working");
  pass(10_000);
  step(35);
  expect(await read()).toMatchObject({ status: "done", backgroundCount: 1 });
  step(36);
  restart();
  expect((await read()).status).toBe("working");
  step(37);
  expect(await read()).toMatchObject({ status: "done", continued: true });
  step(38);
  expect((await read()).status).toBe("working");
  step(39);
  expect((await read()).continued).toBeUndefined();
});

it("keeps Antigravity helpers beside the finish and drops them as they report", async () => {
  const { add, read, user } = follow("agy");
  const helper = "11111111-2222-3333-4444-555555555555";
  user();
  add({ type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name: "invoke_subagent" }] });
  add({ type: "GENERIC", status: "DONE", content: 'Created the following subagent: {"conversationId": "' + helper + '"}' });
  add({ type: "PLANNER_RESPONSE", status: "DONE", content: "Review started." });
  expect(await read(1_100, "done")).toMatchObject({ status: "done", backgroundCount: 1 });
  add({ type: "SYSTEM_MESSAGE", source: "SYSTEM", content: `[Message] sender=${helper} content=Read.` });
  expect((await read()).backgroundCount).toBeUndefined();
});

it("falls back to the OmO prompt without mistaking reflection or scrollback for work", async () => {
  const { screen, read } = follow("omo");
  screen("── • Working (1s • esc to interrupt) ────\n────────────\n❯\n────────────\n(😺 OmO Native by Q Kim) mem:shop ⠦ reflecting done", false);
  expect((await read()).status).toBe("done");
  screen(readFileSync(join(import.meta.dir, "../agents/omo/recordings/5.1.188-working-56.ansi"), "utf8"), false);
  expect((await read()).status).toBe("working");
});

it("keeps an active OmO run working while waiting for a human, then recognizes a pause", async () => {
  const { add, user, read } = follow("omo");
  user();
  add({ type: "custom", customType: "session-lifecycle", data: { state: "waiting_human", runActive: true } });
  expect((await read(53_000)).status).toBe("working");
  add({ type: "custom", customType: "session-lifecycle", data: { state: "paused", runActive: false } });
  expect((await read()).status).toBe("done");
});

it("lets the OmO lifecycle end a retry and still reports a terminal failure", async () => {
  const { add, life, user, read } = follow("omo");
  const reply = (stopReason: string): void => add({ type: "message", message: { role: "assistant", stopReason, content: [], ...stopReason === "error" && { errorMessage: "Limit" } } });
  user();
  life("running");
  reply("error");
  expect((await read(147_000)).status).toBe("working");
  reply("stop");
  expect((await read()).status).toBe("working");
  life("waiting_background");
  const done = await read();
  expect([done.status, done.failed, done.continued]).toEqual(["done", undefined, undefined]);
  user();
  life("running");
  reply("error");
  life("waiting_human");
  await read();
  const failed = await read();
  expect(failed).toMatchObject({ status: "done", failed: true, said: "Limit" });
  // an error on what was asked for just now, and one on the way of a watch after that
  expect(failed.continued).toBeUndefined();
  life("running");
  expect((await read()).status).toBe("working");
  reply("error");
  life("waiting_human");
  await read();
  expect(await read()).toMatchObject({ status: "done", failed: true, continued: true });
});

it("takes the turn from the record that OmO's process holds, whatever its file is called, and asks no terminal for it", async () => {
  const { user, life, read } = follow("omo", "herdr-core", true);
  user();
  life("running");
  expect((await read()).status).toBe("working");
  life("waiting_background");
  expect(await read()).toMatchObject({ status: "done", backgroundCount: 1 });
  life("running");
  expect((await read()).status).toBe("working");
  life("paused", "", 0);
  expect(await read()).toMatchObject({ status: "done", continued: true });
});

it("asks the screen of an OmO that holds two records at once, and does not fail over them", async () => {
  const agent = agentOf("omo")!;
  for (const held of [null, { among: ["/a.jsonl", "/b.jsonl"] }]) {
    const chats = new Chats({ kind: "herdr-core", running: async () => ({ folder: "/shop", processes: [], session: null, held: () => held }) } as unknown as Runtime);
    chats.find = async () => ({ terminal: "its screen", folder: "/shop", processes: [], agent, program: undefined, chat: null });
    expect(await chats.activity("p", agent)).toEqual({ conversation: undefined, terminal: "its screen" });
  }
});

it("keeps a proven finish and its read mark through a moment without proof", async () => {
  const { screen, life, user, read, seen } = follow("omo");
  user();
  life("waiting_background");
  const end = await read();
  expect(end.status).toBe("done");
  screen("Menu", false);
  expect(await read(3_000)).toEqual(end);
  await seen(end.since!);
  screen("", true);
  expect(await read(3_000)).toEqual({ ...end, status: "idle" });
});

for (const id of ["agy", "omo"] as const) it(`respects a new undated herdr completion before the first ${id} reply`, async () => {
  const { user, life, screen, read } = follow(id, "herdr");
  user();
  if (id === "omo") life("running", "", 0);
  expect((await read()).status).toBe("working");
  screen(id === "agy" ? "────────────\n>\n────────────\n? for shortcuts" : "────────────\n❯\n────────────\n(😺 OmO Native by Q Kim) done");
  expect((await read(3_100, "done", "two")).status).toBe("done");
  expect((await read(60_000, "idle", "three")).status).toBe("idle");
  user();
  expect((await read(1_000, "working", "four")).status).toBe("working");
});
