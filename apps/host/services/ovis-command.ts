import installer from "../../../install.sh" with { type: "text" };
import { answeredTerminalEnv, interactiveTerminalPath, userTerminalEnv } from "../herdr-core/terminal-env.ts";

type Env = Record<string, string | undefined>;

/** What install.sh writes its `ovis` command with: these alone run, never the rest of it. */
const CONSTANTS = ["BIN_DIR", "LAUNCHER_MARK"], FUNCTIONS = ["say", "release_js", "launcher_text", "find_other_ovis", "write_launcher"];

function cut(name: string, pattern: string): string {
  const found = new RegExp(pattern, "m").exec(installer);
  if (found === null) throw new Error(`install.sh has no ${name}`);
  return found[0];
}

/**
 * Puts install.sh's `ovis` command into ~/.local/bin for an Ovis that herdr installed as its plugin, which no installer
 * gave one. It is the installer's own launcher, written by its own rules: an `ovis` of the person's stays, and says so in
 * the log. Any other Ovis is left alone: the installers write theirs, and a checkout run by hand is one that the launcher
 * does not find. It never throws: a PC without the command moves all the same.
 */
export async function giveOvisCommand(env: Env = process.env, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform === "win32" || !env["HERDR_PLUGIN_ROOT"] || !env["HOME"]) return;
  try {
    const script = [
      "set -eu",
      ...CONSTANTS.map((name) => cut(name, `^${name}=.*$`)),
      ...FUNCTIONS.map((name) => cut(`${name}()`, `^${name}\\(\\) \\{(?:.*\\}$|[\\s\\S]*?^\\}$)`)),
      // Keep either PATH on which a launcher in ~/.local/bin would hide an existing command.
      "find_other_ovis",
      'if [ "$other_ovis_hidden" = 0 ]; then original_path="$interactive_path"; fi',
      "write_launcher",
    ].join("\n");
    // the person's own PATH says whether another `ovis` is there; a service's may hold not even the system's programs
    const login = await userTerminalEnv(env);
    if (answeredTerminalEnv(env) === null) throw new Error("the login shell did not say its PATH, where an ovis of your own may be");
    const interactive = await interactiveTerminalPath(env);
    if (interactive === null) throw new Error("the interactive shell did not say its PATH, where an ovis of your own may be");
    // an answer leaves out a PATH that is this process's own
    const path = login["PATH"] ?? env["PATH"] ?? "";
    const run = Bun.spawn(["/bin/sh", "-c", script], {
      env: { HOME: env["HOME"], PATH: `${env["PATH"] ?? ""}:/usr/bin:/bin`, original_path: path, interactive_path: interactive },
      cwd: "/", stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 10_000,
    });
    const [said, failed, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
    if (said.trim() !== "") console.log(said.trim());
    if (code !== 0) throw new Error(failed.trim() || `sh ended with ${code}`);
  } catch (error) {
    console.error(`The ovis command was not installed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
