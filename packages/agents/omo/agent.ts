import { type Agent, option } from "../agent.ts";
import { aside } from "./aside.ts";
import { commands } from "./commands.ts";
import { models, runs as ran } from "./models.ts";
import { topic } from "../pi/agent.ts";
import { queueKeysIn } from "../pi/keys.ts";
import { UNSEEN } from "../pi/records.ts";
import { queued } from "../pi/screen.ts";
import { commandIn } from "../program.ts";
import { records } from "./records.ts";
import { activity, asides, fails, input, press, question, replyTo, typed, unsaid, written } from "./screen.ts";
import { placeOf } from "./store.ts";

/** The engine that OmO shares with pi, by what OmO puts into it. */
const isIt = (argv: readonly string[]): boolean => { const { path, own } = commandIn(argv); return /(?:^|\/)senpi(?:\/|$)/.test(path) && own.some((word, at) => own[at - 1] === "--extension" && word.includes("/omo-ai/")); };

export const omo: Agent = {
  id: "omo", name: "OmO", program: /\/omo-ai\//, isIt, builtOn: "pi", alsoCalled: "claude", ownTitle: /^OmO - /,
  start: ({ model, resume }) => ["omo", ...model ? ["--model", model] : [], ...resume ? ["--session-id", resume] : []],
  first: [],
  permissions: option("--permission-preset", "ask", "read-only", "auto", "accept-edits", "workspace", "full-access"),
  shell: UNSEEN, question, press, input, asides, replyTo, unsaid, namesAtOnce: true, fails, written, typed, activity, queued, commands, queueKey: queueKeysIn(placeOf), topic, aside, records, models, runs: ran,
};
