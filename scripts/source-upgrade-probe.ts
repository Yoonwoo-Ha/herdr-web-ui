/**
 * The upgrade probe of a source install (a herdr plugin's checkout from before the compiled server, install.sh's own
 * checkout, a clone run with `bun run start`): the release before this commit, run by its own managed.ts on a Bun as old
 * as a PC may have, must find, build and switch to this commit through its own updater. scripts/upgrade-probe.ts is the
 * compiled server's.
 *
 *   bun scripts/source-upgrade-probe.ts [--from <X.Y.Z>] [--bun <X.Y.Z>]... [--candidate <commit>] [--hc <herdr-core>] [--launcher]
 *
 * The updater that installs a release is always the one of the version before, on the Bun that PC has. So a release that
 * needs a newer Bun than that updater can cope with leaves everybody on the old version (#7313, #7383: 0.5.18). Per Bun
 * it says one of:
 *
 *   INSTALLED  the old updater switched to the candidate, and the candidate's server and page answer
 *   TOLD       the candidate does not run on this PC: the app says so in its one sentence, and the old version still serves
 *   NO ANSWER  GitHub or npm did not answer, or the update's install hung: nothing is known about the update, so run it again
 *   NOT RUN    the probe itself could not run
 *   FAILED     anything else, with the text the app shows
 *
 * What it must come to follows from the candidate, and no option says it: INSTALLED on every Bun from engines.bun in its
 * package.json on, and TOLD, naming that version and that Bun, only on an older one. So a release that raises the floor
 * passes by telling a PC on the old floor, and any other release only by an update that went through.
 *
 * --from: the newest release before the candidate. --bun: the oldest Bun that release says it runs on (engines.bun in
 * its package.json, 1.4.0 for the ones that named none) and, where the candidate asks for a newer one, that one too;
 * repeat it to run several side by side. A Bun is one of BUNS below. --hc: a PC with that
 * herdr-core in ~/.local/bin and no herdr, which no setting names: both servers must find it and choose it by themselves,
 * with a core of the probe's own. Without it both serve herdr, with none on the PC. --launcher: the release runs under
 * its own Rust launcher (crates/ovis-launcher, built here with cargo), whose server runs the updater, in place of managed.ts.
 *
 * Every Bun comes from its GitHub release into a folder of its own and is held to the sum in BUNS. HOME, the state folder
 * and `origin` (a local bare repository) are the probe's own. It ends within BUDGET_S. Exit 0 where every Bun came to
 * what it must, else 1 with a FAILED, 2 with a NOT RUN, 3 with nothing worse than a NO ANSWER. Linux and macOS.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, closeSync, copyFileSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { compareVersions } from "../apps/host/services/updates/release-notes.ts";
import { bunRefusal } from "../apps/host/platform/bun-update.ts";
import { bunFloor, bunRefusalText } from "../packages/protocol/bun-requirement.ts";
import { HC_UPDATE_FIRST, hcCliVersion, supportedHcVersion } from "../packages/protocol/hc-version.ts";
import { latestTag, type UpdateStatus } from "../packages/protocol/update.ts";
import { refuseHeavyHere } from "./no-heavy-here.ts";
import { sha256 } from "./release-assets.ts";
import { corePids, isolatedHcEnv, stopTestCores } from "./test-hc.ts";
import { patiently } from "./upgrade-probe.ts";

/** What the releases that name no engines.bun (0.5.18 and before) asked for when they were installed. */
export const FIRST_FLOOR = "1.4.0";
const BUN_RELEASES = "https://github.com/oven-sh/bun/releases/download";
/**
 * The Buns the probe runs, with the SHA-256 of each release's zip: a sum fetched beside the zip would vouch for whatever
 * is there. From SHASUMS256.txt.asc of the release, once its signature checks out with Bun's key (F3DC C08A 8572 C074
 * 9B3E 1888 8EAB 4D40 A7B2 2B59).
 */
