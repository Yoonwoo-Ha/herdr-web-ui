import { type Agent, option } from "../agent.ts";
import { ownsTerminal } from "../claude/program.ts";
import { aside } from "./aside.ts";
import { commands } from "./commands.ts";
import { models, runs as ran } from "./models.ts";
import { topic } from "../pi/agent.ts";
import { UNSEEN } from "../pi/records.ts";
import { queued } from "../pi/screen.ts";
import { records } from "./records.ts";
import { activity, fails, input, press, question, unsaid, written } from "./screen.ts";

const OMO = /(?:^|[\\/])omo(?:\.(?:js|exe|cmd))?$/i, SCRIPTS = /(?:^|[\\/])(?:node|bun)(?:\.exe)?$/i;
/** OmO is a program of its own, or a script, or what it puts into the engine it shares with pi: herdr takes all of them for pi. */
function runs([program = "", ...rest]: readonly string[]): boolean {
  if (!SCRIPTS.test(program)) return OMO.test(program);
  return OMO.test(rest.find((word) => !word.startsWith("-")) ?? "") || rest.some((word, at) => rest[at - 1] === "--extension" && /[\\/]omo-ai[\\/]/.test(word));
}

export const omo: Agent = {
  id: "omo", name: "OmO", builtOn: { id: "pi", runs }, alsoCalled: { id: "claude", owns: ownsTerminal },
  start: ({ model, resume }) => ["omo", ...model ? ["--model", model] : [], ...resume ? ["--session-id", resume] : []],
  first: [],
  permissions: option("--permission-preset", "ask", "read-only", "auto", "accept-edits", "workspace", "full-access"),
  shell: UNSEEN, question, press, input, unsaid, namesAtOnce: true, fails, written, activity, queued, commands, queueKey: "alt+enter", topic, aside, records, models, runs: ran,
};
