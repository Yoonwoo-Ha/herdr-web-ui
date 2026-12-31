import type { Agent } from "../agent.ts";
import { commands, hasRow, queueKey } from "./commands.ts";
import { limits } from "./limits.ts";
import { records } from "./records.ts";
import { asksMore, input, isUp, picks, press, question, queued, takes, typed, unsaid } from "./screen.ts";
import { tells } from "./tells.ts";

export const opencode: Agent = {
  id: "opencode", name: "OpenCode",
  start: ({ model, resume }) => ["opencode", ...model ? ["--model", model] : [], ...resume ? ["--session", resume] : []],
  first: ["--prompt"],
  permissions: { on: ["--auto"] },
  question, press, asksMore, picks, input, typed, unsaid, isUp, background: {}, shell: "", commands, takes, opensList: true, writesDown: true, hasRow, queueKey, queued, stop: () => "esc esc", /* a clock for each, which nothing ends: packages/tui/src/component/prompt/index.tsx */ forgets: 5_000, records, limits, tells,
  topic: (title) => title.replace(/^OC \| /, ""),
};
