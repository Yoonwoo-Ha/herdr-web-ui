import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ask } from "./ask.ts";
import { core } from "./core.ts";
import type { Machine } from "./core-line.ts";
import { herdr } from "./herdr.ts";
import type { Runtime } from "./runtime.ts";

/**
 * For tests: a real herdr and a real herdr-core, each started in a folder of its own and gone after the test. In CI
 * herdr-core is there only in the job that sets OVIS_TEST_HC_BIN.
 */
export const HERDR = process.env["OVIS_HERDR_BIN"] ?? Bun.which("herdr") ?? undefined;
const HC = process.env["OVIS_TEST_HC_BIN"];

export interface Live extends AsyncDisposable {
  runtime: Runtime;
  /** herdr-core: as another Ovis has it. */
  runtimeOfAnother?(sizes?: string): Runtime;
  root: string;
  env: Record<string, string | undefined>;
  socket: string;
  /** Runs a program in a workspace of its own and answers its pane. */
  open(folder: string, argv: readonly string[]): Promise<string>;
  /** Ends the runtime without a word to its terminals. */
  kill(): Promise<unknown>;
  /** herdr: ends it as one ends a program, and starts it with what it kept. */
  startAnew?(): Promise<void>;
}

/** A socket's path has to be short, which the temp folder of a Mac is not. */
const FOLDERS = process.platform === "win32" ? tmpdir() : "/tmp";
// what a test left that ran out of time or was stopped: who made it stands in its name
for (const name of readdirSync(FOLDERS)) {
  const maker = Number(/^next-(\d+)-/.exec(name)?.[1]);
  try {
    if (maker) process.kill(maker, 0);
  } catch (error) {
    if ((error as { code?: string }).code !== "ESRCH") continue;
    try { clear(join(FOLDERS, name)); } catch { /* somebody else's */ }
  }
}

function place(): { root: string; env: Record<string, string | undefined> } {
  const root = realpathSync(mkdtempSync(join(FOLDERS, `next-${process.pid}-`)));
  process.on("exit", () => clear(root));
  for (const folder of ["config", "state", "run"]) mkdirSync(join(root, folder), { mode: 0o700 });
  return { root, env: {
    PATH: process.env["PATH"], HOME: root, SHELL: "/bin/sh", TERM: "xterm-256color", LANG: process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8", HC_SESSION: "next", CLAUDE_CONFIG_DIR: join(root, "claude"),
    XDG_CONFIG_HOME: join(root, "config"), XDG_STATE_HOME: join(root, "state"), XDG_RUNTIME_DIR: join(root, "run"),
  } };
}

/**
 * Ends all that was started in there and removes the folder. Some programs leave one of their own behind, as Codex does
 * its daemon, which would write thousands of files there for days: each is known by its home.
 */
