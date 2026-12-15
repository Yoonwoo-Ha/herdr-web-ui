import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NO_JOBS, omoJobCount, omoJobsAfter, omoJobTasks, timesGiven, type OmoJobs } from "./omo-jobs.ts";
import { omoTurnAfter } from "../omo/omo-status.ts";
import { noTurn } from "./line-status.ts";

// How OmO background jobs end, read from the records an OmO 5.1 session file keeps (shapes copied from a real session).
const T0 = Date.parse("2026-12-13T13:40:00Z");
const iso = (s: number) => new Date(T0 + s * 1000).toISOString();
const play = (entries: object[]): OmoJobs => entries.reduce<OmoJobs>((jobs, entry) => omoJobsAfter(jobs, entry), NO_JOBS);
const started = (s: number, id: string) => ({ type: "message", timestamp: iso(s), message: { role: "toolResult", toolName: "bash", toolCallId: `c${s}`, content: [{ type: "text", text: `Command running in background with ID: ${id}` }] } });
const detached = (s: number, id: string) => ({ type: "message", timestamp: iso(s), message: { role: "toolResult", toolName: "eval", toolCallId: `e${s}`, content: [], details: { toolCalls: [{ name: "bash", args: { command: "make" }, resultPreview: `Command is still running; auto-detached to background with ID: ${id} (not killed)` }] } } });
const item = (id: string, s: number) => ({ id, label: id, startedAt: iso(s) });
const life = (s: number, background: unknown, extra: object = {}) => ({ type: "custom", customType: "session-lifecycle", timestamp: iso(s), data: { state: "running", persisted: true, restoring: false, waitingOn: background === undefined ? { children: 0, human: [] } : { children: 0, background, human: [] }, ...extra } });
const sessions = (items: object[], extra: object = {}) => ({ source: "terminal-background-sessions", activeCount: items.length, items, ...extra });
const monitors = (items: object[]) => ({ source: "terminal-monitors", activeCount: items.length, items });
const notice = (s: number, id: string, state: string) => ({ type: "custom_message", customType: "senpi-terminal:notification", timestamp: iso(s), content: `<system-reminder>Background terminal session ${id} finished: ${state}.\n</system-reminder>`, details: { ticketId: "t" } });
const call = (s: number, callId: string, name: string, bashId: string) => ({ type: "message", timestamp: iso(s), message: { role: "assistant", content: [{ type: "toolCall", id: callId, name, arguments: { bash_id: bashId } }] } });
const answer = (s: number, callId: string, toolName: string, text: string) => ({ type: "message", timestamp: iso(s), message: { role: "toolResult", toolName, toolCallId: callId, content: [{ type: "text", text }], details: {} } });
const cellDone = (s: number, body: string) => ({ type: "custom_message", customType: "senpi-codemode:notification", timestamp: iso(s), content: `Detached eval cell cell_x (js) completed.\n${body}`, details: { ticketId: "t" } });
const monitorStart = (s: number, id: string, description: string) => ({ type: "message", timestamp: iso(s), message: { role: "toolResult", toolName: "eval", toolCallId: `m${s}`, content: [], details: { toolCalls: [{ name: "monitor", args: { description }, resultPreview: `Monitor started with ID: ${id}` }] } } });
const summary = (s: number, id: string, description: string, word: string) => ({ type: "custom_message", customType: "senpi-monitor:notification", timestamp: iso(s), content: `<system-reminder>Monitor event(${description}): done\nwatcher ${word} (exit code 0)</system-reminder>`, details: { monitors: [{ id, description, kinds: ["line", "summary"] }] } });
/** every job in the order it was told: its id, its listed start (seconds after T0), and how it stands (status:rank) */
const jobs = (state: OmoJobs) => [...state.running, ...state.ended].sort((a, b) => a.seq - b.seq)
  .map((job) => [job.id, job.startedAt === undefined ? null : (job.startedAt - T0) / 1000, job.ended ? `${job.ended.status}${job.ended.rank ? `:${job.ended.rank}` : ""}` : "running"]);

