/**
 * Agents a restart stopped (a reboot, herdr's or herdr-core's server going down), offered to the person to start again
 * in their own panes. Nothing is started without their ask, and nothing is resumed: each agent starts fresh in its pane
 * and folder, and the person reopens a conversation through Earlier sessions, which checks what it resumes. No reading
 * of a running agent tells for sure which conversation it showed the moment the runtime stopped (a switch or a crash
 * between two looks, a record the agent removes as it exits), so none is guessed.
 *
 * While the runtime runs, the host records the agents in this PC's panes: their kind and folder, in a file of the state
 * folder named by the runtime's socket, so it outlives this server. It looks every STOPPED_SWEEP_MS, and writes when what
 * it recorded changes, or at least every SEEN_REFRESH_MS so the time an agent was last seen stays near the truth.
 *
 * When a look finds the runtime under another lifetime (`herdr_lifetime`), the agents of the last record, the ones that
 * ended just before its last look (STOPPED_GRACE_MS), and every offer an earlier restart left that nobody answered for
 * OFFER_KEPT_MS are the restart's. Nothing is offered until STOPPED_SETTLE_MS after the restart was found (the list says
 * when to ask again), so herdr's or herdr-core's own resume fills its panes first; an offer is made while its pane is
 * still there in the same folder with no agent in it.
 *
 * A restore starts each agent only while its pane is a bare shell in that folder now, under the runtime the restart left,
 * through the launch every other start uses. Each pane is answered once for every server of this runtime by a claim file
 * (folderClaims), taken before anything is typed, and in this server's file; a start refused before anything was typed
 * (START_REFUSED) is offered again, any other is not. A server that stops between the claim and the start leaves the
 * pane answered: it is offered no more, and the person starts the agent from its terminal.
 */
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import type { StoppedSession, StoppedSessionResult, StoppedSessionsOutcome, StoppedSessionsResponse } from "../../../packages/protocol/stopped-sessions.ts";
import { herdrSocketPath, paneGet, paneProcessInfo } from "../herdr/client.ts";
import { isNamedPipe } from "../herdr-core/pipe.ts";
import { coreIdentity } from "../herdr-core/runtime.ts";
import { herdrLifetime } from "../panes/finishes.ts";
import { START_REFUSED } from "../services/machines/runtime-move-reopen.ts";
import type { AgentController } from "./agent-controller.ts";
import type { SessionManager } from "./session-manager.ts";

/** How often the agents are looked at. */
export const STOPPED_SWEEP_MS = 10_000;
/** An agent that ended at most this long before the last look at a runtime that then restarted is the restart's. */
export const STOPPED_GRACE_MS = 30_000;
/** How long after a restart was found its offer waits for herdr's or herdr-core's own resume to fill the panes it resumes. */
export const STOPPED_SETTLE_MS = 5_000;
/** How long an offer nobody answered is kept, across restarts, and a claim beside the runtime's socket with it. */
export const OFFER_KEPT_MS = 7 * 24 * 60 * 60 * 1000;
/** The record is written again at least this often while agents run, for the time they were last seen. */
const SEEN_REFRESH_MS = 60_000;

/** The file's format; a file of another version is never written over. */
const VERSION = 1;

interface Seen {
  pane_id: string;
  agent: string;
  cwd: string;
  /** when it was first seen gone from its pane, under the same runtime */
  ended_at?: number;
}

/** An agent a restart stopped, as offered. */
interface Offer {
  pane_id: string;
  agent: string;
  cwd: string;
  /** when it was last seen running */
  last_seen_at: number;
  /** the restart it was first offered after: its claim among this runtime's servers is under that one */
  origin: string;
  /** when it was first offered */
  found_at: number;
}

interface Ledger {
  v: typeof VERSION;
  lifetime: string;
  seen_at: number;
  agents: Seen[];
  restart?: { lifetime: string; found_at: number; stopped: Offer[] };
}

