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
 *   TOLD       nothing was installed, and the app says in one sentence what this PC is missing
 *   FAILED     anything else, with the text the app shows
 *
 * --from: the newest release before the candidate. --bun: the oldest Bun that release says it runs on (engines.bun in
 * its package.json, 1.4.0 for the ones that named none); repeat it to run several side by side. --hc: a PC with that
 * herdr-core in ~/.local/bin and no herdr, which no setting names: both servers must find it and choose it by themselves,
 * with a core of the probe's own. Without it both serve herdr, with none on the PC. --launcher: the release runs under
 * its own Rust launcher (crates/ovis-launcher, built here with cargo), whose server runs the updater, in place of managed.ts.
 *
 * Every Bun comes from its GitHub release into a folder of its own and is checked against that release's
 * SHASUMS256.txt. HOME, the state folder and `origin` (a local bare repository) are the probe's own. Exit 0 with no
 * FAILED, 1 with one, 2 when the probe itself could not run. Linux and macOS.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, closeSync, copyFileSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { compareVersions } from "../apps/host/services/updates/release-notes.ts";
import { bunFloor, bunRefusalText, readBunRefusal } from "../packages/protocol/bun-requirement.ts";
import { HC_UPDATE_FIRST } from "../packages/protocol/hc-version.ts";
import { latestTag, type UpdateStatus } from "../packages/protocol/update.ts";
import { refuseHeavyHere } from "./no-heavy-here.ts";
import { sha256 } from "./release-assets.ts";
import { corePids, isolatedHcEnv, stopTestCores } from "./test-hc.ts";
import { patiently } from "./upgrade-probe.ts";

/** What the releases that name no engines.bun (0.5.18 and before) asked for when they were installed. */
export const FIRST_FLOOR = "1.4.0";
const BUN_RELEASES = "https://github.com/oven-sh/bun/releases/download";
const TOKEN = "source-upgrade-probe";

const root = resolve(import.meta.dir, "..");
export type Verdict = "INSTALLED" | "TOLD" | "FAILED";

/** What a failed install comes to: TOLD only where the text ends in the sentence, with at most the command that said it in front. */
export function verdictOf(error: string): Verdict {
  const refusal = readBunRefusal(error);
  if (refusal === null && !error.endsWith(HC_UPDATE_FIRST)) return "FAILED";
  const sentence = refusal === null ? HC_UPDATE_FIRST : bunRefusalText(refusal);
  const before = error.slice(0, -sentence.length);
  return error.endsWith(sentence) && (before === "" || /^\S+ --bun run failed: \$ bun scripts\/typecheck\.ts\s+$/.test(before)) ? "TOLD" : "FAILED";
}

export function bunAsset(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
  if ((platform !== "linux" && platform !== "darwin") || (arch !== "x64" && arch !== "arm64")) throw new Error(`The probe runs on Linux and macOS, not ${platform} ${arch}`);
  return `bun-${platform}-${arch === "arm64" ? "aarch64" : "x64"}`;
}

/** The SHA-256 a Bun release's SHASUMS256.txt gives `file`. */
export function published(sums: string, file: string): string {
  const line = sums.split("\n").find((entry) => entry.endsWith(`  ${file}`));
  const sum = line === undefined ? undefined : /^[0-9a-f]{64}(?= )/.exec(line)?.[0];
  if (sum === undefined) throw new Error(`SHASUMS256.txt names no ${file}`);
  return sum;
}

