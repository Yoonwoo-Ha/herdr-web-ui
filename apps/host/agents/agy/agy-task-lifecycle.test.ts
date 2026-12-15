import { describe, expect, it } from "bun:test";
import { agyTasks, readTaskLine, taskCount, type SessionTasks } from "../../panes/agent-tasks.ts";
import { START_SLACK_MS } from "../../panes/agent-task-lines.ts";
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

describe("Agy's restart notice", () => {
  const RESTART = "[Notice] All your subagents and background tasks have been stopped due to server restart. If you want a subagent to continue working, it needs to be revived by sending it a new message. If resuming work, please check on status and restart as needed.";
  // as Agy 1.5.x writes it, from the restarted server's first turn
  const restart = (i: number, extra: Record<string, unknown> = { source: "SYSTEM" }) => step(i, "SYSTEM_MESSAGE",
    "The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n"
    + `<SYSTEM_MESSAGE>\n[Message] timestamp=${iso(i)} sender=system priority=MESSAGE_PRIORITY_LOW content=${RESTART}\n</SYSTEM_MESSAGE>`, extra);
  const command = (i: number, id = `s1/task-${i}`) => step(i, "GENERIC", `Tool is running as a background task with task id: ${id}\nTask Description: python3 upload.py`, { status: "RUNNING" });
  const timer = (i: number, wait: string) => step(i, "GENERIC", `Tool is running as a background task with task id: s1/task-${i}\nTask Description: Timer: ${wait}`, { status: "RUNNING" });
  const user = (i: number, text: string) => step(i, "USER_INPUT", `<USER_REQUEST>\n${text}\n</USER_REQUEST>`);
  const status = (drawer: ReturnType<typeof views>["drawer"], id: string) => drawer.find((task) => task.id === id);

  it("loses a command the restarted server stopped, though it began within the start slack of the new process (task-6660)", () => {
    // the command starts 46 s before the new Agy process, inside START_SLACK_MS, and Agy tells of the stop at the next turn
    const lines = [command(100), user(181, "run the upload yourself"), restart(181)];
    expect(views(lines.slice(0, 1), 146_000).running).toBe(1);
    const { drawer, running } = views(lines, 146_000);
    expect(running).toBe(0);
    expect(status(drawer, "s1/task-100")).toMatchObject({ status: "lost", ended_at: iso(181) });
  });

  it("leaves what starts after the notice, and what already ended, as they are", () => {
    const done = `Task id "s1/task-2" finished with result:\nCommand exited with code 0.`;
    const { drawer, running } = views([command(2), notice(3, done, "s1/task-2"), restart(10), command(11)]);
    expect(status(drawer, "s1/task-2")).toMatchObject({ status: "completed", ended_at: iso(3) });
    expect(status(drawer, "s1/task-11")).toMatchObject({ status: "running" });
    expect(running).toBe(1);
  });

  it("ignores the notice's words quoted by the person, a tool's output, another sender, or a record not from the system", () => {
    const quoted = `[Message] timestamp=${iso(5)} sender=system priority=MESSAGE_PRIORITY_LOW content=${RESTART}`;
    const { running } = views([command(2),
      user(3, RESTART), step(4, "GENERIC", quoted), step(5, "PLANNER_RESPONSE", quoted),
      step(6, "SYSTEM_MESSAGE", `<SYSTEM_MESSAGE>\n[Message] timestamp=${iso(6)} sender=s1/task-9 priority=MESSAGE_PRIORITY_LOW content=${RESTART}\n</SYSTEM_MESSAGE>`, { source: "SYSTEM" }),
      restart(7, { source: "MODEL" }), restart(8, {}),
      step(9, "SYSTEM_MESSAGE", `<SYSTEM_MESSAGE>\n[Message] sender=system content=Note: ${RESTART}\n</SYSTEM_MESSAGE>`, { source: "SYSTEM" })]);
    expect(running).toBe(1);
  });

  it("loses a pending timer and a subagent with the restart, and runs a revived subagent again", () => {
    const { drawer, running } = views([...pair.slice(0, 2), timer(3, "1h"), restart(10), send(11), step(12, "GENERIC", "Message sent.")]);
    expect(status(drawer, "s1/task-3")).toMatchObject({ status: "lost", ended_at: iso(10) });
    expect(status(drawer, first)).toMatchObject({ status: "running", started_at: iso(11) });
    expect(running).toBe(1);
  });

  /** the drawer and count at `now` seconds, the pane's process unknown */
  const at = (lines: string[], now: number) => {
    const state: SessionTasks = { tasks: new Map(), promptAt: null };
    for (const line of lines) readTaskLine("agy", state, line);
    return { drawer: agyTasks(state, null, now * 1000), running: taskCount(state, null, now * 1000).running };
  };

  it("loses a timer past its due time with no wakeup, at once, whether the notice comes within the due grace or after it", () => {
    // a 2 s timer due at 6 s: until 126 s its due grace keeps it running, after that its due time tells it completed
    const lines = [timer(4, "2s")];
    expect(at(lines, 7)).toMatchObject({ running: 1, drawer: [{ status: "running" }] });
    expect(at(lines, 127)).toMatchObject({ running: 0, drawer: [{ status: "completed", ended_at: iso(6) }] });
    // the restart notice in the grace, read right after it and once the grace is over
    for (const now of [8, 127]) expect(at([...lines, restart(7)], now)).toMatchObject({ running: 0, drawer: [{ status: "lost", ended_at: iso(7) }] });
    // and after the grace: the due time was no wakeup either
    expect(at([...lines, restart(130)], 131)).toMatchObject({ running: 0, drawer: [{ status: "lost", ended_at: iso(130) }] });
  });

  it("keeps a timer that woke before the restart completed at its wakeup", () => {
    const { drawer } = at([timer(4, "2s"), notice(6, "Check the run's log", "s1/task-4"), restart(8)], 9);
    expect(drawer).toMatchObject([{ id: "s1/task-4", status: "completed", ended_at: iso(6) }]);
  });

  it("never ends a task before it began: one read before a notice that comes late but started after it keeps running", () => {
    // recorded in this order: a command at 5 s, one at 15 s, then a restart notice stamped 10 s
    const { drawer, running } = views([command(5), command(15), restart(10)]);
    expect(status(drawer, "s1/task-5")).toMatchObject({ status: "lost", ended_at: iso(10) });
    expect(status(drawer, "s1/task-15")).toMatchObject({ status: "running", ended_at: null });
    expect(running).toBe(1);
    for (const task of drawer) if (task.ended_at !== null) expect(Date.parse(task.ended_at)).toBeGreaterThanOrEqual(Date.parse(task.started_at!));
  });

  it("loses a task started in the notice's own second and read before it, ending it no earlier than it began", () => {
    expect(status(views([command(10), restart(10)]).drawer, "s1/task-10")).toMatchObject({ status: "lost", started_at: iso(10), ended_at: iso(10) });
  });

  it("changes nothing more on a repeated notice, and a later notice ends only what started since", () => {
    const { drawer, running } = views([command(5), restart(10), restart(10), command(15), restart(20), restart(20)]);
    expect(status(drawer, "s1/task-5")).toMatchObject({ status: "lost", ended_at: iso(10) });
    expect(status(drawer, "s1/task-15")).toMatchObject({ status: "lost", ended_at: iso(20) });
    expect(running).toBe(0);
  });

  it("keeps the 60 s start slack: a command begun more than a minute before the process is lost without any notice", () => {
    expect(START_SLACK_MS).toBe(60_000);
    expect(views([command(100)], 161_000).drawer).toMatchObject([{ status: "lost" }]);
  });
});