export interface Roster {
  /** the runtime's lifetime the panes were read under */
  lifetime: string;
  panes: readonly HerdrPane[];
}

/** A pane as a start needs it: its agent, its folder, and whether its shell is in front (null: not known). */
export interface PaneNow {
  agent: string | null;
  cwd: string | null;
  shellInFront: boolean | null;
}

/** The answers every server of one runtime shares: a pane one restored or set aside, another offers no more. */
export interface Claims {
  /** true for the first to claim the pane of that restart */
  claim(origin: string, paneId: string): boolean;
  answered(origin: string, paneId: string): boolean;
  /** lets go of the claims older than `ms`: their offers are gone by then */
  prune(ms: number): void;
}

type Launched = { agent_started: true } | { agent_started: false; error: { code: string; message: string } };

export interface StoppedSessionPorts {
  /** the state file for the runtime served now, null while none is known */
  file(): string | null;
  /** this PC's roster, null while the runtime cannot be identified */
  roster(): Promise<Roster | null>;
  claims: Claims;
  pane(paneId: string): Promise<PaneNow | null>;
  /** starts the agent while `current` holds, the check every start makes before each step */
  launch(paneId: string, agent: { kind: string }, current: () => boolean): Promise<Launched>;
  /** a check that the runtime is still the one of `lifetime`, or null when it is not now */
  current(lifetime: string): (() => boolean) | null;
  now(): number;
}

/** The state file of the runtime at `socket`: one per runtime, whatever port this server listens on. */
export function stoppedSessionsFile(stateDir: string, socket: string): string {
  return join(stateDir, `stopped-sessions-${createHash("sha256").update(socket).digest("hex").slice(0, 16)}.json`);
}

/**
 * Claims in `folder`, one file per pane of a restart, made with O_EXCL: every Ovis server of the runtime reaches the same
 * folder (serverPorts: beside the runtime's socket; on a Windows named pipe, which has no folder, the state folder, so
 * only servers of that state folder share them). Where the folder cannot be used, each server answers for itself.
 */
export function folderClaims(folder: () => string): Claims {
  const path = (origin: string, paneId: string) => join(folder(), createHash("sha256").update(`${origin}\u0000${paneId}`).digest("hex").slice(0, 32));
  return {
    claim(origin, paneId) {
      const at = path(origin, paneId);
      try {
        mkdirSync(dirname(at), { recursive: true, mode: 0o700 });
        closeSync(openSync(at, "wx", 0o600));
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
        console.warn(`stopped sessions: no shared claim (${(error as Error).message}); this server answers for itself`);
        return true;
      }
    },
    answered: (origin, paneId) => existsSync(path(origin, paneId)),
    prune(ms) {
      const dir = folder();
      let names: string[];
      try { names = readdirSync(dir); } catch { return; }
      for (const name of names) {
        if (!/^[0-9a-f]{32}$/.test(name)) continue;
        try { if (Date.now() - statSync(join(dir, name)).mtimeMs > ms) unlinkSync(join(dir, name)); } catch { /* gone, or another server's to remove */ }
      }
    },
  };
}

/** The pane now as herdr or herdr-core tells it: its shell is in front when its foreground process group is the shell's. */
async function paneNow(paneId: string): Promise<PaneNow | null> {
  try {
    const [pane, info] = await Promise.all([paneGet(paneId), paneProcessInfo(paneId).catch(() => undefined)]);
    const shellInFront = info?.shell_pid == null || info.foreground_process_group_id == null ? null : info.foreground_process_group_id === info.shell_pid;
    return { agent: pane.agent ?? null, cwd: pane.cwd ?? null, shellInFront };
  } catch { return null; }
}

