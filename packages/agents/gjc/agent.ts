import { type Agent, option } from "../agent.ts";
import { UNSEEN } from "../pi/records.ts";
import { commands, hasRow } from "./commands.ts";
import { models } from "./models.ts";
import { records } from "./records.ts";
import { background, fails, input, press, question, queued, runs, typed, unsaid, waiting, written } from "./screen.ts";
import { signs } from "./signs.ts";

export const gjc: Agent = {
  id: "gjc", name: "Gajae Code", reportedAs: ["gajae-code"],
  start: ({ model, resume }) => ["gjc", ...model ? ["--model", model] : [], ...resume ? ["--resume", resume] : []],
  first: [],
  efforts: option("--thinking", "off", "minimal", "low", "medium", "high", "xhigh", "max"),
  shell: UNSEEN, signs, question, press, input, written, typed, queued, waiting, background, unsaid, fails, namesAtOnce: true, runs, models, commands, hasRow, queueKey: process.platform === "linux" ? "alt+enter" : "alt+q", queuesWords: true, records,
  // "GJC: <name>", and the folder for want of a name
  topic: (title) => /^GJC: (.+)$/.exec(title)?.[1] ?? null,
};
