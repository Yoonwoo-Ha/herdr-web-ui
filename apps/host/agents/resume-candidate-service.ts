/**
 * local patch 26: a person's resume or discard of a kept conversation (resume-candidates.ts), checked against what runs
 * now. A resume starts the agent as it ran (agentLaunch's `exact`) in the terminal it ran in, once that terminal is the
 * same one, its shell idle in the same folder, the conversation still there and open in no other terminal, and the
 * executable and config unchanged unless the person confirmed the change. It never starts on its own.
 */
import { existsSync } from "node:fs";
import type { HcConnection } from "../../../packages/hc/connection.ts";
import type { Terminal } from "../../../packages/hc/hc-api.generated.ts";
import { onOtherMachine } from "../../../packages/hc/snapshot.ts";
import type { ResumeCandidateView } from "../../../packages/protocol/resume-candidates.ts";
import { changedPrints, conversationKept, type ResumeCandidate, type ResumeCandidates } from "./resume-candidates.ts";
import { codexHomeOf, conversationReaders, platformProcesses, type ConversationReaders, type ResumeProcesses, withForeground } from "./resume-report.ts";
import { codexConversationMode } from "../herdr-core/codex-executable.ts";
import { isAgyProcessName } from "./agy/agy-store.ts";
import { defaultCodexHome } from "./codex/codex.ts";

export type LaunchExact = (paneId: string, agent: { kind: string; args: string[] }, exact: { program: string; env?: Record<string, string> }) =>
  Promise<{ agent_started: true } | { agent_started: false; error: { code: string; message: string } }>;

export interface CandidateService {
  store: ResumeCandidates;
  hc: Pick<HcConnection, "call">;
  launch: LaunchExact;
  read?: Pick<ConversationReaders, "codex" | "agy" | "codexHome" | "codexLocal">;
  kept?: (candidate: ResumeCandidate) => boolean;
  changed?: (candidate: ResumeCandidate) => ("executable" | "config")[];
  folder?: (path: string) => boolean;
  /** how a program hc cannot read is told in front of a terminal (default: this PC's /proc) */
  processes?: Pick<ResumeProcesses, "foreground">;
}

const fronts = (service: CandidateService) => service.processes ?? platformProcesses(process.platform) ?? {};

export type CandidateView = ResumeCandidateView;

let current: CandidateService | null = null;

/** The service the routes answer with while herdr-core runs on this PC (index.ts); null otherwise. */
export function serveCandidates(service: CandidateService | null): void { current = service; }
export function candidateService(): CandidateService | null { return current; }

export function candidateView(service: CandidateService, entry: ResumeCandidate): CandidateView {
  const folder = service.folder ?? existsSync;
  const kept = service.kept ?? conversationKept;
  const restorable = entry.state === "restorable";
  return {
    id: entry.id, agent: entry.agent, conversation: entry.conversation, title: entry.title, cwd: entry.cwd, team: entry.team, home: entry.home,
    permission: entry.permission, command: [...(entry.home === null ? [] : [`CODEX_HOME=${entry.home}`]), entry.executable, ...entry.args],
    pane_id: entry.terminal.address, state: entry.state, stale: service.store.stale(entry),
    changed: restorable ? (service.changed ?? changedPrints)(entry) : [],
    missing: restorable ? [...(folder(entry.cwd) ? [] : ["cwd" as const]), ...(kept(entry) ? [] : ["conversation" as const])] : [],
    recorded_ms: entry.recordedMs, seen_ms: entry.seenMs,
    auto: entry.auto !== undefined && entry.auto.boot === service.store.bootNow() ? { outcome: entry.auto.outcome, code: entry.auto.code } : null,
  };
}

export type CandidateAnswer = { status: number; body: unknown };
const refuse = (status: number, code: string, message: string, extra: Record<string, unknown> = {}): CandidateAnswer => ({ status, body: { error: { code, message, ...extra } } });

