import { afterAll, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Agent } from "../agent.ts";
import { agentOf } from "../index.ts";
import type { Json } from "../jsonl.ts";
import { records } from "./records.ts";

const folder = mkdtempSync(join(tmpdir(), "omo-"));
afterAll(() => rmSync(folder, { recursive: true }));

const answered = (toolName: string, details: Json): Json => ({ type: "message", timestamp: "2026-12-24T03:00:00Z", message: { role: "toolResult", toolCallId: "t1", toolName, content: [], details } });
const said = (customType: string, details: Json): Json => ({ type: "custom_message", timestamp: "2026-12-24T03:00:09Z", customType, display: true, content: "", details });
/** What an agent has beside its answer after these lines, in short. */
async function told(agent: string, ...lines: Json[]): Promise<string[]> {
  const file = join(folder, crypto.randomUUID());
  writeFileSync(file, lines.map((line, i) => `${JSON.stringify({ ...line, timestamp: `2026-12-24T03:00:0${i}Z` })}\n`).join(""));
  const work = await (agentOf(agent) as Agent).records!.work!(file, true);
  return [...work.tasks(), ...work.plan].map(({ title, state }) => `${title} ${state}`);
}

it("tells what OmO started, how it ended, and that it goes on by a message", async () => {
  const start = answered("task", { task_id: "st_1", status: "running", items: [{ task_id: "st_1", name: "a", task_summary: "Read the shop", status: "running" }, { task_id: "st_2", name: "b", task_summary: "Mend the till", status: "running" }] });
  const wakes = said("omo-senpi:wake", { producerDetails: [{ customType: "senpi-task.completion", details: [{ task_id: "st_1", name: "a", status: "error", error: "No" }] }] });
  expect(await told("omo", start, wakes, answered("task_cancel", { kind: "cancelled", task_id: "st_2", status: "cancelled" }))).toEqual(["Mend the till cancelled", "Read the shop failed"]);
  expect(await told("omo", start, wakes, said("senpi-task.send-outcome", { kind: "revived", task_id: "st_1" }))).toEqual(["Read the shop runs", "Mend the till runs"]);
  const [one, two] = ["Read", "Mend"].map((task_summary, i) => answered("task", { task_id: `st_${i + 1}`, status: "running", task_summary }));
  expect(await told("omo", one!, wakes, two!, said("senpi-task.send-outcome", { kind: "revived", task_id: "st_1" }))).toEqual(["Read runs", "Mend runs"]);
  // mostly the answer to its message alone says so
  expect(await told("omo", start, wakes, answered("task_send", { kind: "revived", task_id: "st_1" }))).toEqual(["Read the shop runs", "Mend the till runs"]);
  expect(await told("omo", start, answered("task_send", { kind: "queued", task_id: "st_3" }))).toEqual(["Mend the till runs", "Read the shop runs"]);
});

it("counts from its start for one that gets a message on its way, and anew for one that had ended", async () => {
  const start = answered("task", { task_id: "st_1", status: "running", task_summary: "Read" }), later = (kind: string, more: Json = {}): Json => ({ ...answered("task_send", { kind, task_id: "st_1", ...more }), timestamp: "2026-12-24T04:00:00Z" });
  const began = async (...lines: Json[]): Promise<(number | null)[]> => { const file = join(folder, crypto.randomUUID()); writeFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join("")); return (await records.work!(file, true)).tasks().map(({ began }) => began); };
  expect(await began(start, later("steered", { status: "running" }))).toEqual([Date.parse(start["timestamp"])]);
  expect(await began(start, answered("task_output", { task_id: "st_1", status: "completed" }), later("revived"))).toEqual([Date.parse("2026-12-24T04:00:00Z")]);
});

