import { afterAll, expect, it } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { swarmOf } from "./swarm.ts";

type Json = Record<string, unknown>;
const folder = realpathSync(mkdtempSync(join(tmpdir(), "agy-swarm-")));
afterAll(() => rmSync(folder, { recursive: true }));

const OWN = "11111111-1111-4111-8111-111111111111", READER = "22222222-2222-4222-8222-222222222222", WRITER = "33333333-3333-4333-8333-333333333333";
const NOW = Date.parse("2026-12-30T02:00:00Z"), TIMES = "Created At: 2026-12-30T01:41:45+09:00\nCompleted At: 2026-12-30T01:41:50+09:00\nDuration: 5s\n";
const step = (index: number, type: string, content: string, more: Json = {}): Json => ({ step_index: index, type, status: "DONE", created_at: new Date(NOW - 600_000 + index * 1_000).toISOString(), content, ...more });
const calls = (index: number, ...names: (string | [string, Json])[]): Json => step(index, "PLANNER_RESPONSE", "", { tool_calls: names.map((name) => typeof name === "string" ? { name, args: {} } : { name: name[0], args: name[1] }) });
const answer = (index: number, words = "ok", status = "DONE"): Json => step(index, "GENERIC", TIMES + words, { status });
const says = (index: number): Json => step(index, "PLANNER_RESPONSE", "Done.");
const told = (index: number, words: string, sender = "system"): Json => step(index, "SYSTEM_MESSAGE", `<SYSTEM_MESSAGE>\n[Message] sender=${sender} content=${words}\n</SYSTEM_MESSAGE>`, { source: "SYSTEM" });
const command = (index: number): Json => answer(index, `Tool is running as a background task with task id: ${READER}/task-${index}`, "RUNNING");
const rests = (index: number): Json[] => [calls(index, "swarm_wait"), answer(index + 1, "Waiting for any message posted after #3.")];

function swarm() {
  const brain = mkdtempSync(join(folder, "brain-")), part = (id: string, name: string): string => join(brain, id, ".system_generated", name), log = (id: string): string => join(part(id, "logs"), "transcript_full.jsonl");
  const raw = (id: string, text: string): void => { mkdirSync(part(id, "logs"), { recursive: true }); appendFileSync(log(id), text); };
  const roster = (members: Json): void => { mkdirSync(part(OWN, "swarm"), { recursive: true }); writeFileSync(join(part(OWN, "swarm"), "members.json"), JSON.stringify({ members: { coordinator: { conversation_id: OWN, role: "coordinator" }, ...members } })); };
  roster({ reader: { conversation_id: READER, role: "worker" } });
  const look = (now = NOW) => swarmOf(log(OWN), now);
  return { brain, part, log, raw, roster, look, write: (id: string, ...lines: Json[]): void => raw(id, lines.map((line) => `${JSON.stringify(line)}\n`).join("")), state: (now = NOW) => look(now).workers.map(({ title, state }) => `${title} ${state}`).join() };
}

it("tells each on the roster as it works, rests, is woken in the same second and is killed, whoever added it", () => {
  const { write, roster, state, look } = swarm(), both = (more: Json = {}): void => roster({ reader: { conversation_id: READER, role: "worker", model: "gemini-4-neon-high", ...more }, writer: { conversation_id: WRITER, role: "worker", added_by: "reader", ...more }, odd: { conversation_id: "../elsewhere", role: "worker" } });
  both();
  expect([state(), look().complete]).toEqual(["reader runs,writer runs", false]);
  write(READER, told(1, "You have just started."), ...rests(2));
  write(WRITER, calls(2, "read_file"));
  expect([state(), look().complete]).toEqual(["reader done,writer runs", true]);
  const second = says(5)["created_at"];
  write(READER, { ...told(4, "[swarm] new board message #4"), created_at: second });
  write(WRITER, answer(3), says(5));
  expect(state()).toBe("reader runs,writer done");
  write(READER, { ...says(5), created_at: second }, { ...told(6, "[swarm] new board message #5"), created_at: second });
  expect(state()).toBe("reader runs,writer done");
  expect(look().workers[0]).toMatchObject({ id: READER, model: "gemini-4-neon-high", began: Date.parse(String(second)), ended: null });
  both({ killed: true });
  expect(state().split(",").sort()).toEqual(["reader cancelled", "writer done"]);
  // one that ended a day ago nobody asks for
  expect(state(NOW + 25 * 3_600_000)).toBe("");
});

it("ends a turn by the rule of Antigravity's own board", () => {
  const states = (...lines: Json[]): string => { const { write, state } = swarm(); write(READER, ...lines); return state(); };
  // all answers of the batch must be there, and its own must be well
  expect(states(calls(1, "swarm_wait", "read_file"), answer(2, "Waiting for any message posted after #3."))).toBe("reader runs");
  expect(states(calls(1, "swarm_wait", "read_file"), answer(2, "Waiting for any message posted after #3."), answer(3))).toBe("reader done");
  expect(states(calls(1, "swarm_wait"), answer(2, "No such swarm", "ERROR"))).toBe("reader runs");
  // another tool may answer with such words
  expect(states(calls(1, "read_file"), answer(2, "Waiting for any message posted after #3."))).toBe("reader runs");
  // a card for the screen wakes nobody
  expect(states(...rests(1), step(3, "SYSTEM_MESSAGE", "", { source: "SYSTEM_SDK" }))).toBe("reader done");
  expect(states(...rests(1), step(3, "SYSTEM_MESSAGE", "", { source: "SYSTEM_SDK", media: [{}] }))).toBe("reader runs");
  // somebody stopped it, or said no
  expect(states(calls(1, "run_command", "read_file"), answer(2, "", "CANCELED"), answer(3))).toBe("reader done");
  expect(states(calls(1, "run_command"), { ...answer(2, "", "ERROR"), error: "run_command: user denied permission" })).toBe("reader done");
  // it tries again after most errors, and one that stands last for a minute has stopped it
  expect(states(calls(1, "read_file"), step(595, "ERROR_MESSAGE", "", { error: "Overloaded" }))).toBe("reader runs");
  expect(states(calls(1, "read_file"), step(3, "ERROR_MESSAGE", "", { error: "Overloaded" }))).toBe("reader failed");
  // but not what it had started
  expect(states(calls(1, "run_command"), command(2), step(3, "ERROR_MESSAGE", "", { error: "Overloaded" }))).toBe("reader runs");
});