describe("OmO's live lists", () => {
  it("skip a snapshot with no background list, and end a seen job on a background list without its source", () => {
    const state = play([started(1, "bash_1"), life(1, [sessions([item("bash_1", 1)])]), life(5, undefined), life(9, [])]);
    expect(jobs(state)).toEqual([["bash_1", 1, "ended"]]);
    expect(state.ended[0]!.ended!.at).toBe(T0 + 9_000);
    expect(omoJobTasks(state, null).map((task) => task.status)).toEqual(["ended"]);
  });

  it("neither bind nor end from an incomplete list: items short of the count, omitted items, no startedAt, or no items", () => {
    for (const incomplete of [
      sessions([item("bash_1", 1)], { activeCount: 2 }), sessions([item("bash_1", 1)], { omittedItems: 1 }),
      sessions([{ id: "bash_1", label: "x" }]), { source: "terminal-background-sessions", activeCount: 1 },
    ]) expect(jobs(play([started(1, "bash_1"), life(2, [incomplete]), life(9, [])]))).toEqual([["bash_1", null, "running"]]);
  });

  it("ignore a restoring or unpersisted snapshot", () => {
    const state = play([started(1, "bash_1"), life(1, [sessions([item("bash_1", 1)])]), life(5, [], { restoring: true }), life(6, [], { persisted: false })]);
    expect(jobs(state)).toEqual([["bash_1", 1, "running"]]);
  });

  it("bind a listing written before its answer, and an auto-detached job started a minute before its answer", () => {
    const state = play([life(9, [sessions([item("bash_2", 9)])]), started(10, "bash_2"), life(70, [sessions([item("bash_3", 5)])]), detached(70, "bash_3"), life(80, [])]);
    expect(jobs(state)).toEqual([["bash_2", 9, "ended"], ["bash_3", 5, "ended"]]);
  });

  it("keep a job counted until the lists drop it, and the count follows", () => {
    const listed = play([started(1, "bash_1"), life(1, [sessions([item("bash_1", 1)])])]);
    expect(omoJobCount(listed, null)).toBe(1);
    expect(omoJobCount(omoJobsAfter(listed, life(9, [])), null)).toBe(0);
  });
});

