import { codexArgsAt } from "./codex-executable.ts";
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
const NON_CHAT_COMMANDS = new Set([
  "exec", "e", "review", "login", "logout", "mcp", "mcp-server", "plugin", "app-server", "remote-control",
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
  const eq = arg.indexOf("=");
  if (eq > 0) {
    const flag = arg.slice(0, eq);
    if (CODEX_SINGLE_VALUE_FLAGS.has(flag) || CODEX_MULTI_VALUE_FLAGS.has(flag)) return i + 1;
    return null;
  }
  if (CODEX_ROOT_BOOL_FLAGS.has(arg) || (inResume && CODEX_RESUME_ONLY_BOOL_FLAGS.has(arg))) return i + 1;
  return null;
}

/** Only the first positional argument can name a subcommand. A resume prompt can itself be "review". */
export function interactiveCodexArgs(args: readonly string[]): boolean {
  for (let i = 0; i < args.length;) {
    const arg = args[i]!;
    if (arg === "--") return true;
    if (!arg.startsWith("-")) return !NON_CHAT_COMMANDS.has(arg);
    if (["--strict-config", "--approve-for-me", "--dangerously-bypass-hook-trust", "--worktree"].includes(arg)) {
      i++;
      continue;
    }
    const next = skipCodexOption(args, i, false);
    if (next === null || next > args.length) return false;
    i = next;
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
