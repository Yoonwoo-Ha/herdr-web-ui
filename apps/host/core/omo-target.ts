import { basename } from "node:path";
import { claudeFedByProgram, claudePrints, claudeServesMcp } from "../agents/claude/claude-argv.ts";
import { isClaudeProcess } from "../agents/claude/claude-sessions.ts";
import { isOmoProcess, type OmoForegroundSession } from "../agents/omo/omo.ts";
import { isPiProcess, processArgv } from "../agents/pi/pi.ts";
import { POSIX_SHELL_NAME } from "../platform/shell-quote.ts";
import { processParent } from "../platform/process-parent.ts";
import { processAgent } from "../../../packages/hc/agent-identity.ts";
import { sameProcessBirth, type PendingIdentity } from "../panes/pending-input.ts";

/**
 * Off Windows, a message for OmO is bound to the session its live foreground holder record names (omo.ts
 * omoForegroundSession), never to the display tracker's cached terminal.list discovery. Windows has no OS start time
 * to verify holder records with, so there the displayed session is compared instead (target-guard.ts stillCurrent).
 */
export const omoRequiresLivePin = (agent: string | null | undefined): boolean =>
  agent === "omo" && process.platform !== "win32";

/** `omoSession` was read from a live holder record, so losing it fails closed. */
export const hasVerifiedOmoPin = (identity: PendingIdentity): boolean =>
  identity.omoSessionHeld === true && identity.omoSession != null;

/** A message for an OmO that needs a live pin and has none: it is held, never typed. */
export const omoUnpinned = (identity: PendingIdentity): boolean =>
  omoRequiresLivePin(identity.agent) && !hasVerifiedOmoPin(identity);

/** The live holder still owns the pinned session: same session, the bound process (`pid`) if any, and its start. */
export const ownsOmoPin = (live: OmoForegroundSession, pinned: PendingIdentity, pid: number | null | undefined): boolean =>
  live.state === "held" && live.sessionId === pinned.omoSession
  && (pid == null || live.pid === pid)
  && live.started !== null
  && (pinned.processBirth == null || sameProcessBirth(pinned.processBirth, live.started));

/** An OmO session was shown (when the submit frame arrived, target-guard.ts SubmittedTarget, or by the tracker now) and is not the one read now. */
export const omoSwitchedFrom = (displayed: string | null, identity: Pick<PendingIdentity, "omoSession">): boolean =>
  displayed !== null && identity.omoSession !== displayed;

/** A process that runs an agent's program, by the catalog's names (processAgent) and Pi's npm entry, which they miss. */
export const otherAgentProgram = (argv: readonly string[]): boolean => isPiProcess(argv) || processAgent(argv, "windows") !== null;

/**
 * What herdr calls an OmO's pane by the program OmO runs there. `mustProve`: a person's own program goes by that name as
 * well, so a send verified for the OmO goes on only where a fresh look finds that OmO (composer.ts verifiedOmo).
 */
export const OMO_PANE_LABELS: Readonly<Partial<Record<string, { readonly mustProve: boolean }>>> = {
  claude: { mustProve: true },
  // composer.ts nowPi tells a Pi from an OmO, also on Windows, where the OmO may show no session yet
  pi: { mustProve: false },
};

/**
 * Whether a program other than the OmO `holder` may take the keys meant for it, by the command lines of its foreground job
 * as they are now. The holder's record outlives an exec at its PID: a shell, a Claude or another agent's program there is
 * no OmO, nor is one that cannot be read; a program that says nothing either way may be a custom OmO. Beside it a Claude
 * may take them, unless another program feeds it, as OmO does its own, or the OmO started it to print or as an MCP
 * server; and so may another agent's program, unless the OmO started it. Not for Windows, which names no such job.
 */
export function otherReaderBeside(holder: number, foreground: readonly {
  pid: number; name?: string | undefined; argv0?: string | null | undefined; argv?: readonly string[] | null | undefined;
}[]): boolean {
  const below = (pid: number): boolean => {
    for (let at = processParent(pid), steps = 0; at !== null && at > 1 && steps < 64; at = processParent(at), steps++) if (at === holder) return true;
    return false;
  };
  return foreground.some((entry) => {
    const argv = entry.argv?.length ? entry.argv : processArgv(entry.pid) ?? [];
    const claude = isClaudeProcess({ name: entry.name, argv0: entry.argv0 ?? undefined, argv });
    if (entry.pid === holder) {
      return claude || !argv[0] || (!isOmoProcess(argv) && (otherAgentProgram(argv) || POSIX_SHELL_NAME.test(basename(argv[0]))));
    }
    if (claude) return !claudeFedByProgram(argv) && !((claudePrints(argv) || claudeServesMcp(argv)) && below(entry.pid));
    return !isOmoProcess(argv) && otherAgentProgram(argv) && !below(entry.pid);
  });
}