describe("an id given again", () => {
  it("is two jobs, told apart by their startedAt", () => {
    const state = play([
      started(1, "bash_1"), life(1, [sessions([item("bash_1", 1)])]),
      started(50, "bash_1"), life(50, [sessions([item("bash_1", 1), item("bash_1", 50)])]), life(60, [sessions([item("bash_1", 50)])]),
    ]);
    expect(jobs(state)).toEqual([["bash_1", 1, "ended"], ["bash_1", 50, "running"]]);
  });

  it("holds an earlier job's late notice, ending neither", () => {
    const state = play([started(1, "bash_1"), life(1, [sessions([item("bash_1", 1)])]), life(20, []), started(50, "bash_1"), life(50, [sessions([item("bash_1", 50)])]), notice(55, "bash_1", "completed")]);
    expect(jobs(state)).toEqual([["bash_1", 1, "ended"], ["bash_1", 50, "running"]]);
  });

  it("holds a late notice for an unbound earlier job too, the earlier one closed by the new start", () => {
    const state = play([started(1, "bash_1"), started(50, "bash_1"), life(50, [sessions([item("bash_1", 50)])]), notice(55, "bash_1", "killed")]);
    expect(jobs(state)).toEqual([["bash_1", null, "ended"], ["bash_1", 50, "running"]]);
  });

  it("ends the one job a notice names when its id was given once", () => {
    const state = play([started(1, "bash_1"), life(1, [sessions([item("bash_1", 1)])]), notice(30, "bash_1", "exited_2"), life(31, [])]);
    expect(jobs(state)).toEqual([["bash_1", 1, "failed:id"]]);
  });

  it("never ends a newer listed job after the earlier one's result was told", () => {
    const state = play([
      started(1, "bash_1"), life(1, [sessions([item("bash_1", 1)])]), life(10, []), call(11, "o1", "bash_output", "bash_1"), answer(12, "o1", "bash_output", "status: completed exit_code: 0"),
      started(50, "bash_1"), life(50, [sessions([item("bash_1", 50)])]), notice(55, "bash_1", "completed"),
    ]);
    expect(jobs(state)).toEqual([["bash_1", 1, "completed:bound"], ["bash_1", 50, "running"]]);
  });

  it("never ends a newer listed job on a duplicate of the earlier one's notice", () => {
    const state = play([
      started(1, "bash_1"), life(1, [sessions([item("bash_1", 1)])]), notice(9, "bash_1", "completed"), life(10, []),
      started(50, "bash_1"), life(50, [sessions([item("bash_1", 50)])]), notice(51, "bash_1", "completed"),
    ]);
    expect(jobs(state)).toEqual([["bash_1", 1, "completed:id"], ["bash_1", 50, "running"]]);
  });

  it("holds a notice two jobs the lists ended could own, filling in neither", () => {
    const state = play([
      started(1, "bash_1"), life(1, [sessions([item("bash_1", 1)])]), started(30, "bash_1"), life(30, [sessions([item("bash_1", 1), item("bash_1", 30)])]), life(40, []),
      notice(41, "bash_1", "completed"),
    ]);
    expect(jobs(state)).toEqual([["bash_1", 1, "ended"], ["bash_1", 30, "ended"]]);
  });

  it("never ends a newer job not yet listed on an earlier one's late notice", () => {
    const state = play([
      started(1, "bash_1"), life(1, [sessions([item("bash_1", 1)])]), life(10, []), call(11, "o1", "bash_output", "bash_1"), answer(12, "o1", "bash_output", "status: completed exit_code: 0"),
      started(50, "bash_1"), notice(51, "bash_1", "completed"), life(52, [sessions([item("bash_1", 50)])]),
    ]);
    expect(jobs(state)).toEqual([["bash_1", 1, "completed:bound"], ["bash_1", 50, "running"]]);
  });

  it("leaves what an earlier state was given as it was, and a state built on an earlier one sees only its own starts", () => {
    const first = play([started(1, "bash_1")]);
    const second = omoJobsAfter(first, started(50, "bash_1"));
    const other = omoJobsAfter(first, started(60, "bash_2"));
    expect([timesGiven(first, "bash_1"), timesGiven(second, "bash_1"), timesGiven(other, "bash_1"), timesGiven(other, "bash_2"), timesGiven(second, "bash_2")]).toEqual([1, 2, 1, 1, 0]);
    // so the earlier state still ends its one bash_1 on a notice, and the later one holds it
    expect(jobs(omoJobsAfter(first, notice(70, "bash_1", "completed")))).toEqual([["bash_1", null, "completed:id"]]);
    expect(jobs(omoJobsAfter(second, notice(70, "bash_1", "completed")))).toEqual([["bash_1", null, "ended"], ["bash_1", null, "running"]]);
  });

  it("remembers an id given before even once that job is trimmed from the list", () => {
    const others = Array.from({ length: 25 }, (_, n) => [started(10 + n, `bash_${100 + n}`), notice(10.5 + n, `bash_${100 + n}`, "completed")]).flat();
    const state = play([started(1, "bash_1"), notice(2, "bash_1", "completed"), ...others, started(60, "bash_1"), life(60, [sessions([item("bash_1", 60)])]), notice(61, "bash_1", "completed")]);
    // the first bash_1 is gone from the ended list, but not from what was given: the notice is still held
    expect(state.ended.some((job) => job.id === "bash_1")).toBe(false);
    expect(state.running.map((job) => [job.id, job.ended])).toEqual([["bash_1", undefined]]);
  });
});

