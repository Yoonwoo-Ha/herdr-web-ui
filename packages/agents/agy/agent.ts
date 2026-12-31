import { type Agent, option } from "../agent.ts";
import { commandIn } from "../program.ts";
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
  // `agy --remote-agent` runs the conversation on Google's side: nothing of it is written under ~/.gemini
  isRemote: (argv) => {
    const { own } = commandIn(argv);
    // A prompt can itself be the text of a switch. Arguments after -- are already excluded.
    for (let i = 0; i < own.length; i++) {
      const word = own[i]!;
      if (/^(?:-i|-p|--prompt-interactive|--prompt|--print|--project|--model|--conversation)$/.test(word)) { i++; continue; }
      if (word === "--remote-agent" || word.startsWith("--remote-agent=")) return !/^--remote-agent=(?:false|0)$/i.test(word);
    }
    return false;
  },
};
