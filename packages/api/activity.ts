import type { Agent } from "../agents/agent.ts";
import { seenOf } from "../agents/legible.ts";
import type { Entry, Pane } from "../wire/v1.ts";
import type { Chats } from "./chats.ts";
import type { Runtime } from "./runtime.ts";

/** The last finished request stays known across the automatic turns a monitor starts. */
export interface Activity {
  conversation: string | undefined;
  mark: string;
  /** The last step in the record where that has the agent at work, and whether something says that it rests all the same. */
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
  // Unless a program writes each end down, its record may miss one. A runtime that has it at rest tells so, but herdr does not
  // say since when; and one may call it working for what goes on in the background. Then the prompt tells, once it had the time to follow the step.
  // What was found over stays so until there is another step or the prompt says otherwise, also once nothing goes on behind it any more.
  const same = state?.working === true && last?.step === state.at, found = same && last!.stopping;
  const doubted = state?.working === true && (resting ? runtime.kind === "herdr" : state.source !== "lifecycle" && (found || (reported && !!count))), stood = doubted && same;
  const screen = (doubted && (stood || now - (state.at ?? now) >= PAUSE_MS)) || (!state && (reported || terminal)) ? agent.activity!(terminal ?? await runtime.screen(id)) : null;
  const jobs = count ?? screen?.count, behind = jobs ? { backgroundCount: jobs } : {};
  const sent = chats.sent.get(id)?.at;
  const prompt = state ? state.prompt : sent ?? (jobs || last?.finished !== undefined ? null : undefined);
  // On a restart in the middle of a wake the notification in the record still names it as such.
  const finished = last ? last.finished : state?.wake ? prompt : undefined;
  // A fresh submission or a new runtime turn can precede its first record. Never let a stale submission
  // or a difference between the two clocks keep a pane working indefinitely.
  const began = Math.max(pane.since ?? 0, sent ?? 0);
  const starting = reported && !state?.working && began > (state?.at ?? 0) && began <= now && now - began < PAUSE_MS;
  // A stop before the first reply can leave no final record. A later, dated runtime end still counts. Where the prompt is
  // out of sight, so does an undated one that came after the step, and against the runtime's word it takes two looks at the prompt.
  const rests = screen ? !screen.working : undefined, confirmed = doubted && (rests === undefined ? found : rests && (resting || found));
  const current = { conversation, mark, step: state?.working ? state.at : undefined, stopping: doubted && (rests ?? (found || (stood && resting && last!.mark !== mark))) };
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
  const continued = finished !== undefined && prompt === finished;
  // An end that no step tells came since the last look, which saw the agent at the same step.
  const unnoted = last?.step !== undefined && last.step === state?.at;
  const since = (reported ? undefined : pane.since) ?? (unnoted ? now : state?.at) ?? (reported ? pause : end?.at) ?? undefined;
  return { ...current, finished: prompt, shown: {
    // its own word that it rests counts where the runtime has none
    status: reported || was?.status === "working" ? "done" : status === "unknown" && (state ?? screen) ? "idle" : status,
    since, ...behind, ...failed && { failed: true }, ...said && { said }, ...continued && { continued: true },
  } };
}

/** The last line of what was said, without its Markdown. */
export const lineOf = (entry: Entry | undefined): string | undefined => entry && "text" in entry
  ? seenOf(entry.text).replace(/^```[^]*?^```/gm, "").split("\n").map((line) => line.replace(/^\s*(?:#+|[-*+>]|\d+\.)\s+/, "").replace(/\*\*|__|`/g, "").replace(/!?\[((?:\\.|[^\]\\])+)\]\((?:<[^>]*>|[^)]*)\)/g, (_, name: string) => name.replace(/\\(.)/g, "$1")).trim()).findLast((line) => /[\p{L}\p{N}]/u.test(line))?.slice(0, 300)
  : undefined;
