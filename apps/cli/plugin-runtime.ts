import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { updateStateDir } from "../host/platform/update-state.ts";

export const COMMAND_ALIASES: Readonly<Record<string, "link">> = { add: "link", login: "link" };

/** The plugin checkout survives updates; pane entrypoints must follow its active release. */
export function activePluginScript(root: string, port: number, stateDir: string): string {
  const own = join(resolve(root), "scripts", "plugin.ts");
  try {
    const updates = updateStateDir(root, port, stateDir);
    const saved = JSON.parse(readFileSync(join(updates, "current.json"), "utf8"));
    const revision = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, windowsHide: true, encoding: "utf8", timeout: process.platform === "win32" ? 15_000 : 3000 });
    if (revision.status !== 0 || saved.source_revision !== revision.stdout.trim() || typeof saved.directory !== "string") return own;
    const directory = realpathSync(saved.directory);
    if (dirname(directory) !== realpathSync(updates) || !basename(directory).startsWith("release-")) return own;
    const file = join(directory, "scripts", "plugin.ts");
    return existsSync(file) && realpathSync(file).startsWith(directory + sep) ? file : own;
  } catch { return own; }
}

/**
 * The source checkout whose start runs the release at `root`, when `root` is one Settings → Updates installed: started
 * from the release itself (a launcher pointed at the release that runs), that release takes its own folder for the
 * checkout, and its updater refuses to update it. The release is the updater's clone of the checkout, so its first
 * reflog entry names that checkout (`clone: from <checkout>`), which counts only while it still runs this very release.
 */
export function releaseCheckout(root: string, port: number, stateDir: string): string | null {
  try {
    const first = readFileSync(join(root, ".git", "logs", "HEAD"), "utf8").split("\n", 1)[0]!;
    const checkout = /\tclone: from (.+)$/.exec(first)?.[1];
    if (checkout === undefined || !isAbsolute(checkout)) return null;
    const active = activePluginScript(checkout, port, stateDir);
    return active !== join(resolve(checkout), "scripts", "plugin.ts") && realpathSync(active) === realpathSync(join(root, "scripts", "plugin.ts")) ? resolve(checkout) : null;
  } catch { return null; }
}
