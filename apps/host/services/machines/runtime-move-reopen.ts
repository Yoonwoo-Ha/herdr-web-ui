/**
 * An interrupted move's agents as they are now, and the person's ask to reopen in herdr the ones whose copy on herdr-core
 * ended. Where an agent's copy is comes only from the reserved core's own listing of the terminal recorded for that
 * agent before its start (runMove), read straight over the core's socket, which never starts one: anything less is
 * unknown, never shown as fact, and never reopened.
 */
import { basename } from "node:path";
import { HcConnection } from "../../../../packages/hc/connection.ts";
import { connectCoreSocket } from "../../../../packages/hc/socket-transport.ts";
import type { PaneInfo } from "../../../../packages/protocol/runtime-api.ts";
import type { MoveLeft, MoveReopenResponse, MoveStatus } from "../../../../packages/protocol/runtime-move.ts";
import { AGENT_COMMANDS, MOVE_LABEL } from "../../herdr-core/core-wire-parts.ts";
import { HerdrError } from "../../herdr/client.ts";
import { isShellAgentKind } from "../../agents/shell-agents.ts";
import { sessionInUse } from "../../panes/session-resume.ts";
import type { MovedTerminal } from "./runtime-move-previous.ts";
import { readJournal, touched, writeHeldJournal, type JournalKey, type MoveJournal } from "./runtime-move-journal.ts";
import type { MoveSource } from "./runtime-move-run.ts";

/** The terminals of the core at a socket, or null when they could not be listed (none answers, a refusal, a failure). */
export type CoreListing = (core: string) => Promise<MovedTerminal[] | null>;

export const listCore: CoreListing = async (core) => {
  let transport: Awaited<ReturnType<typeof connectCoreSocket>>;
  try { transport = await connectCoreSocket(core); } catch { return null; }
  const hc = new HcConnection(() => transport);
  try { return (await hc.call("terminal.list", { all: true })).terminals; } catch { return null; } finally { hc.close(); }
};

export type CopyOnCore = "running_on_herdr_core" | "herdr_core_copy_ended" | "herdr_core_unknown";

/** Programs that run an agent from the script they are given (`node …/node_modules/@anthropic-ai/claude-code/cli.js`). */
const INTERPRETERS = new Set(["node", "bun", "deno", "python", "python3"]);

/** The agent's own program: its command (`claude`), that on Windows (`claude.exe`), or a native build for a CPU (`codex-x86_64-unknown-linux-musl`). */
function ownProgram(program: string, command: string): boolean {
  return program === command || program === `${command}.exe` || (program.startsWith(`${command}-`) && /^(?:x86_64|aarch64|arm64)-/.test(program.slice(command.length + 1)));
}

/** The packages agents ship as a script, each by the entry its command runs: nothing else in a package is the agent. */
const PACKAGE_ENTRIES: Readonly<Record<string, readonly string[]>> = {
  claude: ["node_modules/@anthropic-ai/claude-code/cli.js"],
  codex: ["node_modules/@openai/codex/bin/codex.js"],
};

const packageEntry = (script: string, agent: string): boolean => (PACKAGE_ENTRIES[agent] ?? []).some((entry) => script.endsWith(`/${entry}`));

/**
 * The agent itself in front: its own program (ownProgram), or an interpreter running its package's entry
 * (PACKAGE_ENTRIES). Any other name is not it: a file a program has open, a folder a script is in, another package's script.
 */
function agentInFront(front: NonNullable<MovedTerminal["foreground"]>, agent: string): boolean {
  const command = AGENT_COMMANDS[agent] ?? agent;
  const program = basename(front.argv[0] ?? front.name);
  if (ownProgram(front.name, command) || ownProgram(program, command)) return true;
  const script = front.argv[1];
  return INTERPRETERS.has(program) && script !== undefined && packageEntry(script, agent);
}

/**
 * The copy of `agent` the move `move` started in its terminal `recorded`, as a listing of the core shows that address:
 * ended only where the listing has no terminal there, or shows this move's terminal there finished; running with the agent
 * itself in front of it (agentInFront); unknown otherwise: no listing, no recorded terminal, another move's label there,
 * a state not known, nothing or something else in front. A shell in front is unknown too: an agent suspended in the
 * background, or a start line the shell has not read yet, look the same. No other terminal counts.
 */
