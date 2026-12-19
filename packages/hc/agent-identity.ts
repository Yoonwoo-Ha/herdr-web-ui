import nodePath from "node:path";
import { AGENT_CATALOG, CATALOG_PLATFORMS, type CatalogPlatform } from "../protocol/agent-catalog.ts";
import type { AgentSessionInfo, AgentStatus } from "../protocol/runtime-api.ts";
import { OPENCODE_LAST_SEEN_SOURCE } from "../protocol/opencode-session.ts";

export const AGENT_LABELS: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  omp: "Oh My Pi",
  omo: "OmO",
  gjc: "Gajae Code",
  pi: "pi",
  gemini: "Gemini CLI",
  cursor: "Cursor",
  opencode: "OpenCode",
  copilot: "GitHub Copilot",
  kimi: "Kimi",
  qwen: "Qwen Code",
  "prime-agent": "Prime Agent",
  amp: "Amp",
  hermes: "Hermes",
  grok: "Grok",
  agy: "Antigravity",
  devin: "Devin",
  cmd: "Command Code",
  letta: "Letta Code",
  "dsh-tui": "DeepSeek Harness",
};

export const SHELL_AGENT_KINDS = ["omo", "gjc", "dsh-tui", "cmd"] as const;

/**
 * Today herdr-core's snapshot names its panes here (herdr's TUI names its own); sessions and status
 * are to follow.
 */
export interface PaneFacts {
  /** the app the program reported itself as (herdr-core's OSC 7501 `app`), in the runtime's words */
  reported?: string | null | undefined;
  /** the argv of the process in front of the pane; its name alone when the runtime gives no argv */
  foreground?: readonly string[] | null;
  /** the pid of the process in front, when the runtime tells it (hc's `Foreground.pid`) */
  foregroundPid?: number | null;
  /** how the pane's terminal was started: the argv it was given, and the pid of the process that ran them (hc's `Terminal.pid`) */
  launcher?: { readonly argv: readonly string[]; readonly pid?: number | null } | null;
}

export type ProgramPlatform = CatalogPlatform | "posix" | null;

function candidatesOf(platform: ProgramPlatform): readonly CatalogPlatform[] {
  if (platform === null) return CATALOG_PLATFORMS;
  return platform === "posix" ? ["linux", "macos"] : [platform];
}

const REPORTED_NAMES: Readonly<Record<string, string>> = { "claude-code": "claude", antigravity: "agy", "kimi-code": "kimi", "qwen-code": "qwen", "grok-build": "grok", "command-code": "cmd" };

/** The interpreters an agent's script runs under when its install is a script (npm's node bin, a Python entry point). */
const INTERPRETERS = new Set(["node", "bun", "python", "python3"]);

export function programName(word: string): string {
  return nodePath.posix.basename(word.replace(/\\/g, "/")).replace(/\.(?:exe|cmd|js|mjs|cjs)$/i, "");
}

export function reportedAgent(app: string | null | undefined): string | null {
  if (!app) return null;
  return Object.hasOwn(REPORTED_NAMES, app) ? REPORTED_NAMES[app]! : app;
}

/** A path's last part as `platform` names files: on Windows at either slash and in any case, a program without its `.exe` or `.cmd`. */
function fileName(word: string, platform: CatalogPlatform, program: boolean): string {
  // a backslash separates a path on Windows alone: elsewhere it is part of the file's name
  if (platform !== "windows") return nodePath.posix.basename(word);
  const name = nodePath.posix.basename(word.replace(/\\/g, "/")).toLowerCase();
  return program ? name.replace(/\.(?:exe|cmd)$/, "") : name;
}

/** Interpreter options after which the next word is code or a module, not a script file. */
const NOT_A_SCRIPT = new Set(["-e", "--eval", "-p", "--print", "-c", "-m", "-"]);

const CMD_BINS = new Set(["cmd", "cmdc", "command-code", "commandcode"]);
const CMD_ENTRY = /(?:^|\/)node_modules\/command-code\/dist\/(?:index|cli)\.mjs$/u;

/** The POSIX launch's process title, or Node still running one of the package's bins or its entry. */
export function isCmdProcess(argv: readonly string[]): boolean {
  const program = nodePath.posix.basename(argv[0] ?? "");
  const script = argv[1] ?? "";
  return program === "command-code" || (program === "node" && (CMD_BINS.has(nodePath.posix.basename(script)) || CMD_ENTRY.test(script)));
}

function scriptOf(argv: readonly string[]): string | null {
  for (const word of argv.slice(1)) {
    if (NOT_A_SCRIPT.has(word) || word === "--") return null;
    if (!word.startsWith("-")) return word;
  }
  return null;
}

