import { chmodSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A real Ovis for a way: apps/host as somebody starts it, with a herdr or herdr-core of its own, in a home of its own that is gone
 * afterwards. Nothing of it is scripted; what a way wants different it says as a person would, or in files of that home.
 */
export type RuntimeName = "herdr" | "herdr-core";
export interface Ovis {
  readonly url: string;
  readonly home: string;
  /** Ends Ovis without a word, as a crash does, and starts it again: the same address, state and terminals. */
  restart(): Promise<void>;
  /**
   * Ends the runtime with all of its terminals, as a crash does, and starts another one in its place. With `meanwhile` it is asked to
   * end, as by a person, and keeps what it had open; that is done before it is there again. Ovis itself may start herdr-core before that.
   */
  runtimeAnew(meanwhile?: () => Promise<void>): Promise<void>;
  /** Opens a terminal in a workspace called `name` that is no agent, and answers what makes it an agent that waits for a person. */
  terminal(name: string): Promise<() => Promise<void>>;
  /** Whom it wanted to reach outside of this PC, and when. Nobody is reached. */
  readonly reached: readonly { host: string; at: number }[];
  end(): Promise<void>;
}

const REPO = join(import.meta.dir, "../../..");
const PROGRAMS = { herdr: process.env["OVIS_HERDR_BIN"] ?? Bun.which("herdr"), "herdr-core": process.env["OVIS_TEST_HC_BIN"] ?? Bun.which("herdr-core") };

export async function until<T>(read: () => Promise<T> | T, what: string, ms = 15_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ;) {
    const value = await Promise.resolve().then(read).catch(() => undefined);
    if (value) return value;
    if (Date.now() > end) throw new Error(`Never came in ${ms / 1000} s: ${what}`);
    await Bun.sleep(50);
  }
}

/** Ends whatever has this home, also what goes on without its terminal. Another one may be started before its turn comes. */
function endAll(home: string): void {
  for (let left = true, tries = 0; left && tries < 10; tries++) {
    left = false;
    for (const line of Bun.spawnSync(["ps", "axeww", "-o", "pid=,command="]).stdout.toString().split("\n")) {
      if (!`${line} `.includes(` HOME=${home} `)) continue;
      left = true;
      try { process.kill(Number.parseInt(line, 10), "SIGKILL"); } catch { /* it ended by itself */ }
    }
  }
}

