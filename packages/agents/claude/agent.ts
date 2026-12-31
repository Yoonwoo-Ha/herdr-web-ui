import { type Agent, behindAt, option } from "../agent.ts";
import { says, steadyOn, turnOn } from "../screen.ts";
import { aside } from "./aside.ts";
import { commands } from "./commands.ts";
import { limits } from "./limits.ts";
import { models, runs } from "./models.ts";
import { records } from "./records.ts";
import { background, covers, input, press, question, readsNow, staysPut, suggestion, typed, unsaid, written } from "./screen.ts";
import { WORKS, writes } from "./writes.ts";

export const claude: Agent = {
  id: "claude", name: "Claude Code", reportedAs: ["claude-code"], program: /\/claude\/versions\/[^/]+$|\/@anthropic-ai\/claude-code\//,
  start: ({ model, resume }) => ["claude", ...model ? ["--model", model] : [], ...resume ? ["--resume", resume] : []],
  first: [],
  permissions: option("--permission-mode", "acceptEdits", "auto", "plan", "dontAsk", "bypassPermissions"),
  efforts: option("--effort", "low", "medium", "high", "xhigh", "max"),
  signIn: ["claude", "auth", "login"],
  names: behindAt, shell: " ", question, press, input, staysPut, readsNow, unsaid, namesAtOnce: true, written, typed, suggestion, background, writes, compacts: says(/^[·✢✳✶✻✽*] Compacting conversation…/), turn: turnOn(WORKS, /^[∷⎿\s]*Interrupted · /, covers), steady: steadyOn(WORKS), runs, models, commands, limits, aside, records, staysAtWork: true,
};
