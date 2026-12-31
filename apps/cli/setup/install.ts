/**
 * Sets Ovis up on this PC from the release a desktop app carries, as install.sh and install.ps1 do from GitHub's: the
 * same places, settings and sign-in start (places.ts, service.ts), on herdr-core. So an Ovis that came with the app is no
 * other than one from a terminal: the `ovis` command, Settings and an installer that is run later all find it.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { installServer } from "../../../scripts/server-install.ts";
import { carriedRelease } from "./carried.ts";
import { writeCommand } from "./command.ts";
import { coreFor } from "./core.ts";
import { type Former, leftoverServer, markTaken } from "./former.ts";
import { appMark, commandEnv, compareReleases, type Env, type Installed, installedIn, type Places, readStatus, runtimeMark, serverIn } from "./places.ts";
import { type Run, startAtSignIn, startOnWindows, systemFor } from "./service.ts";
import { saveSettings } from "./settings.ts";
import type { Step } from "./steps.ts";

export interface SetUp {
  readonly places: Places;
  /** as a terminal would have it, so without what an app adds for itself; its PATH is what programs in the terminals find */
  readonly env: Env;
  /** the folder of the app with `release/` and `hc/` */
  readonly carried: string;
  readonly version: string;
  /** what a former app left, whose state is that of this PC's Ovis from now on */
  readonly takes?: Former | undefined;
  /** Whether it sends anonymous usage counts, where somebody was asked. */
  readonly counts?: boolean | undefined;
  /** a build of our own is signed by a key of its own */
  readonly publicKey?: string | undefined;
  readonly begins?: (step: Step) => void;
  /** what starts Ovis at sign-in, where that is not this system's own */
  readonly system?: Run;
}
export interface SetUpDone { readonly url: string; readonly version: string; /** Why it does not start at the next sign-in. */ readonly signIn: string | null }

const STARTS_MS = 60_000;

/** One of its commands, as its service gives them. What it says goes to whoever has to find out why it did not start. */
function command({ places, env }: Pick<SetUp, "places" | "env">, name: "start" | "stop" | "status", onCore = true): { ok: boolean; out: string } {
  const done = Bun.spawnSync([serverIn(places), "plugin", name], { cwd: places.home, env: { ...env, ...commandEnv(places, onCore) }, stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: STARTS_MS });
  return { ok: done.exitCode === 0, out: `${done.stdout.toString()}${done.stderr.toString()}`.trim() };
}

/** Where it answers now, or null. */
const answers = (of: Pick<SetUp, "places" | "env">): string | null => { const said = readStatus(command(of, "status").out); return said?.running ? said.url : null; };

/** Ends the server of a former app that was killed. By now its number may be another program's, which is left alone. */
async function endLeftover(former: Former): Promise<void> {
  const left = leftoverServer(former.app);
  if (!left) return;
  const { programOf } = await import("./process.ts");
  if (programOf(left.pid) !== left.program) return;
  try { process.kill(left.pid, "SIGTERM"); } catch { return; }
  for (let i = 0; i < 50 && programOf(left.pid) === left.program; i++) await Bun.sleep(200);
}

function writeMarks(places: Places, before: Installed | null): void {
  writeFileSync(runtimeMark(places), "herdr-core\n");
  // one that somebody installed themselves is theirs to update and to remove, whoever uses it
  if (!before || before.byApp) writeFileSync(appMark(places), "The Ovis app put this here. It keeps it up to date and removes it with itself.\n");
}

export async function setUp(options: SetUp): Promise<SetUpDone> {
  const { places, env, carried, version, takes, publicKey, begins, system = systemFor(places, env) } = options, before = installedIn(places);
  begins?.("core");
  const core = await coreFor(places, env, join(carried, "hc"));

  begins?.("ovis");
  if (takes) await endLeftover(takes);
  const isNewer = !before || (compareReleases(before.version, version) ?? -1) < 0;
  // a plugin of herdr runs on beside this one, as it did beside the former app. But Windows renames no folder that a program runs in
  const stops = (): void => { if (before && (before.onCore || places.platform === "win32")) command(options, "stop", before.onCore); };
  if (isNewer) await installServer({ home: places.ovis, version, ...carriedRelease(join(carried, "release")), publicKey, inWindow: async () => { if (places.platform === "win32") stops(); } });
  writeMarks(places, before);
  // its first start keeps herdr-core as if somebody had chosen it in Settings, which can change it: a PC with herdr would run on that otherwise
  saveSettings(places.settings, { OVIS_HC_BIN: core, OVIS_RUNTIME: null, OVIS_FIRST_RUNTIME: "herdr-core", ...takes && { OVIS_STATE_DIR: takes.state, PORT: null, HC_SESSION: takes.session === "default" ? null : takes.session } });
  // its address stays, by which the app's page keeps who is signed in; the start finds another where that is taken by now
  if (takes?.port) writeFileSync(join(takes.state, "plugin-port"), `${takes.port}\n`, { mode: 0o600 });
  writeCommand(places, takes?.app, env, system);

  begins?.("start");
  mkdirSync(places.state, { recursive: true });
  if (before && (isNewer || takes)) stops();
  // the service starts it, so that it runs apart from the app; where the system has none, or does not take it, Ovis starts all the same
  const signIn = startAtSignIn(places, env["PATH"] ?? "", env, system), started = answers(options) ? null : places.platform === "win32" ? startOnWindows(places, env) : command(options, "start");
  const url = answers(options);
  if (url === null) throw new Error(started?.out || "Ovis did not start");
  if (takes) markTaken(takes.app, "app");
  // none goes out before its page has told of them, so this is in time (telemetry.ts NOTICE_GRACE_MS)
  if (options.counts === false) await fetch(`${url}/api/telemetry`, { method: "POST", headers: { "content-type": "application/json", "x-herdr-update": "1" }, body: JSON.stringify({ enabled: false }), signal: AbortSignal.timeout(10_000) }).catch(() => {});
  return { url, version: installedIn(places)?.version ?? version, signIn };
}
