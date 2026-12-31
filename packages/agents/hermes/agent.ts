import { type Agent, option } from "../agent.ts";
import { commands } from "./commands.ts";
import { UNSEEN } from "../pi/records.ts";
import { isIt } from "./program.ts";
import { records } from "./records.ts";
import { input, press, question, stop, typed, unsaid } from "./screen.ts";

export const hermes: Agent = {
  id: "hermes", name: "Hermes", isIt,
  start: ({ model, resume }) => ["hermes", ...model ? ["--model", model] : [], ...resume ? ["--resume", resume] : []],
  efforts: option("--reasoning", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"),
  shell: UNSEEN, question, press, input, typed, unsaid, commands, stop, entersAfter: 100,
  // before 0.23 it stays in the line: only `/queue` keeps one there
  queueKey: "tab", records,
  // "<name> · <model> · <folder>"
  topic: (title) => title.split(" · ").slice(0, -2).join(" · ") || null,
};
