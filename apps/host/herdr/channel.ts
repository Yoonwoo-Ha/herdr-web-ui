import { homedir } from "node:os";
import { join } from "node:path";
import { liveSessionsRefused, sameSocket } from "../../../packages/hc/test-session.ts";

/**
 * What every way to the runtime shares, whichever answers: the address a caller names it by, the failure it reports,
 * the limits of one line and the frames of an events subscription. The client (client.ts) reaches the runtime through
 * the selector (runtime-select.ts): herdr-core served in this process (wire.ts), or herdr over its socket
 * (legacy/socket.ts).
 */
/** herdr's default socket: ~/.config/herdr on Unix, %APPDATA%\herdr on Windows. */
export function herdrSocketPath(): string {
  if (process.env.HERDR_SOCKET) return process.env.HERDR_SOCKET;
  if (process.platform === "win32") return `${process.env.APPDATA ?? ""}\\herdr\\herdr.sock`;
  return `${process.env.HOME ?? ""}/.config/herdr/herdr.sock`;
}

/**
 * A process that names a test session never reaches herdr's default socket, the user's own session:
 * a script whose scripts/test-herdr.ts import Bun dropped (its binding unused) would otherwise create,
 * type into and close panes there. Both homes count (HOME may be changed for a fixture after the
 * socket was chosen), and every spelling of the same socket.
 * The XDG_CONFIG_HOME that counts is the one the test run started with (scripts/test-herdr.ts records
 * it in OVIS_TEST_USER_XDG_CONFIG_HOME, and children inherit it), not one a test gave a child of its
 * own: refusing that would refuse the test's own herdr. Without the record, this process's own counts.
 */
export function refuseLiveHerdr(socketPath: string, env: Record<string, string | undefined> = process.env): void {
  if (!liveSessionsRefused(env)) return;
  const homes = [...new Set([env["HOME"], homedir()].filter((home): home is string => Boolean(home)))];
  const config = env["OVIS_TEST_USER_XDG_CONFIG_HOME"] ?? env["XDG_CONFIG_HOME"];
  const defaults = [
    ...homes.map((home) => join(home, ".config", "herdr", "herdr.sock")),
    ...(config ? [join(config, "herdr", "herdr.sock")] : []),
    ...(process.platform === "win32" && env["APPDATA"] ? [`${env["APPDATA"]}\\herdr\\herdr.sock`] : []),
  ].map(sameSocket);
  if (defaults.includes(sameSocket(socketPath))) {
    throw new HerdrError("live_herdr_refused", `HERDR_TEST_SESSION=${env["HERDR_TEST_SESSION"]} is set, but this call would reach the user's own herdr at ${socketPath}: import scripts/test-herdr.ts for its effect (import "./test-herdr.ts"), or set OVIS_ALLOW_LIVE_HERDR=1`);
  }
}

/**
 * The machine profile's check of a herdr socket before each connection to it, set once it pins its session
 * (apps/host/services/machines/machine-profile.ts): the address to use instead, where nothing listens, while the socket fails it.
 * An ordinary server sets none.
 */
let socketCheck: ((socketPath: string) => string) | null = null;
export function checkHerdrSockets(check: (socketPath: string) => string): void { socketCheck = check; }
/** Where a connection to herdr, or a herdr command it starts, goes: `socketPath`, unless the profile's check refuses it. */
export function checkedHerdrSocket(socketPath: string): string { return socketCheck?.(socketPath) ?? socketPath; }

export class HerdrError extends Error {
  readonly code: string;
  declare readonly fromReply: boolean;
  declare readonly failedCall?: true;
  declare readonly outcome?: string;
  /** A code-owned name for the check that made this refusal, for the log only (never sent to a client). */
  declare readonly check?: string;

  constructor(code: string, message: string, fromReply = false, failedCall = false, outcome?: string) {
    super(message);
    this.name = "HerdrError";
    this.code = code;
    Object.defineProperty(this, "fromReply", { value: fromReply, enumerable: false });
    if (failedCall) markFailedCall(this);
    if (outcome !== undefined) Object.defineProperty(this, "outcome", { value: outcome, enumerable: false });
  }
}

/** Names the check that raised a refusal (short kebab-case, owned by the code that checks): logged with `submit.refused`, never sent. */
export function withCheck<E extends HerdrError>(error: E, check: string | undefined): E {
  if (check !== undefined) Object.defineProperty(error, "check", { value: check, enumerable: false, configurable: true });
  return error;
}

export function markFailedCall(error: HerdrError): void { Object.defineProperty(error, "failedCall", { value: true, enumerable: false }); }

export type HerdrFailureView = (error: HerdrError) => { code: string; message: string };
export function herdrFault(error: HerdrError, view: HerdrFailureView | undefined): { code: string; message: string } {
  return view !== undefined && error.failedCall === true ? view(error) : { code: error.code, message: error.message };
}
export function faultOf(error: unknown, code: string, view: HerdrFailureView | undefined): { code: string; message: string } {
  if (error instanceof HerdrError) return herdrFault(error, view);
  return { code, message: view !== undefined ? view(new HerdrError(code, "")).message : error instanceof Error ? error.message : String(error) };
}

