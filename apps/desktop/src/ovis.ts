/**
 * The one Ovis of this PC, as the app finds, starts and sets it up. None runs inside the app: whatever it begins goes on
 * without it, and one that somebody installed in another way is opened as it is.
 */
import { execFile, spawn } from "node:child_process";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createZstdDecompress } from "node:zlib";
import { DEFAULT_PORT } from "../../../packages/protocol/protocol.ts";
import type { Asked, SetupSays } from "../../cli/setup.ts";
import { type Former, formerApp } from "../../cli/setup/former.ts";
import type { SetUpDone } from "../../cli/setup/install.ts";
import { commandEnv, compareReleases, type Installed, installedIn, isOwnHome, type Places, readStatus, settingOf } from "../../cli/setup/places.ts";
import { agentFile, launcherFile, unitFile } from "../../cli/setup/service.ts";
import type { Step } from "../../cli/setup/steps.ts";

/** What this app has of a release (scripts/carry.ts); a build without one opens what is there, and sets nothing up. */
export interface Carries { readonly folder: string; readonly version: string; readonly server: string; readonly key?: string }
export function carriedIn(folder: string): Carries | null {
  try {
    return { ...JSON.parse(readFileSync(join(folder, "carried.json"), "utf8")) as Omit<Carries, "folder">, folder };
  } catch { return null; }
}

/** What there is on this PC, and so what the app does first. `both`: a former app has an Ovis of its own beside one that somebody installed, and only they know which of the two to keep. */
export type Found =
  | { readonly is: "here"; readonly installed: Installed }
  | { readonly is: "older"; readonly installed: Installed }
  | { readonly is: "former"; readonly former: Former }
  | { readonly is: "both"; readonly installed: Installed; readonly former: Former }
  | { readonly is: "none" };

export function find(places: Places, app: string, carries: Carries | null): Found {
  const installed = installedIn(places), former = carries && formerApp(app);
  if (former) return installed ? { is: "both", installed, former } : { is: "former", former };
  if (!installed) return { is: "none" };
  return installed.byApp && carries && (compareReleases(installed.version, carries.version) ?? 0) < 0 ? { is: "older", installed } : { is: "here", installed };
}

/** Whether an Ovis answers at `url`. */
export async function answers(url: string, waitMs = 1_500): Promise<boolean> {
  try {
    const said = await (await fetch(new URL("/api/health?scope=bridge", url), { signal: AbortSignal.timeout(waitMs) })).json() as { ok?: unknown; bridge_protocol?: unknown };
    return said.ok === true && typeof said.bridge_protocol === "number";
  } catch { return false; }
}
/** Where one stands however it came to run, from a checkout, say: at the port that the settings name, or at the usual one. */
export const usualIn = (places: Places): string => `http://127.0.0.1:${settingOf(places, "PORT") ?? DEFAULT_PORT}`;

interface Ran { readonly ok: boolean; readonly out: string }
const runs = (program: string, args: readonly string[], env: Record<string, string>, timeout: number): Promise<Ran> => new Promise((done) => {
  execFile(program, args, { env, timeout, windowsHide: true, maxBuffer: 1 << 24 }, (error, stdout, stderr) => done({ ok: error === null, out: `${stdout}${stderr}`.trim() || (error?.message ?? "") }));
});

const STARTS_MS = 90_000;
export class NotStarted extends Error {}

