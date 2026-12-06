/**
 * One agent, one host: the agent-matrix run. Starts everything of its own under a short temp root (a HOME, XDG
 * folders, a herdr-core session and an Ovis server on 127.0.0.1, all from this checkout), drives the scenarios of
 * scripts/agent-matrix/scenarios.ts through the server's HTTP API and a headless Chrome, and writes
 * `<out>/results.json` with a verdict per scenario plus screenshots and the server log beside it.
 *
 *   bun scripts/agent-matrix/run.ts --agent claude --out ~/am-out/claude [--model on]
 *
 * --model on lets the agent reach its model: the endpoint and key come from the 0600 file AGENT_MATRIX_KEY_FILE
 * names (DEEPSEEK_API_KEY, DEEPSEEK_BASE_URL ending in /v1, ANTHROPIC_BASE_URL, AGENT_MATRIX_MODEL), are handed to the agent's own pane only, and are scrubbed from
 * every file this run writes. Without it (the default) the agent is pointed at a closed local port, so no model call
 * leaves the host and only the scenarios that need no model reply run.
 *
 * Nothing of the user's is read or written: no real HOME, agent config, Ovis state or herdr/hc session. Only the
 * processes this run started are stopped, by the PIDs it recorded.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Browser } from "playwright-core";
import { chromePath } from "../chrome-path.ts";
import { AGENTS, type AgentSpec, type ModelEndpoint } from "./agents.ts";
import { SCENARIOS, type Context, type Verdict } from "./scenarios.ts";

const { values } = parseArgs({ options: { agent: { type: "string" }, out: { type: "string" }, model: { type: "string", default: "off" }, only: { type: "string" } } });
const kind = values.agent ?? "";
const out = values.out ?? "";
if (!kind || !out) throw new Error("usage: bun scripts/agent-matrix/run.ts --agent <kind> --out <dir> [--model on] [--only a,b]");
const spec: AgentSpec | undefined = AGENTS[kind];
if (!spec) throw new Error(`unknown agent ${kind}; known: ${Object.keys(AGENTS).join(", ")}`);
mkdirSync(out, { recursive: true });

/** The secret values of the key file: scrubbed from everything written. */
const secrets: string[] = [];
function readEndpoint(): ModelEndpoint | null {
  if (values.model !== "on") return null;
  const file = process.env["AGENT_MATRIX_KEY_FILE"];
  if (!file) throw new Error("--model on needs AGENT_MATRIX_KEY_FILE");
  const vars = Object.fromEntries(readFileSync(file, "utf8").split("\n").filter((line) => line.includes("=")).map((line) => {
    const at = line.indexOf("=");
    return [line.slice(0, at).trim(), line.slice(at + 1).trim().replace(/^["']|["']$/g, "")];
  }));
  const key = vars["DEEPSEEK_API_KEY"];
  if (!key) throw new Error("the key file has no DEEPSEEK_API_KEY");
  secrets.push(key);
  const openaiBase = (vars["DEEPSEEK_BASE_URL"] || "https://api.deepseek.com/v1").replace(/\/+$/, "");
  return {
    key,
    openaiBase,
    anthropicBase: (vars["ANTHROPIC_BASE_URL"] || openaiBase.replace(/\/v1$/, "")).replace(/\/+$/, ""),
    model: vars["AGENT_MATRIX_MODEL"] || "deepseek-chat",
  };
}
const endpoint = readEndpoint();
const redact = (text: string): string => secrets.reduce((acc, secret) => acc.split(secret).join("<redacted>"), text);
const write = (name: string, text: string) => writeFileSync(join(out, name), redact(text));

// short: hc's and Chrome's sockets live under it (107 bytes at most)
const root = mkdtempSync("/tmp/am-");
const dirs = { home: join(root, "h"), config: join(root, "c"), state: join(root, "s"), data: join(root, "d"), cache: join(root, "k"), run: join(root, "r"), ovis: join(root, "o"), prefix: join(root, "p"), work: join(root, "w"), tmp: join(root, "t") };
for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
chmodSync(dirs.run, 0o700);

const NO_UNIX_DIAG = "host kernel has no UNIX_DIAG: peer sockets unreadable";
/**
 * Whether this host's kernel names a unix stream's peer, as Ovis's socket-peer session proofs need (they read
 * `ss -xHn state established`, server/unix-peer.ts): null when it does, else why not. Asked of a connected pair of
 * the run's own; a kernel built without CONFIG_UNIX_DIAG lists the pair with peer 0.
 */
async function peerLookup(): Promise<string | null> {
  const path = join(dirs.run, "peer.sock");
  let accepted!: () => void;
  const connected = new Promise<void>((resolve) => { accepted = resolve; });
  let listener: ReturnType<typeof Bun.listen> | null = null;
  let client: Awaited<ReturnType<typeof Bun.connect>> | null = null;
  try {
    listener = Bun.listen({ unix: path, socket: { open: () => accepted(), data() {} } });
    client = await Bun.connect({ unix: path, socket: { data() {} } });
    await connected;
    const ss = await Bun.$`ss -xHn state established`.quiet().nothrow();
    if (ss.exitCode !== 0) return `ss exited ${ss.exitCode}: peer sockets unreadable`;
    const rows = ss.stdout.toString().split("\n").filter((line) => line.includes(path));
    if (rows.length === 0) return `ss lists no socket of ${path}: peer sockets unreadable`;
    return rows.some((row) => /\*\s+-?[1-9]\d*\s*$/.test(row)) ? null : NO_UNIX_DIAG;
  } catch (error) {
    return `peer lookup check failed (${error instanceof Error ? error.message : String(error)}): peer sockets unreadable`;
  } finally {
    client?.end();
    listener?.stop(true);
  }
}
const peerProblem = await peerLookup();
if (peerProblem) console.log(`[agent-matrix] ${peerProblem}`);

const remote = join(process.env["HOME"] ?? "", "ovis-remote", "bin");
const local = join(process.env["HOME"] ?? "", ".local", "bin");
const hcBin = [join(remote, "herdr-core"), join(local, "herdr-core")].find(existsSync);
if (!hcBin) throw new Error("no herdr-core in ~/ovis-remote/bin or ~/.local/bin");
// npm-installed agents need node; on the VMs it comes from nvm, which a non-login ssh PATH lacks
const nvm = join(process.env["HOME"] ?? "", ".nvm", "versions", "node");
const nodeBin = Bun.which("node") ?? (existsSync(nvm) ? readdirSync(nvm).sort(Bun.semver.order).map((v) => join(nvm, v, "bin", "node")).filter(existsSync).at(-1) : undefined);
if (!nodeBin) throw new Error("no node on PATH or in ~/.nvm");

/** The environment of everything this run starts: none of the caller's HOME, XDG, HC_* or herdr variables. */
const env: Record<string, string> = {
  PATH: [join(dirs.prefix, "bin"), join(dirs.home, ".local", "bin"), remote, local, dirname(process.execPath), dirname(nodeBin), "/usr/local/bin", "/usr/bin", "/bin"].join(":"),
  HOME: dirs.home,
  USER: process.env["USER"] ?? "ubuntu",
  LANG: "en_US.UTF-8",
  TERM: "xterm-256color",
  SHELL: "/bin/bash",
  TMPDIR: dirs.tmp,
  XDG_CONFIG_HOME: dirs.config,
  XDG_STATE_HOME: dirs.state,
  XDG_DATA_HOME: dirs.data,
  XDG_CACHE_HOME: dirs.cache,
  XDG_RUNTIME_DIR: dirs.run,
  HC_SESSION: "am",
  HC_SOCKET: join(dirs.run, "hc.sock"),
  OVIS_RUNTIME: "herdr-core",
  OVIS_HC_BIN: hcBin,
  OVIS_STATE_DIR: dirs.ovis,
  OVIS_TELEMETRY: "0",
  OVIS_NO_OPEN: "1",
  HOST: "127.0.0.1",
  NPM_CONFIG_PREFIX: dirs.prefix,
  NPM_CONFIG_UPDATE_NOTIFIER: "false",
  ...spec.noUpdateEnv,
};

interface ScenarioResult { id: string; title: string; verdict: Verdict; note: string; evidence: string[]; ms: number }
const results: ScenarioResult[] = [];
const started: { name: string; pid: number }[] = [];
let server: ReturnType<typeof Bun.spawn> | null = null;
let browser: Browser | null = null;
const t0 = Date.now();
let version: string | null = null;
let setupError: string | null = null;
let finishing: Promise<void> | null = null;
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
  process.on(signal, () => {
    setupError ??= `stopped by ${signal}`;
    void finish().finally(() => process.exit(143));
  });
}

async function freePort(): Promise<number> {
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const port = probe.port as number;
  await probe.stop(true);
  return port;
}

let serverPort = 0;
async function startServer(): Promise<string> {
  const port = serverPort ||= await freePort();
  const writer = Bun.file(join(dirs.tmp, `server-${started.filter((s) => s.name === "server").length}.log`)).writer();
  server = Bun.spawn(["bun", "run", "server/index.ts"], { cwd: process.cwd(), env: { ...env, PORT: String(port) }, stdout: "pipe", stderr: "pipe" });
  started.push({ name: "server", pid: server.pid });
  let listening!: () => void;
  const ready = new Promise<void>((resolve) => { listening = resolve; });
  for (const stream of [server.stdout, server.stderr] as ReadableStream<Uint8Array>[]) {
    void (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of stream) {
        const text = decoder.decode(chunk);
        writer.write(text);
        writer.flush();
        if (text.includes("Ovis listening on")) listening();
      }
    })();
  }
  const exited = server.exited.then((code) => { throw new Error(`the server exited ${code} before it listened`); });
  await Promise.race([ready, exited, Bun.sleep(120_000).then(() => { throw new Error("the server did not listen within 120 s"); })]);
  return `http://127.0.0.1:${port}`;
}

