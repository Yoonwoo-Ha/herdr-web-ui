import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assetsFor, ensureBuiltClient } from "../built-client.ts";
import { IsolatedCore, coreFolder, stoppedCleanly } from "../test-hc.ts";
import { coreBin, repo } from "./machine.ts";

export const PROMPT = "OVIS_BENCH> ";

/** A herdr-core, and an Ovis host process on it, that belong to this run alone. */
export interface LiveStack {
  readonly origin: string;
  /** the host process, for its CPU time */
  readonly hostPid: number;
  /** the folder new panes start in */
  readonly home: string;
  /** the host's state folder */
  readonly stateDir: string;
  /** whether the host has said it runs its terminals on the Rust PTY host; without one it mirrors herdr's, a slower path */
  ptyHost(): boolean;
  post<T>(path: string, body: unknown): Promise<T>;
  snapshot(): Promise<Snapshot>;
}

export interface Snapshot {
  readonly workspaces: readonly { readonly workspace_id: string }[];
  readonly tabs: readonly { readonly tab_id: string; readonly workspace_id: string }[];
  readonly panes: readonly { readonly pane_id: string; readonly tab_id: string; readonly workspace_id: string }[];
}

function hcBin(): string {
  const found = coreBin();
  assert.ok(existsSync(found), `no herdr-core executable (${found}): set OVIS_HC_BIN`);
  return found;
}

/** Reads what the host prints for as long as it runs, so its pipe never fills: where it listens, and all it said. */
function follow(host: Bun.Subprocess<"ignore", "pipe", "inherit">): { origin: Promise<string>; said(): string } {
  let text = "";
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const read = async (): Promise<void> => {
    const decoder = new TextDecoder();
    for await (const bytes of host.stdout) {
      text += decoder.decode(bytes, { stream: true });
      const found = /Ovis listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(text);
      if (found) resolve(found[1]!);
    }
    throw new Error(`the host ended before listening: ${text.slice(-2000)}`);
  };
  read().catch(reject);
  return { origin: promise, said: () => text };
}

/**
 * Starts the stack in a scratch folder under /tmp (a short path: the core's socket and Chromium's both have a length
 * limit), runs `run`, and stops what it started by the process it recorded: the host by its own pid, the core through
 * scripts/test-hc.ts, which kills only a pid it proved to be this core's. Nothing of the user's herdr-core, home, state
 * folder or account is read: the environment the core and the host get holds none of this process's HOME, XDG or HC
 * variables, the account service and telemetry are off, and the host listens on a free loopback port. `tree` is the
 * checkout whose host runs and whose web client is built and served: this one, or a base tree measured beside it.
 */
export async function withLiveStack<T>(label: string, run: (stack: LiveStack) => Promise<T>, tree: string = repo): Promise<T> {
  // A client named to this run (OVIS_TEST_CLIENT_DIR, OVIS_ASSETS) is this tree's: another tree is always built, or the
  // pair would serve one client from both hosts and could not show a client-side difference.
  const dist = await ensureBuiltClient(label, tree === repo ? { root: tree } : { root: tree, env: { ...process.env, OVIS_TEST_CLIENT_DIR: undefined, OVIS_ASSETS: undefined } });
  const bin = hcBin();
  const scratch = mkdtempSync(join("/tmp", "ob-"));
  const folder = coreFolder(scratch);
  folder.env["SHELL"] = "/bin/bash";
  const home = folder.env["HOME"]!;
  writeFileSync(join(home, ".bashrc"), `PS1='${PROMPT}'\nPROMPT_COMMAND=''\n`);
  writeFileSync(join(home, ".bash_profile"), "source ~/.bashrc\n");
  const stateDir = join(scratch, "ovis-state");
  mkdirSync(stateDir, { mode: 0o700 });
  const core = new IsolatedCore(bin, folder);
  let host: Bun.Subprocess<"ignore", "pipe", "inherit"> | null = null;
  let left: string | null = null;
  let result: T;
  try {
    await core.start();
    host = Bun.spawn([process.execPath, join(tree, "apps", "host", "index.ts")], {
      cwd: tree, stdin: "ignore", stdout: "pipe", stderr: "inherit",
      env: {
        ...core.env, TMPDIR: scratch, OVIS_STATE_DIR: stateDir, OVIS_HC_BIN: bin, OVIS_RUNTIME: "herdr-core",
        OVIS_ASSETS: assetsFor(dist), OVIS_ACCOUNT_SERVICE_URL: "off", OVIS_TELEMETRY: "0", HOST: "127.0.0.1", PORT: "0",
        // the Chrome an agent's browser control starts, where the run names one (and runs it without a sandbox in a container)
        ...(process.env["OVIS_CHROME_PATH"] ? { OVIS_CHROME_PATH: process.env["OVIS_CHROME_PATH"] } : {}),
        ...(process.env["OVIS_BROWSER_WINDOW"] ? { OVIS_BROWSER_WINDOW: process.env["OVIS_BROWSER_WINDOW"] } : {}),
        ...(process.env["OVIS_BROWSER_NO_SANDBOX"] ? { OVIS_BROWSER_NO_SANDBOX: process.env["OVIS_BROWSER_NO_SANDBOX"] } : {}),
      },
    });
    const output = follow(host);
    const origin = await output.origin;
    const headers = { origin, "content-type": "application/json", "x-herdr-machine": "1" };
    const stack: LiveStack = {
      origin, hostPid: host.pid, home, stateDir,
      ptyHost: () => output.said().includes("PTY host: Rust ("),
      async post<R>(path: string, body: unknown): Promise<R> {
        const response = await fetch(`${origin}${path}`, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
        assert.ok(response.ok, `${path} answered ${response.status}: ${await response.clone().text()}`);
        return await response.json() as R;
      },
      async snapshot() {
        const response = await fetch(`${origin}/api/session`, { headers, signal: AbortSignal.timeout(20_000) });
        assert.ok(response.ok, `/api/session answered ${response.status}`);
        return (await response.json() as { snapshot: Snapshot }).snapshot;
      },
    };
    result = await run(stack);
  } finally {
    if (host !== null) {
      if (host.exitCode === null) host.kill("SIGTERM");
      if (!(await Promise.race([host.exited.then(() => true), Bun.sleep(10_000).then(() => false)]))) {
        host.kill("SIGKILL");
        await host.exited;
      }
      console.error(`[bench] CLEANUP ${label}: host pid ${host.pid} exited ${host.exitCode}`);
    }
    const report = await core.stop();
    console.error(`[bench] CLEANUP ${label}: core ${JSON.stringify(report)}`);
    // a stop that had to kill, or could not prove what it left, keeps the folder: it holds what there is to diagnose
    if (stoppedCleanly(report)) rmSync(scratch, { recursive: true, force: true });
    else {
      left = `${label}: the herdr-core did not stop cleanly (${JSON.stringify(report)}); its folder ${scratch} is kept`;
      console.error(`[bench] CLEANUP ${left}`);
    }
  }
  // what is left running would load the machine under the next measurement, so this one does not count
  if (left !== null) throw new Error(left);
  return result;
}
