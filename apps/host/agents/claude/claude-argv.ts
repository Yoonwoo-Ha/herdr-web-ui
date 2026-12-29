/**
 * How Claude Code reads its own command line, as the store needs it: the root options it takes, the
 * command that resumes a running interactive Claude (claudeResumeArgv), and what a `claude attach`
 * client asked to open (claudeAttachArgs).
 */

import { existsSync } from "node:fs";
import { basename, isAbsolute } from "node:path";

export const isNodeExecutable = (path = "") => /(?:^|[\\/])node(?:\.exe)?$/i.test(path);
export const isClaudeCliScript = (path = "") => /(?:^|[\\/])node_modules[\\/]@anthropic-ai[\\/]claude-code[\\/]cli\.js$/.test(path);

/*
 * Claude Code's root options as 2.1.308 reads them when it looks for a subcommand such as `attach`
 * (its backgroundSessionVerbIndex). An option missing here makes an `attach` behind it no attach, so
 * an option a later Claude adds keeps such a pane on its terminal rather than on a guess (#1645).
 */
/** Root options that take the next argument as their value, whatever it looks like. */
const CLAUDE_VALUE_OPTIONS = new Set([
  "--prefill", "--prefill-b64", "--deep-link-repo", "--deep-link-last-fetch", "--deep-link-cwd-b64",
  "--handle-uri", "--settings", "--managed-settings", "--setting-sources", "--client-data-url",
  "--watch-artifact", "--watch-artifact-no-autoreact", "--team-name", "--agent-id", "--agent-name",
  "--agent-color", "--parent-session-id", "--agent-type", "--model", "--agent", "--routine",
  "--effort", "--fast-mode", "--permission-mode", "--inherit-permission-mode", "--proactivity",
  "--debug-file", "--system-prompt", "--system-prompt-file", "--append-system-prompt",
  "--append-system-prompt-file", "--system-prompt-snapshot", "--append-subagent-system-prompt",
  "--append-subagent-system-prompt-file", "--plan-mode-instructions", "--permission-prompt-tool",
  "--permission-prompts", "--json-schema", "--fallback-model", "--advisor", "--agents", "--name",
  "-n", "--allowedTools", "--allowed-tools", "--disallowedTools", "--disallowed-tools", "--tools",
  "--add-dir", "--mcp-config", "--betas", "--file", "--channels",
  "--dangerously-load-development-channels", "--plugin-dir", "--plugin-dir-no-mcp", "--plugin-url",
  "--remote-control-session-name-prefix", "--exec", "-m", "--sdk-url", "--thinking",
  "--thinking-display", "--max-thinking-tokens", "--max-turns", "--max-budget-usd", "--task-budget",
  "--autocompact", "--rewind-files", "--resume-session-at", "--resume-drops-turn", "--workload",
  "--output-format", "--input-format", "--teammate-mode", "--messaging-socket-path", "--session-id",
  "--environment", "--pool", "--ref", "--on-branch", "--correlation-id", "--forward-home-settings",
  "--project-config-root", "--attach-serve", "--runner-declares",
]);
/** Of those, the ones that also take every argument after it up to the next option. */
const CLAUDE_LIST_OPTIONS = new Set([
  "--allowedTools", "--allowed-tools", "--disallowedTools", "--disallowed-tools", "--tools",
  "--add-dir", "--mcp-config", "--betas", "--file", "--channels",
  "--dangerously-load-development-channels",
]);
/** Root options that take the next argument only when it is no option. */
const CLAUDE_OPTIONAL_VALUE_OPTIONS = new Set([
  "-d", "--debug", "-r", "--resume", "--from-pr", "-w", "--worktree", "--teleport", "--cloud",
  "--remote", "--project", "--remote-control", "--rc", "--prompt-suggestions",
]);
/** The flags that may stand before a subcommand. */
const CLAUDE_FLAGS = new Set([
  "-d2e", "--debug-to-stderr", "--verbose", "-p", "--print", "--bare", "--safe-mode", "--init",
  "--init-only", "--maintenance", "--include-hook-events", "--include-partial-messages",
  "--forward-subagent-text", "--session-mirror", "--await-claim", "--await-initialize",
  "--dangerously-skip-permissions", "--allow-dangerously-skip-permissions",
  "--replay-user-messages", "--host-auth-is-org-sign-in", "--enable-auth-status", "--restricted",
  "--allow-other-models", "--exclude-dynamic-system-prompt-sections",
  "--include-unsupported-models", "-c", "--continue", "--fork-session", "--deep-link-origin",
  "--no-session-persistence", "--reply-on-resume", "--ide", "--desktop", "--strict-mcp-config",
  "--disable-slash-commands", "--chrome", "--no-chrome", "--tmux", "--enable-auto-mode", "--bg",
  "--background", "--brief", "--ax-screen-reader", "--plan-mode-required", "--hard-fail",
]);
/** Value options that may not stand before a subcommand. */
const CLAUDE_NOT_BEFORE_VERB = new Set(["--exec", "-m", "--handle-uri"]);
/** Options that make the command no subcommand at all: print, background, routine, help, version. */
const CLAUDE_NOT_WITH_VERB = new Set(["-p", "--print", "--bg", "--background", "--routine", "-h", "--help", "-v", "-V", "--version"]);

