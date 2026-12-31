/** What Hermes' own installer starts is code on the command line of Python, which ends at Hermes' entry. After an update the same process goes on with that code, or with the script of an older install, inside other code. */
const ENTRY = /(?:^|\n)from hermes_cli\.main import main\n.*\nsys\.exit\(main\(\)\)\n?(?:["']\))?$/, SCRIPT = /runpy\.run_path\((["'])(?:.*\/)?hermes\1, run_name='__main__'\)$/;
/** With these its launcher runs something else, and ends. */
const OTHER = /^--(?:run-module|print-runtime-command)$/, OTHERS = /sys\.argv = \[(?:"[^"]*"|'[^']*'), ["']--(?:run-module|print-runtime-command)["']/;

export function isIt([program = "", ...rest]: readonly string[]): boolean {
  const at = /(?:^|[\\/])python[\d.]*$/i.test(program) ? rest.indexOf("-c") : -1, code = rest[at + 1]?.replaceAll("\\n", "\n") ?? "";
  return at >= 0 && !OTHER.test(rest[at + 2] ?? "") && !OTHERS.test(code) && (ENTRY.test(code) || SCRIPT.test(code));
}