function clear(root: string): void {
  if (!existsSync(root)) return;
  if (process.platform !== "win32") {
    // one may start another before its turn comes
    for (let left = true, tries = 0; left && tries < 10; tries++) {
      left = false;
      for (const line of Bun.spawnSync(["ps", "axeww", "-o", "pid=,command="]).stdout.toString().split("\n")) {
        if (!`${line} `.includes(` HOME=${root} `)) continue;
        left = true;
        try { process.kill(Number.parseInt(line, 10), "SIGKILL"); } catch { /* it ended by itself */ }
      }
    }
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}

/** Asks until the answer is as wanted. */
export async function until<T>(read: () => Promise<T> | T, wanted: (value: T) => boolean = Boolean, ms = 15_000): Promise<T> {
  for (const end = Date.now() + ms; ;) {
    const value = await Promise.resolve().then(read).catch(() => undefined);
    if (value !== undefined && wanted(value)) return value;
    if (Date.now() > end) throw new Error(`Never came: ${JSON.stringify(value)}`);
    await Bun.sleep(25);
  }
}

/** `windows`: as it is opened there, which works here too. */
async function startHerdr(windows = false): Promise<Live> {
  const { root, env } = place();
  const begin = () => Bun.spawn([HERDR!, "--session", "next", "server"], { env, stdout: "ignore", stderr: "ignore" });
  let server = begin();
  const socket = join(root, "config/herdr/sessions/next/herdr.sock");
  const kill = (): Promise<unknown> => { server.kill(); return server.exited; };
  const end = async (): Promise<void> => { await kill(); clear(root); };
  await until(() => ask(socket, "ping")).catch(async (error: unknown) => { await end(); throw error; });
  return {
    runtime: herdr(socket, [HERDR!], windows), root, env, socket, kill,
    async startAnew() { await kill(); server = begin(); await until(() => ask(socket, "ping")); },
    async open(folder, argv) {
      const { root_pane: { pane_id } } = await ask(socket, "workspace.create", { cwd: folder }) as { root_pane: { pane_id: string } };
      const line = argv.map((word) => `'${word.replaceAll("'", `'\\''`)}'`).join(" ");
      await ask(socket, "pane.send_text", { pane_id, text: `exec ${line}\r` });
      return pane_id;
    },
    [Symbol.asyncDispose]: end,
  };
}

const hcIn = (env: Live["env"]) => async (...args: string[]): Promise<string> => {
  const child = Bun.spawn([HC!, ...args], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [out, error] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (await child.exited !== 0) throw new Error(`hc ${args.join(" ")}: ${error}`);
  return out;
};

async function startCore(): Promise<Live> {
  const { root, env } = place(), hc = hcIn(env);
  const socket = join(root, "run/herdr-core/next.sock");
  const end = async (): Promise<void> => {
    await hc("server", "stop").catch(() => undefined);
    clear(root);
  };
  await hc("server", "start").catch(async (error: unknown) => { await end(); throw error; });
  return {
    runtime: core(socket), runtimeOfAnother: (sizes) => core(socket, undefined, null, undefined, sizes), root, env, socket,
    open: async (folder, argv) => (JSON.parse(await hc("run", "--bg", "--no-parent", "--cwd", folder, ...argv)) as { address: string }).address,
    // not `server stop`, which ends the terminals first and answers for a moment that there are none
    kill: async () => process.kill((await ask(socket, "server.status") as { pid: number }).pid, "SIGKILL"),
    [Symbol.asyncDispose]: end,
  };
}

/** Another machine of the herdr-core `here`, with a core and a home of its own (`root`), which that reaches by a command in place of ssh. Its shells are Bash, which reads a `.bashrc` there. */
export async function startLab(here: Live): Promise<{ root: string; machine: Machine } & AsyncDisposable> {
  const { root, env } = place(), bin = join(root, "bin"), via = join(bin, "to-lab"), own = { ...env, SHELL: Bun.which("bash") ?? env["SHELL"], PATH: `${bin}:${env["PATH"]}` }, [hc, hcHere] = [hcIn(own), hcIn(here.env)];
  mkdirSync(bin);
  // the one that comes in looks for it by this name
  symlinkSync(HC!, join(bin, "herdr-core"));
  writeFileSync(via, `#!/bin/sh\nexec env -i ${Object.entries(own).map(([name, value]) => `${name}='${value?.replaceAll("'", `'\\''`)}'`).join(" ")} sh -c "$1"\n`, { mode: 0o755 });
  // as long as it is known there it is started again by whoever asks for it
  const end = async (): Promise<void> => { await hcHere("machine", "rm", "lab").catch(() => undefined); await hc("server", "stop").catch(() => undefined); clear(root); };
  try {
    await hc("server", "start");
    await hcHere("machine", "add", "--name", "lab", "--via", via);
    const { machines: [machine] } = JSON.parse(await hcHere("machine", "ls", "--json")) as { machines: Machine[] };
    return { root, machine: machine!, [Symbol.asyncDispose]: end };
  } catch (error) { await end(); throw error; }
}

/** Each runtime, for `it.each`-like loops: whether it is here, and how to start one. */
export const LIVE = [
  { name: "herdr", here: Boolean(HERDR), start: () => startHerdr() },
  { name: "herdr-core", here: Boolean(HC), start: startCore },
] as const;
export const LIVE_ON_WINDOWS = { name: "herdr as on Windows", here: Boolean(HERDR), start: () => startHerdr(true) } as const;