export const BUNS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "1.4.0": {
    "bun-darwin-aarch64": "c669e97f6164e1c96e0701748db98dfa77492908cbd8394c7557134a735de381",
    "bun-darwin-x64": "1d0211b8f1dc991182344687ad15e72ee86f154845a5f7fa477994cd341dd9b0",
    "bun-linux-aarch64": "4b1a332ee861983eb93bcfe6f770fff94e3e31b2c388bdaea3c8ed35e58eed0e",
    "bun-linux-x64": "2d03fb5fb83ac8b567aca0a281b2ce1a1a19d488f56c2968d88c3f25e92fe452",
  },
  "1.4.2": {
    "bun-darwin-aarch64": "90987a3a16d7db556d886ac3d551e7b6d3edf0a1cf43acaed622e8676be1d12f",
    "bun-darwin-x64": "80520d7e17526308c9185d261679ac6d27798d3803a0e9f7ff9121ab8affb012",
    "bun-linux-aarch64": "54328bbc2d9c8e0c9f892c544d66c57a83b84139e34909e5ee81758f1ac8fda7",
    "bun-linux-x64": "36368faef7527875d5ffa52e53cd48021741f2a83eb6208a8dd64068d422a913",
  },
  "1.5.0": {
    "bun-darwin-aarch64": "f194c2c97c18cf3b1e55b5be86bcc6f31d8fb614e196da266986df44027e6e67",
    "bun-darwin-x64": "02fc11bf84ae4fc0ff8b63e744f4e25599a277109e144f65b0e2f491bc9e29d5",
    "bun-linux-aarch64": "24f0230bcb70747cf48920197a22ba4e057d67636381a3a764b6a77f7062f159",
    "bun-linux-x64": "a88270d43012c3dd0bf41f1977af753851c383b179c889ae1dba822c43533b8e",
  },
};
const TOKEN = "source-upgrade-probe";
/** a third of the CI jobs' own limit, which upgrade-probe.ts shares: a run that hangs still ends with what it was doing */
const BUDGET_S = 600;
const DOWNLOAD_S = 90;
/** for a step that fetches packages: it takes seconds when npm answers */
const PACKAGES_S = 240;
const ENDS_AT = Date.now() + BUDGET_S * 1000;
const within = (seconds: number): number => Math.max(1, Math.min(seconds * 1000, ENDS_AT - Date.now()));

const root = resolve(import.meta.dir, "..");
export type Verdict = "INSTALLED" | "TOLD" | "FAILED" | "NO ANSWER" | "NOT RUN";

/** GitHub or npm did not answer, or an install hung: nothing is known about the update. */
export class NoAnswer extends Error {}

export const exitCode = (verdicts: readonly Verdict[]): number =>
  verdicts.includes("FAILED") ? 1 : verdicts.includes("NOT RUN") ? 2 : verdicts.includes("NO ANSWER") ? 3 : 0;

/**
 * What the app must say in place of an update, or null where the update must go through: the candidate's floor against
 * the Bun of this PC, then its herdr-core. The sentence names the version on offer, or the one in package.json, which is
 * the same in a release and the version before between two of them (scripts/typecheck.ts reads that one).
 */
export function refusalsDue(manifest: string, offered: string, bun: string, hc: string | null = null): readonly string[] | null {
  const { version } = JSON.parse(manifest) as { version: string };
  const due = [...new Set([offered, version])].flatMap((ovis) => bunRefusal(manifest, ovis, bun, "bun") ?? []).map(bunRefusalText);
  return due.length > 0 ? due : hc !== null && !supportedHcVersion(hc) ? [HC_UPDATE_FIRST] : null;
}

/** TOLD where the text is a sentence that is due, with at most the command in front by which the old updater got it. */
export function verdictOf(error: string, due: readonly string[] | null): "TOLD" | "FAILED" {
  const sentence = due?.find((text) => error.endsWith(text));
  if (sentence === undefined) return "FAILED";
  const before = error.slice(0, -sentence.length);
  return before === "" || /^\S+ --bun run failed: \$ bun scripts\/typecheck\.ts\s+$/.test(before) ? "TOLD" : "FAILED";
}