/** This server's runtime: its roster without delivering anything, its panes, and the launch every start goes through. */
export function serverPorts(stateDir: string, core: { sessions: SessionManager; agents: AgentController; passiveSnapshot: () => Promise<{ herdr_lifetime?: string; panes: HerdrPane[] }> }): StoppedSessionPorts {
  const socket = () => coreIdentity()?.socket ?? herdrSocketPath();
  return {
    file: () => stoppedSessionsFile(stateDir, socket()),
    roster: async () => {
      const snapshot = await core.passiveSnapshot().catch(() => null);
      return snapshot?.herdr_lifetime ? { lifetime: snapshot.herdr_lifetime, panes: snapshot.panes } : null;
    },
    claims: folderClaims(() => {
      const at = socket();
      return process.platform === "win32" && isNamedPipe(at) ? join(stateDir, "stopped-session-claims") : join(dirname(at), "ovis-stopped-sessions");
    }),
    pane: paneNow,
    launch: (paneId, agent, current) => core.agents.launch(paneId, agent, undefined, undefined, current),
    // the runtime's own identity, as the roster's lifetime was read: the collector may not have caught up after a restart
    current: (lifetime) => {
      const { identity, current } = core.sessions.lifetime.checkpoint();
      return identity !== null && herdrLifetime(identity) === lifetime ? current : null;
    },
    now: Date.now,
  };
}

const isSeen = (value: unknown): value is Seen => {
  const row = value as Seen;
  return typeof row?.pane_id === "string" && typeof row.agent === "string" && typeof row.cwd === "string" && (row.ended_at === undefined || typeof row.ended_at === "number");
};
const isOffer = (value: unknown): value is Offer => {
  const row = value as Offer;
  return typeof row?.pane_id === "string" && typeof row.agent === "string" && typeof row.cwd === "string" && typeof row.last_seen_at === "number"
    && typeof row.origin === "string" && typeof row.found_at === "number";
};

/**
 * The file's ledger; null when there is none or it cannot be read as one (it is started over); "foreign" when a newer
 * Ovis wrote it, or it cannot be read at all: it is kept as it is, and nothing is offered from it.
 */
function readLedger(path: string): Ledger | null | "foreign" {
  let text: string;
  try { text = readFileSync(path, "utf8"); } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : "foreign";
  }
  let value: Ledger;
  try { value = JSON.parse(text) as Ledger; } catch { return null; }
  if (typeof value?.v === "number" && value.v > VERSION) return "foreign";
  if (value?.v !== VERSION || typeof value.lifetime !== "string" || typeof value.seen_at !== "number" || !Array.isArray(value.agents) || !value.agents.every(isSeen)) return null;
  const restart = value.restart;
  if (restart !== undefined && (typeof restart.lifetime !== "string" || typeof restart.found_at !== "number" || !Array.isArray(restart.stopped) || !restart.stopped.every(isOffer))) return null;
  return value;
}

function writeLedger(path: string, ledger: Ledger): void {
  mkdirSync(dirname(path), { recursive: true });
  const partial = `${path}.${process.pid}.tmp`;
  writeFileSync(partial, JSON.stringify(ledger), { mode: 0o600 });
  renameSync(partial, path);
}

/** A pane of this PC, not one a machine bridge lists from another (`machine/pane`). */
const local = (pane: Pick<HerdrPane, "pane_id">): boolean => !pane.pane_id.includes("/");

/** An offer still made by the roster now: its pane there, in its folder, with no agent and nothing herdr could not restore. */
function offered(offer: Pick<Offer, "pane_id" | "cwd">, panes: readonly HerdrPane[]): boolean {
  const pane = panes.find((candidate) => candidate.pane_id === offer.pane_id);
  return pane !== undefined && !pane.agent && !pane.restore_error && pane.cwd === offer.cwd;
}

/** The same lifetime, agents and restart, whenever each was last seen. */
const sameRecord = (a: Ledger, b: Ledger): boolean => JSON.stringify({ ...a, seen_at: 0 }) === JSON.stringify({ ...b, seen_at: 0 });

