/**
 * `launch-plan`: what the Rust launcher (crates/ovis-launcher) runs, decided by the server's own code and
 * printed as one JSON line, after which this process exits. It does what server/supervisor.ts does before
 * its first start: refuses a machine profile's folder, moves the legacy state folder, and picks the
 * release to run (the updater's own rule: current.json for this checkout's commit, else the checkout).
 *
 * `launch-plan restore-runtime <id>`: puts back the runtime from before the switch `id` (exit 0), or exits 1
 * when that switch is not the saved one; the launcher asks it when the server failed to start on the choice.
 */
import "./adopt-legacy-env.ts";
import { mkdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_PORT } from "../shared/protocol.ts";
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
}

export function probeHost(host: string): string {
  return host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "[::1]" : host.includes(":") ? `[${host}]` : host;
}

export async function launchPlan(env: Env = process.env, platform: NodeJS.Platform = process.platform): Promise<LaunchPlan | string> {
  const root = resolve(env["OVIS_SOURCE_ROOT"] || ROOT);
  const port = Number(env["PORT"] || DEFAULT_PORT);
  const supervisor = { root, port, directory: ROOT };
  const marked = profileFolderRefusal(resolve(defaultStateDir(env, supervisor)));
  if (marked !== null) return marked;
  moveLegacyStateDir(env, supervisor);
  const appStateDir = resolve(defaultStateDir(env, supervisor));
  const stateDir = updateStateDir(root, port, appStateDir);
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const pluginRoot = env["HERDR_PLUGIN_ROOT"];
  const updater = new Updater({ root, stateDir, autoUpdate: false, publish() {},
    pluginCheckout: pluginRoot !== undefined && resolve(pluginRoot) === root,
    pluginBinary: pluginBinaryOf(env["OVIS_PLUGIN_CHECKOUT"], COMPILED),
    installedBinary: installedBinaryAt(root, COMPILED),
    activate: () => Promise.reject(new Error("a launch plan installs nothing")),
  });
  const active = await updater.initialize();
  const release = { directory: active?.directory ?? root, revision: active?.revision ?? "" };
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
    argv: COMPILED ? [process.execPath, "serve"] : [process.execPath, ENTRIES.serve],
    env: { OVIS_MANAGED: "1", OVIS_RUNTIME_SWITCH: "1", OVIS_LAUNCHER: "1", OVIS_STATE_DIR: appStateDir, OVIS_SOURCE_ROOT: root, HERDR_SOCKET: socketPath },
    release,
    // the launcher falls back to `source` when the release fails: for a pinned one that is the release again, never the checkout
    source: pinned !== undefined ? release : { directory: root, revision: active?.source_revision ?? "" },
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
