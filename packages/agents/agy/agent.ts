import { type Agent, option } from "../agent.ts";
import { aside } from "./aside.ts";
import { commands } from "./commands.ts";
import { limits } from "./limits.ts";
import { models, runs } from "./models.ts";
import { records } from "./records.ts";
import { activity, input, pasted, press, question, queued, typed, unsaid, written } from "./screen.ts";

export const agy: Agent = {
  id: "agy", name: "Antigravity", reportedAs: ["antigravity"],
  start: ({ model, resume }) => ["agy", ...model ? ["--model", model] : [], ...resume ? ["--conversation", resume] : []],
  first: ["--prompt-interactive"],
  permissions: { on: ["--dangerously-skip-permissions"] },
  efforts: option("--effort", "low", "medium", "high", "xhigh", "max"),
  shell: " ", mayHide: true, question, press, input, pasted, queued, unsaid, typed, written, activity, commands, aside, records, limits, models, runs,
  // "Antigravity CLI · <name>", and before that how many of its conversations need somebody
  topic(title) {
    const own = title.replace(/^\d+ needs? you(?: · |$)/, ""), name = own.replace(/^Antigravity CLI(?: · |$)/, "");
    return name || (own ? null : undefined);
  },
  reportsTopic: true,
};
