import { join } from "node:path";
import type { Records } from "../agent.ts";
import { endedOf, goalIn, type Json, type Told, unescaped } from "../jsonl.ts";
import { ended, note, piRecords, tell, textOf, timeOf, user } from "../pi/records.ts";
import { askedAfter, jobsIn } from "./jobs.ts";
import { placeOf } from "./store.ts";

/** OmO wakes itself with lines it hides, as they are written for the model. What they tell of its tasks and its goal is told. */
function own(line: Json): Told[] {
  if (line["type"] === "custom_message") switch (line["customType"]) {
    case "goal-continuation": {
      const goal = /<untrusted_objective>([^]*?)<\/untrusted_objective>/.exec(textOf(line["content"]))?.[1] ?? "";
      return [...note(line, `Goal continues: ${unescaped(goal).trim()}`), ...goalIn({ objective: unescaped(goal), status: "active" })];
    }
    case "omo-senpi:wake": {
      const { details } = line, groups: Json[] = Array.isArray(details) ? details : details?.producerDetails ?? [];
      // a task that ended twice before OmO woke: as it ended last
      const tasks = new Map(groups.filter(({ customType }) => customType === "senpi-task.completion").flatMap(({ details }) => details as Json[]).map((task) => [task["task_id"], task]));
      return [...tasks.values()].flatMap((task): Told[] => [
        // without a name of its own it has its number for one. What it was asked to do does not stand here, but where it began
        { type: "note", at: timeOf(line), text: String(task["final_response"] ?? task["error"] ?? "").trim(), of: "task", title: String(task["name"] !== task["task_id"] && task["name"] || (task["agent_type"] ?? task["category"] ?? task["task_id"])), ...endedOf(task["status"]), same: `${TASK}${task["task_id"]}.${timeOf(line)}` },
        ended(task["task_id"], task["status"], timeOf(line)),
      ]);
    }
    // it goes on by a message
    case "senpi-task.send-outcome": return line["details"]?.kind === "revived" ? [{ type: "began", at: timeOf(line), tasks: [{ id: line["details"].task_id, title: line["details"].task_id, kind: "helper" }] }] : [];
    case "extension-user-message": return answered(line, line["content"]) ?? tell(line);
  }
  const { role, toolName, details }: Json = line["message"] ?? {};
  if (role === "toolResult" && /^(?:create|update|get)_goal$/.test(toolName) && details?.goal !== undefined) return [...tell(line), ...goalIn(details.goal)];
  return (role === "user" ? answered(line, line["message"].content) : null) ?? tell(line).map((told) => askedAfter(told, toolName));
}
/** So the names of these notes begin, and go on with that of the task. */
const TASK = "task.";

/** An answer that came while the agent went on stands in a frame, and words of the person's own under it, each behind its name. */
function answered(line: Json, content: unknown): Told[] | null {
  const [first = "", ...words] = typeof content === "string" ? [content] : (content as Json[]).map((block) => textOf([block]));
  const framed = /^\[Answer to question \S+\]\n([^]*)$/.exec(first)?.[1];
  if (framed === undefined || line["inputSource"] === "interactive") return null;
  if (framed.startsWith("The user did not answer")) return note(line, framed.split("\n")[0]);
  return user(line, words.reduce((text, word, at) => at % 2 === 0 ? text.replace(`(see ${word} below)`, () => words[at + 1] ?? "") : text, framed));
}

const WAKES = new Set(["goal-continuation", "omo-senpi:wake", "senpi-monitor:notification", "senpi-terminal:notification", "senpi-codemode:notification", "senpi.todo-owed"]);
/** A lifecycle snapshot counts children separately. Delivery and goal bookkeeping can describe the same job again. */
function activity(line: Json): Told[] {
  const { type, customType, data, message } = line, at = timeOf(line);
  if (type === "custom" && customType === "session-lifecycle" && data) {
    const { state, waitingOn, since } = data;
    if (!["running", "waiting_background", "waiting_children", "waiting_human", "paused", "failed", "done", "idle"].includes(state)) return [];
    const jobs: Json[] = Array.isArray(waitingOn?.background) ? waitingOn.background : [];
    const number = (n: number): number => Number.isSafeInteger(n) && n > 0 ? n : 0;
    // what a graph runs are helpers too, and counted as these: it counts itself only between two of them
    const children = number(waitingOn?.children), graphs = number((waitingOn?.childSources as Json[] | undefined)?.find(({ source }) => source === "omo-dag")?.["activeCount"]);
    const count = jobs.reduce((sum, job) => sum + (/^(?:terminal-monitors|terminal-background-sessions|senpi-codemode)$/.test(job?.["source"]) ? number(job["activeCount"]) : 0), Math.max(children - graphs, Math.min(graphs, 1)));
    return [{ type: "activity", by: data.sessionId, source: state === "waiting_human" ? "waiting" : "lifecycle", working: data.runActive === true || state === "running", failed: state === "failed", at: Date.parse(since) || at, count }];
  }
  if (type === "custom_message" && WAKES.has(customType)) return [{ type: "activity", working: true, at, wake: true }];
  if (type !== "message") return [];
  if (message?.role === "user" || message?.role === "toolResult") return [{ type: "activity", working: true, at }];
  return message?.role === "assistant" && message.stopReason ? [{ type: "activity", source: "reply", working: message.stopReason === "toolUse", failed: message.stopReason === "error", at }] : [];
}

const kept = piRecords(".omo", (line) => [...own(line), ...jobsIn(line), ...activity(line)], async (running) => join((await placeOf(running)).agent, "sessions"));
/** Each process of OmO notes which conversation it has open, and takes that back as it leaves it for another. */
export const records: Records = {
  ...kept, holds: true, own: async (running, _records, fresh) => running.held?.("omo", fresh), crowded: (running) => running.crowded?.() === true,
  async read(record, from) {
    const stretch = await kept.read(record, from);
    if (!stretch?.entries.some(({ id }) => id.startsWith(TASK))) return stretch;
    const { titles } = await kept.work!(record, true);
    return { ...stretch, entries: stretch.entries.map((entry) => {
      const task = entry.id.split(".")[1]!, about = titles.get(task);
      return entry.type === "note" && entry.id.startsWith(TASK) && about !== undefined && about !== task ? { ...entry, title: about } : entry;
    }) };
  },
};
