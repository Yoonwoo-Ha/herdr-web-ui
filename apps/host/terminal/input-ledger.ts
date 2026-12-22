import { InputController } from "./input-controller.ts";
import { type Admission, type HandOff, decided, handOver } from "../herdr/channel.ts";
import type { WriteStamp } from "../../../packages/protocol/input-ledger.ts";
import { isTerminalReply } from "./input-guard.ts";
import { ownWrite, type Pass, typingLeases, type TypingLeases } from "./typing-lease.ts";

/** The server's own writers, none of them a browser's typing. */
export type OvisSource = "composer" | "pending" | "card" | "http" | "agent";

/**
 * Transport-boundary target verification carried on an Ovis writer so every write sink
 * (`sendText`, `sendKeys`, `promptAgent`, `liveRequest`) re-verifies the bound foreground
 * process and live agent session/thread right before bytes leave.
 */
export interface WriteTargetGuard {
  /** Async verification run on the connected transport (after connect/attach) before the sync guard. */
  readonly confirm?: (() => Promise<boolean>) | undefined;
  /**
   * Synchronous target invariant re-checked after all async confirms complete and again inside
   * the transport's synchronous write guard, closing same-process switch windows during awaits.
   */
  readonly stillCurrent?: (() => boolean) | undefined;
  /** Typed refusal captured when `confirm` or `stillCurrent` rejected a write. */
  readonly refusal?: (() => unknown) | undefined;
}

/**
 * Who hands bytes to a pane: a browser connection's own typing and its terminal's replies, or the server for one of its
 * sources, with the connection that asked for it when there is one (a composer send from X is X's, but no typing X saw).
 */
export type Writer =
  | { readonly kind: "typing"; readonly connection: string; readonly reply?: true }
  | { readonly kind: "ovis"; readonly source: OvisSource; readonly origin?: string; readonly targetGuard?: WriteTargetGuard | undefined };

/** A client tag alone cannot make a key a reply. Require a complete report with no surrounding input. */
function automaticReply(data: string): boolean {
  if (isTerminalReply(data)) return true;
  // Cursor position, device attributes, mode, status, kitty keyboard flags and color scheme.
  if (data.startsWith("\x1b[")) return /^(?:\??\d+;\d+R|>[\d;]+c|\??\d+;[0-4]\$y|0n|\?\d+u|\?997;[12]n)$/u.test(data.slice(2));
  if (data.startsWith("\x1bP>|") && data.endsWith("\x1b\\")) return /^[ -~]{1,128}$/u.test(data.slice(4, -2));
  if (!data.startsWith("\x1b]4;") || !(data.endsWith("\x07") || data.endsWith("\x1b\\"))) return false;
  return /^\d{1,3};rgb:[\da-f]{1,4}\/[\da-f]{1,4}\/[\da-f]{1,4}$/iu.test(data.slice(4, data.endsWith("\x07") ? -1 : -2));
}

export const typingOf = (connection: string, automatic?: string): Writer =>
  automatic && automaticReply(automatic)
    ? { kind: "typing", connection, reply: true } : { kind: "typing", connection };
export const ovisWriter = (source: OvisSource, origin?: string): Writer => origin === undefined ? { kind: "ovis", source } : { kind: "ovis", source, origin };

/** Writes each pane keeps, for the stamps of frames read after them. */
export const WRITES_KEPT = 256;
/** Panes kept: past it the one written to longest ago is forgotten, never the one being written. */
export const PANES_KEPT = 1024;
/** Forgotten panes whose last number is kept, so one written again numbers on above it. */
const RETIRED_KEPT = 8 * PANES_KEPT;

/**
 * Where a frame's output came from: the pane's number at the PTY read it came in (`mark`), or a `replay` (a screen
 * replayed to a joining viewer) or `paint` (a first or recovery paint of the terminal's history) carrying the
 * read-time number `at`. The object forms hold writes this ledger never saw and never advance a viewer's watermark
 * past writes read after `at`.
 */
export type Read = number | { readonly kind: "paint" | "replay"; readonly at: number };

interface PaneWrites {
  /** the pane's newest number */
  seq: number;
  /** Counts input hand-offs once each, excluding verified automatic replies. */
  input: number;
  writes: { seq: number; writer: Writer }[];
}

/**
 * Every write into every pane, numbered per pane in the order its bytes reached the pane's owner (hc, herdr, the PTY
 * host), with its writer. Every stamp goes through `stamp`. Every hand-off goes through `leases`, the typing lease's
 * write gate, before its bytes go: only an admission it gives records (handOff).
 */
export class InputLedger {
  readonly controller = new InputController(this);

  constructor(private readonly leases: TypingLeases = typingLeases) {}

  private readonly panes = new Map<string, PaneWrites>();
  /** the last number of each forgotten pane, oldest first */
  private readonly retired = new Map<string, number>();
  /** the highest number of a forgotten pane no longer in `retired` */
  private retiredFloor = 0;

  private pane(paneId: string): PaneWrites {
    let pane = this.panes.get(paneId);
    if (pane === undefined) {
      const start = this.retired.get(paneId) ?? this.retiredFloor;
      this.retired.delete(paneId);
      pane = { seq: start, input: start, writes: [] };
    }
    this.panes.delete(paneId);
    this.panes.set(paneId, pane);
    if (this.panes.size > PANES_KEPT) this.forgetOldest(paneId);
    return pane;
  }

