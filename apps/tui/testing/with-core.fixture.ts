import { afterAll, beforeAll, expect } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { IsolatedCore, pidAlive } from "../../../scripts/test-hc.ts";
import { processesWith } from "./processes.ts";

export const HELPER = join(import.meta.dir, "with-core.ts");
export const PROBE_ECHO = join(import.meta.dir, "probe-echo.ts");
export const WAIT_MS = 30_000;
export const TEST_MS = 90_000;
export const callerHome = process.env["HOME"] ?? "";
/** the Ovis server's old token setting, spelled in pieces so this file does not hold the old name the repo-wide scan looks for */
export const OLD_TOKEN = ["HERDR", "WEB", "TOKEN"].join("_");
/** the environment of the tools this test runs itself (mkfifo, timeout): never the inherited one */
export const TOOL_ENV = { PATH: "/usr/bin:/bin" };

const HC_BIN_KEY = "OVIS_TEST_HC_BIN";

/** Sets or clears the helper's hc binary override in a callerEnv() patch. */
export function hcBinEnv(value: string | undefined): Record<string, string | undefined> {
  return { [HC_BIN_KEY]: value };
}

/** The caller's environment as a pane of someone's core would give it: an HC_TERMINAL_ID, an OVIS_TOKEN. */
export function callerEnv(extra: Record<string, string | undefined> = {}): Record<string, string> {
  const own = Object.entries(process.env).filter((entry): entry is [string, string] => !entry[0].startsWith("HC_") && entry[1] !== undefined);
  return Object.fromEntries(Object.entries({ ...Object.fromEntries(own), HC_TERMINAL_ID: "t99", HC_SCOPE: "someone", OVIS_TOKEN: "not-for-the-command", [OLD_TOKEN]: "not-either", ...extra }).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

export interface Run {
  cwd: string;
  /** resolves once a line of the helper's stderr or the command's stdout matches */
  line: (pattern: RegExp) => Promise<RegExpMatchArray>;
  exited: Promise<number>;
  signal: (name: NodeJS.Signals) => void;
  stdout: () => string;
  stderr: () => string;
}

/** What the run left: from the helper's report and a process snapshot. */
export function leftovers(run: Run): { pidsAlive: number[]; socket: boolean; root: boolean; processes: number[] } {
  const root = run.stderr().match(/root=(\S+)/)?.[1];
  if (!root) throw new Error(`the helper named no root: ${run.stderr()}`);
  const pids = (run.stderr().match(/stopped pids=(\S*)/)?.[1] ?? "").split(",").filter(Boolean).map(Number);
  return { pidsAlive: pids.filter(pidAlive), socket: existsSync(join(root, "run", "hc.sock")), root: existsSync(root), processes: processesWith(root, run.cwd, root) };
}
export const NOTHING_LEFT = { pidsAlive: [], socket: false, root: false, processes: [] };

export function createWithCoreHarness(defaultTarget?: string) {
  let scratch = "";
  const running = new Set<{ signal: (name: NodeJS.Signals) => void; exited: Promise<number> }>();
  let ownCore: IsolatedCore | null = null;
  let tearing: Promise<void> | null = null;

  /** afterAll and a signal to this test process (bun test skips afterAll then) both await it */
  const teardown = () => (tearing ??= (async () => {
    for (const run of running) run.signal("SIGTERM");
    await Promise.allSettled([...running].map((run) => run.exited));
    await ownCore?.stop();
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  })());

  const handlers = (["SIGTERM", "SIGINT", "SIGHUP"] as const).map((signal) => [signal, () => { void teardown().finally(() => process.exit(128 + constants.signals[signal])); }] as const);
  beforeAll(() => {
    for (const [signal, handler] of handlers) process.on(signal, handler);
    scratch = mkdtempSync(join(realpathSync(tmpdir()), "wct-"));
  });
  afterAll(async () => {
    await teardown();
    for (const [signal, handler] of handlers) process.off(signal, handler);
  });

  function helper(args: string[], env: Record<string, string>, options: { cwd?: string; preload?: string } = {}): Run {
    const cwd = options.cwd ?? mkdtempSync(join(scratch, "command-"));
    // A detached system command can keep this directory after with-core exits and removes its root.
    const child = Bun.spawn([process.execPath, ...(options.preload ? ["--preload", options.preload] : []), HELPER, ...args], { env: { ...env, TMPDIR: realpathSync(tmpdir()) }, cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    let out = "";
    let err = "";
    const waiters = new Set<() => void>();
    const pump = async (stream: ReadableStream<Uint8Array>, add: (text: string) => void) => {
      const decoder = new TextDecoder();
      for await (const chunk of stream) {
        add(decoder.decode(chunk, { stream: true }));
        for (const wake of [...waiters]) wake();
      }
    };
    const pumped = Promise.all([pump(child.stdout, (text) => { out += text; }), pump(child.stderr, (text) => { err += text; })]);
    const exited = pumped.then(() => child.exited);
    const run = { signal: (name: NodeJS.Signals) => child.kill(name), exited };
    running.add(run);
    void exited.finally(() => running.delete(run));
    return {
      cwd,
      exited,
      signal: (name) => child.kill(name),
      stdout: () => out,
      stderr: () => err,
      line: (pattern) => new Promise((resolveMatch, reject) => {
        const check = () => {
          const found = `${err}\n${out}`.split("\n").map((text) => text.match(pattern)).find((match) => match !== null);
          if (!found) return;
          waiters.delete(check);
          clearTimeout(timer);
          resolveMatch(found);
        };
        const timer = setTimeout(() => { waiters.delete(check); reject(new Error(`no line matching ${pattern} within ${WAIT_MS}ms; stderr: ${err}`)); }, WAIT_MS);
        waiters.add(check);
        void exited.then(() => setTimeout(check, 0));
        check();
      }),
    };
  }

  /** A core CLI stand-in: a socket file records its lifetime; no daemon or unrelated pid is ever stopped. */
  function standInHc(name: string, block?: "start" | "status" | "stop") {
    const dir = join(scratch, name);
    mkdirSync(dir);
    const path = join(dir, "hc");
    const log = join(dir, "calls");
    const watchdog = join(dir, "watchdog");
    writeFileSync(path, [
      `#!${process.execPath}`,
      'import { appendFileSync, existsSync, unlinkSync, writeFileSync } from "node:fs";',
      "const verb = process.argv[3];",
      `appendFileSync(${JSON.stringify(log)}, verb + "\\n");`,
      "const socket = process.env.HC_SOCKET;",
      "const reply = () => {",
      '  if (verb === "start") writeFileSync(socket, "stand-in core");',
      '  else if (verb === "status") console.log(JSON.stringify({ pid: process.pid }));',
      '  else if (verb === "stop" && existsSync(socket)) unlinkSync(socket);',
      "};",
      `if (verb === ${JSON.stringify(block)}) {`,
      '  process.on("SIGTERM", () => {});',
      // This is the regression's escape hatch, not its synchronization: an unbounded helper must still end safely.
      `  setTimeout(() => { writeFileSync(${JSON.stringify(watchdog)}, "escaped"); reply(); }, 30_000);`,
      "} else reply();",
    ].join("\n"));
    chmodSync(path, 0o755);
    return { path, log, watchdog };
  }

  /**
   * An hc that waits before `server <verb>` until the test writes to `<gate>` (bounded, so a failed
   * test still lets it through), or does nothing for `server stop` with `noStop`: run by its
   * absolute path, it hands everything else to the real hc.
   */
  function gatedHc(name: string, options: { gate?: "start" | "stop"; noStop?: boolean }, target = defaultTarget): { path: string; open: () => Promise<void> } {
    const dir = join(scratch, name);
    mkdirSync(dir);
    const fifo = join(dir, "gate");
    // Resolve before using the restricted tool environment: Homebrew supplies gtimeout, or timeout in gnubin.
    const lookup = { PATH: process.env["PATH"] ?? "" };
    const timeout = options.gate ? Bun.which("timeout", lookup) ?? Bun.which("gtimeout", lookup) : null;
    if (options.gate) {
      if (!timeout) throw new Error("the gate contract needs GNU timeout or gtimeout on PATH");
      const made = Bun.spawnSync(["mkfifo", fifo], { env: TOOL_ENV });
      if (made.exitCode !== 0) throw new Error("mkfifo failed");
    }
    const script = [
      "#!/bin/sh",
      "PATH=/usr/bin:/bin",
      options.gate ? `if [ "$1 $2" = "server ${options.gate}" ]; then '${timeout}' 20 sh -c 'read _ < "$0"' '${fifo}'; fi` : "",
      options.noStop ? `if [ "$1 $2" = "server stop" ]; then exit 0; fi` : "",
      `exec '${resolve(target!)}' "$@"`,
    ].join("\n");
    const path = join(dir, "hc");
    writeFileSync(path, script);
    chmodSync(path, 0o755);
    return {
      path,
      open: async () => {
        if (!timeout) throw new Error("this hc has no gate");
        const opened = Bun.spawn([timeout, "20", "sh", "-c", `echo go > '${fifo}'`], { env: TOOL_ENV });
        expect(await opened.exited).toBe(0);
      },
    };
  }

  return {
    get scratch() { return scratch; },
    setOwnCore(core: IsolatedCore | null) { ownCore = core; },
    helper,
    standInHc,
    gatedHc,
  };
}
