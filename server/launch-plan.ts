/**
 * `launch-plan`: what the Rust launcher (crates/ovis-launcher) runs, decided by the server's own code and
 * printed as one JSON line, after which this process exits. It does what server/supervisor.ts does before
 * its first start: refuses a machine profile's folder, moves the legacy state folder, and picks the
 * release to run (the updater's own rule: current.json for this checkout's commit, else the checkout).
 *
 * A compiled server install.sh installed (server/binary-updates.ts) is planned from its install's link, `<home>/bin`:
 * its update state stays the same from one release to the next, and the plan names its folders (`binary`) so the
 * launcher runs each release's own binary and points the link at an update once it answers.
 *
 * `launch-plan restore-runtime <id>`: puts back the runtime from before the switch `id` (exit 0), or exits 1
 * when that switch is not the saved one; the launcher asks it when the server failed to start on the choice.
 */
import "./adopt-legacy-env.ts";
import { mkdirSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { DEFAULT_PORT } from "../shared/protocol.ts";
import { installedHome } from "./binary-updates.ts";
import { stampedRevision } from "./build-version.ts";
import { COMPILED, ENTRIES, ROOT } from "./entries.ts";
import { restoreRuntime } from "./herdr-core/runtime-file.ts";
import { herdrSocketPath } from "./herdr/client.ts";
import { profileFolderRefusal } from "./profile-marker.ts";
import { defaultStateDir, moveLegacyStateDir, updateStateDir } from "./update-state.ts";
import { installedBinaryAt, pluginBinaryOf, Updater } from "./updater.ts";

type Env = Record<string, string | undefined>;

export interface LaunchPlan {
  lock: string;
  state_dir: string;
  probe: string;
  herdr: string;
  argv: string[];
  env: Record<string, string>;
  release: { directory: string; revision: string };
  source: { directory: string; revision: string };
  /** an installed binary's link, its releases' folder and its server binary's name (crates/ovis-launcher Binary) */
  binary?: { link: string; releases: string; name: string };
}

/** The server this plan is for: the compiled binary or a checkout, where it runs from, and what runs it. */
export interface PlannedServer { compiled: boolean; root: string; execPath: string }

export function probeHost(host: string): string {
  return host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "[::1]" : host.includes(":") ? `[${host}]` : host;
}

export async function launchPlan(env: Env = process.env, platform: NodeJS.Platform = process.platform,
  server: PlannedServer = { compiled: COMPILED, root: ROOT, execPath: process.execPath }): Promise<LaunchPlan | string> {
  // Windows' installed folder is the release itself: there is no link to plan from (nor to point)
  const home = server.compiled && platform !== "win32" ? installedHome(server.root) : null;
  const root = resolve(env["OVIS_SOURCE_ROOT"] || (home !== null ? join(home, "bin") : server.root));
  const port = Number(env["PORT"] || DEFAULT_PORT);
  const supervisor = { root, port, directory: server.root };
  const marked = profileFolderRefusal(resolve(defaultStateDir(env, supervisor)));
  if (marked !== null) return marked;
  moveLegacyStateDir(env, supervisor);
  const appStateDir = resolve(defaultStateDir(env, supervisor));
  const stateDir = updateStateDir(root, port, appStateDir);
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const pluginRoot = env["HERDR_PLUGIN_ROOT"];
  const updater = new Updater({ root, stateDir, autoUpdate: false, publish() {},
    pluginCheckout: pluginRoot !== undefined && resolve(pluginRoot) === root,
    pluginBinary: pluginBinaryOf(env["OVIS_PLUGIN_CHECKOUT"], server.compiled),
    installedBinary: installedBinaryAt(root, server.compiled),
    activate: () => Promise.reject(new Error("a launch plan installs nothing")),
  });
  const active = await updater.initialize();
  // an installed binary runs the release it is, told the commit its client was built from (OVIS_REVISION), as an update is
  const running = home !== null ? realpathSync(server.root) : null;
  const release = running !== null ? { directory: running, revision: stampedRevision(running) ?? "" }
    : { directory: active?.directory ?? root, revision: active?.revision ?? "" };
  // a launcher that took over from an older checkout's TypeScript launcher (scripts/plugin.ts launcherHandover) runs
  // only the release it came with: any other one here would be that checkout, whose server never speaks to a launcher.
  // Refused, the launcher stops before Ovis answers, and the TypeScript launcher runs Ovis as before.
  const pinned = env["OVIS_LAUNCHER_RELEASE"];
  const real = (path: string): string => { try { return realpathSync(path); } catch { return resolve(path); } };
  if (pinned !== undefined && real(release.directory) !== real(pinned)) {
    return `This launcher runs only the release it took over with (${pinned}); this checkout's plan names ${release.directory}.`;
  }
  const socketPath = resolve(env["HERDR_SOCKET"] || herdrSocketPath());
  return {
    lock: join(stateDir, "launcher.lock"),
    state_dir: stateDir,
    probe: `${probeHost(env["HOST"] ?? "127.0.0.1")}:${port}`,
    herdr: platform === "win32" && !socketPath.startsWith("\\\\.\\pipe\\") ? `\\\\.\\pipe\\${socketPath}` : socketPath,
    argv: server.compiled ? [server.execPath, "serve"] : [server.execPath, ENTRIES.serve],
    env: { OVIS_MANAGED: "1", OVIS_RUNTIME_SWITCH: "1", OVIS_LAUNCHER: "1", OVIS_STATE_DIR: appStateDir, OVIS_SOURCE_ROOT: root, HERDR_SOCKET: socketPath },
    release,
    // the launcher falls back to `source` when the release fails: for a pinned one that is the release again, never the checkout
    source: pinned !== undefined || running !== null ? release : { directory: root, revision: active?.source_revision ?? "" },
    ...(home !== null ? { binary: { link: join(home, "bin"), releases: join(home, "releases"), name: basename(server.execPath) } } : {}),
  };
}

export async function runLaunchPlan(argv = process.argv.slice(2), env: Env = process.env): Promise<never> {
  if (argv[0] === "restore-runtime") {
    const root = resolve(env["OVIS_SOURCE_ROOT"] || ROOT);
    const port = Number(env["PORT"] || DEFAULT_PORT);
    const appStateDir = resolve(defaultStateDir(env, { root, port, directory: ROOT }));
    process.exit(argv[1] && restoreRuntime(appStateDir, port, argv[1]) ? 0 : 1);
  }
  const plan = await launchPlan(env);
  if (typeof plan === "string") {
    console.error(plan);
    process.exit(1);
  }
  console.log(JSON.stringify(plan));
  process.exit(0);
}

if (import.meta.main) await runLaunchPlan();
