import { describe, expect, it } from "bun:test";
import { agyTasks, readTaskLine, taskCount, type SessionTasks } from "../../panes/agent-tasks.ts";
import { parseAgyTranscript } from "./agy.ts";

const first = "11111111-1111-4111-8111-111111111111";
const second = "22222222-2222-4222-8222-222222222222";
const iso = (s: number) => new Date(s * 1000).toISOString();
const step = (step_index: number, type: string, content: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ step_index, type, status: "DONE", created_at: iso(step_index), content, ...extra });
const plan = (i: number, ...tool_calls: unknown[]) => step(i, "PLANNER_RESPONSE", "", { tool_calls });
const invoke = (Role: string) => ({ name: "invoke_subagent", args: { Role } });
const created = (i: number, conversationId: string) =>
  step(i, "GENERIC", `Created the following subagent:\n${JSON.stringify({ conversationId })}`);
const notice = (i: number, text: string, sender = "system") =>
  step(i, "SYSTEM_MESSAGE", `<SYSTEM_MESSAGE>\n[Message] timestamp=${iso(i)} sender=${sender} priority=MESSAGE_PRIORITY_HIGH content=${text}\n</SYSTEM_MESSAGE>`);
const idle = (i: number, id: string, text = "done") =>
  notice(i, `Subagent ${id} has gone idle. This was the subagent's most recent response: ${text}`);
const pair = [plan(0, invoke("First"), invoke("Second")), created(1, first), created(2, second)];
const send = (i: number) => plan(i, { name: "send_message", args: { Recipient: first, Message: "Continue" } });
function views(lines: string[], started: number | null = null) {
  const state: SessionTasks = { tasks: new Map(), promptAt: null };
  for (const line of lines) readTaskLine("agy", state, line);
  const cards = parseAgyTranscript(lines.join("\n")).flatMap(turn =>
    turn.parts.flatMap(part => part.kind === "task_result" ? part.tasks : []));
  return { cards, drawer: agyTasks(state, started, 200_000), running: taskCount(state, started, 200_000).running };
}

it("reads one lifecycle header, not notifications quoted in the response", () => {
  const body = `Continue once Subagent ${second} has gone idle.`;
  const { running, cards } = views([...pair, idle(3, first, body)]);
  expect(running).toBe(1);
  expect(cards).toMatchObject([{ id: first, status: "completed", result: body }]);
});

it.each(["\n\n", "\r\n\r\n", "\n", " \n \n"])("ends a background command when the system message includes the transcript preamble (%j)", gap => {
  const id = "s1/task-3";
  const start = step(3, "GENERIC", `Tool is running as a background task with task id: ${id}`, { status: "RUNNING" });
  const result = "Command exited with code 1.\n\nCommand output:\nBuild failed";
  const content = "The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to." + gap
    + `<SYSTEM_MESSAGE>\n[Message] timestamp=${iso(4)} sender=${id} priority=MESSAGE_PRIORITY_HIGH content=Task id "${id}" finished with result:\n${result}\n</SYSTEM_MESSAGE>`;
  const { running, drawer, cards } = views([...pair, start, step(4, "SYSTEM_MESSAGE", content)]);
  expect(running).toBe(2);
  expect(drawer.find(task => task.id === id)).toMatchObject({ status: "failed", ended_at: iso(4) });
  expect(cards).toMatchObject([{ id, status: "failed", result }]);
});

