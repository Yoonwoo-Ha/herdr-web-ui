/**
 * The approvals an agent Ovis starts on this PC asks through its own hook, held open while a card shows them: one hub
 * for every agent, with a small adapter per agent (ApprovalAdapter) for what differs.
 *
 * The hub owns the channel and everything about a request once it arrives: the listener (a unix socket in a 0700
 * folder of this server's state, a named pipe on Windows), a key per launch that names the pane the agent was started
 * in, the held requests and their ids, releasing them, and answering them. The hook runs `ovis-server approval-hook`
 * (server/approvals/relay.ts), which seals its request with the launch's key and takes only an answer sealed with it.
 * A loopback port would not do: once this server stopped, another account could take the port and answer for it; a
 * named pipe's name can be taken the same way, which the sealing covers. The unix socket's path stays the same
 * across restarts; a request under a key a restarted server does not know gets no decision.
 *
 * Whatever the hub cannot be sure of gets no decision, and the agent's own terminal dialog stands: an agent without an
 * adapter, a version its adapter does not support (or none read), an event its adapter does not take, a command a card
 * could not show whole, and any failure of the channel.
 *
 * A held request is kept apart from any screen: `held` lists a pane's requests and `settle` answers one by its id. A
 * card is built from the request alone (`shown`, `holds`, `answer`); the agent's dialog on the screen (Claude's
 * permission dialog, dialogs/claude.ts; OmO's permission dialog and the one Ovis's pi extension draws like it, dialogs/pi.ts)
 * only says whether the request is still open: one the screen shows no dialog for, or a dialog showing another request's
 * subject whole, was answered in the terminal. An adapter may also read the turns its agent's hook tells of
 * (`onTurn`), the commands it says the agent ran (`onCommand`) and the session it says the agent runs (`toldSession`,
 * kept with the process that ran the hook), which ask nothing and get no answer. The adapters: Claude Code (claude.ts),
 * pi (pi.ts), OmO (omo.ts) and GitHub Copilot CLI (copilot.ts).
 *
 * Codex asks no hook: Ovis is a client of its own app server (codex.ts), whose requests are held with `hold` and
 * released when Codex says they were answered, never by a read of the screen.
 */
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { PaneContext } from "../../../packages/protocol/protocol.ts";
import { settingsFile } from "../agents/claude/claude-settings-file.ts";
import type { ConversationDeltaEvent } from "../agents/common/conversation-delta.ts";
import { readStateDocument, writeStateDocument } from "../platform/state-document.ts";
import { COMPILED, projectSafeCommand, ROOT } from "../platform/entries.ts";
import { readProcessBirth } from "../platform/process-owner.ts";
import { processAlive, processStartIdentity } from "../platform/process-start.ts";
import { isNonce, isPid, keyDigest, LINE_MAX, lineObject, seal, unseal } from "./relay.ts";
import { admitHook } from "./hook-selection.ts";

export type ApprovalDecision = "allow" | "deny";

/** One approval an agent asks, as a card shows it. */
export interface ApprovalRequest {
  command: string;
  description: string | null;
  /**
   * What the agent's dialog shows of this request, whole, to tell it from another: its command unless set (Claude's
   * file dialogs show the file's path, not the text the card shows).
   */
  subject?: string;
  /** which of the agent's dialogs shows it, where it has several (Codex's command, edit, grant): no other is its */
  dialog?: string;
  /**
   * A question the agent asks through the same hook (Claude's AskUserQuestion, whose dialog is `question`): its card's
   * answer goes back with the request's own input (`input`), never as a Yes or No.
   */
  question?: HeldQuestion;
  /** the request's input as the agent sent it, which an answer to its question goes back with */
  input?: Readonly<Record<string, unknown>>;
}

/** One question a held request asks, of one pick: its words, and its options' labels in their order. */
export interface HeldQuestion {
  readonly text: string;
  readonly options: readonly string[];
  readonly descriptions?: readonly string[];
  readonly multiple?: boolean;
}

/** What a question's card answered, keyed by the question's words, with the input its request was sent with. */
export interface QuestionAnswer {
  readonly input: Readonly<Record<string, unknown>>;
  readonly answers: Readonly<Record<string, string>>;
}

/**
 * What a read of the screen found of the agent's approval dialog: the subject of the request it asks (its command),
 * whole, or null where the screen does not show it whole (a panel taller than the pane).
 */
export interface ApprovalDialog {
  command: string | null;
  /** which of the agent's dialogs it is, where it has several (ApprovalRequest.dialog) */
  kind?: string;
}

/**
 * A turn the agent told began or ended, with the prompt or turn id where the agent gives one, and the transcript of the
 * session where its end names one (Copilot's Stop).
 */
export type TurnEvent = { readonly prompt: string | null } & (
  { readonly turn: "began" } | { readonly turn: "ended"; readonly failed?: true; readonly transcript?: string }
);

/**
 * A command the agent's hook told it ran: one of its own (`builtin`), or a skill or custom command it expanded, with the
 * argument it was given where the hook names it.
 */
export interface CommandEvent {
  name: string;
  builtin: boolean;
  args?: string;
}

/** A permission mode an agent's hook told, with the session it told it in. */
export interface ToldMode {
  mode: string;
  session: string;
}

/** What an agent's hook says of the session it runs: that session, or that it ended. */
export type SessionEvent = { readonly session: string } | { readonly ended: string | null };

/**
 * The session the agent started in a pane last told it runs, and the process that ran the hook (the agent itself, with
 * its start as the kernel records it on Linux, else null): the session is that process's only while it still runs.
 */
export interface ToldSession {
  session: string;
  pid: number;
  birth: string | null;
}

export interface HeldApproval extends ApprovalRequest {
  /** what a card built on this request carries in its id, so that its answer settles this request and no other */
  id: string;
  /** the adapter's agent kind */
  kind: string;
}