async function stopServer(): Promise<void> {
  const running = server;
  server = null;
  if (!running || running.exitCode !== null) return;
  running.kill("SIGTERM");
  // the server drains, then stops its herdr-core (server/index.ts shutdown)
  const stopped = await Promise.race([running.exited.then(() => true), Bun.sleep(20_000).then(() => false)]);
  if (!stopped) running.kill("SIGKILL");
}

async function stopCore(): Promise<string> {
  if (!existsSync(env["HC_SOCKET"]!)) return "core socket gone";
  const stop = Bun.spawn([hcBin!, "server", "stop"], { env, stdout: "pipe", stderr: "pipe" });
  const code = await Promise.race([stop.exited, Bun.sleep(15_000).then(() => -1)]);
  return `hc server stop exited ${code}`;
}

try {
  const setup = await spec.setup({ env, dirs, endpoint, run: runIn });
  version = setup.version;
  const built = await runIn(["bun", "run", "build"], { cwd: process.cwd(), timeoutMs: 900_000 });
  if (built.code !== 0) throw new Error(`bun run build exited ${built.code}: ${built.out.slice(-600)}`);
  const origin = await startServer();
  browser = await chromium.launch({ executablePath: chromePath(), args: ["--no-sandbox"], env: { ...env, TMPDIR: dirs.tmp } });
  const only = values.only ? new Set(values.only.split(",")) : null;
  const context: Context = { origin, spec, env, dirs, browser, out, endpoint, launchEnv: setup.launchEnv, ...(setup.launchArgs ? { launchArgs: setup.launchArgs } : {}), ...(setup.startKeys ? { startKeys: setup.startKeys } : {}), write, state: {}, restartServer: async () => { await stopServer(); return startServer(); } };
  for (const scenario of SCENARIOS) {
    if (only && !only.has(scenario.id)) continue;
    const started = Date.now();
    let result: { verdict: Verdict; note: string; evidence?: string[] };
    if (scenario.needsModel && !endpoint) result = { verdict: "SKIP", note: "needs a model reply; run with --model on" };
    else if (scenario.readsChat && spec.chatNeedsPeerProof && peerProblem) result = { verdict: "SKIP", note: `${peerProblem} (Ovis binds ${kind}'s chat through a socket-peer proof)` };
    else if (!["boot", "launch"].includes(scenario.id) && !context.state.paneId) result = { verdict: "SKIP", note: "the agent did not start (see launch)" };
    else {
      const na = scenario.applies?.(spec) ?? null;
      if (na) result = { verdict: "N/A", note: na };
      else {
        try {
          result = await Promise.race([scenario.run(context), Bun.sleep(scenario.timeoutMs ?? 180_000).then(() => ({ verdict: "FAIL" as const, note: `timed out after ${(scenario.timeoutMs ?? 180_000) / 1000} s` }))]);
        } catch (error) {
          result = { verdict: "FAIL", note: error instanceof Error ? `${error.message}` : String(error) };
        }
      }
    }
    results.push({ id: scenario.id, title: scenario.title, verdict: result.verdict, note: redact(result.note), evidence: result.evidence ?? [], ms: Date.now() - started });
    console.log(`[agent-matrix] ${kind} ${scenario.id}: ${result.verdict} ${redact(result.note).slice(0, 200)}`);
  }
} catch (error) {
  setupError = redact(error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error));
  console.error(`[agent-matrix] ${kind} setup failed: ${setupError}`);
} finally {
  await finish();
  // the scenarios' timeout timers would keep the process alive for minutes after the teardown
  process.exit(setupError ? 1 : 0);
}