  /** Forgets the pane written to longest ago, never `keep` (the one being written), keeping its last number. */
  private forgetOldest(keep: string): void {
    for (const [id, gone] of this.panes) {
      if (id === keep) continue;
      this.panes.delete(id);
      this.retired.set(id, gone.seq);
      if (this.retired.size > RETIRED_KEPT) {
        const [oldest, last] = this.retired.entries().next().value!;
        this.retired.delete(oldest);
        this.retiredFloor = Math.max(this.retiredFloor, last);
      }
      return;
    }
  }

  /** Bytes `writer` handed to the pane's owner, now. */
  record(paneId: string, writer: Writer): void {
    const pane = this.recordStamp(paneId, writer);
    if (writer.kind !== "typing" || !writer.reply) pane.input++;
  }

  private recordStamp(paneId: string, writer: Writer): PaneWrites {
    const pane = this.pane(paneId);
    pane.writes.push({ seq: ++pane.seq, writer });
    if (pane.writes.length > WRITES_KEPT) pane.writes.shift();
    return pane;
  }

  /**
   * Bytes `writer` handed to an owner that may still hold them: recorded now, so output read while it holds them
   * counts the write, and again when the returned function is called, so output read after counts it too. That call is
   * the request settling here (a reply, a refusal, a timeout, a line that went), not the owner confirming delivery.
   */
  begin(paneId: string, writer: Writer): () => void {
    this.record(paneId, writer);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      // Settlement adds another output stamp for the same input.
      this.recordStamp(paneId, writer);
    };
  }

  /** The pane's number now, taken where its output is read (Read). */
  mark(paneId: string): number {
    return this.panes.get(paneId)?.seq ?? this.retired.get(paneId) ?? this.retiredFloor;
  }

  /** For draft checks only. Output stamps still count every reply. */
  inputMark(paneId: string): number {
    return this.panes.get(paneId)?.input ?? this.mark(paneId);
  }

  /**
   * What `connection` is told of the writes into `paneId` after number `after` (its previous frame's), for output from
   * `read`. The one rule: a frame is known foreign only when a write by someone other than `connection` was recorded
   * in its range (after, read]. Anything else is unknown: a range holding only this connection's own writes or none, a
   * replay or a paint, a pane with no record. No stamp says that only this connection wrote: that guarantee is the typing
   * lease's, at the write gate (handOff).
   */
  stamp(paneId: string, after: number, read: Read, connection: string): WriteStamp {
    const at = typeof read === "number" ? read : read.at;
    const through = Math.max(after, at);
    const known = typeof read === "number"
      && (this.panes.get(paneId)?.writes.some((write) => write.seq > after && write.seq <= read && !ownWrite(write.writer, connection)) ?? false);
    return known ? { through, foreign: true } : { through, foreign: true, unknown: true };
  }

  /**
   * A write into `paneId` by `writer`: admitted at the pane's write gate (TypingLeases), then told to this ledger where
   * its bytes reach the pane's owner.
   */
  handOff(paneId: string, writer: Writer): LedgerHandOff {
    // The transport keeps the live target guard. The ledger and its lease retain only the writer's attribution.
    if (writer.kind === "ovis" && writer.targetGuard) writer = ovisWriter(writer.source, writer.origin);
    const admission = (pass: Pass): Admission => ({ now: () => this.record(paneId, writer), begin: () => this.begin(paneId, writer), leave: () => pass.leave(), unsure: () => pass.unsure() });
    return {
      paneId, writer,
      enter: () => { const pass = this.leases.enter(paneId, writer); return pass === null ? null : admission(pass); },
      admit: async () => admission(await this.leases.admit(paneId, writer)),
    };
  }

  /**
   * A live control request into the agent `paneId` runs (a Codex server's turn or settings, an OmO control socket's
   * command, pi's or OpenCode's own routes), told to the ledger as `writer`'s at the moment its line goes: asked right
   * before the request is written, inside the write's admission. False, and it must not go: the gate is shut.
   */
  liveRequest(paneId: string, writer: Writer): boolean {
    if (writer.kind === "ovis" && writer.targetGuard?.stillCurrent && !writer.targetGuard.stillCurrent()) return false;
    return handOver(this.handOff(paneId, writer), () => true);
  }
}

export const inputLedger = new InputLedger();
export const inputController = inputLedger.controller;

/** A HandOff that names its pane and writer (InputLedger.handOff). */
export interface LedgerHandOff extends HandOff {
  readonly paneId: string;
  readonly writer: Writer;
}

/**
 * The one way a sink decides a write into `paneId` as `writer`: admitted at the pane's write gate first, then `decide`
 * (every check the write rests on, which may refuse with its refusal), then `write`, the admission held throughout
 * (channel.ts `decided`). No check of the write is asked before the admission: a typing lease's holder could change
 * what it read while the write waited (apps/host/conventions.test.ts holds every sink to it).
 */
export function admitted<T, R = never>(paneId: string, writer: Writer, decide: () => Promise<R | undefined> | R | undefined, write: () => Promise<T>): Promise<T | R> {
  return decided(inputLedger.handOff(paneId, writer), decide, write);
}