/** What an agent's adapter fills in. Every method may refuse (null): the request is then the terminal's. */
export interface ApprovalAdapter {
  /** A verified foreground conversation for a sealed hook, or null to leave it to the terminal. */
  selection?: (paneId: string, pid: number, event: unknown) => Promise<string | null>;
  generation?(paneId: string): string | undefined;
  /** the agent kind it serves, as herdr names it */
  readonly kind: string;
  /** its hook only tells (turns, the session) and never answers an approval: Copilot's */
  readonly toldOnly?: true;
  /** The CLI cannot draw its own prompt while its hook waits. No connected client means pass. */
  readonly chatWaitMs?: number;
  /**
   * its agent shows one approval dialog at a time and asks the hub for the next only once the one before is answered
   * (omp): a launch's newer request lets go of its older ones, which the agent's own dialog answered before the hub saw
   * their relay close, so that the cards are never two
   */
  readonly asksOneAtATime?: true;
  /** whether this version of the agent takes the hook as launchArgs adds it; an unknown version gets none */
  supports(version: string): boolean;
  /**
   * The agent's arguments with the hook added, which runs `hook.command` with `hook.args`. Files it needs go in `dir`,
   * the hub's own private folder. It never edits the user's own settings. Null leaves the launch without the hook.
   * `cwd` is the folder the agent starts in, where it is known.
   */
  launchArgs(args: readonly string[] | undefined, hook: { command: string; args: string[] }, dir: string, cwd?: string | null): string[] | null;
  /** The approval an event the hook sent asks, or null for one the hub gives no decision on. */
  toCard(event: unknown): ApprovalRequest | null;
  /** The turn an event the hook sent tells of, for an agent whose hook tells them (Claude's Stop, OmO's runs), else null. */
  turn?(event: unknown): TurnEvent | null;
  /** The permission mode an event the hook sent was sent under, and the agent's session it was in, else null. */
  mode?(event: unknown): ToldMode | null;
  /** what the hook prints to stop a prompt from running, with the reason the agent shows; absent: the agent cannot be stopped there */
  refusePrompt?(reason: string): string;
  /** The command an event the hook sent says the agent ran (Claude's PostCompact), else null. */
  command?(event: unknown): CommandEvent | null;
  /** The session an event the hook sent says the agent runs, or ended (Copilot's sessionStart and sessionEnd), else null. */
  session?(event: unknown): SessionEvent | null;
  /** A sample from the running session: null for no measurement, undefined for other events. */
  context?(event: unknown): PaneContext | null | undefined;
  /** A live text/thinking stream delta or reset told by the agent's extension, else null. */
  delta?(event: unknown): ConversationDeltaEvent | null;
  /** The decision a card option is, or null for an option that goes to the dialog as its keys. */
  decision(label: string): ApprovalDecision | null;
  /**
   * What the hook prints for a decision, or for none (null), after which the agent's own dialog stands; an allow that
   * answers a held question (`answered`) carries its answer.
   */
  toAnswer(decision: ApprovalDecision | null, answered?: QuestionAnswer): string;
}

interface Launch {
  latestApproval?: number;
  selection?: { readonly key: string };
  key: string;
  paneId: string;
  adapter: ApprovalAdapter;
  /**
   * the mode Ovis 0.5.16 pinned for its launch (an agent another agent started in a preset), read back from the saved
   * launches: a prompt told in another is refused there. Nothing pins one now.
   */
  pinned?: string;
  /**
   * the files of this folder its arguments name (a Claude's `--settings`): kept through a restart while the launch is taken
   * up, as the agent hc brings back after it lost the terminal starts with those arguments again (agents/resume-report.ts)
   */
  files?: string[];
  owner?: { pid: number; start: number | null; watch: ReturnType<typeof setInterval> };
  streams?: Set<Socket>;
  /** the stream socket that last sent a non-reset delta for this launch */
  activeStream?: Socket | undefined;
  /** true while deltas have been forwarded without a subsequent full reset */
  streamActive?: boolean;
  /** true while the pane may hold a live or settling overlay from this launch */
  streamed?: boolean;
  /** set once herdr observes the pane leave this launch's agent kind */
  deltaRetired?: boolean;
}

/** Only the launch whose agent herdr saw in front may keep reporting after that sighting. */
interface ContextLaunch {
  readonly launch: Launch;
  seen: boolean;
  sample?: PaneContext | null;
}

/** Who asks a held request: the agent kind its card names, and which card option is a decision. */
export type ApprovalSource = Pick<ApprovalAdapter, "kind" | "decision">;

interface Pending extends ApprovalRequest {
  nonce: string;
  adapter: ApprovalSource;
  at: number;
  /** released only by whoever holds it (hold), never by a read of the screen */
  pinned: boolean;
  /** the launch whose hook asked it, for a request a launch's hook sent */
  launch?: Launch;
  verify?: () => Promise<boolean>;
  settle: (decision: ApprovalDecision | null, answered?: QuestionAnswer) => boolean;
}

/** The most of an event the hub reads, in UTF-8 bytes. */
const EVENT_MAX = 256 * 1024;
/** A read of the screen just before the agent draws its dialog must not release the hook it sent with it. */
const GRACE_MS = 3_000;
/**
 * Claude Code's own default for a command hook: past it the agent has stopped waiting on the request. pi's and OmO's
 * extensions wait on as long as their dialog does, which then stands alone.
 */
const HELD_MS = 600_000;
/** Under the shortest limit on a socket's path (104 bytes on macOS), with room for its terminating byte. */
const SOCKET_PATH_MAX = 100;
const LAUNCHES_MAX = 256;
/** The most concurrent persistent delta stream sockets kept for a single launch. */
const STREAMS_PER_LAUNCH_MAX = 4;
/** The most concurrent unauthenticated connections awaiting their first newline. */
const INITIAL_SOCKETS_MAX = 64;
/** Unauthenticated connections that send no complete line within this window are closed. */
const INITIAL_TIMEOUT_MS = 5_000;
/** Bounded per-stream-socket nonce history to block non-consecutive replays (A, B, A). */
const STREAM_NONCES_MAX = 4_096;
/** The most of a card's body the bridge and the card show (finishPrompt, promptWords). */
const CARD_BODY_MAX = 12_000;
const SOCKET_NAME = "hub.sock";
const KEY_SUFFIX = ".key";
/** which key names which pane and agent, for a restart to take its launches up again (resume) */
const LAUNCH_LIST = "launches.json";

const spaced = (text: string): string => text.trim().replace(/\s+/g, " ");
const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether a dialog whose panel shows `screen` as its command shows this command, whole. Runs of white space count as
 * one; a line break on the screen is where the pane wrapped, which takes the space it broke at, or breaks a word.
 */
function shows(screen: string, command: string): boolean {
  const lines = screen.split("\n").map(spaced).filter(Boolean);
  return lines.length > 0 && new RegExp(`^${lines.map(literal).join(" ?")}$`).test(spaced(command));
}

/**
 * Whether the card can show this text as it is: no control character but newline and tab, no format character (bidi
 * controls, zero-width ones) or separator that draws a line break, no lone surrogate, and no run of blank lines or of
 * spaces long enough to push the rest out of sight.
 */