export class StoppedSessions {
  private queue: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | null = null;
  /** the restart of the last look, for offers() */
  private seen: Ledger["restart"];
  /** set by stop(): a restore under way or asked after starts nothing */
  private stopped = false;

  constructor(private readonly ports: StoppedSessionPorts) {}

  start(everyMs = STOPPED_SWEEP_MS): void {
    if (this.timer !== null) return;
    void this.sweep().catch((error: unknown) => console.warn("stopped sessions: a look failed:", error instanceof Error ? error.message : error));
    this.timer = setInterval(() => void this.sweep().catch(() => {}), everyMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** One at a time: a look, a list and a restore each read and write the file whole. */
  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => {});
    return run;
  }

  /** One look at every agent of the runtime. */
  sweep(): Promise<Roster | null> {
    return this.serial(() => this.look());
  }

  /** One look at the runtime: the restart it finds, the agents running now. Read from the file each time: another server of the state folder may have written it. */
  private async look(): Promise<Roster | null> {
    const path = this.ports.file();
    const roster = path === null ? null : await this.ports.roster();
    // while the runtime says nothing no pane of it can take a start
    if (path === null) this.seen = undefined;
    if (path === null || roster === null) return null;
    const before = readLedger(path);
    if (before === "foreign") { this.seen = undefined; return roster; }
    const now = this.ports.now();
    let restart = before?.restart?.lifetime === roster.lifetime ? before.restart : undefined;
    if (before !== null && before.lifetime !== roster.lifetime) {
      const fresh = before.agents.filter((entry) => entry.ended_at === undefined || entry.ended_at >= before.seen_at - STOPPED_GRACE_MS)
        .map(({ pane_id, agent, cwd, ended_at }): Offer => ({ pane_id, agent, cwd, last_seen_at: ended_at ?? before.seen_at, origin: roster.lifetime, found_at: now }));
      // offers nobody answered after an earlier restart stay offered, unless their pane ran an agent again since
      const carried = (before.restart?.stopped ?? []).filter((offer) => !fresh.some((entry) => entry.pane_id === offer.pane_id));
      restart = { lifetime: roster.lifetime, found_at: now, stopped: [...fresh, ...carried] };
      this.ports.claims.prune(OFFER_KEPT_MS);
    }
    if (restart !== undefined) restart = { ...restart, stopped: restart.stopped.filter((offer) => now - offer.found_at <= OFFER_KEPT_MS && offered(offer, roster.panes) && !this.ports.claims.answered(offer.origin, offer.pane_id)) };
    const agents: Seen[] = roster.panes.filter((pane) => local(pane) && pane.agent && pane.cwd).map((pane) => ({ pane_id: pane.pane_id, agent: pane.agent!, cwd: pane.cwd! }));
    for (const entry of before?.lifetime === roster.lifetime ? before.agents : []) {
      if (agents.some((agent) => agent.pane_id === entry.pane_id)) continue;
      // a pane closed is the person's doing; one whose agent ended long before is not the restart's
      if (!roster.panes.some((pane) => pane.pane_id === entry.pane_id)) continue;
      const ended = entry.ended_at ?? now;
      if (now - ended <= STOPPED_GRACE_MS) agents.push({ ...entry, ended_at: ended });
    }
    const next: Ledger = { v: VERSION, lifetime: roster.lifetime, seen_at: now, agents, ...(restart === undefined || restart.stopped.length === 0 ? {} : { restart }) };
    // written when what it says changes, and while agents run often enough for the time they were last seen
    const stale = before !== null && agents.length > 0 && now - before.seen_at >= SEEN_REFRESH_MS;
    this.seen = next.restart;
    if (before === null ? agents.length > 0 || next.restart !== undefined : stale || !sameRecord(before, next)) writeLedger(path, next);
    return roster;
  }

