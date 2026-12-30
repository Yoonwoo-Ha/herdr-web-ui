import type { Agent } from "../agent.ts";
import { records } from "./records.ts";
import { input, press, question, unsaid } from "./screen.ts";

export const dsh: Agent = {
  id: "dsh-tui", name: "DeepSeek Harness",
  start: ({ resume }) => ["dsh-tui", ...resume ? ["--resume", resume] : []],
  // after `/new` it holds no conversation until something is said in the next one
  question, press, input, unsaid, namesAtOnce: true, records,
};
