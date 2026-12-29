import { quoted } from "./chat/quoted.ts";

/** A thread of a review that nobody has resolved, by its first comment (packages/protocol/pull-request.ts). */
export interface Thread { path: string; line: number | null; outdated: boolean; author: string | null; body: string; comments: number; url: string | null }
interface Failed { name: string; workflow: string | null; url: string | null }

export const placeOf = ({ path, line }: Pick<Thread, "path" | "line">): string => line === null ? path : `${path}:${line}`;
/** What an agent is told of a check that failed: for an agent and so in English, as a comment on a line is. Its log is somebody else's text and stands in a fence longer than any in it. */
export function checkText(number: number, { name, workflow, url }: Failed, log: string | null): string {
  const head = `The check "${workflow === null ? "" : `${workflow} / `}${name}" failed on pull request #${number}${url === null ? "" : ` (${url})`}.`;
  if (!log?.trim()) return head;
  const fence = "`".repeat(Math.max(3, ...[...log.matchAll(/`+/g)].map(([run]) => run.length + 1)));
  return `${head}\nThe last lines of its log:\n\n${fence}\n${log}\n${fence}`;
}
export const threadText = (number: number, thread: Thread): string =>
  `Review comment on ${placeOf(thread)} in pull request #${number}${thread.author === null ? "" : ` from @${thread.author}`}${thread.url === null ? "" : ` (${thread.url})`}:\n\n${quoted(thread.body)}`;