/**
 * The most bytes one herdr line may hold before its newline, checked before anything is decoded.
 * herdr's schema sets no finite maximum for a reply (`PaneReadResult.text` is an unbounded string,
 * `PaneReadParams.lines` a uint32, and a snapshot grows with every pane), so these are the bridge's
 * supported ceilings, not herdr's. Sizing evidence: the largest ANSI pane fixture
 * (apps/host/fixtures/opencode-autocomplete-2.0.32-ansi-third-selected.ansi, 40 rows) is 10,466 bytes,
 * 12,742 once JSON-escaped (about 319 bytes a row); the bridge's largest fixed read is 400 recent rows
 * (apps/host/agents/codex/codex.ts), about 128 KB at that rate. A schema-complete snapshot of 25 workspaces, 200 tabs
 * and 2,000 panes, with every pane's agent and every tab's layout, is 3,598,115 bytes of JSON; its
 * reply line adds 58 bytes of envelope, the request id and the newline, 3,598,174 bytes plus the id
 * (under 3,598,200; about 1,800 bytes a pane; apps/host/herdr/seam.test.ts builds it and checks this sum).
 * Twice each of those stays far below the floors, so the floors stand: 64 MiB for pane.read,
 * pane.selection.read (any range of the same history pane.read reads) and session.snapshot
 * (apps/host/herdr/seam.test.ts answers each at exactly that size), 16 MiB for every other reply and
 * for each line of an event stream. A subscription has no lifetime total: only each of its lines
 * is bounded.
 */
export const LARGE_REPLY_BYTES = 64 * 1024 * 1024;
export const LINE_BYTES = 16 * 1024 * 1024;
export const LARGE_REPLY_METHODS = new Set(["pane.read", "pane.selection.read", "session.snapshot"]);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface HerdrSubscription {
  type: string;
  pane_id?: string;
  [key: string]: unknown;
}

export interface EventFrame {
  event?: string;
  data?: Record<string, unknown>;
}

export interface SubscribeHandlers {
  onEvent: (frame: EventFrame) => void;
  onStarted?: () => void;
  onError?: ((err: Error) => void) | undefined;
  onClose?: () => void;
}

export interface Subscription {
  close: () => void;
}

/**
 * A write into one pane, at the pane's write gate (the typing lease, apps/host/terminal/typing-lease.ts) before its bytes
 * go, and told where they reach the pane's owner (the input ledger, apps/host/terminal/input-ledger.ts, numbers them
 * there). Only an Admission records, so no write is told that did not pass the gate. `enter`: admitted now, or null while
 * another connection holds the pane's lease. `admit`: waits until admitted (the holder acked, left, or the bounded wait
 * ran out). Either way the admission is held until `leave`: while it is, no other connection is granted the lease.
 */
export interface HandOff {
  enter(): Admission | null;
  admit(): Promise<Admission>;
  /** The adapter may have awaited a terminal attachment after admission. */
  confirmWrite?: (() => Promise<void>) | undefined;
}

/**
 * `now`: handed over whole at this moment (an hc channel's write, the PTY host's stdin). `begin`: handed to an owner that
 * may still hold them (hc's `terminal.send` behind a typed draft, a herdr request until it answers), ended by the
 * function it returns once the owner answered, wrote or not. `leave`: done at the gate, handed or never to be; twice is once.
 * `unsure`: done, but whether its owner will still type the bytes is unknown (a request whose answer was lost): no
 * prediction lease on the pane until a fresh attach of it.
 */
export interface Admission {
  now(): void;
  begin(): () => void;
  leave(): void;
  unsure(): void;
}

const NOBODY: Admission = { now() {}, begin: () => () => {}, leave() {}, unsure() {} };

/** A write whose caller named no writer (a test, a script at the PC): there is no one to tell or to gate. */
export const UNNAMED: HandOff = { enter: () => NOBODY, admit: async () => NOBODY };

/**
 * A synchronous write, admitted now or not at all: told right after it took the bytes, which nothing can come between.
 * `false`: it took none, or the gate is shut (another connection holds the lease: wait with `admitted` first).
 */
export function handOver<T extends boolean | void>(hand: HandOff, write: () => T): T | false {
  const admission = hand.enter();
  if (admission === null) return false;
  try { return handOverAs(admission, write); } finally { admission.leave(); }
}

/** A synchronous write under an admission its caller holds (one taken before the attach it writes to opened). */
export function handOverAs<T extends boolean | void>(admission: Admission, write: () => T): T {
  const took = write();
  if (took !== false) admission.now();
  return took;
}

/**
 * Hold admission across connection setup. The transport calls begin at the last synchronous
 * boundary before sending. Cancellation during setup must leave no foreign write stamp.
 */
export async function handOverHeld<T>(hand: HandOff, write: (begin: () => void) => Promise<T>, unknown: (error: unknown) => boolean = () => false, guard?: () => void): Promise<T> {
  const admission = await hand.admit();
  let end: (() => void) | undefined;
  let lost = false;
  const begin = () => {
    guard?.();
    end ??= admission.begin();
  };
  try { return await write(begin); }
  catch (error) { lost = end !== undefined && unknown(error); throw error; }
  finally {
    end?.();
    if (lost) admission.unsure(); else admission.leave();
  }
}

/**
 * A write decided at the gate, in the caller's own turn, in a fixed order: (1) admitted (waiting out another
 * connection's typing lease: its revoke and ack, or its bound), (2) `decide` runs every check the write rests on (the
 * screen, the prompt, what runs in front) and may refuse, returning its refusal, (3) `write` hands the bytes. The
 * admission is held from (1) until `write` settled, so no lease is granted between the checks and the bytes, nor
 * between the bytes of a write of several keys and the checks between them; a refusal releases it, written nothing.
 * The sinks `write` calls (sendText, sendKeys, handOver) find the gate open for the same writer.
 * input-ledger.ts `admitted` is this for a pane and its writer; a sink handed a HandOff (the herdr-core adapter) uses it.
 */
export async function decided<T, R = never>(hand: HandOff, decide: () => Promise<R | undefined> | R | undefined, write: () => Promise<T>): Promise<T | R> {
  const admission = await hand.admit();
  try {
    const refusal = await decide();
    if (refusal !== undefined) return refusal;
    return await write();
  } finally { admission.leave(); }
}
