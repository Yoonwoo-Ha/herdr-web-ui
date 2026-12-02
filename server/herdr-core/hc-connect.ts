/**
 * Starting `hc connect` as a child process, the one place this side runs hc: the transport a
 * `HcConnection` (connection.ts) reads and writes. It refuses a test process that would reach the
 * user's own core, and keeps this server's own variables out of the environment of a core that
 * `hc connect` starts. connection.ts itself stays free of the server's other code.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { liveSessionsRefused } from "../herdr/test-session.ts";
import { startInteractiveWindowsHerdr, windowsSessionId } from "../windows-herdr-start.ts";
import { HcError, type HcTransport } from "./connection.ts";
import { userCore } from "./core-socket.ts";

/**
 * This server's own variables (its port and address, OVIS_* settings and tokens, the plugin launch's):
 * a core that `hc connect` starts keeps its environment for every pane, where a dev server would take
 * Ovis's PORT. So is the herdr pane Ovis was started from (HERDR_ENV, its pane, tab, workspace and
 * socket): an agent in a core's pane would take that pane's reports (#3260). The rest is the user's
 * (LANG, SHELL, SSH_AUTH_SOCK, Windows' own) and stays.
 */
export const SERVER_ENV = /^(?:PORT|HOST|OVIS_.*|HERDR_WEB_.*|HERDR_PLUGIN_.*|HERDR_(?:ENV|PANE_ID|TAB_ID|WORKSPACE_ID|SOCKET_PATH|AGENT|BIN_PATH))$/i;

/** what tells hc which core it is: the rest of a Windows core's environment is the user's own (startWindowsCore) */
const CORE_SETTINGS = /^(?:HC_.*|XDG_.*)$/i;

/** how long a core started for a connection may take to answer */
const CORE_START_WITHIN_MS = 30_000;

/** `hc connect` as a child process (in `env`, else this process's, either without SERVER_ENV); a program that cannot be started is an HcError (`closed`). */
export function spawnHcConnect(bin: string, env?: Record<string, string | undefined>): HcTransport {
  // runtime.ts hands out this path that cannot exist while a moved hc is found again
  if (bin === "/dev/null/herdr-core-moved") throw new HcError("closed", "herdr-core moved (an update?), and Ovis is looking for it again: try again in a moment");
  // a process that asked for an isolated herdr never reaches the user's default core, however it is named
  if (liveSessionsRefused(process.env) && userCore(env ?? process.env)) {
    throw new HcError("live_core_refused", "HERDR_TEST_SESSION is set, but hc would reach the user's own herdr-core: give it HC_SOCKET or an HC_SESSION of its own, or set OVIS_ALLOW_LIVE_HERDR=1");
  }
  const hcEnv = Object.fromEntries(Object.entries(env ?? process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && !SERVER_ENV.test(entry[0])));
  // A core `hc connect` starts on Windows is this server's descendant: stopping Ovis there ends the whole tree
  // (`taskkill /T`), and every terminal with it. A missing core is started outside it first; `hc connect` then only
  // connects, as on Linux and macOS, where the core it starts leaves its session.
  if (process.platform === "win32") return afterStart(startWindowsCore(bin, hcEnv).then(() => connect(bin, hcEnv)));
  return connect(bin, hcEnv);
}

function connect(bin: string, env: Record<string, string>): HcTransport {
  let child: Bun.Subprocess<"pipe", "pipe", "ignore">;
  try {
    child = Bun.spawn([bin, "connect"], { stdin: "pipe", stdout: "pipe", stderr: "ignore", env, windowsHide: true });
  } catch (error) {
    throw new HcError("closed", `hc could not be started (${bin}): ${error instanceof Error ? error.message : String(error)}`);
  }
  return {
    readable: child.stdout,
    write: (bytes) => {
      // a child that just exited takes no more: its end is reported through `exited`
      try {
        child.stdin.write(bytes);
        Promise.resolve(child.stdin.flush()).catch(() => {});
      } catch {
        /* the line ends on `exited` */
      }
    },
    exited: child.exited,
    kill: () => child.kill(),
  };
}

/** The transport `opening` resolves to, usable at once: what is written meanwhile waits, and a failed start ends it with its error. */
function afterStart(opening: Promise<HcTransport>): HcTransport {
  const waiting: Uint8Array[] = [];
  let open: HcTransport | null = null;
  let killed = false;
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const exited = opening.then((transport) => {
    if (killed) {
      transport.kill();
      return transport.exited;
    }
    open = transport;
    for (const bytes of waiting.splice(0)) transport.write(bytes);
    void transport.readable.pipeTo(writable).catch(() => {});
    return transport.exited;
  }, (error: unknown) => {
    void writable.abort(error instanceof HcError ? error : new HcError("closed", error instanceof Error ? error.message : String(error))).catch(() => {});
  });
  // the core's start is bounded by startWindowsCore's own deadline: the hello's starts after it (connection.ts)
  const ready = opening.then(() => undefined);
  ready.catch(() => {});
  return {
    readable,
    ready,
    write: (bytes) => {
      if (open) open.write(bytes);
      else if (!killed) waiting.push(bytes);
    },
    exited,
    kill: () => {
      killed = true;
      waiting.length = 0;
      open?.kill();
    },
  };
}

/** one start at a time per core: two connections that both find none start it once */
const starting = new Map<string, Promise<void>>();

/**
 * Makes sure a core answers before `hc connect` runs: one already running is left to it; a missing one is started by
 * `hc server start` in the signed-in user's desktop session, outside this server's process tree, with the user's own
 * environment as Windows gives it to a new program and only hc's own settings (`CORE_SETTINGS`) from this one, as a
 * core `hc connect` starts gets. In the services' session (no desktop), or where hc's status cannot be read, it is
 * left to `hc connect`, which starts it as before, and refuses where hc refuses.
 */
async function startWindowsCore(bin: string, env: Record<string, string>): Promise<void> {
  if (await coreAnswers(bin, env) !== false || windowsSessionId() === 0) return;
  const overlay = Object.fromEntries(Object.entries(env).filter(([name]) => CORE_SETTINGS.test(name)));
  const key = `${bin}\0${JSON.stringify(overlay)}`;
  const pending = starting.get(key) ?? (async () => {
    try {
      if (await startInteractiveWindowsHerdr(bin, ["server", "start"], join(tmpdir(), "ovis-herdr-core-start.log"), { overlay }) === "waiting_login") {
        throw new HcError("closed", "herdr-core can be started only once you are signed in to Windows on this PC");
      }
      const deadline = Date.now() + CORE_START_WITHIN_MS;
      while (await coreAnswers(bin, env) !== true) {
        if (Date.now() > deadline) throw new HcError("closed", "herdr-core was started but does not answer yet: try again in a moment");
        await Bun.sleep(200);
      }
    } finally {
      starting.delete(key);
    }
  })();
  starting.set(key, pending);
  await pending;
}

/** whether hc says its core runs (`hc server status --json` names its pid); null when hc could not be asked */
async function coreAnswers(bin: string, env: Record<string, string>): Promise<boolean | null> {
  let child: Bun.Subprocess<"ignore", "pipe", "ignore">;
  try {
    child = Bun.spawn([bin, "server", "status", "--json"], { stdin: "ignore", stdout: "pipe", stderr: "ignore", env, windowsHide: true, timeout: 5_000 });
  } catch {
    return null;
  }
  const [code, text] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  if (child.signalCode !== null) return null;
  try {
    return code === 0 && typeof (JSON.parse(text) as { pid?: unknown }).pid === "number";
  } catch {
    return false;
  }
}
