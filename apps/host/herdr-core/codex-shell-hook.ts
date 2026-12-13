import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { projectSafeCommand } from "../platform/entries.ts";
import { quote } from "../platform/shell-quote.ts";

/** Only this host recognizes launches from the hooks it handed its local terminals. */
export const CODEX_SHELL_HOST = randomUUID();

/** Loaded once at the first prompt, after the person's startup files. */
export function codexShellInit(dir: string): string {
  return `if [[ \${OVIS_CODEX_INIT-} == 1 ]]; then unset OVIS_CODEX_INIT; builtin source ${quote(join(dir, "codex.sh"))} || :; fi`;
}

/**
 * Leave aliases and functions alone. The function stays in this interactive shell, so scripts, the launcher
 * and its own Codex invocations still find the real program. Resolve it again on every call in case PATH changed.
 */
export function codexShellHook(): string {
  const helper = projectSafeCommand("codex-shell").map(quote).join(" ");
  return [
    'if [[ -n "${BASH_VERSION-}" ]]; then',
    '  [[ $(builtin type -t codex) == file ]] || return 0',
    'elif [[ -n "${ZSH_VERSION-}" ]]; then',
    '  [[ $(builtin whence -w codex) == "codex: command" ]] || return 0',
    "else return 0",
    "fi",
    "function codex {",
    "  local __ovis_bin __ovis_launch",
    '  if [[ $- == *i* && -t 0 && -t 1 && -t 2 && ( $# == 0 || ${1-} == -* ) && ${1-} != --remote* ]]; then',
    '    if [[ -n "${BASH_VERSION-}" ]]; then __ovis_bin=$(builtin type -P codex); else __ovis_bin=$(builtin whence -p codex); fi',
    `    if __ovis_launch=$(OVIS_CODEX_HOST=${CODEX_SHELL_HOST} BUN_OPTIONS= ${helper} "$__ovis_bin" "$@" 2>/dev/null) && [[ -x "$__ovis_launch" ]]; then`,
    '      "$__ovis_launch"',
    "      return $?",
    "    fi",
    "  fi",
    '  command codex "$@"',
    "}",
    'if [[ -n "${BASH_VERSION-}" ]]; then export -n -f codex; fi',
    "",
  ].join("\n");
}
