import type { Task } from "../../wire/v1.ts";
import type { Json, Told } from "../jsonl.ts";
import { textOf, timeOf } from "../pi/records.ts";

/** What OmO lists as going on, by who keeps it there: commands, monitors, cells of code and helpers. */
const KEEPERS = { "terminal-background-sessions": "command", "terminal-monitors": "monitor", "senpi-codemode": "command", "senpi-task": "helper" } as const;
/** Each time that changes, OmO writes down all that goes on behind it, by name and since when: of more than 32 of a kind some alone, and one of before October 2026 only how many. While it takes up a conversation again that is still what the program before it had. */
function listed({ sessionId, waitingOn, restoring }: Json, at: number | null): Told[] {
  const { background, childSources = [] }: Json = waitingOn ?? {};
  if (restoring || !Array.isArray(background)) return [];
  return [{ type: "listed", by: sessionId, at, lists: Object.entries(KEEPERS).map(([of, kind]) => {
    const { items = [], activeCount = 0 }: Json = [...background, ...childSources].find(({ source }) => source === of) ?? {};
    return { of, kind, isWhole: items.length === activeCount, tasks: (items as Json[]).map(({ id, label, startedAt }) => ({ id: String(id), title: String(label ?? id).split("\n")[0]!, began: Date.parse(startedAt) || null })) };
  }) }];
}

/** By OmO's words for it: `completed (exit code 0)`, `exited_3`, `signal_SIGTERM`, `was killed at the 600s hard limit`. An earlier one was `completed` with any code. */
const how = (words: string): Exclude<Task["state"], "runs"> => /^completed(?!.*code:? -?[1-9])/.test(words) ? "done" : /^(?:killed|cancelled|signal_)/.test(words) ? "cancelled" : /^(?:completed|failed|exited_|timed_out|start_error|was killed)/.test(words) ? "failed" : "unknown";
/** How a command ended, as the first line of what OmO answers to who asks after it says; undefined where it goes on, as `running` or `paused`. */
const stands = (text: string): Exclude<Task["state"], "runs"> | undefined => { const words = /^status: ((?:completed|exited|killed|signal_|timed_out|start_error).*)/.exec(text)?.[1]; return words === undefined ? undefined : how(words); };

/** What the monitors of a notice came to. Their groups stand one after the other there, each behind what it was started for, with what it says of itself last. */
function monitored(line: Json, at: number | null): Told[] {
  const text = String(line["details"]?.fullWakeText ?? textOf(line["content"]).replace(/<\/?system-reminder>/g, ""));
  return ((line["details"]?.monitors ?? []) as Json[]).flatMap(({ id, description, kinds }): Told[] => {
    const group = text.split(/^(?=Monitor event\()/m).find((part) => part.startsWith(`Monitor event(${description}): `)), words = [...group?.matchAll(/(?:^|\): )watcher (.*)/gm) ?? []].at(-1)?.[1];
    return kinds?.includes("summary") && words ? [{ type: "ended", background: id, called: { title: String(description), kind: "monitor" }, at, how: how(words) }] : [];
  });
}

/** What a line says of the jobs behind OmO. That one is over its lists say, and how it came to that, if anything does, what is written for the model. */
export function jobsIn(line: Json): Told[] {
  const at = timeOf(line), { type, customType, data, message }: Json = line, text = textOf(line["content"]);
  const over = (pattern: RegExp): Told[] => { const [, background, words] = pattern.exec(text) ?? []; return background ? [{ type: "ended", background, at, how: how(words!) }] : []; };
  if (type === "session") return [{ type: "own", id: line["id"], at }];
  if (type === "custom") return customType === "session-lifecycle" && data ? listed(data, at) : [];
  if (type === "custom_message") return customType === "senpi-terminal:notification" ? over(/^(?:<system-reminder>)?Background terminal session (\S+) finished: (.*)/)
    : customType === "senpi-codemode:notification" ? over(/^(?:<system-reminder>)?Detached eval cell (\S+) \(\w+\) (.*)/) : customType === "senpi-monitor:notification" ? monitored(line, at) : [];
  if (message?.role !== "toolResult") return [];
  const stopped = (answer: string): Told[] => { const background = /^Killed (\S+?)\.(?:\s|$)/.exec(answer)?.[1]; return background ? [{ type: "ended", background, at, how: "cancelled" }] : []; };
  if (message.toolName === "kill_bash") return stopped(textOf(message.content));
  // a cell of code calls the same tools
  return ((message.toolName === "eval" && message.details?.toolCalls || []) as Json[]).flatMap(({ name, args, resultPreview: answer }): Told[] => {
    const state = name === "bash_output" && typeof answer === "string" ? stands(answer) : undefined;
    return name === "kill_bash" ? stopped(String(answer)) : state ? [{ type: "ended", background: String(args?.bash_id), at, how: state }] : [];
  });
}

/** The same for one that is asked after by itself: which one that is stands in the call. */
export const askedAfter = (told: Told, tool: unknown): Told =>
  told.type === "call" && told.name === "bash_output" ? { ...told, about: String(told.input["bash_id"]) } : told.type === "answer" && tool === "bash_output" ? { ...told, ended: stands(told.text) } : told;