describe("bash_output and kill_bash", () => {
  it("find their job by the call's bash_id, with no jobWidget, and take only the ends they are known to tell", () => {
    const state = play([
      started(1, "bash_1"), started(2, "bash_2"), started(3, "bash_3"), started(4, "bash_4"),
      call(10, "o1", "bash_output", "bash_1"), answer(11, "o1", "bash_output", "status: completed exit_code: 0\nok"),
      call(12, "o2", "bash_output", "bash_2"), answer(13, "o2", "bash_output", "status: completed exit_code: 3"),
      call(14, "o3", "bash_output", "bash_3"), answer(15, "o3", "bash_output", "status: running"),
      call(16, "o4", "bash_output", "bash_4"), answer(17, "o4", "bash_output", "status: paused"),
    ]);
    expect(jobs(state)).toEqual([["bash_1", null, "completed:bound"], ["bash_2", null, "failed:bound"], ["bash_3", null, "running"], ["bash_4", null, "running"]]);
  });

  it("fill in the result of a job the lists ended", () => {
    const state = play([started(1, "bash_1"), life(1, [sessions([item("bash_1", 1)])]), life(20, []), call(30, "o1", "bash_output", "bash_1"), answer(31, "o1", "bash_output", "status: completed exit_code: 0")]);
    expect(jobs(state)).toEqual([["bash_1", 1, "completed:bound"]]);
  });

  it("answer for the job their call named, not a newer one of the same id", () => {
    const state = play([started(1, "bash_1"), call(5, "o1", "bash_output", "bash_1"), started(6, "bash_1"), answer(7, "o1", "bash_output", "status: completed exit_code: 0")]);
    expect(jobs(state)).toEqual([["bash_1", null, "completed:bound"], ["bash_1", null, "running"]]);
  });

  it("kill the job their call named, never a newer one of the id, also one ended meanwhile", () => {
    const state = play([
      started(1, "bash_1"), call(5, "k1", "kill_bash", "bash_1"), started(6, "bash_1"), answer(7, "k1", "kill_bash", "Killed bash_1."),
      started(20, "bash_2"), life(20, [sessions([item("bash_2", 20)])]), life(25, []), call(26, "k2", "kill_bash", "bash_2"), answer(27, "k2", "kill_bash", "Killed bash_2."),
    ]);
    // the first bash_1 ended (unknown) when the second was told, and bash_2 when the lists dropped it: the kill tells both
    expect(jobs(state)).toEqual([["bash_1", null, "cancelled:bound"], ["bash_1", null, "running"], ["bash_2", 20, "cancelled:bound"]]);
  });

  it("replace an id-only result with a bound one that differs", () => {
    const state = play([started(1, "bash_1"), life(1, [sessions([item("bash_1", 1)])]), life(10, []), notice(11, "bash_1", "completed"), call(12, "o1", "bash_output", "bash_1"), answer(13, "o1", "bash_output", "status: completed exit_code: 3")]);
    expect(jobs(state)).toEqual([["bash_1", 1, "failed:bound"]]);
  });

  it("take a newer job's own bash_output over an id-only notice that came first", () => {
    const state = play([
      started(1, "bash_1"), life(1, [sessions([item("bash_1", 1)])]), life(10, []), call(11, "o0", "bash_output", "bash_1"), answer(12, "o0", "bash_output", "status: completed exit_code: 0"),
      started(50, "bash_1"), life(50, [sessions([item("bash_1", 50)])]), life(60, []),
      notice(61, "bash_1", "completed"), call(62, "o1", "bash_output", "bash_1"), answer(63, "o1", "bash_output", "status: completed exit_code: 3"),
    ]);
    expect(jobs(state)).toEqual([["bash_1", 1, "completed:bound"], ["bash_1", 50, "failed:bound"]]);
  });
});

