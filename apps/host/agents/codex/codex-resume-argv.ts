import { windowsArgv, type ProcessRow } from "../../platform/windows-processes.ts";
import { codexArgsAt, codexConversationMode } from "./codex-executable.ts";
import { UUID } from "./codex-transcript-parser.ts";

const CODEX_SINGLE_VALUE_FLAGS = new Set([
  "-c", "--config", "--enable", "--disable", "--env", "-m", "--model",
  "--local-provider", "-p", "--profile", "-s", "--sandbox", "-C", "--cd", "--add-dir",
  "-a", "--ask-for-approval", "--remote", "--remote-auth-token-env",
]);
const CODEX_MULTI_VALUE_FLAGS = new Set(["-i", "--image"]);
const CODEX_ROOT_BOOL_FLAGS = new Set([
  "--yolo", "--full-auto", "--dangerously-bypass-approvals-and-sandbox",
  "--no-daemon", "--oss", "--search", "--no-alt-screen",
]);
const CODEX_RESUME_ONLY_BOOL_FLAGS = new Set(["--all", "--include-non-interactive"]);
const OTHER_COMMANDS = new Set([
  "review", "login", "logout", "mcp", "mcp-server", "plugin", "remote-control",
  "completion", "update", "doctor", "sandbox", "debug", "queue", "archive", "delete", "unarchive",
  "migrate-rollouts", "migrate-nfs-db", "exec-server", "features", "help", "apply", "a", "cloud",
]);

/** Advance past one known Codex CLI option at `argv[i]`, or null on an unknown/terminator flag. */
function skipCodexOption(argv: readonly string[], i: number, inResume: boolean): number | null {
  const arg = argv[i]!;
  if (arg === "--" || (inResume && (arg === "--last" || arg === "-l"))) return null;
  if (CODEX_SINGLE_VALUE_FLAGS.has(arg)) return i + 2;
  if (CODEX_MULTI_VALUE_FLAGS.has(arg)) {
    // clap declares `-i`/`--image` with `num_args = 1..`, consuming all non-flag tokens until the next option.
    let next = i + 1;
    while (next < argv.length && !argv[next]!.startsWith("-")) next++;
    return next === i + 1 ? null : next;
  }
  if (!inResume && arg.length > 2) {
    const short = arg.slice(0, 2);
    if (CODEX_SINGLE_VALUE_FLAGS.has(short) || CODEX_MULTI_VALUE_FLAGS.has(short)) return i + 1;
  }
  const eq = arg.indexOf("=");
  if (eq > 0) {
    const flag = arg.slice(0, eq);
    if (CODEX_SINGLE_VALUE_FLAGS.has(flag) || CODEX_MULTI_VALUE_FLAGS.has(flag)) return i + 1;
    return null;
  }
  if (CODEX_ROOT_BOOL_FLAGS.has(arg) || (inResume && CODEX_RESUME_ONLY_BOOL_FLAGS.has(arg))) return i + 1;
  return null;
}

/** A root prompt can precede a command, but "exec" after resume can itself be the prompt. */
export function localCodexCommand(argv: readonly string[] | undefined): "interactive" | "app-server" | "exec" | null {
  if (!argv || codexConversationMode(argv) !== "local") return null;
  for (let i = codexArgsAt(argv)!; i < argv.length;) {
    const arg = argv[i]!;
    if (arg === "--" || arg === "resume" || arg === "fork" || arg === "agents") return "interactive";
    if (arg === "exec" || arg === "e") return "exec";
    if (arg === "app-server") return "app-server";
    if (OTHER_COMMANDS.has(arg)) return null;
    if (!arg.startsWith("-") || ["--strict-config", "--approve-for-me", "--dangerously-bypass-hook-trust", "--worktree"].includes(arg)) {
      i++;
      continue;
    }
    const next = skipCodexOption(argv, i, false);
    if (next === null || next > argv.length) return null;
    i = next;
  }
  return "interactive";
}

/** A Windows executable path alone cannot distinguish a TUI from a remote client or batch run. */
export function windowsCodexCommand(row: ProcessRow) {
  const argv = windowsArgv(row.commandLine ?? "");
  if (!argv[0]) return null;
  if (row.path) argv[0] = row.path;
  return localCodexCommand(argv);
}

/** A profile, remote server or explicit TUI override can select a different footer. */
export function usesLocalCodexStatusLine(args: readonly string[]): boolean {
  if (localCodexCommand(["codex", ...args]) !== "interactive") return false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") break;
    if (arg.startsWith("-p") || /^(?:--cloud|--profile)(?:=|$)/.test(arg)) return false;
    const option = arg === "-c" || arg === "--config" ? args[++i] : /^(?:-c=?|--config=)(.+)$/.exec(arg)?.[1];
    if (option && /^\s*tui\s*(?:=|\.\s*status_line(?:_provider)?\b)/.test(option)) return false;
  }
  return true;
}

export function resumedThread(argvs: readonly (readonly string[])[]): string | null {
  for (const argv of argvs) {
    const start = codexArgsAt(argv);
    if (start === null) continue;
    let at = -1;
    for (let j = start; j < argv.length; ) {
      const arg = argv[j]!;
      if (arg === "resume") { at = j; break; }
      if (arg === "--" || arg === "exec") break;
      if (CODEX_SINGLE_VALUE_FLAGS.has(arg)) { j += 2; continue; }
      if (CODEX_MULTI_VALUE_FLAGS.has(arg)) {
        let next = j + 1;
        while (next < argv.length && !argv[next]!.startsWith("-")) next++;
        if (next === j + 1) break;
        j = next;
        continue;
      }
      j++;
    }
    if (at < 0) continue;
    // Options may precede the id (`codex resume -s danger-full-access <id>`). Parse option arities
    // strictly so a UUID passed as a flag value or prompt after a named session is never taken as the id.
    for (let i = at + 1; i < argv.length; ) {
      const arg = argv[i]!;
      if (arg.startsWith("-")) {
        const next = skipCodexOption(argv, i, true);
        if (next === null) break;
        i = next;
        continue;
      }
      if (UUID.test(arg)) return arg;
      break;
    }
  }
  return null;
}
