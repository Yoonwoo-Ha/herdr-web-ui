import type { Agent } from "../agents/agent.ts";
import type { Entry, Pane } from "../protocol/v1.ts";
import type { Chats } from "./chats.ts";
import type { Runtime } from "./runtime.ts";

/** The last finished request stays known across the automatic turns a monitor starts. */
export interface Activity {
  conversation: string | undefined;
  mark: string;
  /** The last step in the record and a later completion reported without a timestamp by herdr. */
  step: number | null | undefined;
  stopping: boolean;
  finished: number | null | undefined;
  /** First sign of a pause, while the next turn may already be on its way. */
  pause?: number;
  shown: Pick<Pane, "status" | "since" | "backgroundCount" | "failed" | "said" | "continued" | "previous">;
}

/** A watch can wake the program between two list readings. A new start is never held back. */
const PAUSE_MS = 1_000;

export async function activity(runtime: Runtime, chats: Chats, pane: Pane, agent: Agent, before: Activity | undefined, mark: string = pane.status): Promise<Activity> {
  const { id, status } = pane, reported = status === "working";
  const { state, count, conversation, terminal, words } = await chats.activity(id, agent);
  // A dialog or a brief loss of the process lock does not start a new turn.
  if (!state && before?.conversation && before.mark === mark && (!conversation || conversation === before.conversation)) return before;
  const now = Date.now(), last = before?.conversation === conversation ? before : undefined;
  const was = last?.shown;
  const resting = status === "idle" || status === "done";
  const stopping = !!(runtime.kind === "herdr" && resting && state?.working && last && last.step === state.at && (last.mark !== mark || last.stopping));
  const current = { conversation, mark, step: state?.at, stopping };
  // Only a new completion following an unchanged active step can contradict that step.
  const screen = stopping || (!state && (reported || terminal)) ? agent.activity!(terminal ?? await runtime.screen(id)) : null;
  const jobs = count ?? screen?.count, behind = jobs ? { backgroundCount: jobs } : {};
  const sent = chats.sent.get(id)?.at;
  const prompt = state ? state.prompt : sent ?? (jobs || last?.finished !== undefined ? null : undefined);
  // On a restart in the middle of a wake the notification in the record still names it as such.
  const finished = last ? last.finished : state?.wake ? prompt : undefined;
  // A fresh submission or a new runtime turn can precede its first record. Never let a stale submission
  // or a difference between the two clocks keep a pane working indefinitely.
  const began = Math.max(pane.since ?? 0, sent ?? 0);
  const starting = reported && !state?.working && began > (state?.at ?? 0) && began <= now && now - began < PAUSE_MS;
  // A stop before the first reply can leave no final record. A later, dated runtime end still counts.
  const confirmed = stopping && (screen ? !screen.working : last?.stopping);
  const ended = confirmed || (resting && pane.since !== undefined && state?.working && state.at !== null && pane.since > state.at);
  const working = !ended && (starting || (state ? state.working : screen?.working ?? reported));
  if (working) {
    const since = was?.status === "working" ? was.since : starting ? began : state?.at ?? (was ? now : pane.since);
    return { ...current, finished, shown: { status: "working", since, ...behind } };
  }
  const pause = last?.pause ?? (ended ? pane.since : state?.at) ?? now;
  if (!confirmed && was?.status === "working" && now - pause < PAUSE_MS) return { ...current, finished, pause, shown: { status: "working", since: was.since, ...behind } };
  // A change in job count is not a new end, even where the runtime finally reports done.
  if (last && was && was.status !== "working" && prompt === finished && !!(state?.failed || pane.failed) === !!was.failed) {
    const seen = status === "idle" && last.mark !== mark && was.status === "done";
    return { ...current, finished, shown: { ...was, status: seen ? "idle" : was.status, backgroundCount: jobs || undefined } };
  }
  const entries = (await words?.().catch(() => null))?.entries ?? [];
  const end = entries.findLast(({ type }) => type !== "files");
  const failed = state?.failed || pane.failed || (end?.type === "note" && end.failed && (!state?.at || !end.at || end.at >= state.at));
  const said = lineOf(failed ? end : entries.findLast((entry) => entry.type === "text" && entry.text !== ""));
  const continued = !failed && finished !== undefined && prompt === finished;
  const since = confirmed ? now : reported ? state?.at ?? pause : pane.since ?? state?.at ?? end?.at ?? undefined;
  return { ...current, finished: prompt, shown: {
    status: reported || was?.status === "working" ? "done" : status,
    since, ...behind, ...failed && { failed: true }, ...said && { said }, ...continued && { continued: true },
  } };
}

/** The last line of what was said, without its Markdown. */
export const lineOf = (entry: Entry | undefined): string | undefined => entry && "text" in entry
  ? entry.text.replace(/^```[^]*?^```/gm, "").split("\n").map((line) => line.replace(/^\s*(?:#+|[-*+>]|\d+\.)\s+/, "").replace(/\*\*|__|`/g, "").replace(/!?\[((?:\\.|[^\]\\])+)\]\((?:<[^>]*>|[^)]*)\)/g, (_, name: string) => name.replace(/\\(.)/g, "$1")).trim()).findLast((line) => /[\p{L}\p{N}]/u.test(line))?.slice(0, 300)
  : undefined;
