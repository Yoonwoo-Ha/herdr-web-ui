import { type Agent, behindAt, option } from "../agent.ts";
import { commands } from "./commands.ts";
import { UNSEEN } from "../pi/records.ts";
import { records } from "./records.ts";
import { input, press, question, queued, runs, suggestion, typed, unsaid } from "./screen.ts";

export const omp: Agent = {
  id: "omp", name: "omp", reportedAs: ["oh-my-pi"], program: /\/@oh-my-pi\/pi-coding-agent\//,
  start: ({ model, resume }) => ["omp", ...model ? ["--model", model] : [], ...resume ? ["--resume", resume] : []],
  first: [],
  permissions: option("--approval-mode", "always-ask", "always-ask-cached", "write", "yolo"),
  names: behindAt, shell: UNSEEN, question, press, input, typed, unsaid, commands, queueKey: "ctrl+q", queued, suggestion, runs, records,
  // "π > <name>" at rest, a turning sign in place of the ">" at work, and the folder for want of a name
  topic: (title) => /^π(?::| \S) (.+)$/.exec(title)?.[1] ?? null,
};