/** The conversation each local agent in front of a terminal shows now, to refuse opening one twice. */
async function shownConversations(service: CandidateService, terminals: readonly Terminal[]): Promise<Map<string, string>> {
  const read = service.read ?? conversationReaders;
  const shown = new Map<string, string>();
  for (const listed of terminals) {
    if (onOtherMachine(listed.address) || listed.state !== "live") continue;
    const fronted = await withForeground(listed, fronts(service));
    const front = fronted?.foreground;
    if (!fronted || !front || front.pid <= 0 || front.pid === listed.pid) continue;
    const terminal = fronted;
    try {
      if (codexConversationMode(front.argv) === "local") {
        const home = (await (read.codexHome ?? codexHomeOf)(front.pid)) ?? defaultCodexHome();
        const thread = await (read.codexLocal ?? read.codex)(fronted, home);
        if (thread !== null) shown.set(`codex\0${thread.toLowerCase()}`, terminal.address);
      } else if (isAgyProcessName(front.name)) {
        const agy = await read.agy(fronted);
        if (agy !== null) shown.set(`agy\0${agy.conversation}`, terminal.address);
      }
    } catch {}
  }
  return shown;
}

/**
 * Resumes candidate `id` in its own terminal, `confirmed` naming what the person accepted as changed. Refused, with a
 * code the page words: not restorable or stale, another terminal at that address, a busy or moved shell, a conversation
 * gone or open elsewhere, a change not confirmed, one resume of it already running.
 */
export async function resumeCandidate(service: CandidateService, id: string, confirmed: readonly string[] = []): Promise<CandidateAnswer> {
  const entry = service.store.get(id);
  if (entry === undefined) return refuse(404, "candidate_not_found", "This conversation is no longer kept.");
  if (entry.state !== "restorable") return refuse(409, "candidate_running", "This conversation is still running.");
  if (service.store.stale(entry)) return refuse(409, "candidate_stale", "This conversation was kept too long ago to resume; discard it.");
  using hold = service.store.hold(id);
  if (hold === null) return refuse(409, "resume_in_progress", "This conversation is being resumed.");
  const view = candidateView(service, entry);
  if (view.missing.length > 0) return refuse(409, "candidate_missing", "The folder or the conversation is gone.", { missing: view.missing });
  const unconfirmed = view.changed.filter((what) => !confirmed.includes(what));
  if (unconfirmed.length > 0) return refuse(409, "candidate_changed", "The program or its config changed since the conversation ran.", { changed: unconfirmed });
  const { terminals } = await service.hc.call("terminal.list", {}) as { terminals: Terminal[] };
  const terminal = terminals.find((one) => one.address === entry.terminal.address);
  if (terminal === undefined || terminal.state !== "live" || (entry.terminal.created !== null && terminal.created_ms !== entry.terminal.created)) {
    return refuse(409, "terminal_changed", "The terminal this conversation ran in is gone or replaced.");
  }
  const front = (await withForeground(terminal, fronts(service)))?.foreground;
  if (front && front.pid > 0 && front.pid !== terminal.pid) return refuse(409, "pane_busy", "Something else runs in this terminal now.");
  const cwd = front?.cwd ?? terminal.cwd;
  if (cwd !== entry.cwd) return refuse(409, "cwd_changed", "The shell is in another folder than the conversation ran in.", { cwd });
  const open = (await shownConversations(service, terminals)).get(`${entry.agent}\0${entry.conversation}`);
  if (open !== undefined) return refuse(409, "session_in_use", "This conversation is open in another terminal.", { pane_id: open });
  const started = await service.launch(entry.terminal.address, { kind: entry.agent, args: [...entry.args] },
    { program: entry.executable, ...(entry.home === null ? {} : { env: { CODEX_HOME: entry.home } }) });
  if (!started.agent_started) return refuse(409, started.error.code, started.error.message);
  return { status: 200, body: { resumed: true, pane_id: entry.terminal.address } };
}

export function discardCandidate(service: CandidateService, id: string): CandidateAnswer {
  return service.store.discard(id) ? { status: 200, body: { discarded: true } } : refuse(404, "candidate_not_found", "This conversation is no longer kept.");
}