export const JOB_ID = /^[0-9a-f]{8}$/;

const optionLike = (arg: string): boolean => arg.length > 1 && arg.startsWith("-");

/**
 * Whether every argument from `at` on is a debug option, or `--setting-sources` with its value: Claude
 * reads those wherever they stand, and still reads the argument before them as a job's name (#1876).
 * Any other argument there keeps the pane on its terminal, a debug value apart from `-d`/`--debug` too:
 * Claude (2.1.311) takes it for an extra argument and then looks no name up (#2125).
 */
function onlyDebugOptions(args: readonly string[], at: number): boolean {
  for (let index = at; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "-d" || arg === "--debug" || arg === "-d2e" || arg === "--debug-to-stderr" || arg.startsWith("--debug=") || arg.startsWith("--setting-sources=")) continue;
    if (arg === "--setting-sources" && args[index + 1] !== undefined && !optionLike(args[index + 1]!)) { index++; continue; }
    return false;
  }
  return true;
}

function optionEnd(args: readonly string[], at: number): number {
  const option = args[at];
  if (option !== undefined && CLAUDE_OPTIONAL_VALUE_OPTIONS.has(option)) {
    const next = args[at + 1];
    return next !== undefined && !optionLike(next) ? at + 1 : at;
  }
  if (option === undefined || !CLAUDE_VALUE_OPTIONS.has(option)) return at;
  let end = at + 1;
  if (CLAUDE_LIST_OPTIONS.has(option)) while (end + 1 < args.length && !optionLike(args[end + 1]!)) end++;
  return end;
}

function firstOperand(args: readonly string[]): number {
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!;
    if (arg === "--") return at + 1 < args.length ? at + 1 : -1;
    if (!optionLike(arg)) return at;
    at = optionEnd(args, at);
  }
  return -1;
}

/** Options that pick the session, or what its first turn starts with: the resume names the session instead. */
const CLAUDE_SESSION_OPTIONS = new Set([
  "-c", "--continue", "-r", "--resume", "--session-id", "--fork-session", "--resume-session-at", "--resume-drops-turn",
  "--from-pr", "--prefill", "--prefill-b64", "--reply-on-resume",
]);
/** Options under which Claude runs no conversation of the terminal's own that `--resume` could open again as it was. */
const CLAUDE_NOT_RESUMED = new Set([
  ...CLAUDE_NOT_WITH_VERB, "--no-session-persistence", "-w", "--worktree", "--teleport", "--cloud", "--remote",
  "--init-only", "--maintenance", "--attach-serve", "--exec", "--sdk-url", "--handle-uri",
]);
const CLAUDE_SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The command that brings a running interactive Claude back on `session`: its program and options as it runs (its model,
 * permission mode, the `--settings` its launch gave it), without the ones that picked its session, then `--resume
 * <session>` (https://code.claude.com/docs/en/cli-reference). A prompt after `--` was its first message, sent once. Its
 * program by name where it runs as a file whose path could change (a versioned native build, its "Claude" title), as
 * Ovis starts it. A `--settings` or `--mcp-config` file gone since (one an earlier run of Ovis wrote) goes too: Claude
 * would not start without it. Null for a Claude that runs a subcommand, prints, works in the background or keeps no
 * session, and for arguments read any other way.
 */
export function claudeResumeArgv(argv: readonly string[], session: string, exists: (path: string) => boolean = existsSync): string[] | null {
  const program = argv[0];
  if (program === undefined || !CLAUDE_SESSION_ID.test(session)) return null;
  const script = isNodeExecutable(program) && isClaudeCliScript(argv[1]);
  const named = script ? argv.slice(0, 2) : [program === "claude" || (isAbsolute(program) && basename(program) === "claude") ? program : "claude"];
  const args = argv.slice(script ? 2 : 1);
  const kept: string[] = [];
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!;
    if (arg === "--") break;
    if (!optionLike(arg) || /^-[A-Za-z]{2,}$/.test(arg)) return null;
    const name = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg;
    if (CLAUDE_NOT_RESUMED.has(name) || name === "--routine") return null;
    // a value read as another option: an empty one the process table dropped (hc's argv keeps no empty word)
    if (CLAUDE_VALUE_OPTIONS.has(name) && !arg.includes("=") && optionLike(args[at + 1] ?? "")) return null;
    const end = arg.includes("=") ? at : optionEnd(args, at);
    if (CLAUDE_SESSION_OPTIONS.has(name)) { at = end; continue; }
    let option = args.slice(at, end + 1);
    if (name === "--settings" || name === "--mcp-config") {
      const values = (arg.includes("=") ? [arg.slice(name.length + 1)] : option.slice(1)).filter((value) => !isAbsolute(value) || exists(value));
      option = values.length === 0 ? [] : arg.includes("=") ? option : [name, ...values];
    }
    kept.push(...option);
    at = end;
  }
  return [...named, ...kept, "--resume", session.toLowerCase()];
}

