/**
 * core-wire.ts's helpers for herdr's calls: the names and folders a call asks a shell to start with, how an agent's
 * start line is typed into its shell, the first paint's screen, herdr's refusal codes, the timings of checkout facts and
 * held prompts, and where each pane of the latest read of the core is (PanePlaces).
 */
import { cmdQuote, plainPosixShell, powershellNativeArgs, shellCommandLine } from "../platform/shell-quote.ts";
import { psQuote } from "../platform/powershell.ts";
import { PAINT_END } from "./attach-session.ts";
import { HcError, HcReplyError } from "../../../packages/hc/connection.ts";
import { isRecord } from "../../../packages/hc/record.ts";
import { onOtherMachine } from "../../../packages/hc/snapshot.ts";
import type { HcEvent } from "../../../packages/hc/core-model.ts";
import { AdapterError } from "../../../packages/hc/errors.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";

/**
 * The label a move from herdr (apps/host/services/machines/runtime-move-run.ts) puts on every terminal it starts, in the
 * terminal's first `terminal.run`, so a move that cannot finish finds and ends exactly those.
 */
export const MOVE_LABEL = "ovis.move";

/**
 * Whether a failed hc request leaves what it asked hc to type unknown: the line ended or the request timed out here
 * after it was sent (hc's pending call is dropped, not cancelled). hc's own answer (HcReplyError), its cancel included,
 * and a cancel before sending are known.
 */