export function showable(text: string): boolean {
  return !/(?![\n\t])[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(text) && !/(?:^|\n)(?:[^\S\n]*\n){3}/.test(text) && !/[^\S\n]{40,}/.test(text);
}

/** In the order the agent's dialog draws them. */
export function heldBody(held: ApprovalRequest): string {
  return held.description === null ? held.command : `${held.description}\n${held.command}`;
}

/** Computed from the command and words again at each answer: the card's answer settles a request only while it holds what the card showed. */
const idOf = (entry: Pending): string =>
  createHash("sha256").update(JSON.stringify([entry.nonce, entry.command, entry.description])).digest("hex").slice(0, 16);

const publicOf = (entry: Pending): HeldApproval => ({
  id: idOf(entry), kind: entry.adapter.kind, command: entry.command, description: entry.description, ...(entry.question === undefined ? {} : { question: entry.question }),
});

const subjectOf = (entry: Pending): string => entry.subject ?? entry.command;

/** Whether the dialog may be this request's: one of its kind, not showing another command whole. */
const mayShow = ({ command, kind }: ApprovalDialog, entry: Pending): boolean =>
  entry.dialog === kind && (command === null || shows(command, subjectOf(entry)));

/**
 * Where the hub listens: the socket in its folder, or on Windows, where a socket is not offered here, a named pipe of a
 * name no other hub has. That name is new each run, so a restarted server is never at an earlier run's.
 */
export function hubAddress(dir: string, platform: string = process.platform): string {
  return platform === "win32" ? `\\\\.\\pipe\\ovis-approvals-${randomBytes(16).toString("hex")}` : join(dir, SOCKET_NAME);
}

/**
 * What the hook runs. The agent runs it in its working folder, the project, where a model may write files, and a Bun
 * there reads that folder's bunfig.toml (whose preload could print an allow) and .env. The compiled binary is built to
 * read neither (scripts/server-artifact.ts); from source, Bun gets Ovis's own config and no env file.
 */
export function relayCommand(root = ROOT, compiled = COMPILED): string[] {
  return projectSafeCommand("approval-hook", root, compiled);
}

export class ApprovalHub {
  private listener: Server | null = null;
  /** stopped with the server: a launch whose version was read after that gets no hook, and opens no listener again */
  private stopped = false;
  private hookOrder = 0;
  private readonly launches = new Map<string, Launch>();
  private readonly pending = new Map<string, Pending[]>();
  /** the answers being checked (deliver): `doubted` once a request their dialog may show left, as the dialog may have been that one's */
  private readonly checks = new Set<{ readonly paneId: string; readonly dialog: ApprovalDialog; doubted: boolean }>();
  /** each pane's agent's permission mode, as its hook last told */
  private readonly modes = new Map<string, ToldMode>();
  /** each pane's agent's session, as its hook last told, with the launch whose hook told it */
  private readonly sessions = new Map<string, ToldSession & { launch: Launch }>();
  private readonly contexts = new Map<string, ContextLaunch>();
  private readonly initialSockets = new Set<Socket>();
  private readonly adapters: ReadonlyMap<string, ApprovalAdapter>;
  private readonly platform: string;
  readonly address: string;

  constructor(private readonly dir: string, adapters: readonly ApprovalAdapter[], private readonly options: {
    now?: () => number; heldMs?: number; onHeld?: (paneId: string) => void; onSettled?: (paneId: string) => void; platform?: string;
    chatConnected?: (paneId: string) => boolean;
    /** a turn of the agent started in `paneId` began or ended, as its hook or app server told */
    onTurn?: ((paneId: string, kind: string, turn: TurnEvent) => void) | undefined;
    /** the agent started in `paneId` ran a command, as its hook told */
    onCommand?: (paneId: string, kind: string, command: CommandEvent) => void;
    /** the live context of an agent started in `paneId` changed, including when its reading became unavailable */
    onContext?: ((paneId: string, context: PaneContext | null) => void) | undefined;
    /** a live text/thinking delta or reset from the agent started in `paneId` */
    onDelta?: ((paneId: string, kind: string, delta: ConversationDeltaEvent) => void) | undefined;
    /** what the hook runs, before its own arguments */
    relay?: readonly string[] | undefined;
    /** whether an agent of this kind started now gets its hook (a setting turns pi's off); unset: every adapter's does */
    wanted?: (kind: string) => boolean;
  } = {}) {
    this.adapters = new Map(adapters.map((adapter) => [adapter.kind, adapter]));
    this.platform = options.platform ?? process.platform;
    this.address = hubAddress(dir, this.platform);
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  /** The permission mode the hook of the agent started in `paneId` last told, and in which of its sessions, or null. */
  toldMode(paneId: string): ToldMode | null {
    return this.modes.get(paneId) ?? null;
  }

  /** The session the hook of the agent started in `paneId` last told it runs, with the process that told it, or null. */
  toldSession(paneId: string, kind?: string): ToldSession | null {
    const told = this.sessions.get(paneId);
    return told === undefined || (kind !== undefined && told.launch.adapter.kind !== kind) ? null : { session: told.session, pid: told.pid, birth: told.birth };
  }

  /** Only a hook run by the agent itself (its pid named in the sealed request) tells its session. */
  private tellSession(launch: Launch, told: SessionEvent, pid: number | undefined): void {
    const paneId = launch.paneId;
    const before = this.sessions.get(paneId);
    if ("ended" in told) {
      if (before?.session === told.ended) this.sessions.delete(paneId);
      return;
    }
    if (pid === undefined || (before?.launch === launch && before.pid === pid && before.session === told.session)) return;
    // read once per process, and only where it is cheap: Chat proves a Copilot's session on Linux alone
    const reading = before?.pid === pid ? null : this.platform === "linux" ? readProcessBirth(pid) : null;
    const birth = before?.pid === pid ? before.birth : reading?.state === "identified" ? reading.birth.value : null;
    this.sessions.set(paneId, { session: told.session, pid, birth, launch });
  }

  /** No report (undefined) differs from a running extension that reported unknown context (null). */
  contextOf(paneId: string, kind: string | null | undefined): PaneContext | null | undefined {
    const report = this.contexts.get(paneId);
    return report !== undefined && report.launch.adapter.kind === kind ? report.sample : undefined;
  }

  /**
   * A shell or another agent after herdr saw this launch's kind ends its right to report. A shell seen before the
   * new agent appears is normal startup, and session switches within the same process do not change the agent kind.
   * Drop the binding, not just the value: a relay from the old process may still be on its way.
   */
  observeContextAgent(paneId: string, kind: string | null): void {
    const context = this.contexts.get(paneId);
    if (context === undefined) return;
    if (context.launch.adapter.kind === kind) context.seen = true;
    else if (context.seen || kind !== null) this.dropContext(paneId);
  }

  private dropContext(paneId: string): void {
    const context = this.contexts.get(paneId);
    this.contexts.delete(paneId);
    if (context !== undefined) this.retireDelta(context.launch);
    if (context?.sample !== undefined) this.options.onContext?.(paneId, null);
  }

  private retireDelta(launch: Launch): void {
    const changed = launch.deltaRetired !== true;
    launch.deltaRetired = true;
    this.closeStreams(launch);
    if (changed && this.launches.has(keyDigest(launch.key))) this.saveLaunches();
  }

  private trackStream(launch: Launch, socket: Socket): void {
    const streams = launch.streams ?? (launch.streams = new Set());
    streams.add(socket);
    while (streams.size > STREAMS_PER_LAUNCH_MAX) {
      const oldest = streams.values().next().value!;
      streams.delete(oldest);
      oldest.destroy();
    }
  }

  private closeStreams(launch: Launch, reset = true): void {
    const hadStream = launch.streamActive === true || launch.streamed === true;
    launch.streamActive = false;
    launch.streamed = false;
    launch.activeStream = undefined;
    if (launch.streams !== undefined) {
      const sockets = [...launch.streams];
      launch.streams.clear();
      for (const socket of sockets) socket.destroy();
    }
    if (reset && hadStream) this.options.onDelta?.(launch.paneId, launch.adapter.kind, { reset: true });
  }

  private emitDelta(launch: Launch, delta: ConversationDeltaEvent, socket: Socket): void {
    if ("reset" in delta) {
      if (delta.kind === undefined) {
        launch.streamActive = false;
        launch.streamed = delta.final === true;
        launch.activeStream = undefined;
      }
    } else {
      launch.streamActive = true;
      launch.streamed = true;
      launch.activeStream = socket;
    }
    this.options.onDelta?.(launch.paneId, launch.adapter.kind, delta);
  }

  /** Whether an agent of this kind asks its approvals through the hub. */
  handles(kind: string): boolean {
    return this.adapters.has(kind);
  }

  /** Whether the hook of an agent of this kind started now can answer an approval, not only tell: none while it is turned off (`wanted`). */
  answers(kind: string): boolean {
    const adapter = this.adapters.get(kind);
    return adapter !== undefined && adapter.toldOnly !== true && this.options.wanted?.(kind) !== false;
  }

  /**
   * The decision a card option is for the request of `paneId` whose id is `id`, by the adapter of the agent that sent it
   * (herdr may name the pane otherwise: an OmO waiting on its user, pi), or null for one that goes as keys.
   */
  decision(paneId: string, id: string, label: string): ApprovalDecision | null {
    const entry = this.currentRequests(paneId).find((candidate) => idOf(candidate) === id);
    // a question's option is its answer, whatever its words: a "Yes" of it is no approval
    return entry === undefined || entry.question !== undefined ? null : entry.adapter.decision(label);
  }

  private listen(): void {
    if (this.listener !== null) return;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    // a folder that was there already is narrowed only when it is this account's own, never through a link
    const folder = lstatSync(this.dir);
    const uid = process.getuid?.();
    if (!folder.isDirectory() || (uid !== undefined && folder.uid !== uid)) throw new Error(`${this.dir} is not a folder of this account`);
    chmodSync(this.dir, 0o700);
    // a settings file, extension or key file is of an earlier run of this server, which nothing here answers any more,
    // and the socket of that run is in the way of this one's; the key of a launch taken up again (resume) and the list
    // of launches stay, since the agents they name still run and their hooks read that key at every request
    const kept = new Set([LAUNCH_LIST, ...[...this.launches].flatMap(([digest, launch]) => [`${digest}${KEY_SUFFIX}`, ...launch.files ?? []])]);
    for (const name of readdirSync(this.dir)) if (!kept.has(name) && (/\.(?:js|json|key|plugin)$/.test(name) || name === SOCKET_NAME)) rmSync(join(this.dir, name), { recursive: true, force: true });
    const listener = createServer((socket) => this.receive(socket));
    // a bind that fails comes as an event on the next tick (a pipe's name taken, a folder it may not bind in): no
    // hook works then, as its relay finds no answer, and the server goes on
    listener.on("error", (error) => console.error(`approval hub: ${error.message}`));
    // the socket gets the umask's mode, and node:net binds it before listen returns
    const umask = this.platform === "win32" ? null : process.umask(0o077);
    try {
      listener.listen(this.address);
      if (umask !== null) chmodSync(this.address, 0o600);
    } catch (error) {
      listener.close();
      throw error;
    } finally {
      if (umask !== null) process.umask(umask);
    }
    this.listener = listener;
  }

  /**
   * `args` for an agent of `kind`, at `version`, started in `paneId` (in the folder `cwd`, where known), with its hook. Whatever ran in the pane before is
   * forgotten. An agent with no adapter, one whose hook is turned off (`wanted`), a version it does not support or none,
   * a hub that cannot listen, and an adapter that cannot add the hook leave `args` as they are.
   */
  launchArgs(kind: string, paneId: string, args: readonly string[] | undefined, version: string | null, cwd: string | null = null): string[] | undefined {
    this.forget(paneId);
    const unchanged = args === undefined ? undefined : [...args];
    const adapter = this.adapters.get(kind);
    if (this.stopped || adapter === undefined || this.options.wanted?.(kind) === false || version === null || !adapter.supports(version)) return unchanged;
    if (this.platform !== "win32" && Buffer.byteLength(this.address) > SOCKET_PATH_MAX) return unchanged;
    try {
      this.listen();
    } catch (error) {
      console.error(`approval hub: ${error instanceof Error ? error.message : String(error)}`);
      return unchanged;
    }
    const key = randomBytes(32).toString("base64url");
    const [command, ...relay] = this.options.relay ?? relayCommand();
    let hooked: string[] | null;
    try {
      // the key goes in a file of its own (named by its digest), never on the agent's command line, which Claude Code
      // writes into its transcript (relay.ts)
      const keyFile = settingsFile(key, this.dir, KEY_SUFFIX);
      hooked = adapter.launchArgs(args, { command: command!, args: [...relay, "--socket", this.address, "--launch-file", keyFile] }, this.dir, cwd);
    } catch (error) {
      console.error(`approval hub (${kind}): ${error instanceof Error ? error.message : String(error)}`);
      this.dropKey(keyDigest(key));
      return unchanged;
    }
    if (hooked === null) {
      this.dropKey(keyDigest(key));
      return unchanged;
    }
    // settingsFile names them by the folder resolved (a state folder may be given relative)
    const files = hooked.flatMap((arg) => isAbsolute(arg) && dirname(arg) === resolve(this.dir) ? [basename(arg)] : []);
    const launch = { key, paneId, adapter, ...(files.length > 0 && { files }) };
    this.launches.set(keyDigest(key), launch);
    if (adapter.context !== undefined || adapter.delta !== undefined) this.contexts.set(paneId, { launch, seen: false });
    if (this.launches.size > LAUNCHES_MAX) this.dropLaunch(this.launches.keys().next().value!, false);
    this.saveLaunches();
    return hooked;
  }

  /**
   * Takes up the launches an earlier run of this server made whose agents may still run (their key files are still
   * here), and listens for their hooks at once: an agent keeps its hook's socket and key for its whole life, so without
   * this a restart of the server leaves every agent started before it unheard (no turn's end, no card) until it is
   * started again. A launch whose key file is gone or does not match is not taken up.
   */
  resume(): void {
    // on Windows the hub's pipe has a name of each run's own (hubAddress), which an earlier run's agent cannot reach
    if (this.stopped || this.listener !== null || this.platform === "win32") return;
    let saved: unknown;
    try {
      const read = readStateDocument(join(this.dir, LAUNCH_LIST));
      if (read.kind !== "json") return;
      saved = read.value;
    } catch (error) {
      console.error(`approval hub: the earlier run's launches could not be read: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (!Array.isArray(saved)) return;
    for (const entry of saved.slice(-LAUNCHES_MAX)) {
      if (typeof entry !== "object" || entry === null) continue;
      const { digest, pane, kind, pinned, files, deltaRetired } = entry as Record<string, unknown>;
      const adapter = typeof kind === "string" ? this.adapters.get(kind) : undefined;
      if (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest) || typeof pane !== "string" || pane === "" || adapter === undefined) continue;
      let key: string;
      try { key = readFileSync(join(this.dir, `${digest}${KEY_SUFFIX}`), "utf8"); } catch { continue; }
      if (keyDigest(key) !== digest) continue;
      const named = Array.isArray(files) ? files.filter((file): file is string => typeof file === "string" && file === basename(file) && file !== "" && file !== LAUNCH_LIST && !file.endsWith(KEY_SUFFIX)) : [];
      const retired = deltaRetired === true;
      const launch: Launch = { key, paneId: pane, adapter, ...(typeof pinned === "string" && { pinned }), ...(named.length > 0 && { files: named }), ...(retired && { deltaRetired: true }) };
      this.launches.set(digest, launch);
      if (!retired && (adapter.context !== undefined || adapter.delta !== undefined)) this.contexts.set(pane, { launch, seen: false });
    }
    if (this.launches.size === 0) return;
    try {
      this.listen();
    } catch (error) {
      console.error(`approval hub: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    this.saveLaunches();
  }

  /** The launches a restart takes up again (resume): which key names which pane and agent, never the key itself. */
  private saveLaunches(): void {
    // a hub that never listened has no launch, and no folder of its own to write into
    if (this.listener === null) return;
    const list = [...this.launches].map(([digest, launch]) => ({ digest, pane: launch.paneId, kind: launch.adapter.kind, ...(launch.pinned !== undefined && { pinned: launch.pinned }), ...(launch.files !== undefined && { files: launch.files }), ...(launch.deltaRetired === true && { deltaRetired: true }) }));
    try {
      writeStateDocument(join(this.dir, LAUNCH_LIST), JSON.stringify(list), false);
    } catch (error) {
      // only a restart's taking up of these launches is lost
      console.error(`approval hub: the launches could not be written down: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private receive(socket: Socket): void {
    if (this.stopped || this.initialSockets.size >= INITIAL_SOCKETS_MAX) {
      socket.destroy();
      return;
    }
    this.initialSockets.add(socket);
    const initialTimer = setTimeout(() => socket.destroy(), INITIAL_TIMEOUT_MS);
    initialTimer.unref?.();
    const leaveInitial = () => {
      clearTimeout(initialTimer);
      this.initialSockets.delete(socket);
    };
    let chunks: Buffer[] = [];
    let buffered = 0;
    let mode: "initial" | "single" | "stream" = "initial";
    let streamDigest: string | null = null;
    let streamLaunch: Launch | null = null;
    const seenNonces = new Set<string>();
    const rememberNonce = (nonce: string): boolean => {
      if (seenNonces.has(nonce)) return false;
      seenNonces.add(nonce);
      if (seenNonces.size > STREAM_NONCES_MAX) seenNonces.delete(seenNonces.values().next().value!);
      return true;
    };
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      leaveInitial();
      chunks = [];
      buffered = 0;
      if (streamLaunch === null) return;
      const launch = streamLaunch;
      streamLaunch = null;
      launch.streams?.delete(socket);
      // An abrupt EOF on the active streaming socket clears any incomplete live overlay,
      // even if an older idle stream socket for the same launch is still open.
      if (launch.activeStream === socket && launch.streamActive === true) {
        launch.streamActive = false;
        launch.streamed = false;
        launch.activeStream = undefined;
        this.options.onDelta?.(launch.paneId, launch.adapter.kind, { reset: true });
      }
    });
    socket.on("data", (raw: Buffer | string) => {
      if (mode === "single" || socket.destroyed) return;
      const chunk = typeof raw === "string" ? Buffer.from(raw, "utf8") : raw;
      let offset = 0;
      while (!socket.destroyed && offset < chunk.length) {
        const nl = chunk.indexOf(0x0a, offset);
        if (nl < 0) {
          const tail = offset === 0 ? chunk : chunk.subarray(offset);
          if (buffered + tail.length > LINE_MAX) {
            chunks = [];
            buffered = 0;
            socket.destroy();
            return;
          }
          chunks.push(tail);
          buffered += tail.length;
          return;
        }
        const part = chunk.subarray(offset, nl);
        if (buffered + part.length > LINE_MAX) {
          chunks = [];
          buffered = 0;
          socket.destroy();
          return;
        }
        const lineBuf = chunks.length === 0 ? part : Buffer.concat([...chunks, part]);
        chunks = [];
        buffered = 0;
        offset = nl + 1;
        const line = lineBuf.toString("utf8");
        if (mode === "initial") {
          leaveInitial();
          const bound = this.request(socket, line);
          if (bound === null) {
            mode = "single";
            return;
          }
          mode = "stream";
          streamDigest = bound.digest;
          streamLaunch = bound.launch;
          rememberNonce(bound.nonce);
          this.trackStream(bound.launch, socket);
          this.emitDelta(bound.launch, bound.delta, socket);
          continue;
        }
        if (streamDigest === null || streamLaunch === null || this.launches.get(streamDigest) !== streamLaunch) {
          return void socket.destroy();
        }
        const next = this.streamDelta(streamDigest, streamLaunch, line, seenNonces);
        if (next === null || !rememberNonce(next.nonce)) return void socket.destroy();
        this.emitDelta(streamLaunch, next.delta, socket);
      }
    });
  }

  /** One line on a stream-mode socket: strictly bound to the initial launch and to delta events only. */
  private streamDelta(expectedDigest: string, launch: Launch, line: string, seenNonces: ReadonlySet<string>): { nonce: string; delta: ConversationDeltaEvent } | null {
    if (launch.deltaRetired === true) return null;
    const envelope = lineObject(line);
    const nonce = envelope?.["nonce"];
    if (envelope?.["launch"] !== expectedDigest || !isNonce(nonce) || seenNonces.has(nonce)) return null;
    const named = envelope["pid"];
    const pid = named === undefined ? undefined : isPid(named) ? named : null;
    if (pid === null) return null;
    const event = unseal(launch.key, "request", nonce, envelope["sealed"], pid);
    if (event === null || Buffer.byteLength(event) > EVENT_MAX) return null;
    let parsed: unknown;
    try { parsed = JSON.parse(event); } catch { return null; }
    const delta = launch.adapter.delta?.(parsed) ?? null;
    return delta === null ? null : { nonce, delta };
  }

  /** One request: refused (the connection closed, no answer) unless sealed with a known launch's key. */
  private request(socket: Socket, line: string): { digest: string; launch: Launch; nonce: string; delta: ConversationDeltaEvent } | null {
    const envelope = lineObject(line);
    const nonce = envelope?.["nonce"];
    const digest = typeof envelope?.["launch"] === "string" ? envelope["launch"] : null;
    const launch = digest !== null ? this.launches.get(digest) : undefined;
    if (launch === undefined || !isNonce(nonce)) { socket.destroy(); return null; }
    // a relay of an earlier build names no process; one that does has it sealed in
    const named = envelope!["pid"];
    const pid = named === undefined ? undefined : isPid(named) ? named : null;
    if (pid === null) { socket.destroy(); return null; }
    const event = unseal(launch.key, "request", nonce, envelope!["sealed"], pid);
    if (event === null || Buffer.byteLength(event) > EVENT_MAX) { socket.destroy(); return null; }
    if (launch.adapter.kind === "cmd" && (pid === undefined || !this.bindCmdProcess(launch, pid))) { socket.destroy(); return null; }
    let parsed: unknown;
    try { parsed = JSON.parse(event); } catch { socket.destroy(); return null; }
    const delta = launch.adapter.delta?.(parsed) ?? null;
    if (delta !== null) {
      if (launch.deltaRetired === true) { socket.destroy(); return null; }
      return { digest: digest!, launch, nonce, delta };
    }
    const reply = (decision: ApprovalDecision | null, answered?: QuestionAnswer) => {
      if (socket.destroyed) return;
      socket.end(`${JSON.stringify({ sealed: seal(launch.key, "answer", nonce, launch.adapter.toAnswer(decision, answered)) })}\n`);
    };
    const order = ++this.hookOrder;
    void admitHook(launch, { pid, event: parsed }, {
      current: () => !this.stopped && !socket.destroyed && this.launches.get(keyDigest(launch.key)) === launch,
      retire: () => {
        this.modes.delete(launch.paneId);
        for (const entry of this.pending.get(launch.paneId) ?? []) if (entry.launch === launch) entry.settle(null);
      },
      reply,
      accept: verify => this.single({ socket, launch, nonce, pid, parsed }, reply, order, verify),
    }).catch(() => socket.destroy());
    return null;
  }

  private single({ socket, launch, nonce, pid, parsed }: {
    socket: Socket; launch: Launch; nonce: string; pid: number | undefined; parsed: unknown;
  }, reply: (decision: ApprovalDecision | null, answered?: QuestionAnswer) => void, order: number, verify?: Pending["verify"]): null {
    const stale = verify && (launch.latestApproval ?? 0) > order;
    const mode = launch.adapter.mode?.(parsed) ?? null;
    if (mode !== null && !stale) this.modes.set(launch.paneId, mode);
    const session = launch.adapter.session?.(parsed) ?? null;
    if (session !== null) this.tellSession(launch, session, pid);
    // told, not asked: the hook prints nothing, so the agent goes on as it would without it
    const turn = launch.adapter.turn?.(parsed) ?? null;
    // a prompt told in another mode than its launch pinned never runs: the agent may have started narrower, or moved
    if (turn?.turn === "began" && launch.pinned !== undefined && mode?.mode !== launch.pinned && launch.adapter.refusePrompt) {
      const said = launch.adapter.refusePrompt(`Ovis started this agent in its ${launch.pinned} mode, and it reports ${mode?.mode ?? "no mode"}: this prompt was not run.`);
      socket.end(`${JSON.stringify({ sealed: seal(launch.key, "answer", nonce, said) })}\n`);
      return null;
    }
    const command = turn === null ? launch.adapter.command?.(parsed) ?? null : null;
    const context = launch.adapter.context?.(parsed);
    if (context !== undefined || turn !== null || command !== null || session !== null) {
      socket.end(`${JSON.stringify({ sealed: seal(launch.key, "answer", nonce, "") })}\n`);
      if (launch.adapter.kind === "cmd" && session && "ended" in session) this.dropLaunch(keyDigest(launch.key));
      if (context !== undefined) {
        const report = this.contexts.get(launch.paneId);
        if (report?.launch === launch) {
          const before = report.sample;
          if (before === undefined || before?.used !== context?.used || before?.window !== context?.window) {
            report.sample = context;
            this.options.onContext?.(launch.paneId, context);
          }
        }
      }
      if (turn !== null) this.tellTurn(launch.paneId, launch.adapter.kind, turn);
      else if (command !== null) this.options.onCommand?.(launch.paneId, launch.adapter.kind, command);
      return null;
    }
    const wait = launch.adapter.chatWaitMs;
    if (wait !== undefined && !this.options.chatConnected?.(launch.paneId)) { reply(null); return null; }
    const card = launch.adapter.toCard(parsed);
    if (verify && card !== null) {
      if (stale) { reply(null); return null; }
      launch.latestApproval = order;
    }
    // the agent asks for the next only once it answered the one before: what this launch still holds is answered already
    if (card !== null && launch.adapter.asksOneAtATime) {
      for (const older of this.pending.get(launch.paneId) ?? []) if (older.launch === launch) older.settle(null);
    }
    // an event the adapter does not take, or a command the card could not show whole or as it is, is the terminal's: a
    // Yes allows only what the card showed
    let timer: ReturnType<typeof setTimeout> | undefined;
    const entry = card === null ? null : this.add(launch.paneId, card, launch.adapter, wait !== undefined, (decision, answered) => { clearTimeout(timer); reply(decision, answered); }, launch, verify);
    if (entry === null) { reply(null); return null; }
    timer = setTimeout(() => entry.settle(null), this.options.heldMs ?? wait ?? HELD_MS);
    // the agent ended its hook (answered in the terminal, or timed out)
    socket.on("close", () => entry.settle(null));
    return null;
  }

  /** Also used by the app-server connection, whose turn notifications need no hook reply. */
  tellTurn(paneId: string, kind: string, turn: TurnEvent): void {
    this.options.onTurn?.(paneId, kind, turn);
  }

  /** A held request of `paneId`, or null for a card that could not show it whole or as it is. */
  private add(paneId: string, card: ApprovalRequest, adapter: ApprovalSource, pinned: boolean, reply: (decision: ApprovalDecision | null, answered?: QuestionAnswer) => void, launch?: Launch, verify?: Pending["verify"]): Pending | null {
    const body = heldBody(card);
    if (body.length > CARD_BODY_MAX || !showable(body)) return null;
    if (card.question !== undefined && !card.question.options.every((label) => label.length <= CARD_BODY_MAX && showable(label))) return null;
    let done = false;
    const entry: Pending = {
      ...(verify && { verify }),
      ...card, adapter, pinned, ...(launch === undefined ? {} : { launch }), nonce: randomBytes(16).toString("hex"), at: this.now(),
      settle: (decision, answered) => {
        if (done) return false;
        done = true;
        const left = (this.pending.get(paneId) ?? []).filter((other) => other !== entry);
        if (left.length) this.pending.set(paneId, left);
        else this.pending.delete(paneId);
        for (const check of this.checks) if (check.paneId === paneId && mayShow(check.dialog, entry)) check.doubted = true;
        reply(decision, answered);
        this.options.onSettled?.(paneId);
        return true;
      },
    };
    this.pending.set(paneId, [...this.pending.get(paneId) ?? [], entry]);
    this.options.onHeld?.(paneId);
    return entry;
  }

  /**
   * Holds a request an agent asks Ovis directly, rather than through a hook (server/approvals/codex.ts): its card's
   * Yes or No goes to `answer`, and so does no decision (null) when the pane is forgotten or the hub stops. The screen
   * does not release it: the returned function does, once the agent says the request was answered elsewhere. Null when
   * the card could not show it whole or as it is: the agent's own dialog is then the only way to answer it.
   */
  hold(paneId: string, source: ApprovalSource, card: ApprovalRequest, answer: (decision: ApprovalDecision | null) => void): (() => void) | null {
    if (this.stopped) return null;
    let released = false;
    const entry = this.add(paneId, card, source, true, (decision) => { if (!released) answer(decision); });
    return entry === null ? null : () => { released = true; entry.settle(null); };
  }

  /** The requests `paneId` holds, oldest first. */
  held(paneId: string): HeldApproval[] {
    return this.currentRequests(paneId).map(publicOf);
  }

  /** A runtime read can observe a switch even if the next hook hasn't arrived. */
  private currentRequests(paneId: string): Pending[] {
    for (const entry of this.pending.get(paneId) ?? []) {
      const launch = entry.launch;
      if (launch?.selection && launch.adapter.generation?.(paneId) !== launch.selection.key) entry.settle(null);
    }
    return this.pending.get(paneId) ?? [];
  }

  /** Losing the last viewer hands only Chat-first requests back to the terminal. */
  releaseUnwatched(): void {
    for (const [paneId, list] of this.pending) {
      for (const entry of list) {
        if (this.adapters.get(entry.adapter.kind)?.chatWaitMs !== undefined && !this.options.chatConnected?.(paneId)) entry.settle(null);
      }
    }
  }

  /** Settles the request of `paneId` whose id is `id` (null: no decision). False when no such request is held. */
  settle(paneId: string, id: string, decision: ApprovalDecision | null, answered?: QuestionAnswer): boolean {
    const entry = this.currentRequests(paneId).find((candidate) => idOf(candidate) === id);
    // Verified hooks take decisions only through the dialog-bound answer paths.
    if (!entry || (decision !== null && entry.verify)) return false;
    return entry.settle(decision, answered);
  }

  /**
   * The held requests a dialog on the screen leaves open, oldest first: those of its kind, but those showing another
   * command whole. A dialog that does not show its command whole leaves a request an agent asked directly (hold) open
   * only when it is the one of its kind held: of two, the screen cannot tell which it shows.
   */
  private open(paneId: string, dialog: ApprovalDialog | null): Pending[] {
    if (dialog === null) return [];
    const open = this.currentRequests(paneId).filter((entry) => mayShow(dialog, entry));
    return dialog.command === null && open.length > 1 && open.some((entry) => entry.pinned) ? [] : open;
  }

  /**
   * What a read of `paneId` found: the approval dialog on its screen, or null for none. A held request it leaves no
   * longer open (answered in the terminal) is released. The latest open request is returned, for its card to show
   * whole, and an earlier one is the next card's: the latest is the one the agent asks now, as a request answered in
   * the terminal stays held while a dialog of the same command is on the screen.
   */
  shown(paneId: string, dialog: ApprovalDialog | null): HeldApproval | null {
    const open = this.open(paneId, dialog);
    for (const entry of this.pending.get(paneId) ?? []) {
      if (!entry.pinned && !open.includes(entry) && this.now() - entry.at >= GRACE_MS) entry.settle(null);
    }
    return open.length ? publicOf(open.at(-1)!) : null;
  }

  /** The request a card built on `id` showed, while it is still held and still the one `shown` gives that dialog's card. */
  private bound(paneId: string, dialog: ApprovalDialog, id: string): Pending | null {
    const latest = this.open(paneId, dialog).at(-1);
    return latest !== undefined && idOf(latest) === id ? latest : null;
  }

  holds(paneId: string, dialog: ApprovalDialog, id: string): boolean {
    return this.bound(paneId, dialog, id) !== null;
  }

  /**
   * Whether the request a card built on `id` showed is the one request the dialog leaves open: of two asked in the same
   * words, the screen cannot tell which it shows, and what an option means may differ between them.
   */
  onlyOpen(paneId: string, dialog: ApprovalDialog, id: string): boolean {
    const open = this.open(paneId, dialog);
    return open.length === 1 && idOf(open[0]!) === id;
  }

  /**
   * Whether the dialog shows the subject of the request a card built on `id` showed, whole, and of no other held
   * request: only then is that dialog this request's, and the card's options other than a decision go to it as keys.
   * Runs of white space count as one in `shows`, so two requests that differ only in them are both shown. Nor may another
   * held request the dialog shows name another tool or file in its words (two MCP tools called with the same arguments
   * show the same subject).
   */
  showsOnly(paneId: string, dialog: ApprovalDialog, id: string): boolean {
    const open = this.open(paneId, dialog);
    const latest = open.at(-1);
    return dialog.command !== null && latest !== undefined && idOf(latest) === id
      && open.every((entry) => entry.command === latest.command && subjectOf(entry) === subjectOf(latest) && entry.description === latest.description);
  }

  /**
   * Keep the request cancellable by stop, timeout or a new card while verification waits. Where `confirm` looks at the
   * screen again, a request the dialog does not show may come or go meanwhile. One it may show refuses the answer: `bound`
   * finds it while it is held, `doubted` once it left. With no such look any change refuses it: the dialog may be gone.
   */
  private deliver(paneId: string, held: Pending, dialog: ApprovalDialog, response: ApprovalDecision | QuestionAnswer,
    confirm?: () => Promise<boolean>): boolean | Promise<boolean> {
    const send = () => typeof response === "string" ? held.settle(response) : held.settle("allow", response);
    if (!held.verify && !confirm) return send();
    const launch = held.launch;
    const requests = this.pending.get(paneId);
    const check = { paneId, dialog, doubted: false };
    this.checks.add(check);
    const verify = async () => (!held.verify || await held.verify()) && (!confirm || await confirm());
    return verify().catch(() => false).then(verified => {
      this.checks.delete(check);
      if (verified && !check.doubted && (confirm || this.pending.get(paneId) === requests)
        && (!held.verify || (launch?.selection && launch.adapter.generation?.(paneId) === launch.selection.key))
        && this.bound(paneId, dialog, idOf(held)) === held
        && (!held.question || this.onlyOpen(paneId, dialog, idOf(held)))) {
        return send();
      }
      held.settle(null);
      return false;
    });
  }

  /** Answers the request a card built on `id` showed. False when that request is no longer bound to the card, or asks a question. */
  answer(paneId: string, dialog: ApprovalDialog, id: string, decision: ApprovalDecision, confirm?: () => Promise<boolean>): boolean | Promise<boolean> {
    const held = this.bound(paneId, dialog, id);
    if (held === null || held.question !== undefined) return false;
    return this.deliver(paneId, held, dialog, decision, confirm);
  }

  /**
   * Answers the question of the request a card built on `id` showed with `answer` (an option's label, or words typed),
   * as the agent's own dialog would. False when that request is no longer bound to the card, is not the one request
   * the dialog leaves open, or asks no question.
   */
  answerQuestion(paneId: string, dialog: ApprovalDialog, id: string, answer: string, confirm?: () => Promise<boolean>): boolean | Promise<boolean> {
    const held = this.bound(paneId, dialog, id);
    if (held?.question === undefined || held.input === undefined || !this.onlyOpen(paneId, dialog, id)) return false;
    return this.deliver(paneId, held, dialog, { input: held.input, answers: { [held.question.text]: answer } }, confirm);
  }

  /**
   * Forgets `paneId`: what an agent started there asks is no longer this pane's (the pane moved to another ID, ended or
   * closed, and herdr reuses IDs; or another agent starts in it). Its held requests are released with no decision,
   * and its launches' requests get none.
   */
  forget(paneId: string): void {
    this.modes.delete(paneId);
    this.sessions.delete(paneId);
    for (const entry of [...(this.pending.get(paneId) ?? [])]) entry.settle(null);
    let dropped = false;
    for (const [digest, launch] of this.launches) if (launch.paneId === paneId) { this.dropLaunch(digest, false); dropped = true; }
    if (dropped) this.saveLaunches();
  }

  /** Capture the registration now. A failed launch may finish after another agent acquired this pane. */
  launchCleanup(paneId: string): () => void {
    for (const [digest, launch] of this.launches) {
      if (launch.paneId !== paneId) continue;
      return () => {
        if (this.launches.get(digest) === launch && launch.paneId === paneId) this.forget(paneId);
      };
    }
    return () => {};
  }

  forgetPanes(): void {
    this.contexts.clear(); // No context-changed event for a pane of the old herdr.
    this.sessions.clear();
    this.modes.clear();
    for (const list of [...this.pending.values()]) for (const entry of [...list]) entry.settle(null);
    for (const digest of [...this.launches.keys()]) this.dropLaunch(digest, false);
    this.saveLaunches();
  }

  /** Replaying a shell history line is another process, even before the old key has been reaped. */
  private bindCmdProcess(launch: Launch, pid: number): boolean {
    const start = processStartIdentity(pid);
    if (launch.owner) return launch.owner.pid === pid && launch.owner.start === start;
    if (!processAlive(pid)) return false;
    // An abrupt exit sends no session-end hook and may leave a relay waiting on a card.
    const watch = setInterval(() => {
      if (!processAlive(pid) || processStartIdentity(pid) !== start) this.dropLaunch(keyDigest(launch.key));
    }, 1_000);
    watch.unref();
    launch.owner = { pid, start, watch };
    return true;
  }

  /** A launch no request is taken for any more, and its key file, so its hook finds no key and gives no decision. */
  private dropLaunch(digest: string, save = true): void {
    const launch = this.launches.get(digest);
    if (launch !== undefined) this.closeStreams(launch);
    if (launch?.owner) {
      clearInterval(launch.owner.watch);
      for (const entry of this.pending.get(launch.paneId) ?? []) if (entry.adapter === launch.adapter) entry.settle(null);
    }
    this.launches.delete(digest);
    this.dropKey(digest);
    if (save && launch !== undefined) this.saveLaunches();
    // a session told through a key no request is taken for any more could not be told again (its /clear): it goes too
    if (launch !== undefined && this.sessions.get(launch.paneId)?.launch === launch) this.sessions.delete(launch.paneId);
    if (launch !== undefined && this.contexts.get(launch.paneId)?.launch === launch) this.dropContext(launch.paneId);
  }

  private dropKey(digest: string): void {
    rmSync(join(this.dir, `${digest}${KEY_SUFFIX}`), { force: true });
  }

  stop(): void {
    this.stopped = true;
    let dropped = false;
    for (const [digest, launch] of this.launches) if (launch.owner) { this.dropLaunch(digest, false); dropped = true; }
    for (const launch of this.launches.values()) this.closeStreams(launch);
    for (const socket of [...this.initialSockets]) socket.destroy();
    this.initialSockets.clear();
    if (dropped) this.saveLaunches();
    this.contexts.clear();
    this.sessions.clear();
    // each held request gets its answer (no decision, so the terminal's dialog stands) before the listener closes
    for (const list of [...this.pending.values()]) for (const entry of [...list]) entry.settle(null);
    if (this.listener === null) return;
    this.listener.close();
    this.listener = null;
    // a relay that finds no socket gives no decision at once, rather than waiting on one nothing answers
    if (this.platform !== "win32") rmSync(this.address, { force: true });
  }
}