/** How the installer's launcher begins (hermes_cli/_launchers.py), after its imports: only the install root varies. */
const HERMES_PREFIX = `os.environ.pop('PYTHONHOME', None)
os.environ.pop('PYTHONPATH', None)
sys.path.insert(0, '`;
/** How the launcher ends: `--run-module` dispatch followed by the interactive entry point. */
const HERMES_MODULE_AND_CLI = String.raw`if sys.argv[1:2] == ['--run-module']:
    import runpy
    if len(sys.argv) < 3: sys.exit('hermes: --run-module needs a module')
    module = sys.argv.pop(2)
    del sys.argv[1]
    runpy.run_module(module, run_name='__main__', alter_sys=True)
    sys.exit(0)
from hermes_cli.main import main
sys.argv[0] = re.sub(r'(-script\.pyw|\.exe)?$', '', sys.argv[0])
sys.exit(main())
`;
/** The short launcher (#4910) between its install root and the root again, then after it: the whole of it is known. */
const HERMES_MIDDLE = `if sys.argv[1:2] == ['--print-runtime-command']: sys.dont_write_bytecode = True
from hermes_constants import get_default_hermes_root
os.environ['HERMES_HOME'] = os.environ.get('HERMES_HOME') or str(get_default_hermes_root())
if sys.argv[1:2] == ['--print-runtime-command']:
    from pathlib import Path
    from hermes_cli._launchers import print_runtime_command
    print_runtime_command(Path('`;
const HERMES_SUFFIX = `'), sys.argv[2:])
    sys.exit(0)
import hermes_bootstrap
${HERMES_MODULE_AND_CLI}`;

/**
 * The POSIX installer's inline CLI entry point, not Python running a helper module or printing the runtime command,
 * read by its structure as herdr reads it (detect/mod.rs `hermes_installer_agent_name`, 43b36b6): the short launcher
 * whole, its install root aside; a longer one (a second import line, interrupted-update recovery) by how it begins, the
 * bootstrap it imports and the entry point it ends on, rejecting extra top-level `sys.argv` branches or early exits
 * before `hermes_cli.main`.
 */