  /**
   * A look, and the restart it found; `settling`: how long until the runtime had STOPPED_SETTLE_MS since it was found to
   * resume what it resumes itself, while nothing of it is offered yet.
   */
  private async settledLook(): Promise<{ roster: Roster | null; restart: Ledger["restart"]; path: string | null; settling: number }> {
    const roster = await this.look();
    const path = this.ports.file();
    const ledger = path === null ? null : readLedger(path);
    const found = ledger === null || ledger === "foreign" ? undefined : ledger.restart;
    const restart = roster !== null && found?.lifetime === roster.lifetime ? found : undefined;
    return { roster, restart, path, settling: restart === undefined ? 0 : Math.max(0, restart.found_at + STOPPED_SETTLE_MS - this.ports.now()) };
  }

  /** What the last look offers, without another one: for the new client's list, which is read every second. */
  offers(): StoppedSessionsResponse {
    const { seen } = this;
    return seen === undefined || seen.found_at + STOPPED_SETTLE_MS > this.ports.now() ? { restart: null, sessions: [] } : offerOf(seen);
  }

  /** The agents the restarts stopped that are offered now. */
  async list(): Promise<StoppedSessionsResponse> {
    return this.serial(async () => {
      const { restart, settling } = await this.settledLook();
      if (settling > 0) return { restart: null, sessions: [], ready_in_ms: settling };
      return restart === undefined ? { restart: null, sessions: [] } : offerOf(restart);
    });
  }

  /** Writes that an offer was answered, or stands again. */
  private answered(path: string, ledger: Ledger): void {
    writeLedger(path, ledger);
    this.seen = ledger.restart;
  }

  /** Sets the panes named aside: they are offered no more, by any server of this runtime, and nothing is started. */
  async dismiss(restartId: string, paneIds: readonly string[], access?: AbortSignal): Promise<StoppedSessionsOutcome> {
    return this.serial(async () => {
      const { roster, restart, path, settling } = await this.settledLook();
      if (access?.aborted) return { results: paneIds.map((pane_id) => ended(pane_id)) };
      const ledger = path === null ? null : readLedger(path);
      if (path === null || ledger === null || ledger === "foreign" || roster?.lifetime !== restartId || settling > 0) return { results: paneIds.map((pane_id) => changed(pane_id)) };
      // every pane of this restart already answered: nothing is offered any more
      if (restart === undefined) return { results: paneIds.map((pane_id) => notOffered(pane_id)) };
      const results = paneIds.map((pane_id): StoppedSessionResult => {
        const offer = restart.stopped.find((entry) => entry.pane_id === pane_id);
        return offer !== undefined && this.ports.claims.claim(offer.origin, pane_id) ? { pane_id, outcome: "dismissed" } : notOffered(pane_id);
      });
      this.answered(path, withStopped(ledger, restart.stopped.filter((entry) => !paneIds.includes(entry.pane_id))));
      return { results };
    });
  }