export const lostAtHc = (error: unknown): boolean => error instanceof HcError && !(error instanceof HcReplyError) && error.kind !== "cancelled";
export const moveLabel = (params: Record<string, unknown>): Record<string, string> => typeof params["move"] === "string" && params["move"] !== "" ? { [MOVE_LABEL]: params["move"] } : {};
/** A new workspace's or tab's name asked for; an empty one is none. */
export const shellName = (params: Record<string, unknown>): string | undefined => typeof params["label"] === "string" && params["label"] ? params["label"] : undefined;
/** The folder a call asks a new shell to start in, as given. */
export const cwdOf = (params: Record<string, unknown>): string | undefined => typeof params["cwd"] === "string" ? params["cwd"] : undefined;
/** The environment a call asks a new shell to run in: its string values. */
export const envOf = (params: Record<string, unknown>): Record<string, string> | undefined => isRecord(params["env"]) ? Object.fromEntries(Object.entries(params["env"]).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : undefined;

/** An agent whose command is not its kind, as the Herdr app runs it (herdr-app defaults/programs.json): the Cursor IDE is `cursor`. */
export const AGENT_COMMANDS: Readonly<Record<string, string>> = { cursor: "cursor-agent", kiro: "kiro-cli" };

/**
 * Whether a program's words (its name and first arguments, each split at `/`) name the agent `kind`: its command whole,
 * or a build or script named for it (`codex-x86_64-…`, `claude.exe`, `node …/claude-code/cli.js`).
 */
export const namesAgent = (words: readonly string[], kind: string): boolean => {
  const command = AGENT_COMMANDS[kind] ?? kind;
  return words.some((part) => part === command || part.startsWith(`${command}-`) || part.startsWith(`${command}.`));
};

/**
 * A shell the start line is typed into, as hc reports a terminal started with no program
 * (`/bin/bash`, a login `-zsh`): the POSIX ones, and fish, which reads the same quoting for an
 * agent's name and plain arguments (nu does not).
 */
/** The switches that leave PowerShell an interactive shell. */
const POWERSHELL_SWITCHES = new Set(["-nologo", "-noexit", "-noprofile", "-login"]);
/** How the `-Command` of hc's own PowerShell begins (a live record, hc 0.1.17): its prompt hook, which keeps the terminal's cwd current. */
const HC_PROMPT_HOOK = "$global:__hc_prompt = $function:prompt;";
/** What Windows may start below a shell for a console, which is no program of the pane's. */
export const CONSOLE_HOSTS = new Set(["conhost", "openconsole"]);

/** A Windows program's name as its path ends: Windows takes it in any case, with or without its `.exe`. */
export const windowsProgram = (program: string): string => (program.split(/[\\/]/).pop() ?? "").toLowerCase().replace(/\.exe$/, "");

/** A shell a start line is typed into, each quoted its own way: `powershell` is Windows PowerShell 5.1, `pwsh` PowerShell 7. */
type StartShell = "posix" | "powershell" | "pwsh" | "cmd";

/**
 * The shell a terminal's program is, or null for one that runs a program: `claude`, `sh -c claude`,
 * the app's `powershell.exe -NoExit -Command "& 'claude'"`. On Windows it is hc's own PowerShell
 * (its `-Command` is only its prompt hook), another PowerShell or cmd.exe, and no POSIX one: Git
 * Bash's MSYS turns an argument that looks like a path (`/review`) into a Windows path on its way
 * to the agent, and the variable that stops it would stay set for every command the agent runs
 * there; WSL's bash runs the agent where this PC's process table does not see it.
 */
export function startShellOf(argv: readonly string[], platform: NodeJS.Platform): StartShell | null {
  if (platform !== "win32") return plainPosixShell(argv) ? "posix" : null;
  const name = windowsProgram(argv[0] ?? "");
  const args = argv.slice(1);
  // cmd runs what follows a /c, /k or /r, even one run together with another switch (`/q/c`), and
  // its /v reads `!` in an argument, which nothing here quotes for
  if (name === "cmd") return args.every((arg) => !/\/[ckrv]/i.test(arg)) ? "cmd" : null;
  if (name !== "powershell" && name !== "pwsh") return null;
  const hooked = args.length >= 2 && /^-(?:command|c)$/i.test(args.at(-2)!) && args.at(-1)!.startsWith(HC_PROMPT_HOOK);
  return (hooked ? args.slice(0, -2) : args).every((arg) => POWERSHELL_SWITCHES.has(arg.toLowerCase())) ? name : null;
}

/**
 * The line that starts `command` with `args` in `shell`. Ctrl-U first in a POSIX shell: a line
 * someone left half typed is cleared, not run with the command after it. PowerShell's default
 * editing mode would type Ctrl-U into the line, and no key clears a line in each of its modes: a
 * PowerShell or cmd line goes alone, in PowerShell as a call (`& 'claude' …`), as a bare quoted
 * name is a string there, and in cmd with the name unquoted: a `.cmd` shim found on the PATH under
 * a quoted name reads the current folder as its own (`%~dp0`, live-verified), and the name is only
 * letters, digits and `-`. A file named by its path is quoted in cmd too, as a home folder may hold a space
 * (`C:\Users\Jane Doe`). A command or argument the shell would not pass unchanged is refused.
 *
 * `file`: the agent's own file, run in place of `command`. A PowerShell looks for `command` itself first, as its
 * profile can put one on the PATH that no look from outside finds, and runs the file where it has none.
 */
export function startLine(shell: StartShell, command: string, args: readonly string[], file?: string): string {
  if (shell === "posix") return `\u0015${shellCommandLine("posix", file ?? command, args)}\r`;
  try {
    if (shell === "cmd") {
      const run = file ?? command;
      return `${[/[\\/]/.test(run) ? cmdQuote(run) : run, ...args.map(cmdQuote)].join(" ")}\r`;
    }
    const given = powershellNativeArgs(shell, args);
    if (file === undefined) return `${shellCommandLine("powershell", command, given)}\r`;
    const name = psQuote(command);
    return `${["&", `$(if (Get-Command ${name} -ErrorAction Ignore) { ${name} } else { ${psQuote(file)} })`, ...given.map(psQuote)].join(" ")}\r`;
  } catch (error) {
    throw new AdapterError("invalid_params", error instanceof Error ? error.message : String(error));
  }
}

/** How long a typed agent start may take to show in front of its shell. */
export const AGENT_START_MS = 10_000;

/** How a first paint begins: hc's CAN, then the soft reset of ghostty-vt `paint`. */
export const PAINT_START = "\u0018\u001b[!p";
/** How long a watch-only attach may take to bring its first paint: within the 1.5s a prompt poll gives its colored read. */
export const PAINT_MS = 1_000;
/** Any escape sequence: CSI, OSC, a DCS/SOS/PM/APC string, or a short escape (HTS, a charset designation). */
const ESCAPE_RE = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[PX^_][^\u001b]*\u001b\\|[ -/]*[0-~])/g;
const SGR_RE = /^\u001b\[[0-9;:]*m$/;
/** The clear a first paint starts with, after hc's reset, and the one between its history and its screen. */
export const PAINT_CLEAR = "\u001b[H\u001b[2J";
/** hc's switch to the alternate screen in a first paint, right before it paints that screen. */
const ALTERNATE_SCREEN = "\u001b[?1049h";

/**
 * Where the alternate screen's paint begins in a first paint, right after hc switches to it, or -1
 * when the program is on the main screen. hc paints the main screen first, then switches and paints
 * the alternate one (measured on hc 0.1.21), so the switch may come well after the first clear: a
 * program a shell started there (Claude Code typed at a prompt) has the shell's modes, tab stops and
 * lines painted before it.
 */
export function alternateScreenAt(paint: string): number {
  const end = paint.indexOf(PAINT_END);
  const cleared = paint.indexOf(PAINT_CLEAR);
  const at = end === -1 || cleared === -1 ? -1 : paint.indexOf(ALTERNATE_SCREEN, cleared);
  return at === -1 || at > end ? -1 : at + ALTERNATE_SCREEN.length;
}

/**
 * What hc's text read of the screen (`terminal.read`, no history) shows, with its colors, from the
 * first paint of an attach that asked for `rows` lines of history: one line per row with its SGR
 * attributes and no other escape (cursor moves, modes, tab stops, title). hc's read trims the
 * spaces at the end of each row (a U+00A0 stays), drops the screen's blank rows at the bottom and
 * takes as many history lines in at the top, so this does too, but for a space drawn in a color:
 * that one tells input from padding (OpenCode's Tab space), and a text compare trims it anyway. hc paints after a
 * clear (`CSI H CSI 2J`): the history, pushed up by an SGR reset, a line break and one more per
 * screen row, then a second clear and the screen, which ends where the win32-input-mode state
 * follows (herdr-core ghostty-vt `paint`, viewers.rs `first_paint`). A program on the alternate
 * screen has no history there, and hc's read takes none in: its screen is what hc paints after the
 * switch to it (alternateScreenAt), never the main screen's lines before it. null for a paint not
 * shaped so. A row the terminal soft-wrapped stays a line of its own, as on the screen, where hc's
 * text read joins it with the next.
 */
export function paintedScreen(paint: string, rows: number): string | null {
  const end = paint.indexOf(PAINT_END);
  const parts = paint.slice(0, Math.max(end, 0)).split(PAINT_CLEAR);
  if (end === -1 || parts.length < 2) return null;
  const text = (part: string): string => part.replace(ESCAPE_RE, (sequence) => (SGR_RE.test(sequence) ? sequence : ""))
    .replace(/\r\n/g, "\n").replace(/\r/g, "");
  const alternate = alternateScreenAt(paint);
  let painted: string[];
  if (alternate !== -1) painted = text(paint.slice(alternate, end)).split("\n");
  else {
    if (parts.length > 3) return null;
    const pushed = "\n".repeat(rows + 1);
    const history = parts.length === 3 ? text(parts[1]!) : "";
    if (history !== "" && !history.endsWith(pushed)) return null;
    painted = [...(history === "" ? [] : history.slice(0, -pushed.length).split("\n")), ...text(parts.at(-1)!).split("\n")];
  }
  const lines = painted.map(withoutPlainTrailingSpaces);
  while (lines.length > 0 && lines.at(-1)!.replace(/\u001b\[[0-9;:]*m/g, "") === "") lines.pop();
  return lines.slice(-rows).join("\n");
}

/** A line with the spaces at its end taken out, but for those drawn in a foreground or background color; its SGR codes stay. */
function withoutPlainTrailingSpaces(line: string): string {
  const pieces = line.split(/(\u001b\[[0-9;:]*m)/);
  let fg = false;
  let bg = false;
  const colored = pieces.map((piece) => {
    if (!piece.startsWith("\u001b")) return fg || bg;
    const codes = piece.slice(2, -1).split(/[;:]/).map((code) => Number(code || 0));
    for (let index = 0; index < codes.length; index++) {
      const code = codes[index]!;
      if (code === 0) { fg = false; bg = false; }
      else if (code === 39) fg = false;
      else if (code === 49) bg = false;
      else if (code === 38 || code === 48) { if (code === 38) fg = true; else bg = true; index += codes[index + 1] === 5 ? 2 : codes[index + 1] === 2 ? 4 : 0; }
      else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) fg = true;
      else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) bg = true;
    }
    return false;
  });
  for (let index = pieces.length - 1; index >= 0; index--) {
    if (pieces[index]!.startsWith("\u001b")) continue;
    if (colored[index]) break;
    const kept = pieces[index]!.replace(/ +$/, "");
    pieces[index] = kept;
    if (kept !== "") break;
  }
  return pieces.join("");
}

export function paneIdOf(params: Record<string, unknown>, field = "pane_id", missing = "pane_not_found"): string {
  const value = params[field];
  if (typeof value !== "string" || value === "") throw new AdapterError("invalid_params", `${field} is required`);
  // another machine's terminal is no pane here (snapshot.ts `onOtherMachine`): nothing reads or types into it
  if ((field === "pane_id" || field === "target") && onOtherMachine(value)) throw new AdapterError(missing, `pane ${value} not found`);
  return value;
}

/** hc's refusal in herdr's words, where the server acts on them. */
export function herdrCode(error: HcError, missing: string): string {
  switch (error.kind) {
    case "not_found": return missing;
    case "blocked": return "agent_blocked";
    case "unavailable": return "server_unavailable";
    case "timeout": return "timeout";
    // the line to hc ended or never spoke its protocol: hc cannot be reached, as a herdr socket nobody answers
    case "closed":
    case "bad_hello":
    case "bad_frame":
      return "connect_failed";
    default: return error.kind;
  }
}

/**
 * How long a prompt may wait in hc before hc is asked to drop it: past its wait for a program just started to
 * settle (at most 5 s, input.rs `SETTLE_MAX`) and its pause for a person's typing (3 s, `quiet`), hc 0.1.20+
 * holds a send only for a draft typed in the terminal and not sent, up to a minute after their last key (`draft_wait`).
 */
export const DRAFT_HOLD_MS = 10_000;

/** How long git's facts for a pane's folder are kept: a snapshot is read on every change in the core. */
export const CHECKOUT_FACTS_MS = 5_000;
/** Longer TTL on remote cores where each checkout check runs git over SSH (`machine.exec`). */
export const REMOTE_CHECKOUT_FACTS_MS = 30_000;
/** How long a snapshot's pane metadata may satisfy `pane.read` on a remote core without re-running `terminal.list`. */
export const REMOTE_PANE_READ_SNAPSHOT_MS = 5_000;

/** How long a local snapshot waits on git for one cold folder's facts before drawing it without them. */
export const CHECKOUT_FACTS_WAIT_MS = 300;
/** Longer initial wait on remote cores where git runs over SSH (`machine.exec`). */
export const REMOTE_CHECKOUT_FACTS_WAIT_MS = 2_000;

/** hc events that leave every terminal where it is, live and at its turn */
const PLACE_KEEPING_EVENTS = new Set(["title", "foreground", "size"]);
/**
 * hc events that may count a turn for the terminal they name and change nothing else's place (hc may count one
 * while it replays a holder's output, telling only the status). Any other may move every place: a label, a
 * document, and a terminal that starts or ends, beside whose tab its children are placed.
 */
const TURN_EVENTS = new Set(["turn", "status"]);

/**
 * Where each pane of the latest read of the core is (its workspace and tab) and its turn (`revision`), for `pane.read`.
 * The card reads (apps/host/panes/card-waits.ts) read every working agent's screen every few seconds, and each read of the whole
 * core costs hc a terminal list, both layout documents and the server's status: with 30 working agents, 42 hc requests
 * a second for 10 screens. From here a screen costs one `terminal.read`.
 *
 * A pane is answered from here only while hc's events would have said otherwise: an events subscription of this adapter
 * heard the core since before that read began, no turn or status was told for the pane since, and no terminal started
 * or ended and no label or document changed, which place every pane. On another machine's core a read younger than
 * REMOTE_PANE_READ_SNAPSHOT_MS is taken as well, events or not (#5227).
 */
export class PanePlaces {
  /** subscriptions hearing hc's events now */
  private hearing = 0;
  /** counts what was heard: a read of the core is stamped with the count as it begins */
  private count = 0;
  /** counts every hc event (including title/foreground/size) and local write, for in-flight `read()` coalescing */
  private anyCount = 0;
  /** when every place was last put in doubt */
  private all = 0;
  /** when an event last named each terminal */
  private readonly named = new Map<string, number>();
  private kept: { from: number; at: number; panes: Map<string, HerdrPane> } | null = null;

  constructor(private readonly recentMs: number | null) {}

  /** Whether at least one subscription is currently hearing hc's event stream. */
  isHearing(): boolean {
    return this.hearing > 0;
  }

  /** Monotonic generation incremented on every hc event, subscription change, or local adapter write. */
  generation(): number {
    return this.anyCount;
  }

  /** Record a local adapter write so in-flight reads are not shared past it (and structural writes invalidate placements). */
  invalidate(structural = true): void {
    this.anyCount++;
    if (structural) this.all = ++this.count;
  }

  /** a read of the core begins: what it finds is kept with this stamp */
  begin(): number {
    return this.count;
  }

  /** the panes a read begun at `from` found; one begun before the read kept already is older and is not kept */
  keep(from: number, panes: readonly HerdrPane[]): void {
    if (this.kept && from < this.kept.from) return;
    this.kept = { from, at: Date.now(), panes: new Map(panes.map((pane) => [pane.pane_id, pane])) };
    for (const [terminal, at] of this.named) if (at <= from) this.named.delete(terminal);
  }

  /** an event a subscription heard from hc */
  hear(event: HcEvent): void {
    this.anyCount++;
    if (PLACE_KEEPING_EVENTS.has(event.type)) return;
    this.count++;
    if (event.terminal !== undefined && TURN_EVENTS.has(event.type)) this.named.set(event.terminal, this.count);
    else this.all = this.count;
  }

  /** a subscription began hearing hc's events, once its stream was open, or stopped: no read begun before counts on it */
  hearingChanged(on: boolean): void {
    this.hearing += on ? 1 : -1;
    this.anyCount++;
    this.all = ++this.count;
  }

  /**
   * The pane's workspace/tab placement while no structural event has put placements in doubt.
   * Unlike `pane()`, a turn/status event for this pane leaves its placement valid so `pane.get`/`agent.get`
   * can answer with a single `terminal.get` instead of a full `readCore()`.
   */
  place(paneId: string): HerdrPane | undefined {
    const kept = this.kept;
    if (!kept) return undefined;
    const heard = this.hearing > 0 && this.all <= kept.from;
    if (!heard && (this.recentMs === null || Date.now() - kept.at >= this.recentMs)) return undefined;
    return kept.panes.get(paneId);
  }

  /** the pane as the kept read found it, while that still holds; undefined where the core must be read again */
  pane(paneId: string): HerdrPane | undefined {
    const kept = this.kept;
    if (!kept) return undefined;
    const heard = this.hearing > 0 && this.all <= kept.from && (this.named.get(paneId) ?? 0) <= kept.from;
    if (!heard && (this.recentMs === null || Date.now() - kept.at >= this.recentMs)) return undefined;
    return kept.panes.get(paneId);
  }
}
