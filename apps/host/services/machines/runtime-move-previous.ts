/**
 * The terminals moves built on herdr-core (each labeled MOVE_LABEL with its move's id) that still run there
 * once the runtime went back to herdr: what a new move must not build a second copy beside, and the end of
 * the plain shells among those this server's own moves left.
 */
import { HcConnection, HcError } from "../../../../packages/hc/connection.ts";
import { coreSocket } from "../../../../packages/hc/core-socket.ts";
import type { Terminal } from "../../../../packages/hc/hc-api.generated.ts";
import { connectCoreSocket } from "../../../../packages/hc/socket-transport.ts";
import type { MoveLeftOnCore } from "../../../../packages/protocol/runtime-move.ts";
import { MOVE_LABEL } from "../../herdr-core/core-wire-parts.ts";
import { findHc } from "../../herdr-core/discovery.ts";
import { hcEnv } from "../../herdr-core/runtime.ts";
import { plainPosixShell } from "../../platform/shell-quote.ts";

export type MovedTerminal = Pick<Terminal, "address" | "argv" | "created_ms" | "cwd" | "pid" | "foreground" | "labels" | "state">;

/** One line to the herdr-core a move builds on. */
export interface MoveCoreLine {
  /** the live terminals any move labeled */
  moved: () => Promise<MovedTerminal[]>;
  /** one terminal as the core has it now, null once it is gone */
  get: (address: string) => Promise<MovedTerminal | null>;
  kill: (address: string) => Promise<void>;
  close: () => void;
}

export interface PreviousMoveCore {
  /**
   * a line to the core at `at` (one a move reserved), or the one hc's settings name where none is given, never starting
   * one: null when none runs there; throws when that cannot be told
   */
  open: (at?: string) => Promise<MoveCoreLine | null>;
}

/** What herdr-core holds of earlier moves: none (it said so, or no core runs), or not known (it could not be asked). */
export type CoreLook = { state: "none" } | { state: "unknown"; why: string } | { state: "left"; terminals: MovedTerminal[] };

/** A shell the person was shown to end: that very terminal (its address, pid and start), not one taking its place. */
export interface ShellTarget {
  address: string;
  pid: number;
  created_ms: number;
  move: string;
  cwd: string;
}

const moveOf = (terminal: MovedTerminal): string | undefined => terminal.labels[MOVE_LABEL] || undefined;

/**
 * The terminal's own program is a plain interactive shell and that shell is in front, as core-wire.ts's agent.start
 * reads a shell to type into: the argv it was started with and the argv in front now both plain shells, and the same
 * pid. A program the shell was replaced by (`exec vim`), a shell running a command string (`sh -c …`) or anything
 * the core does not name is not one. It says nothing of a line typed and not run, or of jobs in the background.
 */
export function plainShellInFront(terminal: MovedTerminal): boolean {
  const front = terminal.foreground;
  return terminal.state === "live" && terminal.pid != null && front != null && front.pid === terminal.pid
    && plainPosixShell(terminal.argv ?? []) && plainPosixShell(front.argv ?? []);
}

export async function lookAtCore(core: PreviousMoveCore, at?: string): Promise<CoreLook> {
  let line: MoveCoreLine | null;
  try { line = await core.open(at); } catch (error) { return { state: "unknown", why: error instanceof Error ? error.message : String(error) }; }
  if (line === null) return { state: "none" };
  try {
    const terminals = await line.moved();
    return terminals.length === 0 ? { state: "none" } : { state: "left", terminals };
  } catch (error) {
    return { state: "unknown", why: error instanceof Error ? error.message : String(error) };
  } finally { line.close(); }
}

export function previousMove(terminals: readonly MovedTerminal[], own: ReadonlySet<string>): MoveLeftOnCore {
  const ours = terminals.filter((terminal) => own.has(moveOf(terminal) ?? ""));
  return {
    checked: true,
    shells: ours.filter(plainShellInFront).length,
    running: ours.filter((terminal) => !plainShellInFront(terminal)).map((terminal) => ({ command: terminal.foreground?.name ?? "?", cwd: terminal.foreground?.cwd ?? terminal.cwd })),
    others: terminals.length - ours.length,
  };
}