/** Where the installed one answers, started where it does not run. `last` is where it did the last time, which is asked first. */
export async function urlOf(installed: Installed, places: Places, env: Record<string, string>, last?: string): Promise<string> {
  if (last !== undefined && await answers(last)) return last;
  // an app that was not opened from a terminal has a short PATH, on which one that herdr runs does not find herdr
  const PATH = places.platform === "win32" ? env["PATH"] : [env["PATH"], join(places.home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"].filter(Boolean).join(":");
  const own = { ...env, ...PATH !== undefined && { PATH }, ...commandEnv(places, installed.onCore) }, command = (name: string): Promise<Ran> => runs(installed.server, ["plugin", name], own, STARTS_MS);
  const now = async (): Promise<string | null> => { const said = readStatus((await command("status")).out); return said?.running ? said.url : null; };
  const there = await now();
  if (there !== null) return there;
  if (!installed.onCore && await answers(usualIn(places))) return usualIn(places);
  // its service keeps it apart from this app; without one, or where that does not do it, its own command starts it as well
  if (installed.onCore && isOwnHome(places)) await byService(places, env);
  const begun = await now();
  if (begun !== null) return begun;
  const { out } = await command("start"), url = await now();
  if (url === null) throw new NotStarted(out || "Ovis did not start");
  return url;
}

async function byService(places: Places, env: Record<string, string>): Promise<void> {
  if (places.platform === "darwin") {
    const user = `gui/${process.getuid?.() ?? 0}`, file = agentFile(places);
    if (existsSync(file) && !(await runs("launchctl", ["kickstart", `${user}/sh.ovis.server`], env, STARTS_MS)).ok) await runs("launchctl", ["bootstrap", user, file], env, STARTS_MS);
  } else if (places.platform === "win32") {
    const shell = join(env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    if (existsSync(launcherFile(places))) await runs(shell, ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", launcherFile(places)], env, STARTS_MS);
  } else if (existsSync(unitFile(places, env))) await runs("systemctl", ["--user", "restart", "ovis.service"], env, STARTS_MS);
}

export class SetupFailed extends Error {
  /** `coreOld`: the herdr-core that this PC has, and that Ovis cannot use. */
  constructor(message: string, readonly coreOld?: string) { super(message); }
}

/** Puts the server that the app carries into `work` for as long as `use` takes: nothing in the app itself is run. */
async function withServer<T>(carries: Carries, work: string, use: (server: string) => Promise<T>): Promise<T> {
  const windows = process.platform === "win32", own = join(work, "setup"), server = join(own, windows ? "ovis-setup.exe" : "ovis-setup");
  rmSync(own, { recursive: true, force: true });
  mkdirSync(own, { recursive: true });
  try {
    await pipeline(createReadStream(join(carries.folder, "release", carries.server)), createZstdDecompress(), createWriteStream(server));
    if (!windows) await chmod(server, 0o755);
    return await use(server);
  // Windows lets go of a program a moment after it has ended
  } finally { try { rmSync(own, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* the next one clears it away */ } }
}

/** Has the server do `what` (apps/cli/setup.ts) and hears it line by line. */
function sets(server: string, what: "install" | "remove", env: Record<string, string>, asked: Asked | undefined, hears: (said: SetupSays) => void): Promise<void> {
  return new Promise((done, failed) => {
    const child = spawn(server, ["setup", what], { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let line = "", rest = "", ended: SetupSays | undefined;
    child.once("error", failed);
    child.stdin.on("error", () => { /* it has ended, and says why */ });
    child.stdin.end(asked ? JSON.stringify(asked) : "");
    child.stderr.setEncoding("utf8").on("data", (part: string) => { rest = (rest + part).slice(-4_000); });
    child.stdout.setEncoding("utf8").on("data", (part: string) => {
      const lines = (line + part).split("\n");
      line = lines.pop()!;
      for (const text of lines) { if (!text.startsWith("{")) continue; const said = JSON.parse(text) as SetupSays; if (!("begins" in said)) ended = said; hears(said); }
    });
    const over = (code: number | null): void => {
      child.stdout.destroy();
      child.stderr.destroy();
      if (ended && "failed" in ended) failed(new SetupFailed(ended.failed, ended.code === "core_old" ? ended.found : undefined));
      else if (ended) done(); else failed(new SetupFailed(rest.trim() || `The setup ended with ${code ?? "no code"}`));
    };
    child.once("close", over);
    // a pipe of it that something else holds by then is no reason to wait
    child.once("exit", (code) => { setTimeout(over, 1_000, code); });
  });
}

export interface SetUpWords { readonly takes?: Former; readonly counts?: boolean; readonly begins: (step: Step) => void }
export async function setUp(carries: Carries, work: string, env: Record<string, string>, { takes, counts, begins }: SetUpWords): Promise<SetUpDone> {
  let made: SetUpDone | undefined;
  await withServer(carries, work, (server) => sets(server, "install", env, { carried: carries.folder, version: carries.version, ...carries.key !== undefined && { publicKey: carries.key }, ...takes && { takes: takes.app }, ...counts !== undefined && { counts } },
    (said) => { if ("begins" in said) begins(said.begins); else if ("done" in said) made = said.done; }));
  if (!made) throw new SetupFailed("The setup did not say where Ovis answers");
  return made;
}

/** Takes Ovis off this PC again; false where it is not the app's to take off. */
export async function takeOff(carries: Carries, work: string, env: Record<string, string>): Promise<boolean> {
  let removed = false;
  await withServer(carries, work, (server) => sets(server, "remove", env, undefined, (said) => { if ("removed" in said) removed = said.removed; }));
  return removed;
}