describe("an end the evidence came to first stays", () => {
  it("is not reopened by a listing of its own after a notice ended it", () => {
    const state = play([started(1, "bash_1"), life(1, [sessions([item("bash_1", 1)])]), notice(10, "bash_1", "completed"), life(11, [sessions([item("bash_1", 1)])])]);
    expect(jobs(state)).toEqual([["bash_1", 1, "completed:id"]]);
  });

  it("is not reopened by a running bash_output after the lists ended it, and a newer job of the id runs", () => {
    const state = play([
      started(1, "bash_1"), life(1, [sessions([item("bash_1", 1)])]), life(5, []), call(6, "o1", "bash_output", "bash_1"), answer(7, "o1", "bash_output", "status: running"),
      started(50, "bash_1"), life(50, [sessions([item("bash_1", 50)])]),
    ]);
    expect(jobs(state)).toEqual([["bash_1", 1, "ended"], ["bash_1", 50, "running"]]);
  });

  it("holds for a job that ended before its first listing", () => {
    const state = play([started(1, "bash_1"), notice(3, "bash_1", "completed"), life(4, [sessions([item("bash_1", 1)])])]);
    // bound to the listing that came after its end, it stays ended
    expect(jobs(state)).toEqual([["bash_1", 1, "completed:id"]]);
  });
});

describe("a listing of a job that already ended", () => {
  it("is that job's, so a new job of the id started within LOOKBACK binds its own listing and keeps running", () => {
    const state = play([
      started(1, "bash_1"), notice(3, "bash_1", "completed"), life(4, [sessions([item("bash_1", 1)])]), life(6, []),
      started(30, "bash_1"), life(31, [sessions([item("bash_1", 29)])]), life(40, [sessions([item("bash_1", 29)])]),
    ]);
    expect(jobs(state)).toEqual([["bash_1", 1, "completed:id"], ["bash_1", 29, "running"]]);
    expect(state.loose ?? []).toEqual([]);
  });
});

describe("a monitor's own result", () => {
  it("is read from a summary naming its command's bash id, by its one description, and held when two share it", () => {
    const state = play([
      monitorStart(1, "mon_A", "check A"), life(1, [monitors([item("mon_A", 1)])]), summary(9, "bash_7", "check A", "completed"), life(10, []),
      monitorStart(20, "mon_B", "same"), monitorStart(21, "mon_C", "same"), life(21, [monitors([item("mon_B", 20), item("mon_C", 21)])]), summary(30, "bash_8", "same", "killed"),
    ]);
    expect(jobs(state)).toEqual([["mon_A", 1, "completed:id"], ["mon_B", 20, "running"], ["mon_C", 21, "running"]]);
  });
});

