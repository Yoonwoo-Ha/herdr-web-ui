import { windowsArgv, type ProcessRow } from "../../platform/windows-processes.ts";
import { codexArgsAt } from "../../herdr-core/codex-executable.ts";
import { CODEX_MULTI_VALUE_FLAGS, CODEX_SINGLE_VALUE_FLAGS, localCodexCommand, skipCodexOption } from "../../herdr-core/codex-startup.ts";
import { UUID } from "./codex-transcript-parser.ts";

export function windowsCodexArgv(row: ProcessRow): string[] | null {
  const argv = windowsArgv(row.commandLine ?? "");
  if (!argv[0]) return null;
  if (row.path) argv[0] = row.path;
  return argv;
}

/** A Windows executable path alone cannot distinguish a TUI from a remote client or batch run. */
export function windowsCodexCommand(row: ProcessRow) {
  const argv = windowsCodexArgv(row);
  return argv && localCodexCommand(argv);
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
