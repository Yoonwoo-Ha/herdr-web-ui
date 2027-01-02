/**
 * What an agent that somebody types in a terminal of Ovis may do without asking: as much as one that Ovis starts, once they
 * turned that on for every agent (the shared setting `skipPermissionsInTerminals`). Ovis starts an agent with the flags of its
 * saved permission, and gives a typed one the same, by a function of its name in that shell (withShellHook). No settings file
 * of an agent is written, no terminal outside Ovis knows of it, and a script runs the program itself.
 *
 * The flags are read at each call, so turning it off holds at once in every open terminal. Turning it on reaches those that are
 * opened from then on: an open one has no function. pi has no flag, and leaves its questions out by itself (approvals/pi.ts).
 */
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { AGENT_PERMISSIONS, CLAUDE_ULTRACODE_SETTINGS, launchModeArgs, type SavedLaunchModes } from "../../../packages/protocol/launch-rules.ts";
import { PLAIN_OPTIONS } from "../../../packages/protocol/plain-options.ts";
import { writePrivateBytes } from "../platform/private-state.ts";
import { quote } from "../platform/shell-quote.ts";

/** Each is typed by the name that Ovis knows it by. */
const TYPED = ["claude", "codex", ...Object.keys(AGENT_PERMISSIONS)];
/**
 * Whether nothing on the command line can be a choice of what the agent may do: the rule of withSavedLaunchMode, in the shell.
 * Any option that is not known to be about something else counts as one, and the agent starts as it was written.
 */
const OPEN = [
  "__ovis_open() {",
  "  local __ovis_name=$1 __ovis_valued= __ovis_bare= __ovis_word __ovis_option __ovis_value; shift",
  "  case $__ovis_name in",
  ...Object.entries(PLAIN_OPTIONS).map(([kind, { valued, bare }]) => `    ${kind}) __ovis_valued=${quote(` ${[...valued].join(" ")} `)}; __ovis_bare=${quote(` ${[...bare].join(" ")} `)} ;;`),
  "    *) [[ $# == 0 ]]; return ;;",
  "  esac",
  "  while [[ $# != 0 ]]; do",
  "    __ovis_word=$1; shift",
  "    if [[ $__ovis_word == -- ]]; then",
  "      [[ $__ovis_name == claude || $__ovis_name == codex ]] && return 0",
  '      for __ovis_word in "$@"; do [[ $__ovis_word == -* ]] && return 1; done',
  "      return 0",
  "    fi",
  "    [[ $__ovis_word == -* ]] || continue",
  "    __ovis_option=${__ovis_word%%=*}",
  "    [[ $__ovis_option == *[[:space:]]* ]] && return 1",
  "    [[ $__ovis_name == agy && $__ovis_option == -[a-z][a-z]* ]] && __ovis_option=-$__ovis_option",
  '    [[ $__ovis_bare == *" $__ovis_option "* ]] && continue',
  '    [[ $__ovis_valued == *" $__ovis_option "* ]] || return 1',
  "    if [[ $__ovis_word == *=* ]]; then __ovis_value=${__ovis_word#*=}",
  "    elif [[ $# == 0 || ( $1 == -* && $__ovis_name != claude ) ]]; then return 1",
  "    else __ovis_value=$1; shift; fi",
  "    case $__ovis_name:$__ovis_option in",
  `      *:--settings) [[ $__ovis_value == ${quote(CLAUDE_ULTRACODE_SETTINGS)} ]] || return 1 ;;`,
  "      codex:-c|*:--config) case $__ovis_value in model=*|model_reasoning_effort=*) ;; *) return 1 ;; esac ;;",
  "    esac",
  "  done",
  "}",
];

const script = (dir: string): string => join(dir, "agents.sh"), flagsOf = (dir: string): string => join(dir, "agents");
export const hasTypedAgents = (dir: string): boolean => existsSync(script(dir));
/** Loaded once at the first prompt, after the person's startup files. */
export const typedAgentsInit = (dir: string): string => `if [[ \${OVIS_AGENTS_INIT-} == 1 ]]; then unset OVIS_AGENTS_INIT; [[ -r ${quote(script(dir))} ]] && builtin source ${quote(script(dir))} || :; fi`;

/**
 * For bash (also macOS's 3.2) and zsh. An alias or a function of the person's own stays as it is. Only an agent's own screen gets
 * the flags: a command of it, as `codex login`, may not take them, so a first word goes with them only as a prompt, which has a space.
 */