export function isHermesInstalledLauncher(argv: readonly string[]): boolean {
  const [program, isolate, inline, source, flag] = argv;
  if (!program || !/^python(?:3(?:\.\d+)?)?$/u.test(nodePath.posix.basename(program)) || isolate !== "-I" || inline !== "-c"
    || !source?.startsWith("import os, re, sys\n") || flag === "--run-module" || flag === "--print-runtime-command") return false;
  // a line Python breaks that a line read here would not
  if (/[\r\f\u2028\u2029]/u.test(source)) return false;
  let code = source.slice("import os, re, sys\n".length);
  const expanded = code.startsWith("import ");
  if (expanded) {
    const newline = code.indexOf("\n");
    if (newline < 0) return false;
    code = code.slice(newline + 1);
  }
  if (!code.startsWith(HERMES_PREFIX)) return false;
  const rooted = code.slice(HERMES_PREFIX.length);
  const close = rooted.indexOf("')\n");
  if (close < 0) return false;
  // the install root as a plain string literal: an escape or a quote is refused rather than read as Python would
  const root = rooted.slice(0, close);
  const rest = rooted.slice(close + 3);
  if (!root.startsWith("/") || /['\\\n]/u.test(root)) return false;
  if (expanded) {
    if (!rest.endsWith(HERMES_MODULE_AND_CLI)) return false;
    const lines = rest.slice(0, -HERMES_MODULE_AND_CLI.length).split("\n");
    if (!lines.some((line) => line === "import hermes_bootstrap" || line === "    import hermes_bootstrap")) return false;
    // Only `--print-runtime-command` (already excluded via `flag`) may inspect `sys.argv` or exit before `main()`.
    for (const line of lines) {
      if (line.length === 0 || line.startsWith(" ") || line.startsWith("\t") || line.startsWith("#")) continue;
      if (/\bsys\.argv\b/u.test(line) && !line.startsWith("if sys.argv[1:2] == ['--print-runtime-command']:")) return false;
      if (/\b(?:sys\.exit|os\._exit)\s*\(/u.test(line)) return false;
    }
    return true;
  }
  return rest === `${HERMES_MIDDLE}${root}${HERMES_SUFFIX}`;
}

/**
 * The catalog agent a foreground process is: one of its detect binaries run directly, or the
 * extensionless script by that name an interpreter runs (npm's bin, a Python entry point), never
 * any `pi.js` that shares a name. A binary whose name proves nothing on `platform` (Windows' own
 * cmd) names none there. `platform` is the one the pane's terminal runs on, not this server's: a
 * Windows terminal started directly as `letta.cmd` (npm's shim) is Letta, as Windows runs
 * `letta` from that shim, while `letta.cmd` on Linux or macOS is a file named so and names none.
 * Where the platform is not known for sure, a name counts only when every platform it may be
 * reads it alike: neither `cmd` nor a shim names anyone there.
 */
export function processAgent(argv: readonly string[], platform: ProgramPlatform): string | null {
  if (isHermesInstalledLauncher(argv)) return "hermes";
  const named = new Set(candidatesOf(platform).map((candidate) => agentOn(argv, candidate)));
  return named.size === 1 ? [...named][0]! : null;
}

function agentOn(argv: readonly string[], platform: CatalogPlatform): string | null {
  if (platform !== "windows" && isCmdProcess(argv)) return "cmd";
  const first = fileName(argv[0] ?? "", platform, true);
  const program = INTERPRETERS.has(first) ? fileName(scriptOf(argv) ?? "", platform, false) : first;
  if (!program) return null;
  if (program === "command-code") return "cmd";
  const entry = AGENT_CATALOG.find((candidate) => candidate.detect.binaries.includes(program) && !candidate.detect.unreliable_on?.[platform]);
  return entry?.id ?? null;
}

/**
 * The status a program's own report says (herdr-core keeps its OSC 7501 word: idle, working, done,
 * blocked, error, …), in herdr's narrower words: an error says nothing about the turn having
 * finished, so it shows as no status, like a word neither knows.
 */
export function reportedStatus(state: string | null | undefined): AgentStatus {
  switch (state) {
    case "working":
    case "blocked":
    case "idle":
    case "done":
      return state;
    case undefined: case null:
    default:
      return "unknown";
  }
}

/** Letta Code's terminal title while a turn runs: a braille spinner frame, then its agent's name ("⠋ Tutor"; at rest "Tutor"; letta-code 0.34.44). */
export const LETTA_BUSY_TITLE = /^[\u2800-\u28FF] /;
/** Letta Code's title while a tool call waits for the user's approval, blinking between the two marks ("[ ! ] Action Required | Tutor"; letta-code 0.34.44, standard permission mode). */
export const LETTA_ASKING_TITLE = /^\[ [.!] \] Action Required \| /;

/**
 * The status an agent's own terminal title says, for an agent known to set one: Letta's spinner
 * prefix while it works, its "Action Required" mark while it waits for the user's approval. The
 * program writes the title itself; nothing is read off the screen.
 */
export function titleStatus(agent: string | null, title: string | null | undefined): "working" | "idle" | "blocked" | null {
  if (agent !== "letta" || typeof title !== "string" || title === "") return null;
  if (LETTA_ASKING_TITLE.test(title)) return "blocked";
  return LETTA_BUSY_TITLE.test(title) ? "working" : "idle";
}

/** OpenCode's terminal title for a session without a title of its own, and on its home screen (its `app.tsx`). */
export const OPENCODE_UNTITLED_TITLE = "OpenCode";

export interface SessionFacts {
  /** the sessions the agent named as busy while it ran here (OpenCode's OSC 7501 records), the newest last */
  named?: readonly string[];
  titled?: readonly string[];
  /** For a plain or shared title, the named top-level sessions in report order. Empty when tabs are enabled. */
  roots?: readonly { id: string; untitled: boolean }[];
  /** the sessions the terminal's OpenCode records name right now (snapshot.ts `opencodeRecords`) */
  pending?: readonly string[];
}

/**
 * Only a unique title can identify the current OpenCode session. A busy record can describe a background tab,
 * and switching between resting sessions with the same title produces no record. Chat can still show the last
 * root this pane reported under a plain (#5423) or shared (#3963) title, with a warning and no command target.
 */
export function paneSession(agent: string | null, facts: SessionFacts): AgentSessionInfo | null {
  if (agent !== "opencode") return null;
  const titled = facts.titled ?? [];
  if (titled.length === 1 && (facts.named ?? []).includes(titled[0]!)) return { agent: "opencode", source: "herdr:opencode", kind: "id", value: titled[0]! };
  const roots = facts.roots ?? [];
  const newest = roots.at(-1);
  const pending = facts.pending ?? [];
  if (!newest || pending.length > 1) return null;
  if (titled.length > 1) {
    if (newest.untitled || !titled.includes(newest.id) || (pending.length === 1 && pending[0] !== newest.id)) return null;
    if (roots.some((root) => root.id !== newest.id && titled.includes(root.id))) return null;
  } else if (!newest.untitled) return null;
  return { agent: "opencode", source: OPENCODE_LAST_SEEN_SOURCE, kind: "id", value: newest.id };
}

/**
 * The agent a pane runs: the program's own report first, else the process in front of it on
 * `platform`, its terminal's. Only when the runtime names no program in front, the command the
 * terminal was started with, which names an agent only when it runs one directly (a shell's `-c letta` or `cmd /c letta.cmd`
 * names none) and only while the process it started is still the one in front: a terminal started
 * as `claude` whose pane now runs `codex` names Codex, never Claude. No runtime tells a process's
 * start time (hc names a terminal's own pid and the pid in front, herdr's process rows pids), so
 * the same pid is what proves it. Null for none.
 */
export function paneAgent(facts: PaneFacts, platform: ProgramPlatform): string | null {
  const reported = reportedAgent(facts.reported);
  if (reported) return reported;
  // a foreground the runtime names is the program in front, even as the start's pid (a start that exec()ed a shell)
  if (facts.foreground?.length) return processAgent(facts.foreground, platform);
  const launcher = facts.launcher;
  if (!launcher?.argv.length || !startedInFront(facts.foregroundPid, launcher.pid)) return null;
  return processAgent(launcher.argv, platform);
}

/** Whether the process a terminal started with is the one in front now: one live pid, the only proof a runtime gives. */
function startedInFront(front: number | null | undefined, started: number | null | undefined): boolean {
  return typeof front === "number" && front > 0 && front === started;
}