/** The run's teardown, once, whether it ends normally or is stopped by a signal (its core outlives a killed server). */
function finish(): Promise<void> {
  return finishing ??= teardown();
}

async function teardown(): Promise<void> {
  const cleanup: string[] = [];
  try { await browser?.close(); cleanup.push("browser closed"); } catch (error) { cleanup.push(`browser close failed: ${error}`); }
  try { await stopServer(); cleanup.push("server stopped"); } catch (error) { cleanup.push(`server stop failed: ${error}`); }
  try { cleanup.push(await stopCore()); } catch (error) { cleanup.push(`core stop failed: ${error}`); }
  try { cleanup.push(await stopStragglers()); } catch (error) { cleanup.push(`straggler stop failed: ${error}`); }
  for (const { name, pid } of started) {
    let alive = false;
    try { process.kill(pid, 0); alive = true; } catch {}
    cleanup.push(`${name} pid ${pid} ${alive ? "STILL ALIVE" : "gone"}`);
  }
  for (const name of ["server-0.log", "server-1.log", "server-2.log"]) {
    try { write(name, readFileSync(join(dirs.tmp, name), "utf8")); } catch {}
  }
  try { rmSync(root, { recursive: true, force: true }); cleanup.push(`removed ${root}`); } catch (error) { cleanup.push(`rm ${root} failed: ${error}`); }
  const summary = {
    agent: kind,
    version,
    model: endpoint ? "deepseek" : "off",
    revision: (await Bun.$`git rev-parse HEAD`.quiet().nothrow().text()).trim(),
    host: (await Bun.$`hostname`.quiet().nothrow().text()).trim(),
    startedAt: new Date(t0).toISOString(),
    seconds: Math.round((Date.now() - t0) / 1000),
    setupError,
    peerLookup: peerProblem,
    results,
    cleanup,
  };
  write("results.json", JSON.stringify(summary, null, 2));
  console.log(`[agent-matrix] ${kind}: ${results.filter((r) => r.verdict === "PASS").length} pass, ${results.filter((r) => r.verdict === "FAIL").length} fail; ${cleanup.join("; ")}`);
}

