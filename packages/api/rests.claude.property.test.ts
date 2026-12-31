/**
 * What goes on behind the pane of a Claude, as the list, the page and the question before it is closed tell that: in generated scenes of its
 * helpers, whose records are files as Claude Code writes them. Only the runtime and the screen are stand-ins.
 */
import { afterAll, afterEach, beforeAll, expect, it, setSystemTime } from "bun:test";
import { appendFileSync, chmodSync, cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Pane, Task } from "../wire/v1.ts";
import { Chats } from "./chats.ts";
import { Rests } from "./rests.ts";
import type { Runtime } from "./runtime.ts";

const NAMES = ["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR", "PATH"], before = NAMES.map((name) => process.env[name]);
let root = "", count = 0;
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "behind-")));
  process.env["HOME"] = process.env["USERPROFILE"] = root;
  process.env["CLAUDE_CONFIG_DIR"] = join(root, ".claude");
  // tells how long the program of a pane has run by the clock of its scene, or nothing
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin", "ps"), `#!/bin/sh\ncat '${join(root, "age")}' 2>/dev/null\n`);
  chmodSync(join(root, "bin", "ps"), 0o755);
  process.env["PATH"] = `${join(root, "bin")}:${process.env["PATH"]}`;
});
/** It began then; null where nobody can tell. */
const began = (at: number | null): void => { const age = Math.round((Date.now() - (at ?? 0)) / 1_000); writeFileSync(join(root, "age"), at === null ? "" : `${Math.floor(age / 60)}:${`${age % 60}`.padStart(2, "0")}\n`); };
afterEach(() => { setSystemTime(); });
afterAll(() => {
  for (const [at, name] of NAMES.entries()) if (before[at] === undefined) delete process.env[name]; else process.env[name] = before[at];
  rmSync(root, { recursive: true, force: true });
});

type Content = string | object[];
interface Helper {
  id: string; name: string | null; title: string; /** Its own record. */ write: (type: string, content: Content, more?: object) => void;
  /** How it stands by itself, and what it started that goes on, each in the background. */
  state: Task["state"]; commands: string[]; /** Somebody may write to it. */ lives: boolean; /** In which turn of the one that has it. */ turn: number;
  /** Its turn ended then, and its own record has no word of that. */ silent: number | null;
}
const says = (text: string, more: object = {}): [string, Content, object] => ["assistant", [{ type: "text", text }], { message: { role: "assistant", model: "claude-opus-5-6", stop_reason: "end_turn", content: [{ type: "text", text }], ...more } }];
const calls = (id: string, name: string, input: object): [string, Content, object] => ["assistant", [], { message: { role: "assistant", model: "claude-opus-5-6", stop_reason: "tool_use", content: [{ type: "tool_use", id, name, input }] } }];
const answers = (id: string, content: string, toolUseResult: object, isError = false): [string, Content, object] => ["user", [{ type: "tool_result", tool_use_id: id, content, ...isError && { is_error: true } }], { toolUseResult }];
const from = (who: string, words: string): string => `<teammate-message teammate_id="${who}">\n${words}\n</teammate-message>`;
const notice = (id: string, summary: string, status: string): string => `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>`;

