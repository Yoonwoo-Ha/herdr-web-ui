import { type Agent, option } from "../agent.ts";
import { commands } from "./commands.ts";
import { limits } from "./limits.ts";
import { records } from "./records.ts";
import { compacts, input, leaves, press, question, queued, runs, stop, unsaid, waiting, written } from "./screen.ts";

export const devin: Agent = {
  id: "devin", name: "Devin CLI",
  start: ({ model, resume }) => ["devin", ...model ? ["--model", model] : [], ...resume ? ["--resume", resume] : []],
  first: ["--"],
  permissions: option("--permission-mode", "auto", "accept-edits", "smart", "dangerous"),
  signIn: ["devin", "auth", "login"],
  question, press, input, typed: written, written, stop, queued, waiting, compacts, unsaid, leaves, runs, commands, records, limits, background: {}, forgets: 3_000,
  // Enter has it read a message at once, and what it runs goes on in the background
  queueKey: "ctrl+enter",
  // a message that is pasted is words: only `!` as a key of its own begins bash mode, and `&` the one that hands a task to the cloud
  shell: "", mayHide: true,
  // it takes in what is pasted a moment later, and an Enter before that finds an empty line
  entersAfter: 100,
  clears: (words) => /^\s*\/clear\s*$/.test(words),
  // "devin: <name>", or the folder's while it has none
  topic: (title) => title.replace(/^devin: /, "") || null,
};