export function typedAgentsHook(dir: string): string {
  return [
    ...OPEN,
    "__ovis_agent() {",
    "  local __ovis_name=$1 __ovis_word; shift",
    "  local -a __ovis_flags; __ovis_flags=()",
    `  if [[ $- == *i* && -t 0 && -t 1 && ( $# == 0 || \${1-} == -* || \${1-} == *[[:space:]]* ) && -r ${quote(flagsOf(dir))}/$__ovis_name ]] && __ovis_open "$__ovis_name" "$@"; then`,
    `    while IFS= read -r __ovis_word; do __ovis_flags+=("$__ovis_word"); done < ${quote(flagsOf(dir))}/"$__ovis_name"`,
    "  fi",
    "  if [[ $__ovis_name == codex && -n ${__ovis_codex_kept-} ]]; then",
    '    __ovis_codex_shell ${__ovis_flags[@]+"${__ovis_flags[@]}"} "$@"; return $?',
    "  fi",
    '  command "$__ovis_name" ${__ovis_flags[@]+"${__ovis_flags[@]}"} "$@"',
    "}",
    "__ovis_typed() {",
    '  if [[ -n "${BASH_VERSION-}" ]]; then [[ $(builtin type -t "$1") == file ]]; else [[ $(builtin whence -w "$1") == "$1: command" ]]; fi',
    "}",
    // Ovis's own function for codex (codex-shell-hook.ts) stays behind this one; one of the person's is none of ours
    "unset __ovis_codex_kept",
    '__ovis_each=$(builtin typeset -f codex 2>/dev/null)',
    'if [[ $__ovis_each == "codex ()"*__ovis_launch* ]]; then builtin eval "__ovis_codex_shell${__ovis_each#codex}"; __ovis_codex_kept=1; unset -f codex; fi',
    // by eval, as an alias of that name would be put in the place of a name that is written here
    `for __ovis_each in ${TYPED.join(" ")}; do __ovis_typed "$__ovis_each" && builtin eval "function $__ovis_each { __ovis_agent $__ovis_each \\"\\$@\\"; }"; done`,
    "unset __ovis_each; unset -f __ovis_typed",
    "",
  ].join("\n");
}

/** Writes down what the terminals are to do by now, or takes it away. Taking away comes first: nothing is left that lets an agent go on unasked. */
export function keepTypedAgents(dir: string, saved: SavedLaunchModes & { readonly skipPermissionsInTerminals?: unknown }): void {
  if (process.platform === "win32") return;
  rmSync(flagsOf(dir), { recursive: true, force: true });
  if (saved.skipPermissionsInTerminals !== true) { rmSync(script(dir), { force: true }); return; }
  mkdirSync(flagsOf(dir), { recursive: true, mode: 0o700 });
  for (const kind of TYPED) {
    const flags = launchModeArgs(kind, saved);
    if (flags.length > 0) writePrivateBytes(join(flagsOf(dir), kind), Buffer.from(`${flags.join("\n")}\n`));
  }
  writePrivateBytes(script(dir), Buffer.from(typedAgentsHook(dir)));
}

const AGAIN_MS = 30_000;
/**
 * Follows the settings. A change that did not get to the terminals fails its save, so nobody is told that agents ask again
 * while they do not, and is tried again until it does; a save of something else does not fail for it.
 */
export function typedAgentsKeeper(dir: string, now: () => SavedLaunchModes & { readonly skipPermissionsInTerminals?: unknown }, againMs = AGAIN_MS): () => void {
  let done: string | undefined, tried: string | undefined, again: ReturnType<typeof setTimeout> | undefined;
  const keep = (): void => {
    const { skipPermissionsInTerminals, claudeLaunchMode, codexLaunchMode, agentPermissions } = now(), saved = { skipPermissionsInTerminals, claudeLaunchMode, codexLaunchMode, agentPermissions }, is = JSON.stringify(saved);
    if (is === done) return;
    const isNew = is !== tried;
    tried = is;
    try { keepTypedAgents(dir, saved); done = is; } catch (error) {
      done = undefined;
      if (again === undefined) { again = setTimeout(() => { again = undefined; keep(); }, againMs); again.unref(); }
      if (isNew) throw new Error(`The terminals were not told what agents may do: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  };
  return keep;
}