export function copyOnCore(move: string, recorded: string | undefined, agent: string, listing: readonly MovedTerminal[] | null): CopyOnCore {
  if (listing === null || recorded === undefined) return "herdr_core_unknown";
  const own = listing.find((terminal) => terminal.address === recorded);
  if (own === undefined) return "herdr_core_copy_ended";
  if (own.labels[MOVE_LABEL] !== move) return "herdr_core_unknown";
  if (own.state === "finished") return "herdr_core_copy_ended";
  const front = own.foreground;
  if (own.state !== "live" || front == null || front.pid === own.pid) return "herdr_core_unknown";
  return agentInFront(front, agent) ? "running_on_herdr_core" : "herdr_core_unknown";
}

/** herdr at one socket: its panes, and a pane's read and an agent's start there, every call naming that socket. */
export interface HerdrAt {
  panes: () => Promise<readonly PaneInfo[]>;
  source: Pick<MoveSource, "pane" | "start" | "confirmRestored">;
}

/** What reopening reads of this server: whose herdr socket it serves, the core's listing, and herdr at a socket. */
export interface ReopenFacts {
  /** the herdr socket this server serves, resolved to its real path as runMove records it; null while it does not serve herdr */
  owner: () => string | null;
  listing: CoreListing;
  at: (endpoint: string) => HerdrAt;
}

/**
 * herdr at the socket the move came from, when this server serves that very socket now, else null: resolved once, so
 * every read and start of one look or one reopen goes to it, whatever the configured path leads to by then.
 */
function herdrOf(journal: MoveJournal, facts: ReopenFacts): HerdrAt | null {
  const endpoint = facts.owner();
  return journal.source !== undefined && endpoint !== null && journal.source === endpoint ? facts.at(endpoint) : null;
}

type Reopened = NonNullable<MoveJournal["ended"][number]["reopen"]>;
const outcomeWhy = (reopen: Reopened): string => reopen === "started" ? "reopened" : reopen === "claimed" ? "reopen_unconfirmed" : `start_failed: ${reopen.slice("failed: ".length)}`;

/**
 * An interrupted move's agents each as it is now (copyOnCore, or what the person's reopen did), and the ones Ovis may
 * reopen in herdr: a copy ended, ended in herdr by this move, not asked for yet, from the herdr socket this server
 * serves, its pane a plain shell, and no herdr pane naming its conversation, which agentLaunch's live-pane check refuses
 * (sessionInUse), all read from `herdr` (herdrOf; null offers none). A resume of it already under way in this process
 * can still refuse the start.
 */
export async function interruptedView(journal: MoveJournal, listing: CoreListing, herdr: HerdrAt | null): Promise<{ left: MoveLeft[]; reopen: string[] }> {
  const listed = journal.core === undefined ? null : await listing(journal.core);
  const panes = herdr === null ? null : await herdr.panes().catch(() => null);
  const left: MoveLeft[] = [];
  const reopen: string[] = [];
  for (const row of touched(journal)) {
    const ended = journal.ended.find((entry) => entry.pane_id === row.pane_id);
    if (ended?.reopen !== undefined) {
      left.push({ ...row, why: outcomeWhy(ended.reopen) });
      continue;
    }
    const why = copyOnCore(journal.id, journal.moved?.find((entry) => entry.pane_id === row.pane_id)?.terminal, row.agent, listed);
    left.push({ ...row, why });
    if (why !== "herdr_core_copy_ended" || ended === undefined || herdr === null || panes === null) continue;
    if (await freeFor(ended, panes, herdr)) reopen.push(ended.pane_id);
  }
  return { left, reopen };
}

/** An ended agent's pane as a start needs it: a plain shell in front, and no herdr pane naming its conversation. */
async function freeFor(entry: MoveJournal["ended"][number], panes: readonly PaneInfo[], herdr: HerdrAt): Promise<boolean> {
  // A recovery start must target the recorded socket. Shell launchers can only type into the current runtime.
  if (isShellAgentKind(entry.agent)) return false;
  if (entry.session !== null && sessionInUse(entry.agent, entry.session, panes)) return false;
  const now = await herdr.source.pane(entry.pane_id);
  return now?.agent === null && now.shellInFront === true && (!entry.terminal || entry.terminal === now.terminal);
}

