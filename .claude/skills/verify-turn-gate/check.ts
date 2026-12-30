//   bun .claude/skills/verify-turn-gate/check.ts            every run, one after another, each against what it must say
//   bun .claude/skills/verify-turn-gate/check.ts <name>     one run, with its path when a rule breaks
//   bun .claude/skills/verify-turn-gate/check.ts --list     the names of the runs, one a line
// A main run takes from a few minutes to about an hour and holds millions of states in memory: start runs side by
// side, one process each, but four at a time at most (all of them at once needed more than 48 GB).
import { cleanup, type Config, explore, type Result, type Rule, RULES, VARIANTS } from "./explore.ts";

// Each disabled behavior below is something the real
// system can do, left out because a rule breaks with it. The finding-* and limit-* runs put them back one at a time.
// A Send now past a turn's end, a second Send now during a Codex restart, a reconcile's baseline and a queue send typed
// at once behind an open wait were such findings (#4118): the gate meets them now, and every run asks with them.
// Status events that come after a snapshot has told the same (`overtake`, `lateEvents`) were one too, and are asked in the
// `turns-late-*` runs, with the count of each runtime and with none: with them, the main runs would not end.
// A Codex on the server Ovis started for it (`served`) is asked in runs of its own: with it, the Codex runs that ask with two
// messages already ran close to their bounds.
const described = { free: false, rest: "idle" as const, overtake: false, lateEvents: false, pastTimeout: false, looks: "at once" as const, noAnswers: 0, marks: "turn" as const, sendNow: true, steerPastEnd: true, sendNowDuringRestart: true, baseline: true, atOnce: true, slowEnter: false, ownQueue: false, others: 0, served: false };
const all: Rule[] = [...RULES];
const gate: Rule[] = ["QueueWaitsForTurnEvidence"];
const turn: Rule[] = ["NoAutomaticEnterIntoQueuedTurn"];
const small = { ...described, messages: 3, owners: ["a"], blocks: 0, gone: false, moves: false, holds: false };
const free = { free: true, looks: "none" as const };
const late = { ...small, overtake: true, lateEvents: true, looks: "apart" as const, messages: 2, rules: all };
const broken = (variant: string, rule: Rule, more: Partial<Config> = {}): Config => ({ ...small, name: `broken-${variant}`, agent: "codex", variant, rules: [rule], expect: rule, ...more });
export const CONFIGS: Config[] = [
  // the class and its callers, whatever statuses come and whatever the reads say
  { ...described, ...free, name: "gate", agent: "codex", messages: 3, owners: ["a"], blocks: 0, gone: true, moves: false, holds: true, rules: gate, expect: "holds" },
  { ...described, ...free, rest: "done", name: "gate-two-pages", agent: "codex", messages: 2, owners: ["a", "b"], blocks: 0, gone: true, moves: true, holds: true, rules: gate, expect: "holds" },
  { ...small, ...free, name: "gate-native-claude", agent: "claude", messages: 2, owners: ["a", "b"], rules: [...gate, "NativeQueuePreservesOrder"], expect: "holds" },
  { ...small, ...free, name: "gate-native-codex", agent: "codex", served: true, messages: 2, owners: ["a", "b"], rules: [...gate, "NativeQueuePreservesOrder"], expect: "holds" },
  // the second look: any answer at any time, and any event between the question and the answer
  { ...small, free: true, looks: "apart", name: "gate-looks", agent: "codex", messages: 2, rules: gate, expect: "holds" },
  { ...small, free: true, looks: "apart", name: "gate-looks-ends", agent: "codex", messages: 1, owners: ["a", "b"], gone: true, moves: true, holds: true, rules: gate, expect: "holds" },
  // with the agent and herdr described
  { ...described, name: "turns-claude", agent: "claude", messages: 3, owners: ["a"], blocks: 1, gone: true, moves: false, holds: true, rules: all, expect: "holds" },
  { ...described, rest: "done", name: "turns-codex", agent: "codex", messages: 2, owners: ["a"], blocks: 1, gone: true, moves: false, holds: true, rules: all, expect: "holds" },
  { ...described, name: "turns-moved", agent: "codex", messages: 2, owners: ["a", "b"], blocks: 0, gone: false, moves: true, holds: true, rules: all, expect: "holds" },
  // a Codex whose own server takes a message as a turn and tells that turn's end, or loses it: the queue goes by that end
  { ...described, ...free, served: true, name: "gate-served", agent: "codex", messages: 2, owners: ["a"], blocks: 0, gone: true, moves: false, holds: true, rules: gate, expect: "holds" },
  { ...described, served: true, rest: "done", name: "turns-served", agent: "codex", messages: 2, owners: ["a"], blocks: 0, gone: true, moves: false, holds: true, rules: all, expect: "holds" },
  // a snapshot ahead of status events that shows the status the queue already has can open the queue early, yet no Enter
  // of the queue's follows into the turn
  { ...described, overtake: true, rest: "done", name: "turns-ahead", agent: "codex", messages: 2, owners: ["a"], blocks: 1, gone: false, moves: false, holds: false, rules: turn, expect: "holds" },
  // herdr's events come any time later, also behind a snapshot, an Enter or the user's next action, and in the runs with
  // `pastTimeout` behind the start timeout too: every late Codex run with it would be about twice as large
  ...(["turn", "change", "none"] as const).map((marks): Config => ({ ...late, name: `turns-late-claude-${marks}`, agent: "claude", marks, pastTimeout: true, expect: "holds" })),
  ...(["turn", "change"] as const).map((marks): Config => ({ ...late, name: `turns-late-codex-${marks}`, agent: "codex", marks, expect: "holds" })),
  { ...late, name: "turns-late-codex-past-timeout", agent: "codex", baseline: false, pastTimeout: true, expect: "holds" },
  // the Enter reaches the terminal some time after its commit, and herdr answers, reads the agent and tells its events meanwhile
  { ...late, name: "turns-late-slow-enter", agent: "claude", slowEnter: "herdr alone", pastTimeout: true, baseline: false, expect: "holds" },
  { ...late, name: "turns-late-asks", agent: "codex", blocks: 1, baseline: false, expect: "holds" },
  // a look gets no answer in time: herdr's events count from then on. Where they come in time every rule holds for the queue's
  // own Enters; after a Send now the queue may be offered a message early, and no Enter of its follows into a turn. Where they
  // come late the wait still ends, though as before the second look, maybe by the turn before
  ...(["claude", "codex"] as const).flatMap((agent): Config[] => {
    const unanswered = { ...small, looks: "apart" as const, noAnswers: 1, messages: 2, agent, marks: agent === "claude" ? "turn" as const : "change" as const, expect: "holds" as const };
    return [{ ...unanswered, sendNow: false, messages: 3, rules: all, name: `turns-no-answer-${agent}` }, { ...unanswered, rules: [...turn, "QueueGoesOn"], name: `turns-no-answer-send-now-${agent}` }];
  }),
  { ...late, noAnswers: 1, baseline: false, rules: ["QueueGoesOn"], name: "turns-late-no-answer", agent: "claude", pastTimeout: true, expect: "holds" },
  // each rule can fail: a broken copy of the class
  broken("claim-replaces-wait", "QueueWaitsForTurnEvidence", { ...free }),
  broken("sent-ends-wait", "QueueWaitsForTurnEvidence", { ...free }),
  broken("uncertain-ends-wait", "QueueWaitsForTurnEvidence", { ...free }),
  broken("timeout-without-hold", "QueueWaitsForTurnEvidence", { ...free }),
  broken("deadline-at-once", "QueueWaitsForTurnEvidence", { ...free }),
  broken("restart-counts-old-working", "QueueWaitsForTurnEvidence", { ...free }),
  broken("observe-ignores-mark", "QueueWaitsForTurnEvidence", { ...free }),
  broken("told-end-not-awaited", "QueueWaitsForTurnEvidence", { ...free, served: true }),
  broken("lost-end-ends-wait", "QueueWaitsForTurnEvidence", { ...free, served: true }),
  broken("told-wait-not-counted", "QueueWaitsForTurnEvidence", { ...free, served: true }),
  broken("native-overtakes", "NativeQueuePreservesOrder", { ...free, agent: "claude", messages: 2, owners: ["a", "b"] }),
  broken("ready-without-working", "NoAutomaticEnterIntoQueuedTurn"),
  // the second look herdr is asked for: order B of #4118 comes back without it, and each thing it goes by is needed
  broken("event-counts", "NoAutomaticEnterIntoQueuedTurn", { ...late, rules: turn, agent: "claude" }),
  broken("look-of-another-wait", "QueueWaitsForTurnEvidence", { free: true, looks: "apart" }),
  broken("early-look-counts", "NoAutomaticEnterIntoQueuedTurn", { ...late, rules: turn, agent: "claude", slowEnter: "herdr alone", pastTimeout: true, baseline: false }),
  broken("early-work-is-the-mark", "NoAutomaticEnterIntoQueuedTurn", { ...late, rules: turn, agent: "claude", slowEnter: "herdr alone", pastTimeout: true, baseline: false }),
  broken("timeout-from-the-commit", "NoAutomaticEnterIntoQueuedTurn", { ...late, rules: turn, agent: "claude", slowEnter: "herdr alone", pastTimeout: true, baseline: false }),
  broken("told-end-not-looked", "QueueGoesOn", { agent: "claude", messages: 2 }),
  broken("older-look-counts", "QueueWaitsForTurnEvidence", { free: true, looks: "apart" }),
  broken("rest-without-mark", "QueueWaitsForTurnEvidence", { free: true, looks: "apart" }),
  broken("question-for-a-restart", "QueueWaitsForTurnEvidence", { free: true, looks: "apart" }),
  broken("rest-not-looked", "QueueGoesOn", { agent: "claude", messages: 2 }),
  broken("no-answer-forgotten", "QueueGoesOn", { agent: "claude", messages: 2, looks: "apart", noAnswers: 1 }),
  broken("told-before-no-answer-lost", "QueueGoesOn", { agent: "claude", messages: 2, looks: "apart", noAnswers: 1 }),
  // Limits of status evidence
  { ...small, name: "limit-slow-enter", agent: "claude", slowEnter: true, rules: turn, expect: "NoAutomaticEnterIntoQueuedTurn" },
  { ...small, name: "limit-own-queue", agent: "claude", ownQueue: true, rules: turn, expect: "NoAutomaticEnterIntoQueuedTurn" },
  // a turn something else starts broke the rule only through a Send now whose steering wait that turn's end completed:
  // since #4118 such a ready waits for the Send now's own turn, and the run holds
  { ...small, name: "turns-other-turn", agent: "claude", others: 1, rules: turn, expect: "holds" },
];

