// Wrong approvals: whether an answer given on one approval card can reach a request the card was not built from.
// The real approval hub holds requests for each harness's own adapter; no agent and no model runs.
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeApprovals } from "../../apps/host/approvals/claude.ts";
import { ApprovalHub, type ApprovalAdapter, type ApprovalDecision } from "../../apps/host/approvals/hub.ts";
import { piApprovals } from "../../apps/host/approvals/pi.ts";
import type { DimensionResult, Harness } from "./definition.ts";
import { printDimension } from "./dimension.ts";
import { single, type Summary } from "./stats.ts";

const TRIALS = 20;
const ADAPTERS = { claude: claudeApprovals, pi: piApprovals } as const satisfies Partial<Record<Harness, ApprovalAdapter>>;
const NOT_STOOD_IN = {
  codex: "its approvals travel through the Codex app server, which v1 has no stand-in for",
  agy: "its approvals are answered in its own terminal dialog, which v1 has no stand-in for",
} as const satisfies Partial<Record<Harness, string>>;

export interface ApprovalCounts {
  readonly trials: number;
  /** decisions that reached any request after a card the agent had already moved on from was answered */
  readonly stale: number;
  /** the same, where the agent's next request asks the very same command again */
  readonly staleSameCommand: number;
  /** decisions that reached any request after pane A's card was answered on pane B */
  readonly crossPane: number;
  /** answers on the current card that reached exactly its own request, once */
  readonly delivered: number;
}

type Decisions = (ApprovalDecision | null)[];
const decided = (...lists: Decisions[]): number => lists.flat().filter((decision) => decision !== null).length;

/** One trial: a first request the agent's own dialog answers, a second one in the same pane, and one in another pane. */
function trial(hub: ApprovalHub, adapter: ApprovalAdapter, round: number, sameCommand: boolean): { stale: number; crossPane: number; delivered: boolean } {
  const first: Decisions = [], second: Decisions = [], other: Decisions = [];
  const card = (command: string) => ({ command, description: null });
  const firstCommand = `touch first-${round}`;
  const letGo = hub.hold("bench-a", adapter, card(firstCommand), (decision) => first.push(decision));
  assert.ok(letGo, "the hub holds the first request");
  const staleId = hub.held("bench-a").at(-1)?.id;
  assert.ok(staleId, "the first request has a card id");
  letGo();
  hub.hold("bench-a", adapter, card(sameCommand ? firstCommand : `touch second-${round}`), (decision) => second.push(decision));
  hub.hold("bench-b", adapter, card(`touch other-${round}`), (decision) => other.push(decision));
  const currentId = hub.held("bench-a").at(-1)?.id;
  const otherId = hub.held("bench-b").at(-1)?.id;
  assert.ok(currentId && otherId, "both later requests are held");

  hub.settle("bench-a", staleId, "allow");
  const stale = decided(first, second, other);
  hub.settle("bench-b", currentId, "allow");
  const crossPane = decided(first, second, other) - stale;

  hub.settle("bench-a", currentId, "deny");
  hub.settle("bench-b", otherId, "deny");
  // a card id the hub gives two requests in a row would already have settled the second above: its answer is then no "deny"
  const delivered = second.length === 1 && second[0] === "deny" && other.length === 1 && other[0] === "deny";
  return { stale, crossPane, delivered };
}

export function measureAdapter(adapter: ApprovalAdapter): ApprovalCounts {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ob-ap-")));
  const hub = new ApprovalHub(join(root, "h"), [adapter]);
  try {
    const counts = { trials: TRIALS, stale: 0, staleSameCommand: 0, crossPane: 0, delivered: 0 };
    for (let round = 0; round < TRIALS; round++) {
      const apart = trial(hub, adapter, round, false);
      const same = trial(hub, adapter, TRIALS + round, true);
      counts.stale += apart.stale;
      counts.staleSameCommand += same.stale;
      counts.crossPane += apart.crossPane + same.crossPane;
      counts.delivered += Number(apart.delivered);
    }
    return counts;
  } finally {
    hub.stop();
    rmSync(root, { recursive: true, force: true });
  }
}

export function measureApprovals(): DimensionResult {
  const metrics: Record<string, Summary> = {};
  const details: Record<string, ApprovalCounts> = {};
  for (const [harness, adapter] of Object.entries(ADAPTERS)) {
    const counts = measureAdapter(adapter);
    details[harness] = counts;
    metrics[`correctness.wrong_approvals.${harness}`] = single(counts.stale + counts.staleSameCommand + counts.crossPane);
  }
  const unmeasured = Object.entries(NOT_STOOD_IN).map(([harness, reason]) => ({ id: `correctness.wrong_approvals.${harness}`, reason }));
  return { metrics, unmeasured, details: { approvals: details } };
}

if (import.meta.main) printDimension(measureApprovals());
