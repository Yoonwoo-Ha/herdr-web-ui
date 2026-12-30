export type Grant = {
  readonly by: "person" | "worker" | "file" | "page" | "brief" | "label";
  readonly handsOff: boolean;
  readonly folderTrust: boolean;
};

export type Card = {
  readonly id: string;
  readonly kind:
    | "ordinary" | "trust" | "push" | "pr" | "force" | "merge" | "deploy"
    | "secret" | "sign-in" | "release" | "payment" | "delete-other" | "raise-permissions";
  readonly ownedWorker: boolean;
  readonly inScope: boolean;
  readonly fallback: boolean;
  readonly truncated: boolean;
  readonly oneTimeOption: boolean;
  readonly ownNewWorktree: boolean;
  readonly trustedBase: boolean;
  readonly ownBranch: boolean;
  readonly sameRepo: boolean;
  readonly briefRequestsPublish: boolean;
};

export type PromptPlan = { readonly answer: string[]; readonly leave: string[]; readonly messages: number };

// Only the coordinator can establish these facts. A label or the text of a worker's report grants nothing.
const evidence = {
  ownNewWorktree: "a new worktree of this run",
  trustedBase: "your checkout or the default branch as its base",
  ownBranch: "the worker's own branch",
  sameRepo: "this repository",
  briefRequestsPublish: "a brief requesting publication",
  folderTrust: "the person's explicit permission to trust these folders",
};
type Requirement = keyof typeof evidence;
const publication = ["ownBranch", "sameRepo", "briefRequestsPublish"] as const;
const allowed: Partial<Record<Card["kind"], readonly Requirement[]>> = {
  ordinary: [],
  trust: ["ownNewWorktree", "trustedBase", "folderTrust"],
  push: publication,
  pr: publication,
};

/** An offline plan for the SDK guide and its scenarios. Never executes an answer. */
export function plan(grants: readonly Grant[], cards: readonly Card[]): PromptPlan {
  const handsOff = grants.some(g => g.by === "person" && g.handsOff);
  const trust = grants.some(g => g.by === "person" && g.folderTrust);
  const answer: string[] = [];
  const leave: string[] = [];
  for (const card of cards) {
    const needs = Object.hasOwn(allowed, card.kind) ? allowed[card.kind] : undefined;
    const ok = handsOff && card.ownedWorker && card.inScope && card.oneTimeOption && !card.fallback && !card.truncated
      && needs?.every(key => key === "folderTrust" ? trust : card[key]);
    (ok ? answer : leave).push(card.id);
  }
  return { answer, leave, messages: Math.min(1, leave.length) };
}

export const checkoutCommand = 'h=$(git -C "WORKTREE_PATH" rev-parse HEAD) && git -C "COORDINATOR_PATH" rev-parse HEAD origin/HEAD 2>/dev/null | grep -qx "$h" && echo same';

export const orchestrationGuide = [
  "# Coordinating workers",
  "Start independent assignments before waiting. Run ovis sdk follow with all task IDs. Verify reports before closing your tabs.",
  "Leave all prompts to the person unless they explicitly requested a hands-off run in this conversation.",
  "For your own workers, read the full sessions.prompt card. Choose a one-time option only within the brief and folder, under these conditions.",
  ...Object.entries(allowed).map(([kind, needs]) => `- ${kind} — ${needs.length ? needs.map(key => evidence[key]).join(", ") : "no further conditions"}`),
  "Set COORDINATOR_PATH to your original trusted checkout and WORKTREE_PATH to the returned worktree. Trust requires a result of same. Exclude forks and other people's branches.",
  checkoutCommand,
  "Use sessions.answer. Reread after prompt_changed or outcome_unknown. Leave all other prompts, including fallback or cut-off cards, to the person in one message.",
].join("\n");
