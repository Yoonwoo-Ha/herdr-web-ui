import { psQuote } from "./powershell.ts";

export const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;
/** cmd.exe has no escape for a quote inside quotes, and expands %NAME%. */
export function cmdQuote(word: string): string {
  if (/["%\r\n]/.test(word)) throw new Error("this argument cannot be typed into cmd.exe");
  // a backslash right before the closing quote would escape it for the program's own parser
  return `"${word.replace(/\\+$/, (run) => run + run)}"`;
}

export type PaneShell = "posix" | "powershell" | "cmd";
const POSIX_SHELL = /(?:^|\/)-?(?:sh|bash|dash|zsh|ksh|mksh|ash|fish)$/u;
const POSIX_SHELL_FLAGS = new Set(["-l", "--login", "-i", "--noprofile", "--norc"]);

/** A POSIX-like shell by its own name, a login shell's dash included. */
export const POSIX_SHELL_NAME = /^-?(?:sh|bash|dash|zsh|ksh|mksh|ash|fish|tcsh|csh|nu|elvish|xonsh)$/u;

/** A POSIX shell that was not started to run a command or script. */
export function plainPosixShell(argv: readonly string[]): boolean {
  // `-il` is `-i -l`
  return POSIX_SHELL.test(argv[0] ?? "") && argv.slice(1).every((arg) => POSIX_SHELL_FLAGS.has(arg) || /^-[il]{2}$/.test(arg));
}

export function shellCommandLine(shell: PaneShell, executable: string, args: readonly string[]): string {
  if (shell === "powershell") return ["&", psQuote(executable), ...args.map(psQuote)].join(" ");
  if (shell === "cmd") return [executable, ...args].map(cmdQuote).join(" ");
  return [executable, ...args].map(quote).join(" ");
}

/** What .NET takes for whitespace (Char.IsWhiteSpace): Windows PowerShell 5.1 quotes a native argument that holds any after an even number of `"`. */
const DOTNET_WHITESPACE = /[\t-\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/u;
/**
 * What cmd reads in a line outside its quotes. An agent PowerShell starts through a `.cmd` file alone
 * has its arguments read by cmd again, where `&` would end the agent's line and run the rest as a
 * command.
 */
const CMD_SPECIAL = /[&|<>^%]/;
/**
 * Whether cmd reads `arg`'s `&`, `|`, `<` and `>` as text: both PowerShells put an argument holding a
 * space in one pair of quotes, where cmd does (live-verified, 5.1.26100 and 7.6 to npm's shim), as
 * long as no `"` in any argument of the line toggles cmd's quotes, which runs across arguments
 * (#3092), and no `!` names a variable delayed expansion would put there, one holding a `"` for a
 * shim's `call` to read again. Not with a `%` (cmd expands `%NAME%` inside quotes too) or a `^` (a
 * shim's `call` doubles it).
 */
const cmdQuotedText = (arg: string, args: readonly string[]): boolean =>
  arg.includes(" ") && !/[%^]/.test(arg) && !args.some((other) => /["!]/.test(other));

/**
 * `args` as a PowerShell line must give them for the native program it starts to read them back
 * unchanged. Windows PowerShell 5.1 (`powershell`) passes each as it is, in double quotes when it
 * holds whitespace after an even number of `"` (each one counts, an escaped one too), and drops an
 * empty one: an empty one goes as `""`, a quote as `\"` after its backslashes are doubled, and the
 * backslashes ending one with whitespace are doubled before the quote 5.1 closes it with
 * (live-verified, 5.1.26100 to node.exe). One whose whitespace all follows an odd number of `"`
 * (`"fix the bug"`, `x="a b"`) would go unquoted, split at its spaces: it throws. PowerShell 7 (`pwsh`)
 * escapes them itself from 7.3 and passes them as 5.1 does before that: they go as they are, and
 * one the two would pass differently throws. So does one holding what cmd reads outside its quotes
 * (CMD_SPECIAL) but where it reads it as text (cmdQuotedText): which file the agent's name finds is
 * the pane's PowerShell's to say, not this one's.
 */
export function powershellNativeArgs(program: "powershell" | "pwsh", args: readonly string[]): string[] {
  return args.map((arg) => {
    if (CMD_SPECIAL.test(arg) && !cmdQuotedText(arg, args)) throw new Error("cmd would read this argument again if the agent starts through a .cmd file");
    const spaced = DOTNET_WHITESPACE.test(arg);
    if (program === "pwsh") {
      if (arg === "" || arg.includes('"') || (spaced && arg.endsWith("\\"))) throw new Error("PowerShell 7 may not pass this argument unchanged");
      return arg;
    }
    if (arg === "") return '""';
    const escaped = arg.replace(/(\\*)"/g, (_, run: string) => `${run}${run}\\"`);
    if (!spaced) return escaped;
    const encoded = escaped.replace(/\\+$/, (run) => run + run);
    // a part between its quotes follows as many of them as its index: 5.1 quotes the argument for whitespace in an even one
    if (!encoded.split('"').some((part, index) => index % 2 === 0 && DOTNET_WHITESPACE.test(part))) throw new Error("Windows PowerShell 5.1 would split this argument");
    return encoded;
  });
}