it("counts a command of its own as work until its end, however that is told, but no server and no timer", () => {
  const { write, state, part } = swarm();
  write(READER, calls(1, ["run_command", { IsDaemon: true }], ["schedule", { CronExpression: "*/5 * * * *" }]), command(2), command(3), says(4));
  expect(state()).toBe("reader done");
  write(READER, calls(5, "run_command", "run_command", "run_command"), command(6), command(7), command(8), says(9));
  expect(state()).toBe("reader runs");
  write(READER, told(10, `Task id "${READER}/task-6" finished with result:\nok`, `${READER}/task-6`), calls(11, ["manage_task", { Action: "kill", TaskId: "task-7" }]), answer(12, "Killed."), says(13));
  expect(state()).toBe("reader runs");
  // a word that wakes nobody lies beside the record
  mkdirSync(join(part(READER, "messages"), "undelivered"), { recursive: true });
  writeFileSync(join(part(READER, "messages"), "undelivered", "one"), "");
  writeFileSync(join(part(READER, "messages"), "one.json"), JSON.stringify({ sender: `${READER}/task-8`, content: `Task id "${READER}/task-8" was canceled` }));
  expect(state()).toBe("reader done");
});

it("does not call it all read while a line is being written, and finds a command far back in a long record", () => {
  const { write, raw, state, look } = swarm(), wakes = JSON.stringify(told(8, "[swarm] new board message #4"));
  write(READER, calls(1, "run_command"), command(2), calls(3, "read_file"), answer(4, "x".repeat(6_000_000)), says(5));
  expect([state(), look().complete]).toEqual(["reader runs", true]);
  write(READER, told(6, "[Notice] All your subagents and background tasks have been stopped due to server restart."), says(7));
  expect([state(), look().complete]).toEqual(["reader done", true]);
  raw(READER, wakes.slice(0, 50));
  expect([state(), look().complete]).toEqual(["reader done", false]);
  raw(READER, `\n${"y".repeat(5_000_000)}\n`);
  // what stood there may have woken it
  expect(look().complete).toBe(false);
  write(READER, says(8));
  expect(look().complete).toBe(true);
  raw(READER, `${wakes}\n`);
  expect([state(), look().complete]).toEqual(["reader runs", true]);
});

it("keeps to the roster it knew while that is being written, and says that it could not read it", () => {
  const { write, state, look, part } = swarm(), path = join(part(OWN, "swarm"), "members.json");
  write(READER, calls(1, "read_file"));
  expect([state(), look().complete]).toEqual(["reader runs", true]);
  for (const text of ["", '{"members": {"rea']) { writeFileSync(path, text); expect([state(), look().complete]).toEqual(["reader runs", false]); }
  rmSync(path);
  expect(look()).toEqual({ workers: [], complete: true });
});

it("says of nobody that it rests before it was read to its end", () => {
  const { roster, write, state, look } = swarm();
  roster({ reader: { conversation_id: READER, role: "worker", wake_mode: "mentions" } });
  for (let i = 1; i < 40; i += 2) write(READER, calls(i, "read_file"), answer(i + 1, "x".repeat(1_000_000)));
  write(READER, ...rests(41));
  expect([state(), look().complete]).toEqual(["reader runs", true]);
  expect(state()).toBe("reader done");
});

it("loses no line where what is read at once ends in its midst", () => {
  const { roster, raw, write, state, look } = swarm(), MB = 1024 * 1024, ids = [4, 5, 6].map((n) => `${n}0000000-0000-4000-8000-000000000000`);
  roster(Object.fromEntries([...ids, READER].map((id, i) => [`w${i}`, { conversation_id: id, role: "worker" }])));
  const filled = (size: number, last: Json): string => { const end = `${JSON.stringify(last)}\n`, head = JSON.stringify(answer(1, "")).slice(0, -2); return `${head}${"x".repeat(size - end.length - head.length - 3)}"}\n${end}`; };
  // 64 bytes are left of all that is read at once when the line that tells of the command begins
  for (const [i, id] of ids.entries()) raw(id, filled(4 * MB - (i === 0 ? 64 : 0), says(2)));
  raw(READER, filled(4 * MB - 64, calls(3, "run_command")));
  write(READER, command(4), says(5));
  for (let i = 0; i < 3; i++) look();
  expect([look().complete, state().split(",").at(-1)]).toEqual([true, "w3 runs"]);
});

it("goes by the roster where a worker has no record, and follows no link out of the folder of the conversations", () => {
  const { roster, state, look, write, brain, log } = swarm();
  roster({ reader: { conversation_id: READER, role: "worker", wake_mode: "mentions" } });
  expect([state(Date.now()), look().complete]).toEqual(["reader done", false]);
  write(READER, calls(1, "read_file"));
  expect(state()).toBe("reader runs");
  renameSync(join(brain, READER), join(folder, "elsewhere"));
  symlinkSync(join(folder, "elsewhere"), join(brain, READER));
  expect([state(Date.now()), look().complete]).toEqual(["reader done", false]);
  expect(swarmOf(log(WRITER))).toEqual({ complete: true, workers: [] });
});
