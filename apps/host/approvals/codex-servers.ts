/**
 * The Codex servers of the panes Ovis started Codex in (CodexServers): each launch's launcher and folder, and Ovis's
 * connection to its server once it comes up (Connection, codex.ts).
 */
import { rmSync, watch } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { parseVersion } from "../../../packages/protocol/agent-catalog.ts";
import type { ApprovalHub } from "./hub.ts";
import { CONNECT_MS, LAUNCH_PREFIX, launchFolder, PLAIN_PATH, privateFolder, serverSocket, SOCKET_LOOK_MS, SOCKET_NAME, supportsCodexServer, tellOutside, type TurnEnd } from "./codex-server-wire.ts";
import { codexArgsAt } from "../agents/codex/codex-executable.ts";
import { isCodexShellLaunch, writeCodexLauncher } from "./codex-shell.ts";
import { OVIS_CODEX_SOURCE } from "../../../packages/protocol/live-session.ts";
import type { AgentSessionInfo } from "../../../packages/protocol/runtime-api.ts";
import { Connection, instances, type Done } from "./codex.ts";

interface Served {
  pane: string;
  dir: string;
  pid?: number;
  viewer?: boolean;
  shell?: { retryAfter: number };
  connection: Connection | null;
  stopWaiting: () => void;
  done: Done[];
}

const OBSERVER_RETRY_MS = 1_000;

function watchLaunch(dir: string, changed: (name: string | null) => void, failed: () => void): () => void {
  const watcher = watch(dir, (_event, name) => changed(name));
  watcher.on("error", failed);
  return () => watcher.close();
}

/** The Codex servers of the panes Ovis started Codex in, and its connection to each. */
export class CodexServers {
  private readonly panes = new Map<string, Served>();
  private stopped = false;

  constructor(private readonly hub: ApprovalHub, private readonly options: { tmp?: string; connectMs?: number; watchLaunch?: typeof watchLaunch } = {}) {
    instances.add(this);
  }

  /**
   * The launcher `paneId` runs for Codex at `version` with `args`, written for this launch, or null for a launch that
   * runs as before. Ovis connects to its server as it comes up.
   */
  launch(paneId: string, args: readonly string[] | undefined, version: string | null): string | null {
    this.forget(paneId);
    if (this.stopped || version === null) return null;
    if (!supportsCodexServer(version)) {
      tellOutside(parseVersion(version) ?? version);
      return null;
    }
    const program = writeCodexLauncher(args ?? [], this.options.tmp ?? tmpdir());
    if (program === null) return null;
    const served = this.register(paneId, dirname(program));
    this.await(served, join(served.dir, SOCKET_NAME));
    return program;
  }

  private register(pane: string, dir: string): Served {
    const served: Served = { pane, dir, connection: null, stopWaiting: () => {}, done: [] };
    this.panes.set(pane, served);
    return served;
  }

  foreground(paneId: string, pid: number, argv: readonly string[], shellHost?: string): AgentSessionInfo | null {
    if (this.stopped) return null;
    let served = this.panes.get(paneId);
    const at = codexArgsAt(argv);
    const remote = at !== null && argv[at] === "--remote" ? argv[at + 1] : null;
    if (served?.pid !== undefined && (pid !== served.pid || remote !== this.address(served))) {
      if (served.shell && remote === this.address(served)) {
        served.connection?.close();
        return null;
      }
      this.forget(paneId);
      served = undefined;
    }
    if (!Number.isSafeInteger(pid) || pid <= 1) return null;
    if (!remote?.startsWith("unix:///")) return null;
    const socket = remote.slice("unix://".length);
    const dir = dirname(socket);
    const viewer = join(dir, "view.sock") === socket;
    if (!PLAIN_PATH.test(socket) || (!viewer && join(dir, SOCKET_NAME) !== socket)) return null;
    if (served?.dir !== dir || (served.shell && !this.connection(paneId))) {
      if (served?.dir === dir && served.shell && Date.now() < served.shell.retryAfter) return null;
      // Only an interactive shell launcher created by this host can introduce
      // a new connection. A user-supplied --remote is never an invitation.
      if (!viewer || process.env["OVIS_CODEX_SHELL"] !== "1" || !shellHost || !isCodexShellLaunch(dir, shellHost) || !launchFolder(dir)
        || privateFolder(dir) !== dir || !serverSocket(socket) || !serverSocket(join(dir, SOCKET_NAME))) return null;
      for (const other of this.panes.values()) if (other !== served && other.dir === dir) return null;
      if (served?.dir !== dir) {
        this.forget(paneId);
        served = this.register(paneId, dir);
        served.shell = { retryAfter: 0 };
      } else if (served.shell) served.shell.retryAfter = Date.now() + OBSERVER_RETRY_MS;
      this.connect(served, join(dir, SOCKET_NAME));
    }
    served.pid = pid;
    served.viewer = viewer;
    if (!viewer) return null;
    served.connection?.trackViewer(dir);
    const active = served.connection?.selection();
    return active ? { agent: "codex", kind: "id", source: OVIS_CODEX_SOURCE, value: active.threadId, selection: active.selection } : null;
  }

