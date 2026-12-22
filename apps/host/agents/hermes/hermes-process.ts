import { isHermesInstalledLauncher } from "../../../../packages/hc/agent-identity.ts";

const LITERAL = String.raw`'(?:[^'\\\n]|\\[nt'"\\])*'|"(?:[^"\\\n]|\\[nt'"\\])*"`;
const RELAUNCHED_RE = new RegExp(String.raw`^import sys, runpy; sys\.path\.insert\(0, (?:${LITERAL})\); sys\.argv = \[((?:${LITERAL})(?:, (?:${LITERAL}))*)\]; exec\((${LITERAL})\)$`, "u");
const unquoted = (literal: string): string => literal.slice(1, -1).replace(/\\(.)/gu, (_, char: string) => ({ n: "\n", t: "\t" })[char] ?? char);

/**
 * The installer's launcher as Hermes runs it again in the same process when its Python environment was replaced, at the
 * first start after an update (hermes_cli/venv_sync.py `relaunch_command`): the launcher's own code, quoted whole.
 */
function isHermesRelaunched([program, isolate, again, inline, code]: readonly string[]): boolean {
  const [, words, source] = (isolate === "-I" && again === "-I" && inline === "-c" && RELAUNCHED_RE.exec(code ?? "")) || [];
  if (!program || !words || !source) return false;
  const argv = [...words.matchAll(new RegExp(LITERAL, "gu"))].map(([literal]) => unquoted(literal));
  return isHermesInstalledLauncher([program, "-I", "-c", unquoted(source), ...argv.slice(1)]);
}

/**
 * The foreground process is Hermes itself: its own executable, Python running its entry script,
 * or the installer's inline CLI launcher. Other Python code must not take an approval's keys
 * even when its arguments contain a path named Hermes.
 */
export function isHermesForeground(entry: { name?: string | null; argv0?: string | null; argv?: readonly string[] | null }): boolean {
  const named = (value: string) => {
    const lower = value.toLowerCase();
    return lower === "hermes" || lower === "hermes.exe" || lower.endsWith("/hermes") || lower.endsWith("\\hermes.exe");
  };
  const argv = entry.argv ?? [];
  if (isHermesInstalledLauncher(argv) || isHermesRelaunched(argv)) return true;
  const first = argv[0] ?? entry.argv0 ?? entry.name ?? "";
  if (named(first)) return true;
  const interpreter = (first.split(/[\\/]/).pop() ?? "").toLowerCase();
  if (!/^python[\d.]*(?:\.exe)?$/u.test(interpreter)) return false;
  // Python's own options before the script, read as Python reads them, combined flags included (-uX opt): -c and -m
  // run something else, -X/-W/-Q take a value (the rest of the argument, or the next one), and a long option this
  // does not know may take one too, so it is no Hermes
  for (let at = 1; at < argv.length; at += 1) {
    const arg = argv[at]!;
    if (arg === "--") return named(argv[at + 1] ?? "");
    if (arg.startsWith("--")) return false;
    if (!arg.startsWith("-") || arg === "-") return named(arg);
    for (let flag = 1; flag < arg.length; flag += 1) {
      const option = arg[flag]!;
      if (option === "c" || option === "m") return false;
      if (option === "X" || option === "W" || option === "Q") {
        if (flag === arg.length - 1) at += 1;
        break;
      }
    }
  }
  return false;
}