/**
 * What an agent left running after its core stopped (Prime Agent's daemon, a keyring daemon an agent started): the
 * processes whose HOME is this run's own, a folder no other run has, each stopped by the pid read here.
 */
async function stopStragglers(): Promise<string> {
  const ours = (): number[] => readdirSync("/proc").filter((name) => /^\d+$/.test(name)).map(Number).filter((pid) => {
    try { return readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(`HOME=${dirs.home}`); } catch { return false; }
  });
  const found = ours();
  for (const pid of found) { try { process.kill(pid, "SIGTERM"); } catch {} }
  const deadline = Date.now() + 10_000;
  while (ours().length > 0 && Date.now() < deadline) await Bun.sleep(250);
  const left = ours();
  for (const pid of left) { try { process.kill(pid, "SIGKILL"); } catch {} }
  return found.length === 0 ? "no stragglers" : `stragglers ${found.join(" ")} stopped${left.length ? ` (${left.join(" ")} killed)` : ""}`;
}

async function runIn(command: string[], options: { cwd?: string; timeoutMs?: number } = {}): Promise<{ code: number; out: string }> {
  const child = Bun.spawn(command, { cwd: options.cwd ?? dirs.work, env, stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs ?? 600_000);
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  clearTimeout(timer);
  const text = `$ ${command.join(" ")}\n${stdout}${stderr}\n[exit ${code}]\n`;
  const previous = existsSync(join(out, "setup.log")) ? readFileSync(join(out, "setup.log"), "utf8") : "";
  write("setup.log", previous + text);
  return { code, out: stdout + stderr };
}
