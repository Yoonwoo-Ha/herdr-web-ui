import type { Agent } from "../agent.ts";
import { commands } from "./commands.ts";
import { limits } from "./limits.ts";
import { models, runs } from "./models.ts";
import { records } from "./records.ts";
import { background, input, isUp, press, question, queued, steady, turn, typed, unsaid, written } from "./screen.ts";

export const kimi: Agent = {
  id: "kimi", name: "Kimi Code", reportedAs: ["kimi-code"],
  start: ({ model, resume }) => ["kimi", ...model ? ["--model", model] : [], ...resume ? ["--session", resume] : []],
  permissions: { on: ["--auto"] },
  signIn: ["kimi", "login"],
  // Enter keeps a message for after the turn unless a person has set that it goes in on the way; this one always does
  shell: " ", question, press, input, written, typed, unsaid, namesAtOnce: true, isUp, turn, steady, staysAtWork: true, queued, queueKey: "ctrl+q", background, commands, records, limits, models, runs,
  // the name of the conversation, as far as 32 letters of it
  topic: (title) => title === "Kimi Code" ? null : title,
};
