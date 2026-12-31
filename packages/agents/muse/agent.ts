import { type Agent, option } from "../agent.ts";
import { says } from "../screen.ts";
import { commands, hasRow } from "./commands.ts";
import { models } from "./models.ts";
import { records } from "./records.ts";
import { asides, input, isBeside, press, question, queued, runs, takes, turn, typed, unsaid, written } from "./screen.ts";

export const muse: Agent = {
  id: "muse", name: "Muse Code", reportedAs: ["muse-code"], program: /(?:^|\/)muse-bin-\d[^/]*$/,
  start: ({ model, resume }) => ["muse", ...model ? ["--model", model] : [], ...resume ? ["resume", resume] : []],
  first: [],
  permissions: option("--approval-mode", "untrusted", "on-request", "never"),
  efforts: option("--reasoning-effort", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"),
  signIn: ["muse", "login"],
  // it takes a path that stands alone in a message for a picture to attach, or puts quotes around it: neither is in its line then as it was typed
  names: (path) => path.includes("`") ? path : `\`${path}\``,
  question, press, input, written, typed, unsaid, namesAtOnce: true, asides, isBeside, turn, queued, runs, models, commands, takes, hasRow, records, compacts: says(/^◆ Compacting context$/), background: {}, shell: " ",
  // Enter gives a message to the turn that runs, at its next step. Tab would keep it for the one after, but only completes the name of a command, and does nothing once the turn is over
  clears: (words) => /^\/(?:new|clear)(?:\s|$)/.test(words),
  // the folder alone, at work behind a sign that turns
  topic: () => undefined,
};