/**
 * The interrupted move `expected` (the journal a result was shown from) as it is now, or null when the journal at its name
 * is not that move, before the core was asked or after: the caller settles again rather than show another move's rows.
 */
export async function interruptedStatus(stateDir: string, port: JournalKey, facts: ReopenFacts, expected: string): Promise<Extract<MoveStatus, { state: "interrupted" }> | null> {
  const journal = readJournal(stateDir, port);
  if (journal === null || journal.id !== expected || journal.state !== "interrupted") return null;
  const { left, reopen } = await interruptedView(journal, facts.listing, herdrOf(journal, facts));
  if (readJournal(stateDir, port)?.id !== expected) return null;
  return { state: "interrupted", reason: journal.reason ?? "", left, ...(journal.uncleared ? { uncleared: true as const } : {}), ...(reopen.length > 0 ? { reopen: { move: journal.id, panes: reopen } } : {}) };
}

/**
 * Codes for a start herdr or this server refused before anything was typed: the agent was not started. Any other failure
 * (the connection closed, a timeout) may follow keys herdr took, so that start stays unconfirmed.
 */
export const START_REFUSED: ReadonlySet<string> = new Set(["session_in_use", "resume_in_progress", "other_machine", "cancelled", "connect_failed", "agent_pane_busy", "agent_name_taken", "agent_not_found", "agent_pane_unsupported", "pane_not_found", "invalid_params"]);

/**
 * The person's ask to reopen the agents `shown` of the move `move`, with the journal's lock (takeJournalLock) held by the
 * caller throughout, so no other writer sets it aside or replaces it meanwhile: only those of them still offered now
 * (interruptedView), never one more; each claimed in the journal before its start, so none is started twice, and each
 * write made only over this move's own journal. A start refused (START_REFUSED) is `failed`; one whose answer was lost stays
 * `claimed`, shown as unconfirmed. `changed` when the move is no longer that one or none shown is offered any more, and
 * then nothing is written; `not_owner` when the move came from another herdr socket, or this server does not serve herdr.
 */
export async function reopenAgents(stateDir: string, port: JournalKey, move: string, shown: readonly string[], facts: ReopenFacts): Promise<"changed" | "not_owner" | MoveReopenResponse> {
  const journal = readJournal(stateDir, port);
  if (journal === null || journal.id !== move || journal.state !== "interrupted") return "changed";
  // the socket checked is the one every read and the start go to, for the whole of this reopen
  const herdr = herdrOf(journal, facts);
  if (herdr === null) return "not_owner";
  const offered = new Set((await interruptedView(journal, facts.listing, herdr)).reopen);
  const chosen = journal.ended.filter((entry) => shown.includes(entry.pane_id) && offered.has(entry.pane_id));
  if (chosen.length === 0) return "changed";
  const save = (): boolean => writeHeldJournal(stateDir, port, journal);
  const done = { reopened: 0, failed: 0, unconfirmed: 0 };
  for (const [index, entry] of chosen.entries()) {
    // a later entry is looked at again just before its start: while an earlier one started, its pane may have got busy
    // (a launch line typed there would go to whatever runs) or its conversation opened elsewhere; it stays unclaimed
    if (index > 0) {
      const panes = await herdr.panes().catch(() => null);
      if (panes === null || !(await freeFor(entry, panes, herdr))) continue;
    }
    entry.reopen = "claimed";
    if (!save()) return done.reopened + done.failed + done.unconfirmed === 0 ? "changed" : done;
    try {
      await herdr.source.start(entry.pane_id, entry.argv);
      if (entry.session !== null && herdr.source.confirmRestored && !await herdr.source.confirmRestored(entry.pane_id, entry.session, entry.agent)) {
        done.unconfirmed++;
        continue;
      }
      entry.reopen = "started";
      done.reopened++;
    } catch (error) {
      if (!(error instanceof HerdrError && START_REFUSED.has(error.code))) { done.unconfirmed++; continue; }
      entry.reopen = `failed: ${error.message}`;
      done.failed++;
    }
    try { save(); } catch { /* the claim is written: a lost outcome reads as reopen_unconfirmed, never as offered again */ }
  }
  return done;
}