  /** Starts each pane named that is still offered, once, fresh in its own pane and folder, under the runtime `restartId` names, and none any more once `access` has ended. */
  async restore(restartId: string, paneIds: readonly string[], access?: AbortSignal): Promise<StoppedSessionsOutcome> {
    return this.serial(async () => {
      if (this.stopped) return { results: paneIds.map((pane_id) => stopping(pane_id)) };
      const { roster, restart, path, settling } = await this.settledLook();
      const runtime = this.ports.current(restartId);
      const current = runtime === null ? null : () => !this.stopped && !access?.aborted && runtime();
      let ledger = path === null ? null : readLedger(path);
      if (roster === null || path === null || current === null || roster.lifetime !== restartId || ledger === null || ledger === "foreign" || settling > 0) {
        return { results: paneIds.map((pane_id) => changed(pane_id)) };
      }
      if (restart === undefined) return { results: paneIds.map((pane_id) => notOffered(pane_id)) };
      const results: StoppedSessionResult[] = [];
      for (const paneId of new Set(paneIds)) {
        const offer = ledger.restart?.stopped.find((candidate) => candidate.pane_id === paneId);
        if (offer === undefined) { results.push(notOffered(paneId)); continue; }
        const now = await this.ports.pane(paneId).catch(() => null);
        const busy = refusal(offer, now);
        if (busy !== null || !current()) { results.push({ pane_id: paneId, outcome: "refused", error: busy ?? (this.stopped ? stopping(paneId) : access?.aborted ? ended(paneId) : changed(paneId)).error! }); continue; }
        // claimed before the start, among this runtime's servers and in this one's file: none is started twice
        const ours = this.ports.claims.claim(offer.origin, paneId);
        ledger = withStopped(ledger, ledger.restart!.stopped.filter((candidate) => candidate !== offer));
        this.answered(path, ledger);
        if (!ours) { results.push(notOffered(paneId)); continue; }
        const started = await this.ports.launch(paneId, { kind: offer.agent }, current).catch((error: unknown): Launched => ({ agent_started: false, error: { code: "unconfirmed", message: error instanceof Error ? error.message : String(error) } }));
        if (started.agent_started) { results.push({ pane_id: paneId, outcome: "started" }); continue; }
        // only a start refused before anything was typed is offered again; any other may have typed its line already
        if (!START_REFUSED.has(started.error.code)) { results.push({ pane_id: paneId, outcome: "unconfirmed", error: started.error }); continue; }
        results.push({ pane_id: paneId, outcome: "refused", error: started.error });
        // the claim above dropped the restart's record with its last offer: it comes back with this one
        ledger = withStopped({ ...ledger, restart: ledger.restart ?? { ...restart, stopped: [] } }, [...(ledger.restart?.stopped ?? []), { ...offer, origin: `${offer.origin}+${this.ports.now()}` }]);
        this.answered(path, ledger);
      }
      return { results };
    });
  }
}

const offerOf = ({ lifetime, stopped }: NonNullable<Ledger["restart"]>): StoppedSessionsResponse =>
  ({ restart: lifetime, sessions: stopped.map(({ pane_id, agent, cwd, last_seen_at }): StoppedSession => ({ pane_id, agent, cwd, last_seen_at })) });

function withStopped(ledger: Ledger, stopped: Offer[]): Ledger {
  const { restart, ...rest } = ledger;
  return stopped.length === 0 || restart === undefined ? rest : { ...rest, restart: { ...restart, stopped } };
}

/** Why the pane cannot take the start now, or null when it is a bare shell in the folder the agent ran in. */
function refusal(offer: Offer, now: PaneNow | null): { code: string; message: string } | null {
  if (now === null) return { code: "pane_not_found", message: "The pane is gone." };
  if (now.agent !== null || now.shellInFront === false) return { code: "pane_busy", message: "Something runs in the pane now: nothing was started." };
  // where the runtime does not say what is in front (Windows), nothing is typed into a shell that may be busy
  if (now.shellInFront !== true) return { code: "pane_unknown", message: "Ovis cannot tell whether the pane's shell is free: start the agent from its terminal." };
  if (now.cwd !== offer.cwd) return { code: "folder_changed", message: "The pane's shell is in another folder now: nothing was started." };
  return null;
}

const changed = (pane_id: string): StoppedSessionResult =>
  ({ pane_id, outcome: "refused", error: { code: "restart_changed", message: "The runtime changed since this list: read it again." } });
const stopping = (pane_id: string): StoppedSessionResult =>
  ({ pane_id, outcome: "refused", error: { code: "server_stopping", message: "This Ovis server is stopping: nothing was started." } });
const ended = (pane_id: string): StoppedSessionResult =>
  ({ pane_id, outcome: "refused", error: { code: "access_ended", message: "This device has no access any more: nothing was started." } });
const notOffered = (pane_id: string): StoppedSessionResult =>
  ({ pane_id, outcome: "refused", error: { code: "not_offered", message: "This pane is not offered any more." } });