function optionBeforeVerb(option: string): boolean {
  if (CLAUDE_NOT_WITH_VERB.has(option) || option.startsWith("--routine=") || /^-[A-Za-z]{2,}$/.test(option)) return false;
  if (CLAUDE_FLAGS.has(option)) return true;
  const name = option.includes("=") ? option.slice(0, option.indexOf("=")) : option;
  return (CLAUDE_VALUE_OPTIONS.has(name) && !CLAUDE_NOT_BEFORE_VERB.has(name)) || CLAUDE_OPTIONAL_VALUE_OPTIONS.has(name);
}

export type ClaudeAttach = { ref: string; behindOptions: boolean; byName: boolean };

/**
 * What a `claude attach` process asked to open, read from its arguments as Claude reads them (after
 * `node <script>` for an npm install); null for any other Claude. `attach` is the first argument that
 * is neither an option nor an option's value. With root options before it, each must be one Claude
 * allows there and the job must be named by its whole eight-digit id. With none, the argument may be
 * the start of an id, or, when nothing but debug options and `--setting-sources` follow it, part of a
 * job's name (#1645, #1876).
 */
export function claudeAttachArgs(argv: readonly string[] | null | undefined): ClaudeAttach | null {
  const program = argv?.[0];
  if (argv === null || argv === undefined || program === undefined) return null;
  const args = argv.slice(/(?:^|[\\/])(?:node|bun)(?:\.exe)?$/i.test(program) ? 2 : 1);
  const at = firstOperand(args);
  if (at === -1 || args[at] !== "attach") return null;
  const ref = args[at + 1];
  // help, an unknown option or nothing: Claude prints its usage and exits
  if (ref === undefined || ref === "" || ref.startsWith("-")) return null;
  if (at === 0) return { ref, behindOptions: false, byName: onlyDebugOptions(args, 2) };
  if (args[at - 1] === "--" || !JOB_ID.test(ref)) return null;
  for (let index = 0; index < at; index = optionEnd(args, index) + 1) {
    if (!optionBeforeVerb(args[index]!)) return null;
  }
  return { ref, behindOptions: true, byName: false };
}

/**
 * Whether another program feeds this Claude its messages over stdin (`--input-format stream-json`, how the Agent SDK and
 * OmO run it): it draws nothing and reads none of the pane's keys. An argv that cannot be read says no.
 */
export function claudeFedByProgram(argv: readonly string[] | null | undefined): boolean {
  const end = argv?.indexOf("--") ?? -1;
  const options = end < 0 ? argv ?? [] : argv!.slice(0, end);
  return options.some((word, at) => word === "--input-format=stream-json" || (word === "--input-format" && options[at + 1] === "stream-json"));
}

/** Whether this Claude prints one answer and exits (`-p`, `--print`): it draws no input box. An argv that cannot be read says no. */
export function claudePrints(argv: readonly string[] | null | undefined): boolean {
  const args = argv ?? [];
  for (let at = 1; at < args.length && args[at] !== "--"; at++) {
    if (args[at] === "-p" || args[at] === "--print") return true;
    at = optionEnd(args, at);
  }
  return false;
}

/** Whether this is a Claude that somebody types to, by its own name, its version's path, or its package behind node or bun. packages/agents/claude/program.ts says the same for the new screens. */
export function claudeOwnsTerminal(argv: readonly string[]): boolean {
  const [program = "", ...rest] = argv;
  if (claudeFedByProgram(argv) || claudePrints(argv)) return false;
  return /(?:^|[\\/])claude(?:\.exe)?$|[\\/]claude[\\/]versions[\\/][^\\/]+$/i.test(program)
    || (/(?:^|[\\/])(?:node|bun)(?:\.exe)?$/i.test(program) && isClaudeCliScript(rest.find((word) => !word.startsWith("-"))));
}

/**
 * Whether this Claude is an MCP server on its stdin (`claude mcp serve`), read as claudeAttachArgs reads a subcommand.
 * An argv that cannot be read says no.
 */
export function claudeServesMcp(argv: readonly string[] | null | undefined): boolean {
  const args = (argv ?? []).slice(isNodeExecutable(argv?.[0]) ? 2 : 1);
  const at = firstOperand(args);
  return at !== -1 && args[at - 1] !== "--" && args[at] === "mcp" && args[at + 1] === "serve";
}