describe("a start a detached cell's notice tells", () => {
  it("is a job once a listing binds it, and ends when the lists drop it", () => {
    const state = play([life(1, [monitors([item("mon_A", 1)])]), cellDone(3, "Monitor started with ID: mon_A"), life(20, [])]);
    expect(jobs(state)).toEqual([["mon_A", 1, "ended"]]);
  });

  it("stays unconfirmed when no listing ever holds it, as text a cell printed", () => {
    const state = play([cellDone(3, "Monitor started with ID: mon_B\nCommand running in background with ID: bash_9"), life(20, [])]);
    expect([jobs(state), state.unconfirmed?.map((job) => job.id)]).toEqual([[], ["mon_B", "bash_9"]]);
    expect(omoJobTasks(state, null)).toEqual([]);
  });

  it("is one job when it repeats the auto-detach its call's answer told, so the notice is not held", () => {
    const state = play([
      detached(10, "bash_5"), cellDone(10.004, "Command is still running; auto-detached to background with ID: bash_5 (not killed)"),
      life(11, [sessions([item("bash_5", 5)])]), notice(20, "bash_5", "completed"), life(21, []),
    ]);
    expect(jobs(state)).toEqual([["bash_5", 5, "completed:id"]]);
  });

  it("leaves the listing of a job that ended before it to that job, not to the cell's repeat of its start", () => {
    const state = play([
      detached(10, "bash_5"), cellDone(10.004, "Command is still running; auto-detached to background with ID: bash_5 (not killed)"),
      notice(12, "bash_5", "completed"), life(13, [sessions([item("bash_5", 5)])]), life(14, []),
    ]);
    expect(jobs(state)).toEqual([["bash_5", 5, "completed:id"]]);
    expect([state.running.length, omoJobCount(state, null), timesGiven(state, "bash_5")]).toEqual([0, 0, 1]);
  });

  const LEFT = "Command is still running; auto-detached to background with ID: bash_1 (not killed)";
  for (const [order, told] of [
    ["the cell's notice before the listing", [cellDone(5, LEFT), life(6, [sessions([item("bash_1", 4)])])]],
    ["the listing before the cell's notice", [life(5, [sessions([item("bash_1", 4)])]), cellDone(6, LEFT)]],
  ] as const) {
    it(`never gives a job that ended a listing that started after its end: ${order}`, () => {
      const state = play([started(1, "bash_1"), notice(2, "bash_1", "completed"), ...told, life(8, [sessions([item("bash_1", 4)])])]);
      expect(jobs(state)).toEqual([["bash_1", null, "completed:id"], ["bash_1", 4, "running"]]);
      expect([state.running.length, omoJobCount(state, null), timesGiven(state, "bash_1")]).toEqual([1, 1, 2]);
      expect([...state.running, ...state.ended].every((job) => job.startedAt === undefined || job.ended === undefined || job.startedAt <= job.ended.at)).toBe(true);
    });
  }

  it("is a new job of a reused id when a listing with another startedAt binds it, after the earlier job ended", () => {
    // the first bash_5 ended; within LOOKBACK a cell started another bash_5, told only by the cell's notice
    const later = [cellDone(60, "Command is still running; auto-detached to background with ID: bash_5 (not killed)"), life(61, [sessions([item("bash_5", 55)])]), life(90, [])];
    const before = [detached(10, "bash_5"), life(11, [sessions([item("bash_5", 5)])]), life(20, [])];
    expect(jobs(play([...before, ...later]))).toEqual([["bash_5", 5, "ended"], ["bash_5", 55, "ended"]]);
    // its listing written before the notice binds it at once
    expect(jobs(play([...before, later[1]!, later[0]!, later[2]!]))).toEqual([["bash_5", 5, "ended"], ["bash_5", 55, "ended"]]);
  });
});

describe("records shaped as an OmO session leaves them", () => {
  // synthetic, in the order and shapes a real OmO 5.1 session wrote them: three commands and two monitors whose terminal
  // notices never came; OmO's live lists and one bash_output tell how they ended
  it("end every job the session no longer runs, through the pane reader's own path", () => {
    let turn = noTurn();
    for (const line of readFileSync(join(import.meta.dir, "../../fixtures/omo-background-jobs.jsonl"), "utf8").split("\n")) if (line) turn = omoTurnAfter(turn, { text: line });
    const state = turn.jobs!;
    const hms = (ms: number) => new Date(ms).toISOString().slice(11, 23);
    expect(state.running).toEqual([]);
    expect(state.ended.map((job) => [job.id, hms(job.startedAt!), job.ended!.status, job.ended!.rank ?? null, hms(job.ended!.at)])).toEqual([
      ["bash_1", "00:00:16.757", "completed", "bound", "00:01:18.326"],
      ["bash_3", "00:03:45.514", "ended", null, "00:04:00.680"],
      ["bash_2", "00:02:33.185", "ended", null, "00:06:14.115"],
      ["mon_AAAAAAAAAAAAAAAA", "00:02:33.797", "completed", "id", "00:06:48.999"],
      ["mon_BBBBBBBBBBBBBBBB", "00:03:45.931", "completed", "id", "00:06:49.084"],
    ]);
    expect(omoJobCount(state, null)).toBe(0);
  });
});