/** The shells of this server's own moves the person may be offered to end. */
export function endableShells(terminals: readonly MovedTerminal[], own: ReadonlySet<string>): ShellTarget[] {
  return terminals.filter((terminal) => own.has(moveOf(terminal) ?? "") && plainShellInFront(terminal))
    .map((terminal) => ({ address: terminal.address, pid: terminal.pid!, created_ms: terminal.created_ms, move: moveOf(terminal)!, cwd: terminal.cwd }));
}

const sameTarget = (terminal: MovedTerminal, target: ShellTarget): boolean => terminal.address === target.address && terminal.pid === target.pid && terminal.created_ms === target.created_ms && moveOf(terminal) === target.move;
const targetsKey = (targets: readonly ShellTarget[]): string => targets.map(({ address, pid, created_ms, move }) => JSON.stringify([address, pid, created_ms, move])).sort((a, b) => a.localeCompare(b)).join("\n");

/**
 * Ends the shells the person confirmed, on one line to the core: refused (`changed`) unless the shells it would offer
 * now are exactly those; then each is read again on that line right before its kill and skipped unless it is still
 * that terminal, of one of this server's moves, with a plain shell in front. Not atomic: hc's kill has no condition,
 * so a command started in that shell between its last read and the kill ends with it; and the foreground hc reports is
 * itself sampled (about twice a second, core-wire.ts), so one started shortly before that read may not show in front yet.
 */
export async function endShells(core: PreviousMoveCore, targets: readonly ShellTarget[], own: ReadonlySet<string>): Promise<"changed" | { ended: number; skipped: number; previous: MoveLeftOnCore | null }> {
  const line = await core.open();
  if (line === null) return "changed";
  try {
    if (targetsKey(endableShells(await line.moved(), own)) !== targetsKey(targets)) return "changed";
    const ended: string[] = [];
    for (const target of targets) {
      const now = await line.get(target.address);
      if (now === null || !sameTarget(now, target) || !own.has(target.move) || !plainShellInFront(now)) continue;
      await line.kill(target.address);
      ended.push(target.address);
    }
    // a killed terminal may take a moment to be listed as finished, as the move's own end waits for
    for (const deadline = Date.now() + 10_000; ;) {
      const left = await line.moved();
      if (!left.some((terminal) => ended.includes(terminal.address))) {
        return { ended: ended.length, skipped: targets.length - ended.length, previous: left.length === 0 ? null : previousMove(left, own) };
      }
      if (Date.now() > deadline) throw new Error("shells of the earlier move are still running on herdr-core");
      await Bun.sleep(200);
    }
  } finally { line.close(); }
}

/**
 * herdr-core as a move finds it (coreDestination in runtime-move-service.ts: findHc, and this runtime's hc
 * environment), reached straight over its socket, which never starts a core as `hc connect` does. When no explicit
 * socket `at` is given, no hc program found is no core (none was there to build a move's terminals, and a move could
 * not build there either), and the test session's refusal of the user's own core is treated the same way. When an
 * explicit held socket `at` IS given (e.g. a desktop import's core), query that socket directly even if the hc binary
 * disappeared, so live imported terminals are never hidden. No socket, or nobody listening on it, is no core and so no
 * terminals; any other failure is a core that could not be asked.
 */
export function hcPreviousMoveCore(): PreviousMoveCore {
  return {
    open: async (at) => {
      if (at === undefined && await findHc() === null) return null;
      const path = at ?? coreSocket({ env: hcEnv() ?? process.env }).path;
      let transport: Awaited<ReturnType<typeof connectCoreSocket>>;
      try { transport = await connectCoreSocket(path); } catch (error) {
        if (error instanceof HcError && (error.kind === "no_core" || error.kind === "live_core_refused")) return null;
        throw error;
      }
      const hc = new HcConnection(() => transport);
      return {
        moved: async () => (await hc.call("terminal.list", { all: true })).terminals.filter((terminal) => terminal.state === "live" && moveOf(terminal) !== undefined),
        get: async (address) => {
          try { return await hc.call("terminal.get", { terminal: address }); } catch (error) {
            if (error instanceof HcError && error.kind === "not_found") return null;
            throw error;
          }
        },
        kill: async (address) => { await hc.call("terminal.kill", { terminal: address }); },
        close: () => hc.close(),
      };
    },
  };
}
