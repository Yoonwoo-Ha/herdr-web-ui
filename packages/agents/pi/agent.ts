import type { Agent } from "../agent.ts";
import { asks } from "./asks.ts";
import { commands } from "./commands.ts";
import { queueKeysIn } from "./keys.ts";
import { models, runs } from "./models.ts";
import { records, UNSEEN } from "./records.ts";
import { input, press, question, queued, typed, unsaid, written } from "./screen.ts";
import { placeOf } from "./store.ts";

/** "π - <name> - <folder>", without the name while there is none; OmO also what it runs, "OmO - Running bash: ls" or "OmO - PreToolUse: …", and what it asks. */
export function topic(title: string): string | null | undefined {
  const rest = /^(?:π|OmO) - (?!(?:Running \S+?|\w+ToolUse)(?::|$))(.*)$/.exec(title)?.[1], at = rest?.lastIndexOf(" - ") ?? -1;
  return rest && (at > 0 ? rest.slice(0, at) : null);
}

export const pi: Agent = {
  // gentle-shell runs it in a home of its own, and tells herdr of it by its own name
  id: "pi", name: "Pi", reportedAs: ["gentle-shell"], program: /\/@earendil-works\/pi(?:-coding-agent)?\//,
  start: ({ model, resume }) => ["pi", ...model ? ["--model", model] : [], ...resume ? ["--session", resume] : []],
  first: [],
  asks, shell: UNSEEN, question, press, input, unsaid, namesAtOnce: true, written, typed, queued, commands, queueKey: queueKeysIn(placeOf), topic, records, models, runs,
};