const sessionOf = (n: number): string => `${n.toString(16).padStart(8, "0")}-4b5c-4d6e-8f70-81a2b3c4d5e6`;
/** One Claude with its record and those of its helpers. */
class Scene {
  readonly #id = sessionOf(++count);
  readonly #folder = join(root, ".claude", "projects", "-shop");
  readonly path = join(this.#folder, `${this.#id}.jsonl`);
  readonly helpers: Helper[] = [];
  /** The commands of the one that has them all. */
  readonly own: { id: string; state: Task["state"]; turn: number }[] = [];
  /** It works at a turn of its own, and which one of those that a person began that is. */
  works = false; turn = 0; #calls = 0;
  /** What is told of a helper later than it was. */
  readonly #late: (() => void)[] = [];
  readonly #lead: Helper["write"];

  constructor() {
    mkdirSync(join(this.#folder, this.#id, "subagents"), { recursive: true });
    this.#lead = this.#writer(this.path);
    this.asks();
  }
  #writer(file: string, more: object = {}): Helper["write"] {
    let last: string | null = null;
    return (type, content, also = {}) => {
      const uuid = crypto.randomUUID();
      appendFileSync(file, `${JSON.stringify({ type, uuid, parentUuid: last, sessionId: this.#id, cwd: "/shop", timestamp: new Date().toISOString(), message: { role: type, content }, ...more, ...also })}\n`);
      last = uuid;
    };
  }
  /** What is typed at its terminal is a person's for Claude, also where herdr-core does that. */
  #typed(text: string, isLong: boolean): void {
    // more stands before it than a server reads at once
    if (isLong) this.#lead(...says("x".repeat(300_000)));
    this.#lead("user", text, { permissionMode: "default", promptSource: "typed", origin: { kind: "human" } });
    this.works = true;
  }
  asks(isLong = false, text = "Have it looked at"): void { this.#typed(text, isLong); this.turn += 1; }
  hearsOfAnother(how: number, isLong: boolean): void { this.#typed(['<hc from="t7 docs">The docs are written.</hc>', "<hc>t3 exited (signal 1). Read: hc read t3</hc>\n<hc>t4 is blocked (waiting)</hc>", '<hc from="t3 lead" reach="hc send t3 when done or stuck">\nReview x.rs\n</hc>', '<pasted_content id="1">\n<hc from="t7 docs">The prompt was <hc>hello</hc></hc>\n</pasted_content id="1">'][how]!, isLong); }
  rests(): void { this.#lead(...says("It is under way.")); this.works = false; }
  /** It runs a command in the background itself; and the first of these is over, which it is told now or once it rests. */
  runsOne(): void {
    if (!this.works) this.asks();
    const call = `toolu_${++this.#calls}`, id = `b${this.#calls}c0de`;
    this.#lead(...calls(call, "Bash", { command: "bun run test", run_in_background: true }));
    this.#lead(...answers(call, `Command running in background with ID: ${id}.`, { stdout: "", stderr: "", backgroundTaskId: id }));
    this.own.push({ id, state: "runs", turn: this.turn });
  }
  endsOne(waits: boolean): void {
    const one = this.own.find(({ state }) => state === "runs"), told = one && notice(one.id, 'Background command "bun run test" completed (exit code 0)', "completed");
    if (!one || !told) return;
    if (waits) this.#lead("queue-operation", "", { operation: "enqueue", message: undefined, content: told }); else { this.#lead("user", told, { origin: { kind: "task-notification" } }); this.works = true; }
    one.state = "done";
  }

  starts(name: string | null, about: boolean): void {
    // none is called as one that is at work, and nobody writes to the one before any more
    if (name !== null && this.helpers.some((other) => other.name === name && other.lives && (other.state === "runs" || other.commands.length > 0))) return;
    for (const other of this.helpers) if (name !== null && other.name === name) other.lives = false;
    if (!this.works) this.asks();
    const call = `toolu_${++this.#calls}`, id = `a${name === null ? "" : `${name.replace(/\W/g, "-")}-`}${this.#calls}f00d`, description = `Task ${this.#calls}`, file = join(this.#folder, this.#id, "subagents", `agent-${id}`);
    this.#lead(...calls(call, "Agent", { ...name !== null && { name }, description, prompt: "Look" }));
    this.#lead(...answers(call, name === null ? "Async agent launched successfully." : "Spawned successfully.", name === null ? { isAsync: true, status: "async_launched", agentId: id, description, prompt: "Look" }
      : { status: "teammate_spawned", prompt: "Look", agentId: id, agent_id: id, teammate_id: `${name}@session-1`, agent_type: "general-purpose", name, tmux_session_name: "in-process", team_name: "session-1", is_splitpane: false }));
    writeFileSync(`${file}.meta.json`, JSON.stringify({ agentType: "general-purpose", ...about && { description }, requestShape: "background", ...name === null ? { toolUseId: call } : { name, spawnDepth: 0, taskKind: "in_process_teammate", teamName: "session-1" } }));
    const write = this.#writer(`${file}.jsonl`, { isSidechain: true, agentId: id });
    write("user", name === null ? "Look" : from("team-lead", "Look"));
    // two of them may begin within one tick of the disk's clock, and not of this one
    utimesSync(join(file, ".."), new Date(), new Date());
    this.helpers.push({ id, name, title: about || name === null ? description : name, write, state: "runs", commands: [], lives: true, turn: this.turn, silent: null });
  }
  /** The end of a turn of one with a name comes to the lead by itself, at once or with the next thing that does. */
  #tells(helper: Helper, more: object, late: boolean): void {
    const at = Date.now(), tell = (): void => {
      this.#lead("user", `Another Claude session sent a message:\n${from(helper.name!, JSON.stringify({ type: "idle_notification", from: helper.name, timestamp: new Date(at).toISOString(), ...more }))}`);
      this.works = true;
      if (helper.silent === at) Object.assign(helper, { state: "done", silent: null });
    };
    if (late) this.#late.push(tell); else tell();
  }
  /** What was held back comes. */
  comes(): void { for (const tell of this.#late.splice(0)) tell(); }

  /** The records are copied, as they stand: a server that has just started has read nothing of these. */
  copied(): string {
    const id = sessionOf(++count), path = join(this.#folder, `${id}.jsonl`);
    cpSync(this.path, path);
    cpSync(join(this.#folder, this.#id), join(this.#folder, id), { recursive: true, preserveTimestamps: true });
    return path;
  }

  ends(helper: Helper, how: "well" | "with an error" | "stopped at the terminal" | "without a word", late: boolean): void {
    if (!helper.lives || helper.state !== "runs" || helper.silent !== null) return;
    if (how === "without a word") { if (helper.name !== null) { helper.silent = Date.now(); this.#tells(helper, { idleReason: "available" }, late); } return; }
    if (how === "well") helper.write(...says("I looked."));
    else if (how === "with an error") helper.write("assistant", [], { isApiErrorMessage: true, message: { role: "assistant", model: "<synthetic>", stop_reason: "stop_sequence", content: [{ type: "text", text: "API Error: 529 Overloaded" }] } });
    else helper.write("user", [{ type: "text", text: "[Request interrupted by user]" }]);
    helper.state = how === "well" ? "done" : how === "with an error" ? "failed" : "cancelled";
    const [reason, status] = how === "well" ? ["available", "completed"] : how === "with an error" ? ["failed", "failed"] : ["interrupted", "killed"];
    if (helper.name !== null) this.#tells(helper, { idleReason: reason, ...how === "with an error" && { failureReason: "Overloaded" } }, late);
    else this.#lead("queue-operation", "", { operation: "enqueue", message: undefined, content: helper.commands.length > 0 && how === "well" ? notice(helper.id, 'Agent "Task" is waiting on its own background work', "completed") : notice(helper.id, `Agent "Task" ${how === "well" ? "finished" : "was stopped"}`, status!) });
    // one without a name is over as a whole, or not at all
    if (helper.name === null) { if (how !== "well" || helper.commands.length === 0) Object.assign(helper, { commands: [], lives: false }); }
  }
  /** Somebody writes to it, and it goes on. */
  hears(helper: Helper, who: number): void {
    if (!helper.lives || (helper.name === null && helper.state === "runs")) return;
    if (helper.name === null) return;
    helper.write("user", [from("team-lead", "And the tax."), `Another Claude session sent a message:\n${from("somebody", "I have the tax.")}`, "And the tax.", from("team-lead", "And the tax.")][who]!);
    Object.assign(helper, { state: "runs", silent: null });
  }
  uses(helper: Helper): void { if (helper.lives && helper.state === "runs" && helper.silent === null) helper.write(...calls(`toolu_${++this.#calls}`, "Bash", { command: "bun test" })); }
  runs(helper: Helper): void {
    if (!helper.lives || helper.state !== "runs" || helper.silent !== null) return;
    const call = `toolu_${++this.#calls}`, id = `b${this.#calls}c0de`;
    helper.write(...calls(call, "Bash", { command: "bun run test", run_in_background: true }));
    helper.write(...answers(call, `Command running in background with ID: ${id}.`, { stdout: "", stderr: "", backgroundTaskId: id }));
    helper.commands.push(id);
  }
  /** The end of what it runs is told to it, which goes on by that, or in the record of the lead alone. */
  over(helper: Helper, own: boolean): void {
    const id = helper.commands.shift();
    if (id === undefined) return;
    const told = notice(id, 'Background command "bun run test" completed (exit code 0)', "completed"), waits = helper.name === null && helper.state !== "runs";
    if (!own) this.#lead("queue-operation", "", { operation: "enqueue", message: undefined, content: told });
    else { helper.write("user", told); if (helper.lives) Object.assign(helper, { state: "runs", silent: null }); }
    // one without a name that waited for it is over as well, unless it was told to it
    if (waits && !own && helper.commands.length === 0) { this.#lead("queue-operation", "", { operation: "enqueue", message: undefined, content: notice(helper.id, 'Agent "Task" finished', "completed") }); helper.lives = false; }
  }
  stops(helper: Helper, by: number, fails: boolean, says: boolean): void {
    if (!helper.lives || (helper.name === null && helper.state !== "runs")) return;
    const call = `toolu_${++this.#calls}`, asked = helper.name === null ? helper.id : [helper.id, helper.name, `${helper.name}@session-1`, helper.name][by]!;
    this.#lead(...calls(call, "TaskStop", { task_id: asked }));
    if (fails) { this.#lead(...answers(call, "No task found", { task_id: helper.id }, true)); this.works = true; return; }
    this.#lead(...answers(call, "{}", { message: "Successfully stopped task", task_id: helper.name === null ? helper.id : `t${this.#calls}glut`, task_type: helper.name === null ? "local_agent" : "in_process_teammate", command: "Look" }));
    if (helper.state === "runs" && says && helper.silent === null) { setSystemTime(Date.now() + 100); helper.write("user", [{ type: "text", text: "[Request interrupted by user]" }]); }
    // where it rested before that, and nobody has said so yet, that is told once it is
    if (helper.commands.length > 0) helper.silent = null;
    if (helper.state === "runs" || helper.commands.length > 0) helper.state = "cancelled";
    Object.assign(helper, { commands: [], lives: helper.name !== null });
    this.works = true;
  }
  /** Its lead asks it to go, which it does or not. */
  leaves(helper: Helper, refuses: boolean): void {
    if (!helper.lives || helper.name === null) return;
    const request_id = `shutdown-${++this.#calls}@${helper.name}`, call = `toolu_${this.#calls}`;
    helper.write("user", from("team-lead", JSON.stringify({ type: "shutdown_request", request_id })));
    helper.write(...calls(call, "SendMessage", { type: "shutdown_response", approve: !refuses }));
    const told = { success: !refuses, message: refuses ? "Shutdown rejected" : `Shutdown approved. Sent confirmation to team-lead. Agent ${helper.name} is now exiting.`, request_id };
    helper.write(...answers(call, JSON.stringify(told), told));
    Object.assign(helper, refuses ? { state: "runs", silent: null } : { state: "done", commands: [], silent: null });
  }
  /** Claude is started anew in this conversation: what ran in the one before ended with that. */
  startsAnew(): void {
    this.works = false;
    this.#late.length = 0;
    for (const one of this.own) if (one.state === "runs") one.state = "lost";
    for (const helper of this.helpers) {
      if (helper.state === "runs" || helper.commands.length > 0) helper.state = "lost";
      Object.assign(helper, { commands: [], lives: false, silent: null });
    }
  }
  /** How all of it stands for Claude: a helper that waits for what it started has not ended. */
  get stands(): [string, Task["state"]][] { return [...this.own.map(({ id, state }): [string, Task["state"]] => [id, state]), ...this.helpers.map(({ id, state, commands }): [string, Task["state"]] => [id, commands.length > 0 && state !== "lost" ? "runs" : state])]; }
}

/** What happens there, of Claude itself, and of the one of its helpers that `who` says. */
const HAPPENS = {
  "is started": (claude, _, { called, about }) => { if (claude.helpers.length < 3) claude.starts(called[claude.helpers.length]!, about); },
  "ends its turn": (claude, { how, late }, _, helper) => { if (helper) claude.ends(helper, (["well", "with an error", "stopped at the terminal", "without a word"] as const)[how]!, late); },
  "hears something": (claude, { how }, _, helper) => { if (helper) claude.hears(helper, how); },
  "uses a tool": (claude, _, __, helper) => { if (helper) claude.uses(helper); },
  "runs a command": (claude, _, __, helper) => { if (helper) claude.runs(helper); },
  "its command is over": (claude, { late }, _, helper) => { if (helper) claude.over(helper, late); },
  "is stopped": (claude, { how, late, says }, _, helper) => { if (helper) claude.stops(helper, how, late, says); },
  "is to leave": (claude, { late }, _, helper) => { if (helper) claude.leaves(helper, late); },
  "a person asks": (claude, { says }) => { claude.asks(says); },
  "a person quotes a note": (claude) => { claude.asks(false, '<hc from="t7 docs">The docs are written.</hc> Who is that?'); },
  "herdr-core types a note": (claude, { how, says }) => { claude.hearsOfAnother(how, says); },
  "Claude rests": (claude) => { claude.rests(); },
  "a notice comes": (claude) => { claude.comes(); },
  "Claude runs a command": (claude) => { claude.runsOne(); },
  "Claude's command is over": (claude, { late }) => { claude.endsOne(late); },
  "Claude is started anew": (claude) => { claude.startsAnew(); },
} satisfies Record<string, (claude: Scene, event: { how: number; late: boolean; says: boolean }, usual: { called: readonly (string | null)[]; about: boolean }, helper: Helper | undefined) => void>;
type What = keyof typeof HAPPENS;
interface Event { what: What; who: number; how: number; late: boolean; says: boolean }
const events = (...all: What[]): fc.Arbitrary<Event[]> => fc.array(fc.record({ what: fc.constantFrom(...all), who: fc.nat(2), how: fc.nat(3), late: fc.boolean(), says: fc.boolean() }), { maxLength: 9 });
const plain = { who: 0, how: 0, late: false, says: false }, scene = (...all: What[]): Event[] => all.map((what) => ({ ...plain, what }));
const names = fc.option(fc.constantFrom(...["reviewer", "a1", "검토 2", "team-lead-2"] as string[]), { nil: null });

interface Usual { called: readonly (string | null)[]; about: boolean; /** Somebody has its page open. */ isOpen: boolean; /** Somebody has begun to write in its terminal, and nothing under the line counts what goes on. */ isTyped: boolean }
const usual: { called: [string | null, string | null, string | null]; about: boolean; isOpen: boolean; isTyped: boolean } = { called: ["reviewer", null, null], about: true, isOpen: true, isTyped: false };
const usually = fc.record({ called: fc.tuple(names, names, names), about: fc.boolean(), isOpen: fc.boolean(), isTyped: fc.boolean() });

/** Plays a scene, and looks at the pane after each thing that happens there. `knows`: whether anybody can tell by then when the program began. */
async function plays(now: Usual, all: readonly Event[], knows = (_step: number): boolean => true): Promise<void> {
  const start = Date.now(), rule = "─".repeat(40);
  let later = 0, anew = 0, processes: { pid: number; argv: string[] }[] = [], isKnown = true;
  const goes = (): void => { later += 60_000; setSystemTime(start + later); };
  goes();
  const claude = new Scene();
  let record = claude.path;
  const isBusy = (): boolean => claude.works || claude.helpers.some(({ state, lives, silent }) => lives && state === "runs" && silent === null);
  const shells = (): number => claude.helpers.reduce((sum, { commands }) => sum + commands.length, claude.own.filter(({ state }) => state === "runs").length);
  const screen = async (): Promise<string> => ["● It is under way.", "", rule, `❯ ${now.isTyped ? "And then" : ""}`, rule, now.isTyped ? "" : `  ⏵⏵ bypass permissions on${shells() > 0 ? ` · ${shells()} shell${shells() > 1 ? "s" : ""}` : ""} · ← for agents`].join("\n");
  const runtime = {
    kind: "herdr", history: screen, screen, state: async () => ({ agent: "claude", status: isBusy() ? "working" : "done", mark: "1", since: 1 }),
    running: async () => ({ folder: "/shop", processes, session: null, held: async () => record }),
  } as unknown as Runtime, chats = new Chats(runtime);
  const looks = async (what: string, chats: Chats, isOpen: boolean): Promise<void> => {
    // until somebody can tell when this program began nobody knows that what the one before ran is over
    const stands = claude.stands.map(([id, state]): [string, Task["state"]] => [id, state === "lost" && !isKnown ? "runs" : state]), runs = stands.filter(([, state]) => state === "runs").map(([id]) => id);
    // of what an earlier turn started without a name nobody waits for the end, and where nothing tells it yet the screen knows that one rests
    const counts = claude.own.some(({ id, turn }) => runs.includes(id) && turn === claude.turn) || claude.helpers.some(({ id, name, turn, silent, commands }) => runs.includes(id) && (now.isTyped || silent === null || commands.length > 0) && (name !== null || turn === claude.turn));
    const status = isBusy() ? "working" as const : "done" as const, pane: Pane = { kind: "pane", id: "p", agent: { id: "claude", name: "Claude Code" }, status, title: "Fix", folder: "/shop" };
    if (isKnown) {
      const [told] = await new Rests(runtime, chats).of([pane], new Map([["p", "1"]]));
      expect([what, told!.status, told!.background ?? false]).toEqual([what, claude.works || counts ? "working" : status, !claude.works && counts]);
    }
    if (!isOpen) return;
    const { tasks } = await chats.work("p");
    expect([what, Object.fromEntries(tasks.map(({ id, state }) => [id, state]))]).toEqual([what, Object.fromEntries(stands)]);
    expect([what, (await chats.closes("p")).goesOn]).toEqual([what, runs.length > 0]);
  };
  for (const [step, event] of all.entries()) {
    goes();
    HAPPENS[event.what](claude, event, now, claude.helpers[event.who % Math.max(1, claude.helpers.length)]);
    if (event.what === "Claude is started anew") [anew, isKnown, processes] = [Date.now(), false, [{ pid: 7 + later, argv: ["claude", "--resume"] }]];
    began(knows(step) ? anew : null);
    isKnown ||= knows(step);
    await looks(event.what, chats, now.isOpen);
  }
  // for a server that has just started all is the same, and each helper can be read
  began(anew);
  goes();
  began(anew);
  isKnown = true;
  record = claude.copied();
  const fresh = new Chats(runtime);
  await looks("a new server", fresh, true);
  for (const { id, title } of claude.helpers) expect([(await fresh.work("p")).tasks.find((task) => task.id === id), (await fresh.helper("p", id, {}))?.entries[0]]).toMatchObject([{ title, talks: true }, { text: "Look" }]);
}
const posix = process.platform !== "win32";

it.skipIf(!posix)("tells what goes on behind a Claude as its record and those of its helpers have it, whatever a helper is called and however it ends (#1319, #764)", async () => {
  const all = events("is started", "is started", "ends its turn", "ends its turn", "hears something", "uses a tool", "runs a command", "its command is over", "is stopped", "is to leave", "a person asks", "Claude rests", "Claude rests", "a notice comes", "Claude is started anew");
  await fc.assert(fc.asyncProperty(usually, all, async (now, events) => { await plays(now, [...scene("is started"), ...events]); }), { numRuns: 40, examples: [
    // it works on after its lead has said all; it is stopped by its name in the midst of a command, or asked to leave
    [usual, scene("uses a tool", "Claude rests")], [{ ...usual, about: false }, scene("runs a command", "is stopped", "Claude rests").map((one) => ({ ...one, how: 1 }))], [usual, scene("ends its turn", "is to leave", "Claude rests")],
    [{ ...usual, called: [null, null, null] }, scene("uses a tool", "Claude rests", "ends its turn")],
    // only the word of its rest tells that; and it was to be stopped, which failed
    [usual, scene("ends its turn", "Claude rests").map((one) => ({ ...one, how: 3 }))], [usual, scene("is stopped", "Claude rests").map((one) => ({ ...one, late: true }))],
    // what stopped it stands far up in the turn before, and the list alone is looked at
    [{ ...usual, isOpen: false, isTyped: true }, scene("uses a tool", "is stopped", "a person asks", "Claude rests").map((one) => ({ ...one, says: one.what === "a person asks" }))],
    // it rested already; somebody writes to it again, also before the word of its rest has come
    [usual, scene("ends its turn", "is stopped", "hears something")], [usual, scene("is stopped", "hears something")], [usual, scene("ends its turn", "hears something", "a notice comes").map((one) => ({ ...one, late: true }))],
    // what it started goes on without it, until that ends or somebody stops both
    [usual, scene("runs a command", "ends its turn", "Claude rests", "its command is over")], [usual, scene("runs a command", "is stopped", "hears something", "ends its turn").map((one) => ({ ...one, says: true }))],
    // another one has its name
    [{ ...usual, called: ["reviewer", "reviewer", null] }, scene("is stopped", "is started", "Claude rests")], [{ ...usual, called: ["reviewer", "reviewer", null] }, [...scene("Claude is started anew", "is started"), { ...plain, what: "ends its turn", who: 1 }]],
  ] });
}, 60_000);

it.skipIf(!posix)("counts what a Claude has going until it is over or a person says something new, whatever herdr-core types into it meanwhile (#4050)", async () => {
  const all = events("Claude runs a command", "Claude runs a command", "Claude's command is over", "is started", "herdr-core types a note", "herdr-core types a note", "a person asks", "a person quotes a note", "Claude rests", "Claude rests");
  await fc.assert(fc.asyncProperty(usually, all, async (now, events) => { await plays({ ...now, called: [null, null, null] }, events); }), { numRuns: 30, examples: [
    [usual, scene("Claude runs a command", "Claude rests", "herdr-core types a note", "Claude rests")], [usual, scene("Claude runs a command", "Claude rests", "a person quotes a note", "Claude rests")],
    [{ ...usual, isOpen: false }, scene("Claude runs a command", "Claude rests", "herdr-core types a note", "Claude rests").map((one) => ({ ...one, says: true }))],
  ] });
}, 60_000);

it.skipIf(!posix)("knows that what a program ran is over once anybody can tell when the one of now began, however often nobody could (#702)", async () => {
  const all = events("Claude runs a command", "is started", "Claude rests", "Claude is started anew", "Claude is started anew");
  await fc.assert(fc.asyncProperty(usually, all, fc.array(fc.boolean(), { minLength: 9, maxLength: 9 }), async (now, events, told) => { await plays({ ...now, isOpen: true }, events, (step) => told[step] ?? true); }), { numRuns: 20, examples: [
    [usual, scene("Claude runs a command", "Claude is started anew", "Claude rests"), [true, false]],
  ] });
}, 60_000);