/**
 * Whether a `bun install` failed only because the registry could not be reached or is out of order. Any other error in
 * its output is a failure of its own, and one word alone does not tell: `error: InvalidURL downloading tarball` is one.
 */
export function unanswered(output: string): boolean {
  const errors = [...output.matchAll(/^(?:.*?: )?error: (.*)$/gm)].map((line) => line[1]!);
  return errors.length > 0 && errors.every((error) => /^(?:Connection\w+|\w*Timeout|TimedOut|DNSResolveFailed|FailedToOpenSocket|\w+Unreachable) downloading |^GET \S+ - (?:5\d\d|429)$/.test(error));
}

/**
 * Whether an update ended because npm did not answer, by the server's log since it began. Every updater logs the command
 * that failed, with its output, before the app shows the failure; the step in the update's status may be over between two looks at it.
 */
export function npmUnreachable(log: string): boolean {
  const failure = log.split(/^Update failed: /m)[1] ?? "";
  return /^\S+ install --frozen-lockfile failed: /.test(failure) && unanswered(failure);
}

export function bunAsset(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
  if ((platform !== "linux" && platform !== "darwin") || (arch !== "x64" && arch !== "arm64")) throw new Error(`The probe runs on Linux and macOS, not ${platform} ${arch}`);
  return `bun-${platform}-${arch === "arm64" ? "aarch64" : "x64"}`;
}

export function bunSum(version: string, asset: string): string {
  const sum = BUNS[version]?.[asset];
  if (sum === undefined) throw new Error(`Bun ${version} has no sums in BUNS (scripts/source-upgrade-probe.ts), which names ${Object.keys(BUNS).join(", ")}: add the four of its release's SHASUMS256.txt.asc, once its signature checks out`);
  return sum;
}

export class TimedOut extends Error {}