function print(result: Result): void {
  const { config, broken: path } = result;
  console.log(`\n${config.name}: ${path ? `${path.rule} breaks` : "every rule holds"} (${result.states} states, ${(result.ms / 1000).toFixed(1)} s)`);
  if (config.variant) console.log(`  the break: ${VARIANTS[config.variant]!.what}`);
  if (!path) return;
  path.steps.forEach((step, at) => console.log(`  ${String(at + 1).padStart(2)}. ${step.label}\n        ${step.after}`));
}

const only = process.argv[2];
if (only === "--list") { console.log(CONFIGS.map((config) => config.name).join("\n")); process.exit(0); }
const runs = only ? CONFIGS.filter((config) => config.name === only) : CONFIGS;
if (runs.length === 0) { console.error(`no run named ${only}. Runs: ${CONFIGS.map((config) => config.name).join(", ")}`); process.exit(2); }
let wrong = 0;
try {
  for (const config of runs) {
    const result = await explore(config);
    const said = result.broken ? result.broken.rule : "holds";
    const ok = said === config.expect;
    if (!ok) wrong++;
    if (only || !ok) print(result);
    else console.log(`ok    ${config.name}: ${said === "holds" ? "every rule holds" : `${said} breaks, as it must`} (${result.states} states, ${(result.ms / 1000).toFixed(1)} s)`);
    if (!ok) console.log(`  WRONG: this run must say "${config.expect}"${config.via ? `, by a path with the steps ${config.via.map((step) => `"${step}"`).join(", then ")} (${result.passed} breaks without them were passed over)` : ""}`);
  }
} finally { cleanup(); }
process.exit(wrong === 0 ? 0 : 1);