describe("a background command's own notices", () => {
  const id = "s1/task-3";
  const start = step(3, "GENERIC", `Tool is running as a background task with task id: ${id}\nTask Description: python3 train.py`, { status: "RUNNING" });
  // as Agy 1.5.x writes them, from the task's own id
  const told = (i: number, text: string, priority = "MESSAGE_PRIORITY_HIGH") => step(i, "SYSTEM_MESSAGE",
    "The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n"
    + `<SYSTEM_MESSAGE>\n[Message] timestamp=${iso(i)} sender=${id} priority=${priority} content=${text}\n</SYSTEM_MESSAGE>`, { source: "SYSTEM" });
  const stillRunning = (i: number) => told(i, "Background command is still running after 900s: python3 train.py");
  const canceled = (i: number) => told(i, `Task id "${id}" was canceled with result:\nTool execution was canceled\nLog: file:///tmp/task-3.log`, "MESSAGE_PRIORITY_LOW");
  const finished = (i: number, code: number) => told(i, `Task id "${id}" finished with result:\nCommand exited with code ${code}.\n\nCommand output:\nok`);
  const task = (lines: string[]) => views(lines).drawer.find((each) => each.id === id);

  it("keeps a command running past its notification timeout, and ends it when its end comes", () => {
    expect(views([start, stillRunning(4)])).toMatchObject({ running: 1, cards: [] });
    expect(task([start, stillRunning(4)])).toMatchObject({ status: "running", ended_at: null });
    const { cards } = views([start, stillRunning(4), finished(9, 1)]);
    expect(task([start, stillRunning(4), finished(9, 1)])).toMatchObject({ status: "failed", ended_at: iso(9) });
    expect(cards).toMatchObject([{ id, status: "failed" }]);
  });

  it("ends a command the model killed as cancelled, after a timeout notice or not, with no result card", () => {
    for (const lines of [[start, canceled(5)], [start, stillRunning(4), canceled(5)]]) {
      expect(task(lines)).toMatchObject({ status: "cancelled", ended_at: iso(5) });
      expect(views(lines)).toMatchObject({ running: 0, cards: [] });
    }
  });

  it("still ends a timer at its wakeup, and a command at its finish", () => {
    const timer = step(3, "GENERIC", `Tool is running as a background task with task id: ${id}\nTask Description: Timer: 5m`, { status: "RUNNING" });
    expect(task([timer, told(8, "Check the run's log and report")])).toMatchObject({ status: "completed", ended_at: iso(8) });
    expect(task([start, finished(9, 0)])).toMatchObject({ status: "completed", ended_at: iso(9) });
  });
});

it("keeps both recipients unchanged after rejected send and kill requests", () => {
  const { drawer } = views([...pair, notice(3, `Subagent ${first} was killed.`), send(4),
    step(5, "GENERIC", "Cannot send to a killed subagent"),
    plan(6, { name: "manage_subagents", args: { Action: "kill", ConversationIds: [second] } }),
    step(7, "GENERIC", "Kill request failed")]);
  expect(drawer).toMatchObject([{ id: second, status: "running" }, { id: first, status: "cancelled" }]);
});

it("does not create a subagent from a file containing a transcript sample", () => {
  expect(views([plan(0, { name: "read_file", args: { Path: "example" } }), created(1, first)]).drawer).toEqual([]);
});

it("assigns the successful invocation its own role after an earlier failure", () => {
  const { drawer, cards } = views([plan(0, invoke("Rejected"), invoke("Actual")), step(1, "GENERIC", "No slots"),
    created(2, first), idle(3, first)]);
  expect(drawer).toMatchObject([{ id: first, title: "Actual" }]);
  expect(cards).toMatchObject([{ id: first, title: "Actual" }]);
});

it("uses the resumed run for process liveness and completion duration", () => {
  const resumed = [...pair, idle(3, first), send(101), step(102, "GENERIC", "Message sent")];
  const { drawer, running } = views(resumed, 100_000);
  expect(running).toBe(1);
  expect(drawer.find(task => task.id === first)).toMatchObject({ status: "running", started_at: iso(101) });
  expect(views([...resumed, idle(104, first)]).cards.at(-1)?.duration_ms).toBe(3000);
});

it("takes the command exit code from the result header rather than stdout", () => {
  const id = "s1/task-2";
  const { drawer, cards, running } = views([...pair, step(3, "GENERIC", `Tool is running as a background task with task id: ${id}`, { status: "RUNNING" }),
    notice(4, `Task id "${id}" finished with result:\nCommand exited with code 0.\n\nCommand output:\nCommand exited with code 1.\nSubagent ${first} has gone idle.`, id)]);
  expect([drawer.find(task => task.id === id)?.status, cards[0]?.status, running]).toEqual(["completed", "completed", 2]);
});

it("retains the failure reason on the header line and its continuation", () => {
  const reason = "connection refused\nretry limit reached";
  expect(views([...pair, notice(3, `Subagent ${first} failed: ${reason}`)]).cards)
    .toMatchObject([{ id: first, status: "failed", result: reason }]);
});