/** `programs`: a folder that is in the PATH of the terminals, as ~/.local/bin is. `more`: for its environment. */
export async function startOvis(kind: RuntimeName, programs: string | null, more: Record<string, string> = {}): Promise<Ovis> {
  const program = PROGRAMS[kind];
  if (!program) throw new Error(`No ${kind} here: OVIS_HERDR_BIN and OVIS_TEST_HC_BIN name them`);
  // the path of a socket has to be short
  const home = realpathSync(mkdtempSync(join(process.platform === "darwin" ? "/tmp" : tmpdir(), "way-")));
  for (const folder of ["config/herdr", "config/ovis", "state", "run", "ovis", "shop"]) mkdirSync(join(home, folder), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, "config/herdr/config.toml"), "[update]\nversion_check = false\nmanifest_check = false\n");
  const path = [...programs ? [programs] : [], "/usr/local/bin", "/usr/bin", "/bin"].join(":");
  // a login shell sets its PATH anew
  for (const file of [".bashrc", ".profile"]) writeFileSync(join(home, file), `export PATH='${path}'\n`);
  const reached: { host: string; at: number }[] = [], proxy = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: {
    data(socket, part) { const host = /^CONNECT ([^\s:]+)/.exec(part.toString())?.[1]; if (host) reached.push({ host, at: Date.now() }); socket.end("HTTP/1.1 502 Nobody\r\n\r\n"); },
  } });
  const spare = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() }), { port } = spare;
  await spare.stop(true);
  const env = {
    HOME: home, PATH: path, SHELL: "/bin/bash", TERM: "xterm-256color", LANG: process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8", USER: "way",
    XDG_CONFIG_HOME: join(home, "config"), XDG_STATE_HOME: join(home, "state"), XDG_RUNTIME_DIR: join(home, "run"),
    ...kind === "herdr" ? { HERDR_SOCKET_PATH: join(home, "run/herdr.sock") } : { HC_SESSION: "way", HC_SOCKET: join(home, "run/hc.sock") }, ...more,
  };
  const run = async (...args: string[]): Promise<string> => {
    const child = Bun.spawn([program, ...args], { env, cwd: home, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [out, error] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (await child.exited !== 0) throw new Error(`${kind} ${args.join(" ")}: ${error || out}`);
    return out;
  };
  const url = `http://127.0.0.1:${port}`, log = openSync(join(home, "ovis.log"), "a");
  let host: Bun.Subprocess | undefined;
  const start = async (): Promise<void> => {
    const child = host = Bun.spawn([process.execPath, "apps/host/index.ts"], { cwd: REPO, stdin: "ignore", stdout: log, stderr: log, env: {
      OVIS_COLLIE: "1", ...env, PATH: `${path}:${join(process.execPath, "..")}`, OVIS_STATE_DIR: join(home, "ovis"), OVIS_RUNTIME: kind, HOST: "127.0.0.1", PORT: String(port),
      OVIS_ACCOUNT_SERVICE_URL: "off", OVIS_TELEMETRY: "0", HTTPS_PROXY: `http://127.0.0.1:${proxy.port}`,
      ...kind === "herdr" ? { HERDR_SOCKET: join(home, "run/herdr.sock"), OVIS_HERDR_BIN: program } : { OVIS_HC_BIN: program },
    } });
    await until(async () => { if (child.exitCode !== null) return "ended"; const { runtime } = await (await fetch(`${url}/api/health?scope=bridge`)).json() as { runtime?: string }; return runtime === kind; }, "Ovis answers", 60_000);
    if (child.exitCode !== null) throw new Error(`Ovis did not start: ${readFileSync(join(home, "ovis.log"), "utf8").slice(-2_000)}`);
  };
  let server: Bun.Subprocess | undefined;
  const herdr = async (): Promise<void> => {
    rmSync(join(home, "run/herdr.sock"), { force: true });
    server = Bun.spawn([program, "server"], { env, cwd: home, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    await until(() => existsSync(join(home, "run/herdr.sock")), "herdr");
  };
  const end = async (): Promise<void> => {
    host?.kill("SIGKILL");
    await host?.exited;
    if (kind === "herdr-core") await run("server", "stop").catch(() => {});
    endAll(home);
    proxy.stop(true);
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  };
  try {
    if (kind === "herdr") await herdr(); else await run("server", "start");
    await start();
  } catch (error) { await end(); throw error; }
  return {
    url, home, reached, end,
    async restart() { host!.kill("SIGKILL"); await host!.exited; await start(); },
    async runtimeAnew(meanwhile) {
      if (meanwhile) {
        await run("server", "stop");
        if (kind === "herdr") await server!.exited;
        await meanwhile();
        if (kind === "herdr") await herdr(); else await run("server", "start");
      } else if (kind === "herdr") { server!.kill("SIGKILL"); await server!.exited; await herdr(); } else { await run("server", "stop"); await run("server", "start"); }
    },
    async terminal(name) {
      const cwd = join(home, "shop");
      if (kind === "herdr") {
        const { result: { root_pane: { pane_id } } } = JSON.parse(await run("workspace", "create", "--cwd", cwd, "--label", name)) as { result: { root_pane: { pane_id: string } } };
        return async () => { await run("pane", "report-agent", "--source", "way", "--agent", "claude", "--state", "blocked", pane_id); };
      }
      // as an agent tells its state itself (OSC 7501)
      await run("run", "--bg", "--no-parent", "--cwd", cwd, "--label", "herdr.space=1", "--label", `ovis.workspace=${name}`, "sh", "-c", "while [ ! -e ~/asks ]; do sleep 0.2; done; printf '\\033]7501;state=blocked:app=claude-code\\033\\\\'; sleep 600");
      return async () => { writeFileSync(join(home, "asks"), ""); };
    },
  };
}

/** A program of its own called `name` in a folder, made of a script: whoever looks at what runs in a terminal sees that name. */
export function programOf(name: string, script: string, folder = mkdtempSync(join(tmpdir(), "way-programs-"))): string {
  const { exitCode, stderr } = Bun.spawnSync([process.execPath, "build", "--compile", script, "--outfile", join(folder, name)]);
  if (exitCode !== 0) throw new Error(`${name} was not built: ${stderr.toString()}`);
  chmodSync(join(folder, name), 0o755);
  return folder;
}