/** Its output, or an error with the last lines of both its streams. One that is not done in time is killed with everything it started. */
export async function run(argv: string[], { cwd = root, env = process.env, seconds = 60 }: { cwd?: string; env?: Record<string, string | undefined>; seconds?: number } = {}): Promise<string> {
  const limit = within(seconds);
  const child = spawn(argv[0]!, argv.slice(1), { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "", late = false;
  child.stdout.setEncoding("utf8").on("data", (text: string) => { out += text; });
  child.stderr.setEncoding("utf8").on("data", (text: string) => { err += text; });
  const timer = setTimeout(() => { late = true; try { process.kill(-child.pid!, "SIGKILL"); } catch { /* gone */ } }, limit);
  try {
    const code = await new Promise<number | null>((done, fail) => { child.once("error", fail).once("close", done); });
    const said = [err, out].map((text) => text.trim().slice(-4000)).filter(Boolean).join("\n");
    if (late) throw new TimedOut(`${argv.join(" ")} was not done within ${limit / 1000} s${said === "" ? "" : `: ${said}`}`);
    if (code !== 0) throw new Error(`${argv.join(" ")} exited with ${code}: ${said}`);
    return out.trim();
  } finally { clearTimeout(timer); }
}
const git = (...args: string[]) => run(["git", ...args]);

/**
 * `run` for a command of the probe's own that fetches packages: npm not answering is not its failure. One that fails runs
 * once more, since a transfer that broke may read as anything (Bun 1.4.0: `Fail extracting tarball`).
 */
async function fetching(argv: string[], options: { cwd: string; env: Record<string, string | undefined> }): Promise<void> {
  const attempt = () => run(argv, { ...options, seconds: PACKAGES_S });
  try { await attempt().catch((error: unknown) => { if (error instanceof TimedOut) throw error; return attempt(); }); }
  catch (error) { throw unanswered((error as Error).message) ? new NoAnswer((error as Error).message) : error; }
}

export async function download(url: string, seconds = DOWNLOAD_S, pauseMs?: number): Promise<Uint8Array> {
  let status = 0;
  try {
    return await patiently(async (fetchFile) => {
      status = 0;
      const response = await fetchFile(url, { signal: AbortSignal.timeout(within(seconds)) });
      status = response.status;
      if (!response.ok) throw new Error(`answered ${status}`);
      return new Uint8Array(await response.arrayBuffer());
    }, fetch, pauseMs);
  } catch (error) {
    const said = `${url}: ${error instanceof Error ? error.message : String(error)}`;
    throw status >= 400 && status < 500 && status !== 429 ? new Error(said) : new NoAnswer(said);
  }
}

async function installBun(version: string, into: string): Promise<string> {
  const asset = bunAsset(), sum = bunSum(version, asset);
  const zip = await download(`${BUN_RELEASES}/bun-v${version}/${asset}.zip`);
  if (sha256(zip) !== sum) throw new Error(`${asset}.zip of Bun ${version} is not the file BUNS names`);
  mkdirSync(into, { recursive: true });
  writeFileSync(join(into, "bun.zip"), zip);
  await run(["unzip", "-q", "-j", "bun.zip", `${asset}/bun`], { cwd: into });
  const bun = join(into, "bun");
  chmodSync(bun, 0o755);
  if (await run([bun, "--version"], { cwd: into }) !== version) throw new Error(`${bun} is not Bun ${version}`);
  return bun;
}

/** Below the ports a system hands out by itself, so nothing takes it before the server does (updater.test.ts bridgePort). */
function freePort(): number {
  for (let attempt = 0; attempt < 50; attempt++) {
    const port = 10_000 + Math.floor(Math.random() * 10_000);
    try {
      Bun.listen({ hostname: "127.0.0.1", port, socket: { data() {} } }).stop(true);
      return port;
    } catch { /* taken */ }
  }
  throw new Error("no free port");
}

async function until<T>(what: string, seconds: number, server: ChildProcess, check: () => Promise<T | null>): Promise<T> {
  const deadline = Date.now() + within(seconds);
  for (;;) {
    const found = await check();
    if (found !== null) return found;
    if (server.exitCode !== null || server.signalCode !== null) throw new Error(`${what}: the server exited (${server.exitCode ?? server.signalCode})`);
    if (Date.now() > deadline) throw new Error(`${what}: not within ${seconds} s`);
    await Bun.sleep(100);
  }
}

async function stop(server: ChildProcess): Promise<void> {
  if (server.exitCode !== null || server.signalCode !== null) return;
  const exited = new Promise<boolean>((done) => server.once("exit", () => done(true)));
  server.kill("SIGTERM");
  if (!await Promise.race([exited, Bun.sleep(15_000).then(() => false)])) process.kill(-server.pid!, "SIGKILL");
}

/** The Rust launcher of the release `tag`, built from its own sources. */
async function buildLauncher(upstream: string, tag: string, into: string): Promise<string> {
  mkdirSync(into);
  await git("--git-dir", upstream, "archive", "--output", join(into, "source.tar"), tag, "crates/ovis-launcher");
  await run(["tar", "-xf", "source.tar"], { cwd: into });
  await fetching(["cargo", "build", "--locked", "--quiet", "--target-dir", join(into, "target")], { cwd: join(into, "crates", "ovis-launcher"), env: { ...process.env, CARGO_HOME: join(into, "cargo") } });
  return join(into, "target", "debug", "ovis-launcher");
}

interface Plan { work: string; upstream: string; from: string; old: string; candidate: { version: string; revision: string; manifest: string }; hc: { bin: string; version: string } | null; launcher: string | null }

async function probe(bunVersion: string, plan: Plan): Promise<{ verdict: Verdict; said: string }> {
  const { upstream, candidate, from } = plan;
  // short: herdr-core's socket is under it
  const work = join(plan.work, bunVersion);
  const home = join(work, "home"), state = join(work, "ovis"), checkout = join(work, "checkout"), temp = join(work, "tmp");
  for (const dir of [home, temp, ...["state", "config", "run"].map((name) => join(work, name))]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const say = (line: string) => console.log(`[${bunVersion}] ${line}`);
  const due = refusalsDue(candidate.manifest, candidate.version, bunVersion, plan.hc?.version);
  const bun = await installBun(bunVersion, join(work, "bun"));
  // nothing of this process's but the PATH: no CI variable, no proxy of a test, no Ovis or herdr setting. A herdr on that
  // PATH would keep the PC on herdr, so a PC with herdr-core alone has the system's
  const env: Record<string, string> = {
    PATH: `${dirname(bun)}:${(plan.hc === null ? process.env["PATH"] : undefined) ?? "/usr/bin:/bin"}`, HOME: home, LANG: "C.UTF-8", TMPDIR: temp,
    XDG_CONFIG_HOME: join(work, "config"), XDG_STATE_HOME: join(work, "state"), XDG_RUNTIME_DIR: join(work, "run"), GIT_CONFIG_NOSYSTEM: "1",
  };
  await run(["git", "clone", "--quiet", "--branch", "main", upstream, checkout], { cwd: work, env });
  await run(["git", "checkout", "--quiet", "-B", "main", `v${from}`], { cwd: checkout, env });
  // as `bun run start` leaves it, without the page: nobody opens the old one here
  await fetching([bun, "install", "--frozen-lockfile"], { cwd: checkout, env });
  const port = freePort(), log = join(work, "server.log"), at = `http://127.0.0.1:${port}`;
  let core: { bin: string; env: Record<string, string> } | null = null;
  if (plan.hc !== null) {
    let bin = home;
    for (const name of [".local", "bin"]) mkdirSync(bin = join(bin, name), { mode: 0o700 });
    bin = join(bin, "herdr-core");
    copyFileSync(plan.hc.bin, bin);
    chmodSync(bin, 0o755);
    core = { bin, env: isolatedHcEnv(work, { PATH: env["PATH"]!, SHELL: "/bin/sh", HC_SESSION: `p${port}` }) };
  }
  const output = openSync(log, "a");
  const [command, ...args] = plan.launcher === null ? [bun, "run", "apps/host/managed.ts"] : [plan.launcher, bun, "apps/host/launch-plan.ts"];
  const server = spawn(command!, args, {
    cwd: checkout, detached: true, stdio: ["ignore", output, output],
    env: { ...env, HOST: "127.0.0.1", PORT: String(port), OVIS_STATE_DIR: state, OVIS_TOKEN: TOKEN, OVIS_AUTO_UPDATE: "0",
      ...(core === null ? { OVIS_RUNTIME: "herdr", HERDR_SOCKET: join(work, "no-herdr.sock") } : core.env) },
  });
  closeSync(output);
  const pids: number[] = [];
  const get = async (path: string): Promise<Response | null> => {
    try { return await fetch(`${at}${path}`, { headers: { authorization: `Bearer ${TOKEN}` }, signal: AbortSignal.timeout(3000) }); } catch { return null; }
  };
  const status = async (): Promise<UpdateStatus | null> => {
    const response = await get("/api/updates");
    try { return response?.ok ? await response.json() as UpdateStatus : null; } catch { return null; }
  };
  const ask = async (command: string, body?: object): Promise<true | null> => {
    try {
      return (await fetch(`${at}/api/updates/${command}`, { method: "POST", signal: AbortSignal.timeout(3000),
        headers: { authorization: `Bearer ${TOKEN}`, "x-herdr-update": "1", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) })).status === 202 ? true : null;
    } catch { return null; }
  };
  try {
    await until(`v${from} answers`, 60, server, async () => (await status())?.managed === true ? true : null);
    if (core !== null) {
      const health = await (await get("/api/health?scope=bridge"))?.json() as { runtime?: unknown } | undefined;
      if (health?.runtime !== "herdr-core") throw new Error(`v${from} serves ${String(health?.runtime)} on a PC with herdr-core alone`);
      pids.push(...await corePids(core.bin, core.env));
    }
    say(`v${from} runs${core === null ? "" : " on herdr-core"}; its updater looks for v${candidate.version}, which must ${due === null ? "be installed" : `say: ${due[0]}`}`);
    await until("the check is taken", 30, server, () => ask("check"));
    await until(`v${candidate.version} is on offer`, 60, server, async () => {
      const now = await status();
      if (now?.phase === "error") throw new Error(`the check failed: ${now.error}`);
      return now?.available && now.latest_revision === candidate.revision ? true : null;
    });
    const logged = readFileSync(log, "utf8").length;
    await until("the install is taken", 30, server, () => ask("install", { expected_revision: candidate.revision }));
    let step: string | null = null;
    const since = Date.now();
    let fetchingSince = since;
    const ended = await until("the install ends", 600, server, async () => {
      const now = await status();
      if (now?.step && now.step !== step) { say(`  ${((Date.now() - since) / 1000).toFixed(0)} s: ${step = now.step}`); fetchingSince = Date.now(); }
      if (step === "dependencies" && now?.phase !== "error" && Date.now() - fetchingSince > within(PACKAGES_S)) {
        throw new NoAnswer(`the install did not end in ${Math.round((Date.now() - fetchingSince) / 1000)} s; run it again; if it hangs twice, the update itself is the cause`);
      }
      if (now?.phase === "error" && now.error) return now;
      return now?.current_revision === candidate.revision && now.phase === "idle" ? now : null;
    });
    if (ended.phase === "error") {
      const failure = readFileSync(log, "utf8").slice(logged);
      if (npmUnreachable(failure)) throw new NoAnswer(failure.trim());
      const verdict = verdictOf(ended.error!, due);
      if (verdict === "TOLD") {
        const [health, now] = await Promise.all([get("/api/health?scope=bridge"), status()]);
        if (health?.status !== 200 || now?.current_revision !== plan.old) return { verdict: "FAILED", said: `v${from} does not serve any more: /api/health answers ${health?.status}, and ${now?.current_revision} runs. The app says: ${ended.error}` };
      }
      return { verdict, said: verdict === "FAILED" && due !== null ? `the app shows\n${ended.error}\nin place of\n${due[0]}` : ended.error! };
    }
    if (due !== null) return { verdict: "FAILED", said: `installed, where the app must say: ${due[0]}` };
    // the old supervisor hands over to the candidate's own, which starts its bridge once more; the Rust launcher stays
    if (plan.launcher === null) await until("the candidate's supervisor takes over", 90, server, async () => {
      return /handing over to the new supervisor[\s\S]*^Managed updates:/m.test(readFileSync(log, "utf8")) ? true : null;
    });
    const running = await until("the candidate answers", 60, server, async () => { const now = await status(); return now?.current_revision === candidate.revision ? now : null; });
    const [health, build, page] = await Promise.all([get("/api/health?scope=bridge"), get("/build.json"), get("/")]);
    const built = build?.ok ? await build.json() as { revision?: unknown } : null;
    // a server that cannot use the PC's herdr-core serves herdr and still answers
    const runtime = core === null ? undefined : (await health?.json().catch(() => null) as { runtime?: unknown } | null | undefined)?.runtime;
    if (health?.status !== 200 || (core !== null && runtime !== "herdr-core") || built?.revision !== candidate.revision || page?.status !== 200 || !/<html/i.test(await page.text())) {
      return { verdict: "FAILED", said: `installed, but /api/health answers ${health?.status}${core === null ? "" : ` on ${String(runtime)}`}, /build.json names ${String(built?.revision)} and / answers ${page?.status}` };
    }
    return { verdict: "INSTALLED", said: `v${running.current_version} (${candidate.revision.slice(0, 12)}) after ${((Date.now() - since) / 1000).toFixed(0)} s, its server and page answer` };
  } catch (error) {
    if (error instanceof NoAnswer) throw error;
    return { verdict: "FAILED", said: `${error instanceof Error ? error.message : String(error)}\n${readFileSync(log, "utf8").split("\n").slice(-40).join("\n")}` };
  } finally {
    await stop(server);
    if (core !== null) await stopTestCores(core.bin, [{ env: core.env, pids }]);
  }
}

const notRun = (error: unknown): Verdict => (error instanceof NoAnswer ? "NO ANSWER" : "NOT RUN");
/** npm not answering is a line for every package */
const firstLines = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split("\n").slice(0, 6).join("\n");

async function main(argv: string[]): Promise<number> {
  refuseHeavyHere("the source upgrade probe");
  const { values } = parseArgs({ args: argv, strict: true, allowPositionals: false,
    options: { from: { type: "string" }, bun: { type: "string", multiple: true }, candidate: { type: "string" }, hc: { type: "string" }, launcher: { type: "boolean", default: false } } });
  const revision = await git("rev-parse", `${values.candidate ?? "HEAD"}^{commit}`);
  const from = values.from?.replace(/^v/, "") ?? latestTag((await git("tag", "--merged", `${revision}^`, "--list", "v*")).split("\n"), "stable")?.slice(1);
  if (from === undefined) throw new Error("No release tag is an ancestor of the candidate: fetch the whole history with its tags");
  const old = await git("rev-parse", `v${from}^{commit}`);
  const manifest = await git("show", `${revision}:package.json`);
  const named = (JSON.parse(manifest) as { version: string }).version;
  // between two releases package.json still names the one before: the candidate is offered as the next
  const version = (compareVersions(named, from) ?? 0) > 0 ? named : from.replace(/\d+$/, (patch) => String(Number(patch) + 1));
  const oldest = bunFloor(await git("show", `${old}:package.json`)) ?? FIRST_FLOOR, floor = bunFloor(manifest);
  // a floor that was raised: a PC on the old one is told, and one that has the new Bun is updated
  const buns = [...new Set(values.bun ?? [oldest, ...(floor !== null && refusalsDue(manifest, version, oldest) !== null ? [floor] : [])])];
  const hcVersion = values.hc === undefined ? null : hcCliVersion(await run([values.hc, "--version"]));
  if (values.hc !== undefined && hcVersion === null) throw new Error(`${values.hc} is no herdr-core`);
  const hc = values.hc === undefined || hcVersion === null ? null : { bin: values.hc, version: hcVersion };
  const work = mkdtempSync(join(process.env["RUNNER_TEMP"] || tmpdir(), "ovis-sup-"));
  try {
    const upstream = join(work, "origin.git");
    await git("init", "--quiet", "--bare", "--initial-branch=main", upstream);
    writeFileSync(join(upstream, "objects", "info", "alternates"), `${resolve(root, await git("rev-parse", "--git-common-dir"), "objects")}\n`);
    for (const [ref, commit] of [["refs/heads/main", revision], [`refs/tags/v${from}`, old], [`refs/tags/v${version}`, revision]] as const) await git("--git-dir", upstream, "update-ref", ref, commit);
    console.log(`v${from} -> v${version} (${revision.slice(0, 12)}) on Bun ${buns.join(", ")}${values.hc ? `, on ${values.hc}` : ""}${values.launcher ? ", under its Rust launcher" : ""}`);
    const launcher = values.launcher ? await buildLauncher(upstream, `v${from}`, join(work, "launcher")) : null;
    // each to its end: one that cannot run leaves no server of another's behind
    const results = await Promise.all(buns.map(async (bun) => {
      try { return { bun, ...await probe(bun, { work, upstream, from, old, candidate: { version, revision, manifest }, hc, launcher }) }; }
      catch (error) { return { bun, verdict: notRun(error), said: firstLines(error) }; }
    }));
    for (const { bun, verdict, said } of results) console.log(`${verdict}  Bun ${bun}: ${said}`);
    if (results.some(({ verdict }) => verdict === "NO ANSWER")) console.log("NO ANSWER: nothing is known about the update yet. Run it again.");
    return exitCode(results.map(({ verdict }) => verdict));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try { process.exit(await main(process.argv.slice(2))); }
  catch (error) { console.error(`${notRun(error)}  ${firstLines(error)}`); process.exit(exitCode([notRun(error)])); }
}
