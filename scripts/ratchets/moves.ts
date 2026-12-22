// The count records whose entries follow what they count when it moves byte for byte to another file (count-moves.ts),
// each with its count and how it tells a move, and the command that writes those moves into them, so that no one
// raises an entry by hand. scripts/conventions.test.ts holds each record with these same values, and refuses any
// raise this does not write. lint-correctness.json follows its moves with `bun scripts/ratchets/lint.ts --moves`.
//
//   bun scripts/ratchets/moves.ts   writes into each record the moves since the ratchets' base (RATCHET_BASE, or where HEAD left origin/main)
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { directContextCounts, directContextKeys, directContextScopeOf } from "../direct-contexts.ts";
import { fixedSleepCounts, fixedSleepKeys, markedWaitCounts, markedWaitKeys, sleepScopeOf } from "../fixed-sleeps.ts";
import { HOME, repo } from "../source-scan.ts";
import { type CountChanges, type MoveRule, type MovesInto, atBase, carried, changedSince, countChanges, movesInto, ratchetBase, renamesSince } from "./count-moves.ts";
import { SUPPRESSIONS, suppressionCounts, suppressionKeys, suppressionScope, suppressionScopeOf } from "./measure.ts";

const { scripts } = HOME;

/**
 * A count record whose entries follow a move: its path, each file's count in the checkout at a root, and its rule;
 * `oneTaker` when one base entry may go to one file only, never shared with a copy git finds beside a stub.
 */
export type MovedCount = { json: string; counts: (root: string) => Record<string, number>; moved: MoveRule; oneTaker?: boolean };

/** Fixed sleeps and marked waits, each by its wait's line with its marker's line above it. */
export const FIXED_SLEEPS: MovedCount = { json: `${scripts}/fixed-sleeps.json`, counts: fixedSleepCounts, moved: { keys: fixedSleepKeys, scopeOf: sleepScopeOf } };
export const FIXED_WAITS: MovedCount = { json: `${scripts}/fixed-waits.json`, counts: markedWaitCounts, moved: { keys: markedWaitKeys, scopeOf: sleepScopeOf } };

/** Direct browser contexts, each by its whole call. */
export const DIRECT_CONTEXTS: MovedCount = { json: `${scripts}/direct-contexts.json`, counts: directContextCounts, moved: { keys: directContextKeys, scopeOf: directContextScopeOf } };

/** Suppression comments, each by its comment's whole span, over the files oxlint and the roles read. */
export const SUPPRESSION_COUNTS: MovedCount = {
  json: SUPPRESSIONS, counts: suppressionCounts, oneTaker: true,
  moved: { keys: suppressionKeys, scopeOf: (text) => suppressionScopeOf(text)?.reads ?? null, checkout: (cwd) => suppressionScope(cwd).reads },
};

export const MOVED_COUNTS: readonly MovedCount[] = [FIXED_SLEEPS, FIXED_WAITS, DIRECT_CONTEXTS, SUPPRESSION_COUNTS];

/**
 * What moved since `base` into the files asked about, in the checkout at `root`, as `rule` tells it (movesInto) against
 * the record given and `before`, the base's record. The conventions check judges a raise with it, and writeMoves writes one.
 */
export function countMoves(base: string, rule: MoveRule, before: Readonly<Record<string, number>>, root: string = repo): MovesInto {
  let changes: CountChanges | undefined;
  return (files, record) => movesInto(files, changes ??= countChanges(base, rule, root), record, before);
}

/**
 * Writes into each of `counts`' records in the checkout at `root` the moves since the ratchets' base `since` (carried),
 * and gives the records it changed. A record the base has not is left as it is.
 */
export function writeMoves(root: string, since: string, counts: readonly MovedCount[] = MOVED_COUNTS): string[] {
  const renames = renamesSince(since, root);
  const changed = changedSince(since, root, renames);
  const written: string[] = [];
  for (const { json, counts: count, moved, oneTaker } of counts) {
    const base = atBase(since, json, root);
    if (base === null) continue;
    const before = JSON.parse(base) as Record<string, number>;
    const text = readFileSync(join(root, json), "utf8");
    const next = carried(JSON.parse(text) as Record<string, number>, before, count(root), changed, countMoves(since, moved, before, root), { renames, oneTaker });
    const nextText = `${JSON.stringify(next, null, 2)}\n`;
    if (nextText === text) continue;
    writeFileSync(join(root, json), nextText);
    written.push(json);
  }
  return written;
}

if (import.meta.main) {
  const since = ratchetBase();
  if (since === null) {
    console.error("moves: no base to tell a move from: set RATCHET_BASE or fetch origin/main");
    process.exit(2);
  }
  const written = writeMoves(repo, since);
  console.log(written.length ? `moves: updated records ${written.join(", ")}` : "moves: no record changed");
}