it("tells what Oh My Pi started and how it ended", async () => {
  const start = [answered("task", { progress: [{ id: "Reader", task: "Read the shop\nAll of it" }], async: { state: "running", jobId: "Reader" } }), { type: "message", timestamp: "2026-12-24T03:00:00Z", message: { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "make", i: "Building" } }] } }, answered("bash", { async: { state: "running", jobId: "bg_1" } })];
  expect(await told("omp", ...start, said("async-result", { jobs: [{ jobId: "Reader", type: "task" }] }), answered("wait", { op: "wait", jobs: [{ id: "bg_1", status: "failed" }] }))).toEqual(["Building failed", "Read the shop done"]);
  // what the chat shows of it is nothing that is written for the model
  const file = join(folder, crypto.randomUUID()), wakes = (jobs: Json[], content: string): Json => ({ ...said("async-result", { jobs }), content: `<system-notice>\n${content}\n</system-notice>` });
  const one = (id: string, inside: string): string => `Background job ${id} has completed.\nResume your work using the result below.\n<task-result id="${id}" agent="task" status="completed" duration="26m57s">\n${inside}\n</task-result>\n\n${id} is now idle — message it via \`write agent://${id}\` to follow up`;
  writeFileSync(file, [
    wakes([{ jobId: "Reader" }], "Reader is done"),
    wakes([{ jobId: "Scout", label: "Scout", status: "completed" }], one("Scout", '<meta lines="104" size="11.6KB" />\n<preview full-output="agent://Scout">\n### Map\nHas &lt;system-reminder> in a <b>\n</preview>')),
    wakes([{ jobId: "Late", status: "failed" }], one("Late", "<abort-reason>timeout — the agent is still live with its full context; message it via `write agent://Late`</abort-reason>\n<output>\n(no output)\n</output>")),
    wakes([{ jobId: "bg_1", label: "make", intent: "Building", status: "completed" }, { jobId: "bg_2", label: "gh run watch", status: "cancelled" }], "2 background jobs have completed. Resume your work using the results below.\n\n── Job bg_1 (make) ──\nbuilt\n\n── Job bg_2 (gh run watch) ──\ncancelled"),
    { ...said("irc:incoming", { from: "35418", fromLabel: "Sponsors", message: "A wish from Discord." }), content: "<irc>\nIncoming IRC message from agent `35418`:\n\nA wish from Discord.\n\nSent while waiting/working.\n</irc>" },
  ].map((line) => `${JSON.stringify(line)}\n`).join(""));
  expect((await (agentOf("omp") as Agent).records!.read(file))!.entries.map((entry) => entry.type === "note" && [entry.of, entry.title, entry.text, entry.ended])).toEqual([
    ["task", "Reader", "Reader is done", undefined], ["task", "Scout", "### Map\nHas <system-reminder> in a <b>", undefined], ["task", "Late", "timeout\n\n(no output)", "failed"], ["task", "Building", "built", undefined], ["task", "gh run watch", "cancelled", "cancelled"], ["session", "Sponsors", "A wish from Discord.", undefined],
  ]);
});

it("tells the plan as it was written last, without what was dropped", async () => {
  const todo = (...tasks: [string, string][]): Json => answered("todo", { phases: [{ name: "One", tasks: tasks.map(([content, status]) => ({ content, status })) }] });
  expect(await told("omo", todo(["Read", "pending"]), todo(["Read", "completed"], ["Mend", "in_progress"], ["Paint", "dropped"], ["Sweep", "blocked"]))).toEqual(["Read done", "Mend now", "Sweep open"]);
});

it("tells OmO's goal as it stands, and what kind of work and model a task has", async () => {
  const goal = (toolName: string, goal: Json | null): Json => answered(toolName, { goal }), work = async (...lines: Json[]) => { const file = join(folder, crypto.randomUUID()); writeFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join("")); return await records.work!(file, true); };
  const set = goal("create_goal", { objective: "All tests pass", status: "active" });
  expect((await work(set)).goal).toEqual({ text: "All tests pass", state: "active" });
  expect((await work(set, goal("update_goal", { objective: "All tests pass", status: "complete" }))).goal).toEqual({ text: "All tests pass", state: "done" });
  expect((await work(set, goal("get_goal", null), answered("task", { task_id: "st_1", status: "running", task_summary: "Read", resolved_model: { model_id: "gpt-6.3-astra" } }))).tasks()).toMatchObject([{ kind: "helper", model: "gpt-6.3-astra" }]);
});
