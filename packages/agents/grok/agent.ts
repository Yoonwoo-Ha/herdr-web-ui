import { type Agent, option } from "../agent.ts";
import { commands, hasRow } from "./commands.ts";
import { limits } from "./limits.ts";
import { records } from "./records.ts";
import { input, press, question, queued, stop, suggestion, takes, typed, unsaid } from "./screen.ts";

export const grok: Agent = {
  id: "grok", name: "Grok", reportedAs: ["grok-build"],
  start: ({ model, resume }) => ["grok", ...model ? ["--model", model] : [], ...resume ? ["--resume", resume] : []],
  first: [],
  permissions: option("--permission-mode", "default", "acceptEdits", "auto", "dontAsk", "bypassPermissions", "plan"),
  signIn: ["grok", "login"],
  // Enter keeps a message for after the turn; a second one, on the emptied line, sends it at once
  shell: " ", question, press, input, typed, unsaid, queued, commands, takes, opensList: "anywhere", hasRow, stop, suggestion, background: {}, records, limits,
  // "<name> - grok", at work "⠋ - Responding - <name> - grok", and where it waits it says that action is required
  topic: (title) => /^(?:(?:- |.{0,6}action required).*? - )?(?:(.+) - )?grok$/i.exec(title)?.[1] ?? null,
};