  private address(served: Served): string {
    return `unix://${join(served.dir, served.viewer ? "view.sock" : SOCKET_NAME)}`;
  }

  private connect(served: Served, socket: string): void {
    const connection = new Connection(socket, served.pane, this.hub, () => {
      if (served.connection === connection) served.connection = null;
    }, served.done);
    served.connection = connection;
    if (served.viewer) connection.trackViewer(served.dir);
  }

  /** Waits for the server's socket in the launch's own folder (serverSocket), then connects to it. */
  private await(served: Served, socket: string): void {
    let done = false;
    let look: ReturnType<typeof setTimeout> | undefined;
    const finish = (connect: boolean) => {
      if (done) return;
      done = true;
      stopWatching?.();
      clearTimeout(timer);
      clearTimeout(look);
      if (connect && this.panes.get(served.pane) === served) this.connect(served, socket);
    };
    // the link can come before the socket it names is up
    const check = () => {
      clearTimeout(look);
      if (serverSocket(socket)) finish(true);
      else if (!done) look = setTimeout(check, SOCKET_LOOK_MS);
    };
    served.stopWaiting = () => finish(false);
    const timer = setTimeout(() => finish(false), this.options.connectMs ?? CONNECT_MS);
    let stopWatching: (() => void) | undefined;
    try {
      stopWatching = (this.options.watchLaunch ?? watchLaunch)(served.dir, name => { if (name === SOCKET_NAME) check(); }, () => finish(false));
      // macOS can report only the launch file and omit the socket creation.
      look = setTimeout(check, SOCKET_LOOK_MS);
    } catch {
      return finish(false);
    }
  }

  launchedHere(paneId: string): boolean {
    return this.panes.has(paneId);
  }

  /** The connection to the server of this launch, where `argv` is its TUI's: not just the launch's reusable pane id. */
  private launchOf(paneId: string, argv: readonly string[]): Connection | null {
    const served = this.panes.get(paneId);
    const connection = served?.connection;
    if (!served || !connection || connection.closed || !argv.some((arg, i) =>
      arg === "--remote" && argv[i + 1] === this.address(served))) return null;
    return connection;
  }

  /** The conversations of this launch's server (Connection.conversations), where `argv` is its TUI's; else null. */
  async conversations(paneId: string, argv: readonly string[]): Promise<{ threadId: string; path: string | null; running: boolean }[] | "unknown" | null> {
    return await this.launchOf(paneId, argv)?.conversations() ?? null;
  }

  /** A call bound to this launch, not just its reusable pane id. */
  steerTarget(paneId: string, argv: readonly string[]) {
    const connection = this.launchOf(paneId, argv);
    const threadId = connection?.status("message")?.threadId;
    if (!connection || !threadId) return null;
    return { threadId, send: (input: string, clientId: string, checkPane: () => Promise<void>, writing: () => void) => connection.steer(threadId, input, clientId, checkPane, writing) };
  }

  turnEnd(paneId: string): TurnEnd | null {
    return this.panes.get(paneId)?.connection?.turn ?? null;
  }

  answered(paneId: string): readonly Done[] | null {
    return this.panes.get(paneId)?.done ?? null;
  }

  connection(paneId: string): Connection | null {
    const connection = this.panes.get(paneId)?.connection;
    return connection && !connection.closed ? connection : null;
  }

  /** `paneId` no longer runs that Codex (it moved, ended or closed, or another agent starts there): its connection goes. */
  forget(paneId: string): void {
    const served = this.panes.get(paneId);
    if (served === undefined) return;
    this.panes.delete(paneId);
    served.stopWaiting();
    served.connection?.close();
  }

  /**
   * The launch of `program` never ran: its folder goes, and Ovis stops waiting for its server while `paneId` is still
   * that launch's (another launch there since is left as it is).
   */
  abandon(paneId: string, program: string): void {
    const dir = dirname(program);
    if (this.panes.get(paneId)?.dir === dir) this.forget(paneId);
    // only a folder launch made: its name, in the folder launchers go in
    if (basename(dir).startsWith(LAUNCH_PREFIX) && privateFolder(this.options.tmp ?? tmpdir()) === dirname(dir)) rmSync(dir, { recursive: true, force: true });
  }

  forgetPanes(): void { for (const paneId of [...this.panes.keys()]) this.forget(paneId); }

  stop(): void {
    this.stopped = true;
    this.forgetPanes();
    instances.delete(this);
  }
}

/** Only the owning local Host can associate an hc foreground job with a private server. */
export function codexSession(shellHost: string | undefined) {
  return (paneId: string, pid: number, argv: readonly string[]): AgentSessionInfo | null => {
    if (instances.size !== 1) return null;
    return instances.values().next().value?.foreground(paneId, pid, argv, shellHost) ?? null;
  };
}