async function run(argv: string[], cwd = root, env: Record<string, string | undefined> = process.env): Promise<string> {
  const child = Bun.spawn(argv, { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`${argv.join(" ")} exited with ${code}: ${err.trim().slice(-4000) || out.trim().slice(-4000)}`);
  return out.trim();
}
const git = (...args: string[]) => run(["git", ...args]);

async function installBun(version: string, into: string): Promise<string> {
  const asset = bunAsset();
  const at = `${BUN_RELEASES}/bun-v${version}`;
  const get = (file: string) => patiently(async (fetchFile) => {
    const response = await fetchFile(`${at}/${file}`);
    if (!response.ok) throw new Error(`${at}/${file}: ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  });
  const [zip, sums] = await Promise.all([get(`${asset}.zip`), get("SHASUMS256.txt")]);
  const want = published(new TextDecoder().decode(sums), `${asset}.zip`);
  if (sha256(zip) !== want) throw new Error(`${asset}.zip of Bun ${version} is not the file its release published`);
  mkdirSync(into, { recursive: true });
  writeFileSync(join(into, "bun.zip"), zip);
  await run(["unzip", "-q", "-j", "bun.zip", `${asset}/bun`], into);
  const bun = join(into, "bun");
  chmodSync(bun, 0o755);
  if (await run([bun, "--version"], into) !== version) throw new Error(`${bun} is not Bun ${version}`);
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
  const deadline = Date.now() + seconds * 1000;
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
  await run(["tar", "-xf", "source.tar"], into);
  await run(["cargo", "build", "--locked", "--quiet", "--target-dir", join(into, "target")], join(into, "crates", "ovis-launcher"));
  return join(into, "target", "debug", "ovis-launcher");
}

interface Plan { work: string; upstream: string; from: string; candidate: { version: string; revision: string }; hc: string | undefined; launcher: string | null }

async function probe(bunVersion: string, plan: Plan): Promise<{ verdict: Verdict; said: string }> {
  const { upstream, candidate, from } = plan;
  // short: herdr-core's socket is under it
  const work = join(plan.work, bunVersion);
  const home = join(work, "home"), state = join(work, "ovis"), checkout = join(work, "checkout"), temp = join(work, "tmp");
  for (const dir of [home, temp, ...["state", "config", "run"].map((name) => join(work, name))]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const say = (line: string) => console.log(`[${bunVersion}] ${line}`);
  const bun = await installBun(bunVersion, join(work, "bun"));
  // nothing of this process's but the PATH: no CI variable, no proxy of a test, no Ovis or herdr setting. A herdr on that
  // PATH would keep the PC on herdr, so a PC with herdr-core alone has the system's
  const env: Record<string, string> = {
    PATH: `${dirname(bun)}:${(plan.hc === undefined ? process.env["PATH"] : undefined) ?? "/usr/bin:/bin"}`, HOME: home, LANG: "C.UTF-8", TMPDIR: temp,
    XDG_CONFIG_HOME: join(work, "config"), XDG_STATE_HOME: join(work, "state"), XDG_RUNTIME_DIR: join(work, "run"), GIT_CONFIG_NOSYSTEM: "1",
  };
  await run(["git", "clone", "--quiet", "--branch", "main", upstream, checkout], work, env);
  await run(["git", "checkout", "--quiet", "-B", "main", `v${from}`], checkout, env);
  // as `bun run start` leaves it, without the page: nobody opens the old one here
  await run([bun, "install", "--frozen-lockfile"], checkout, env);
  const port = freePort(), log = join(work, "server.log"), at = `http://127.0.0.1:${port}`;
  let core: { bin: string; env: Record<string, string> } | null = null;
  if (plan.hc !== undefined) {
    let bin = home;
    for (const name of [".local", "bin"]) mkdirSync(bin = join(bin, name), { mode: 0o700 });
    bin = join(bin, "herdr-core");
    copyFileSync(plan.hc, bin);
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
    say(`v${from} runs${core === null ? "" : " on herdr-core"}; its updater looks for v${candidate.version}`);
    await until("the check is taken", 30, server, () => ask("check"));
    await until(`v${candidate.version} is on offer`, 60, server, async () => {
      const now = await status();
      if (now?.phase === "error") throw new Error(`the check failed: ${now.error}`);
      return now?.available && now.latest_revision === candidate.revision ? true : null;
    });
    await until("the install is taken", 30, server, () => ask("install", { expected_revision: candidate.revision }));
    let step: string | null = null;
    const since = Date.now();
    const ended = await until("the install ends", 600, server, async () => {
      const now = await status();
      if (now?.step && now.step !== step) say(`  ${((Date.now() - since) / 1000).toFixed(0)} s: ${step = now.step}`);
      if (now?.phase === "error" && now.error) return now;
      return now?.current_revision === candidate.revision && now.phase === "idle" ? now : null;
    });
    if (ended.phase === "error") return { verdict: verdictOf(ended.error!), said: ended.error! };
    // the old supervisor hands over to the candidate's own, which starts its bridge once more; the Rust launcher stays
    if (plan.launcher === null) await until("the candidate's supervisor takes over", 90, server, async () => {
      return /handing over to the new supervisor[\s\S]*^Managed updates:/m.test(readFileSync(log, "utf8")) ? true : null;
    });
    const running = await until("the candidate answers", 60, server, async () => { const now = await status(); return now?.current_revision === candidate.revision ? now : null; });
    const [health, build, page] = await Promise.all([get("/api/health?scope=bridge"), get("/build.json"), get("/")]);
    const built = build?.ok ? await build.json() as { revision?: unknown } : null;
    if (health?.status !== 200 || built?.revision !== candidate.revision || page?.status !== 200 || !/<html/i.test(await page.text())) {
      return { verdict: "FAILED", said: `installed, but /api/health answers ${health?.status}, /build.json names ${String(built?.revision)} and / answers ${page?.status}` };
    }
    return { verdict: "INSTALLED", said: `v${running.current_version} (${candidate.revision.slice(0, 12)}) after ${((Date.now() - since) / 1000).toFixed(0)} s, its server and page answer` };
  } catch (error) {
    return { verdict: "FAILED", said: `${error instanceof Error ? error.message : String(error)}\n${readFileSync(log, "utf8").split("\n").slice(-40).join("\n")}` };
  } finally {
    await stop(server);
    if (core !== null) await stopTestCores(core.bin, [{ env: core.env, pids }]);
  }
}

async function main(argv: string[]): Promise<number> {
  refuseHeavyHere("the source upgrade probe");
  const { values } = parseArgs({ args: argv, strict: true, allowPositionals: false,
    options: { from: { type: "string" }, bun: { type: "string", multiple: true }, candidate: { type: "string" }, hc: { type: "string" }, launcher: { type: "boolean", default: false } } });
  const revision = await git("rev-parse", `${values.candidate ?? "HEAD"}^{commit}`);
  const from = values.from?.replace(/^v/, "") ?? latestTag((await git("tag", "--merged", `${revision}^`, "--list", "v*")).split("\n"), "stable")?.slice(1);
  if (from === undefined) throw new Error("No release tag is an ancestor of the candidate: fetch the whole history with its tags");
  const old = await git("rev-parse", `v${from}^{commit}`);
  const named = (JSON.parse(await git("show", `${revision}:package.json`)) as { version: string }).version;
  // between two releases package.json still names the one before: the candidate is offered as the next
  const version = (compareVersions(named, from) ?? 0) > 0 ? named : from.replace(/\d+$/, (patch) => String(Number(patch) + 1));
  const buns = values.bun ?? [bunFloor(await git("show", `${old}:package.json`)) ?? FIRST_FLOOR];
  const work = mkdtempSync(join(process.env["RUNNER_TEMP"] || tmpdir(), "ovis-sup-"));
  try {
    const upstream = join(work, "origin.git");
    await git("init", "--quiet", "--bare", "--initial-branch=main", upstream);
    writeFileSync(join(upstream, "objects", "info", "alternates"), `${resolve(root, await git("rev-parse", "--git-common-dir"), "objects")}\n`);
    for (const [ref, commit] of [["refs/heads/main", revision], [`refs/tags/v${from}`, old], [`refs/tags/v${version}`, revision]] as const) await git("--git-dir", upstream, "update-ref", ref, commit);
    console.log(`v${from} -> v${version} (${revision.slice(0, 12)}) on Bun ${buns.join(", ")}${values.hc ? `, on ${values.hc}` : ""}${values.launcher ? ", under its Rust launcher" : ""}`);
    const launcher = values.launcher ? await buildLauncher(upstream, `v${from}`, join(work, "launcher")) : null;
    const results = await Promise.all(buns.map(async (bun) => ({ bun, ...await probe(bun, { work, upstream, from, candidate: { version, revision }, hc: values.hc, launcher }) })));
    for (const { bun, verdict, said } of results) console.log(`${verdict}  Bun ${bun}: ${said}`);
    return results.some(({ verdict }) => verdict === "FAILED") ? 1 : 0;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try { process.exit(await main(process.argv.slice(2))); }
  catch (error) { console.error(`source-upgrade-probe: ${error instanceof Error ? error.message : String(error)}`); process.exit(2); }
}