describe("review follow-ups", () => {
  // both starts of a reused id in the first complete list: the earlier job (ended unknown when the later one was told)
  // was still running, and the list names both
  const both = (first: object, second: object) => play([
    started(1, "bash_1"), started(50, "bash_1"),
    life(51, [sessions([first, second])]),
    // the earlier one finished: only the later one is listed
    life(60, [sessions([item("bash_1", 50)])]),
  ]);

  it("match a reused id's starts across the whole list, the same whatever its order, reopening a listed job", () => {
    const at51 = play([started(1, "bash_1"), started(50, "bash_1"), life(51, [sessions([item("bash_1", 1), item("bash_1", 50)])])]);
    expect(omoJobCount(at51, null)).toBe(2);
    expect(jobs(at51)).toEqual([["bash_1", 1, "running"], ["bash_1", 50, "running"]]);

    const forward = both(item("bash_1", 1), item("bash_1", 50));
    const backward = both(item("bash_1", 50), item("bash_1", 1));
    expect(jobs(forward)).toEqual([["bash_1", 1, "ended"], ["bash_1", 50, "running"]]);
    expect(forward.ended[0]?.ended?.at).toBe(T0 + 60_000);
    expect(jobs(backward)).toEqual(jobs(forward));
  });

  it("defer loose binding when two loose starts fit an arriving answer so the live start is not wrongly ended", () => {
    const state = play([
      life(50, [sessions([item("bash_1", 1), item("bash_1", 50)])]),
      started(51, "bash_1"),
      started(130, "bash_1"),
      life(131, [sessions([item("bash_1", 1)])]),
    ]);
    // 51s answer fit both 1s and 50s so it waited; 130s uniquely took 50s, then 131s bound 51s to 1s (reopened) and ended 50s
    expect(jobs(state)).toEqual([["bash_1", 1, "running"], ["bash_1", 50, "ended"]]);
  });

  it("bind none of a reused id's starts that two jobs could each own, and end neither from the lists", () => {
    // told 2 s apart: each job's answer is near both starts, and the earlier one ended (unknown) only when the later was told
    const ambiguous = (order: object[]) => play([started(1, "bash_1"), started(3, "bash_1"), life(4, [sessions(order)]), life(9, [sessions([item("bash_1", 2)])]), life(20, [])]);
    const forward = ambiguous([item("bash_1", 1), item("bash_1", 2)]);
    expect(jobs(forward)).toEqual([["bash_1", null, "ended"], ["bash_1", null, "running"]]);
    expect(jobs(ambiguous([item("bash_1", 2), item("bash_1", 1)]))).toEqual(jobs(forward));
  });

  it("raise an id-only result to the bound rank when a bound answer agrees, so a later conflicting one is ignored", () => {
    const state = play([
      started(1, "bash_1"), life(1, [sessions([item("bash_1", 1)])]), life(10, []), notice(11, "bash_1", "completed"),
      call(12, "o1", "bash_output", "bash_1"), answer(13, "o1", "bash_output", "status: completed exit_code: 0"),
      call(14, "o2", "bash_output", "bash_1"), answer(15, "o2", "bash_output", "status: completed exit_code: 3"),
    ]);
    expect(jobs(state)).toEqual([["bash_1", 1, "completed:bound"]]);
    expect(state.ended[0]!.ended!.at).toBe(T0 + 10_000);
  });

  it("record a bound kill_bash answer for a job the lists ended meanwhile, also from an eval cell, keeping its end time", () => {
    const killInCell = (s: number, id: string) => ({ type: "message", timestamp: iso(s), message: { role: "toolResult", toolName: "eval", toolCallId: `k${s}`, content: [], details: { toolCalls: [{ name: "kill_bash", args: { bash_id: id }, resultPreview: `Killed ${id}.` }] } } });
    const state = play([
      started(1, "bash_1"), life(1, [sessions([item("bash_1", 1)])]), call(5, "k1", "kill_bash", "bash_1"), life(6, []), answer(7, "k1", "kill_bash", "Killed bash_1."),
      started(20, "bash_2"), life(20, [sessions([item("bash_2", 20)])]), life(25, []), killInCell(26, "bash_2"),
    ]);
    expect(jobs(state)).toEqual([["bash_1", 1, "cancelled:bound"], ["bash_2", 20, "cancelled:bound"]]);
    expect(state.ended.map((job) => (job.ended!.at - T0) / 1000)).toEqual([6, 25]);
  });
});
