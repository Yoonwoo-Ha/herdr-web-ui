import nodePath from "node:path";
import { AGENT_CATALOG, CATALOG_PLATFORMS, type CatalogPlatform } from "../protocol/agent-catalog.ts";
import type { AgentSessionInfo } from "../protocol/runtime-api.ts";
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
  kimi: "Kimi Code",
  muse: "Muse Code",
  qwen: "Qwen Code",
  "prime-agent": "Prime Agent",
  amp: "Amp",
  hermes: "Hermes",
  grok: "Grok",
  agy: "Antigravity",
  devin: "Devin CLI",
  letta: "Letta Code",
  "dsh-tui": "DeepSeek Harness",
};

export const SHELL_AGENT_KINDS = ["omo", "gjc", "gemini", "dsh-tui"] as const;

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

const REPORTED_NAMES: Readonly<Record<string, string>> = { "claude-code": "claude", antigravity: "agy", "kimi-code": "kimi", "gajae-code": "gjc", "muse-code": "muse", "qwen-code": "qwen", "grok-build": "grok" };

/** The interpreters, Python aside (pythonScript), an agent's script runs under when its install is a script (npm's node bin). */
const INTERPRETERS = new Set(["node", "bun"]);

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
function isHermesLauncher(argv: readonly string[]): boolean {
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
 * The script a Python of any version runs, else null: Python's own options before it read as Python reads them,
 * combined flags included (-uX opt). -c and -m run something else, -X/-W/-Q take a value (the rest of the argument, or
 * the next one), and a long option this does not know may take one too, so it names no script.
 */
export function pythonScript(argv: readonly string[]): string | null {
  if (!/^python[\d.]*(?:\.exe)?$/u.test((argv[0]?.split(/[\\/]/u).pop() ?? "").toLowerCase())) return null;
  for (let at = 1; at < argv.length; at += 1) {
    const arg = argv[at]!;
    if (arg === "--") return argv[at + 1] ?? null;
    if (arg.startsWith("--")) return null;
    if (!arg.startsWith("-") || arg === "-") return arg;
    for (let flag = 1; flag < arg.length; flag += 1) {
      const option = arg[flag]!;
      if (option === "c" || option === "m") return null;
      if (option === "X" || option === "W" || option === "Q") {
        if (flag === arg.length - 1) at += 1;
        break;
      }
    }
  }
  return null;
}

/**
 * How Python's `repr` writes a quote, a backslash, or a character it does not print (an ideographic space, a joined
 * emoji's joiner), each in its shortest form. A printed one spelled as an escape (`\x20`) is no text of Hermes's.
 */
const PYTHON_ESCAPE = String.raw`\\(?:[nrt'"\\]|x(?:0[0-8bcef]|1[0-9a-f]|7f|[89][0-9a-f]|a0|ad)|u(?!00)[0-9a-f]{4}|U00(?:0[1-9a-f]|10)[0-9a-f]{4})`;
const PYTHON_LITERAL = String.raw`'(?:[^'\\\n]|${PYTHON_ESCAPE})*'|"(?:[^"\\\n]|${PYTHON_ESCAPE})*"`;
const HERMES_RELAUNCHED = new RegExp(String.raw`^import sys, runpy; sys\.path\.insert\(0, (?:${PYTHON_LITERAL})\); sys\.argv = \[((?:${PYTHON_LITERAL})(?:, (?:${PYTHON_LITERAL}))*)\]; `
  + String.raw`(?:sys\._hermes_relaunched = True; )?(?:exec\((${PYTHON_LITERAL})\)|runpy\.run_path\((${PYTHON_LITERAL}), run_name='__main__'\))$`, "u");
const unquoted = (literal: string): string => literal.slice(1, -1).replace(new RegExp(PYTHON_ESCAPE, "gu"), (escape) =>
  escape.length > 2 ? String.fromCodePoint(parseInt(escape.slice(2), 16)) : ({ n: "\n", r: "\r", t: "\t" })[escape[1]!] ?? escape[1]!);

/** Whether `script` is `started` made absolute as `Path(started).absolute()` does it: no `.` or empty part, `..` kept. */
function isAbsoluteOf(script: string, started: string): boolean {
  const plain = started.split("/").filter((part) => part !== "" && part !== ".").join("/");
  return plain !== "" && (started.startsWith("/") ? script === `/${plain}` : script.startsWith("/") && script.endsWith(`/${plain}`));
}

/**
 * Hermes as it runs itself again in the same process when its Python environment was replaced, at the first start after
 * an update (hermes_cli/venv_sync.py `relaunch_command`; 1.0 sets `_hermes_relaunched` before it goes on): the
 * launcher's own code, quoted whole, or the entry script of an older install, which it writes as it was started and
 * once more as an absolute path.
 */
function isHermesRelaunched([program, ...words]: readonly string[]): boolean {
  if (!program || words[0] !== "-I") return false;
  const launched = words[1] === "-I";
  const [inline, code] = words.slice(launched ? 2 : 1);
  const [, args, source, script] = (inline === "-c" && HERMES_RELAUNCHED.exec(code ?? "")) || [];
  if (!args) return false;
  const argv = [...args.matchAll(new RegExp(PYTHON_LITERAL, "gu"))].map(([literal]) => unquoted(literal));
  if (launched) {
    return source !== undefined && isHermesLauncher([program, "-I", "-c", unquoted(source), ...argv.slice(1)]);
  }
  return script !== undefined && /^python(?:3(?:\.\d+)?)?$/u.test(nodePath.posix.basename(program))
    && /(?:^|\/)hermes$/u.test(unquoted(script)) && isAbsoluteOf(unquoted(script), argv[0]!);
}

/** Hermes's entry script under a Python of any version, as the check before a send and an approval's keys takes it (hermes-process.ts). */
const isHermesScript = (argv: readonly string[], platform: CatalogPlatform): boolean =>
  /^hermes$/u.test(fileName(pythonScript(argv) ?? "", platform, true));

/** Hermes as its POSIX installer's launcher starts it, and as it goes on in that process after an update (#7040). */
export function isHermesInstalledLauncher(argv: readonly string[]): boolean {
  return isHermesLauncher(argv) || isHermesRelaunched(argv);
}

/**
 * The catalog agent a foreground process is: one of its detect binaries run directly, or the
 * extensionless script by that name an interpreter runs (npm's bin, a Python entry point), never
 * any `pi.js` that shares a name. A binary whose name proves nothing on `platform`
 * (`unreliable_on`) names none there. `platform` is the one the pane's terminal runs on, not this server's: a
 * Windows terminal started directly as `letta.cmd` (npm's shim) is Letta, as Windows runs
 * `letta` from that shim, while `letta.cmd` on Linux or macOS is a file named so and names none.
 * Where the platform is not known for sure, a name counts only when every platform it may be
 * reads it alike: a shim names no one there.
 */
export function processAgent(argv: readonly string[], platform: ProgramPlatform): string | null {
  if (isHermesInstalledLauncher(argv)) return "hermes";
  const named = new Set(candidatesOf(platform).map((candidate) => agentOn(argv, candidate)));
  return named.size === 1 ? [...named][0]! : null;
}

function agentOn(argv: readonly string[], platform: CatalogPlatform): string | null {
  const first = fileName(argv[0] ?? "", platform, true);
  if (isHermesScript(argv, platform)) return "hermes";
  const script = first === "python" || first === "python3" ? pythonScript(argv) : INTERPRETERS.has(first) ? scriptOf(argv) : undefined;
  const program = script === undefined ? first : fileName(script ?? "", platform, false);
  if (!program) return null;
  const entry = AGENT_CATALOG.find((candidate) => candidate.detect.binaries.includes(program) && !candidate.detect.unreliable_on?.[platform]);
  return entry?.id ?? null;
}

export { reportedStatus } from "../protocol/agent-status.ts";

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
