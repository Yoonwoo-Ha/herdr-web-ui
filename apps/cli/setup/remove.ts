import { existsSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { removeCommand } from "./command.ts";
import { appMark, commandEnv, type Env, installedIn, type Places, runtimeMark, serverIn } from "./places.ts";
import { launcherFile, noStartAtSignIn, systemFor } from "./service.ts";

/** What stands in Ovis's folder besides somebody's own things, which are elsewhere (places.ts). */
const PUT_THERE = ["bin", "releases", "cmd", ".verified.json", ".install.lock"];

/**
 * Takes Ovis off this PC again, where the app has put it here: stops it, ends its sign-in start and deletes its programs.
 * Settings, account and paired devices stay, as herdr-core does with whatever runs in its terminals. False where
 * somebody installed it themselves: that one is not the app's to take off.
 */
export function takeOff(places: Places, env: Env = process.env, system = systemFor(places, env)): boolean {
  const installed = installedIn(places);
  if (!installed?.byApp) return false;
  const stopped = Bun.spawnSync([serverIn(places), "plugin", "stop"], { cwd: places.home, env: { ...env, ...commandEnv(places, installed.onCore) }, stdin: "ignore", stdout: "ignore", stderr: "pipe", windowsHide: true, timeout: 60_000 });
  // one that runs on would be left with nothing to run from
  if (stopped.exitCode !== 0) throw new Error(stopped.stderr.toString().trim() || "Ovis could not be stopped");
  noStartAtSignIn(places, env, system);
  removeCommand(places, env, system);
  for (const name of PUT_THERE) rmSync(join(places.ovis, name), { recursive: true, force: true });
  for (const file of [runtimeMark(places), appMark(places), launcherFile(places)]) rmSync(file, { force: true });
  if (existsSync(places.ovis) && readdirSync(places.ovis).length === 0) rmdirSync(places.ovis);
  return true;
}
