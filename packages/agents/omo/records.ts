import { join, resolve } from "node:path";
import type { Records, Running } from "../agent.ts";
import { homeIn, toldTo } from "../homes.ts";
import { endedOf, goalIn, type Json, type Told, unescaped } from "../jsonl.ts";
import { ended, note, piRecords, tell, textOf, timeOf, user } from "../pi/records.ts";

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
        { type: "note", at: timeOf(line), text: String(task["final_response"] ?? task["error"] ?? "").trim(), of: "task", title: String(task["name"] ?? task["task_id"]), ...endedOf(task["status"]) },
        ended(task["task_id"], task["status"], timeOf(line)),
      ]);
    }
    // it goes on by a message
    case "senpi-task.send-outcome": return line["details"]?.kind === "revived" ? [{ type: "began", at: timeOf(line), tasks: [{ id: line["details"].task_id, title: line["details"].task_id }] }] : [];
    case "extension-user-message": return answered(line, line["content"]) ?? tell(line);
  }
  const { role, toolName, details }: Json = line["message"] ?? {};
  if (role === "toolResult" && /^(?:create|update|get)_goal$/.test(toolName) && details?.goal !== undefined) return [...tell(line), ...goalIn(details.goal)];
  return (role === "user" ? answered(line, line["message"].content) : null) ?? tell(line);
}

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
    const count = jobs.reduce((sum, job) => sum + (/^(?:terminal-monitors|terminal-background-sessions|senpi-codemode)$/.test(job?.["source"]) ? number(job["activeCount"]) : 0), number(waitingOn?.children));
    return [{ type: "activity", source: state === "waiting_human" ? "waiting" : "lifecycle", working: data.runActive === true || state === "running", failed: state === "failed", at: Date.parse(since) || at, count }];
  }
  if (type === "custom_message" && WAKES.has(customType)) return [{ type: "activity", working: true, at, wake: true }];
  if (type !== "message") return [];
  if (message?.role === "user" || message?.role === "toolResult") return [{ type: "activity", working: true, at }];
  return message?.role === "assistant" && message.stopReason ? [{ type: "activity", source: "reply", working: message.stopReason === "toolUse", failed: message.stopReason === "error", at }] : [];
}

/** The first of these that OmO was given is the folder it keeps all in, or the usual one where that is empty. */
const MOVED = ["OMO_CODING_AGENT_DIR", "SENPI_CODING_AGENT_DIR", "PI_CODING_AGENT_DIR"];
async function storeOf({ folder, processes: [front] }: Pick<Running, "folder" | "processes">): Promise<string> {
  const told = await toldTo(front), home = homeIn(told), agent = MOVED.map(told).find((given) => given !== undefined) || join(home, ".omo", "agent");
  return join(resolve(folder, agent.replace(/^~(?=[\\/]|$)/, () => home)), "sessions");
}

/** Each process of OmO notes which conversation it has open, and takes that back as it leaves it for another. */
export const records: Records = { ...piRecords(".omo", (line) => [...own(line), ...activity(line)], storeOf), holds: true, own: async (running, _records, fresh) => running.held?.("omo", fresh), crowded: (running) => running.crowded?.() === true };
