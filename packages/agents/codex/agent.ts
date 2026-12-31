import type { Agent } from "../agent.ts";
import { says, steadyOn, turnOn } from "../screen.ts";
import { aside } from "./aside.ts";
import { commands } from "./commands.ts";
import { limits } from "./limits.ts";
import { models, runs } from "./models.ts";
import { records } from "./records.ts";
import { asides, covers, input, isBeside, isUp, leaves, press, question, recap, said, since, typed, unsaid, waiting, WORKS, written } from "./screen.ts";
import { tells } from "./tells.ts";

export const codex: Agent = {
  id: "codex", name: "Codex",
  start: ({ model, resume }) => ["codex", ...model ? ["--model", model] : [], ...resume ? ["resume", resume] : []],
  first: [],
  permissions: {
    readOnly: ["--sandbox", "read-only", "--ask-for-approval", "on-request"],
    auto: ["--sandbox", "workspace-write", "--ask-for-approval", "on-request"],
    fullAccess: ["--sandbox", "danger-full-access", "--ask-for-approval", "never"],
  },
  efforts: Object.fromEntries(["low", "medium", "high", "xhigh", "max", "ultra"].map((effort) => [effort, ["-c", `model_reasoning_effort=${effort}`]])),
  signIn: ["codex", "login"],
  question, press, input, asides, unsaid, since, said, isUp, isBeside, leaves, written, typed, compacts: says(/^[•◦] Compacting context \(.* • esc to interrupt\)/), turn: turnOn(WORKS, /^(?:■ Conversation|• Model) interrupted /, covers), steady: steadyOn(WORKS),
  runs: (screen, recorded) => ({ ...runs(screen, recorded), recap: recap(screen) }), models, shell: " ", commands, limits, aside, records, tells, staysAtWork: true,
  // measured with 0.179.0: a key takes 3.4 ms, and an Enter within 120 ms of the last is a line break
  asKeys: { each: 10, after: 150 },
  queueKey: "tab", waiting, clears: (words) => /^\/(?:new|clear)(?:\s|$)/.test(words),
  // "<name> | <folder>", or the folder alone; and in turns "[ ! ] Action Required" and "[ . ] Action Required"
  topic(title) {
    if (/^\[ [!.] \] /.test(title)) return undefined;
    const at = title.lastIndexOf(" | ");
    // a person can have it leave the folder out
    return at > 0 ? title.slice(0, at) : /\s/.test(title) ? title : null;
  },
};
